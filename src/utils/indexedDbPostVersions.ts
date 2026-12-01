/**
 * IndexedDB cache for Post Version History Set/PSet chains.
 *
 * Database: GingkoPostVersionsDB (version 1)
 * Object store: 'post_version_chains' (keyPath: 'postId')
 *
 * Each post's version history forms a singly-linked chain from newest to oldest:
 *   head (set_1, pset = set_2) -> (set_2, pset = set_3) -> ... -> oldest (set_N, pset = null)
 *
 * Caching strategy:
 * - Instant zero-network hit when cached chain is complete and matches (or is newer than)
 *   the incoming post parameter's Set/PSet metadata.
 * - Incremental prefix rebuild when the post parameter carries a newer Set/PSet (or on manual refresh):
 *   fetches only the newly created versions from server HEAD until `pset` rejoins any cached `set`,
 *   then splices the intact cached Set->PSet tail in strict chain order.
 * - Incomplete chains (e.g., interrupted fetch) automatically resume fetching the missing older tail.
 */

import { parseTimestampMs, parseViewsCount } from './postViewsTrajectory';

export const POST_VERSIONS_DB_NAME = 'GingkoPostVersionsDB';
export const POST_VERSIONS_DB_VERSION = 1;
export const STORE_POST_VERSION_CHAINS = 'post_version_chains';
const MAX_CACHED_POST_CHAINS = 2000;

export interface CachedVersionNode {
  versionIndex: number;
  set: string | null;
  pset: string | null;
  propAll: any;
  data: any;
  fetchedAt: string | null;
}

export interface CachedPostVersionChain {
  postId: string;
  headSet: string | null;
  headPset: string | null;
  tailSet: string | null;
  tailPset: string | null;
  isComplete: boolean;
  versions: CachedVersionNode[];
  updatedAt: number;
  lastAccessedAt: number;
}

export interface PostVersionHint {
  set: string | null;
  pset: string | null;
  mtimeMs: number | null;
  views: number | null;
}

export type CacheMatchDecision =
  | 'exact-hit'
  | 'cache-is-newer'
  | 'needs-rebuild'
  | 'miss';

let dbInstance: IDBDatabase | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * Strips Vue reactive proxies and non-cloneable properties before IDB put().
 */
function toPlainClone<T>(val: T): T {
  if (val === null || val === undefined) return val;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return val;
  }
}

export function initPostVersionsDB(): Promise<IDBDatabase> {
  if (dbInstance) {
    return Promise.resolve(dbInstance);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not supported in this environment'));
      return;
    }

    const request = indexedDB.open(POST_VERSIONS_DB_NAME, POST_VERSIONS_DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_POST_VERSION_CHAINS)) {
        const store = db.createObjectStore(STORE_POST_VERSION_CHAINS, {
          keyPath: 'postId',
        });
        store.createIndex('by_last_accessed', 'lastAccessedAt', { unique: false });
        store.createIndex('by_updated_at', 'updatedAt', { unique: false });
      }
    };

    request.onsuccess = (event) => {
      dbInstance = (event.target as IDBOpenDBRequest).result;
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
        dbPromise = null;
      };
      resolve(dbInstance);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Failed to open GingkoPostVersionsDB'));
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('GingkoPostVersionsDB open blocked'));
    };
  });

  return dbPromise;
}

export async function getCachedPostVersionChain(
  postId: string
): Promise<CachedPostVersionChain | null> {
  if (!postId) return null;
  try {
    const db = await initPostVersionsDB();
    const record = await new Promise<CachedPostVersionChain | null>((resolve, reject) => {
      const tx = db.transaction(STORE_POST_VERSION_CHAINS, 'readonly');
      const store = tx.objectStore(STORE_POST_VERSION_CHAINS);
      const req = store.get(postId);
      req.onsuccess = () => resolve((req.result as CachedPostVersionChain) || null);
      req.onerror = () => reject(req.error);
    });

    if (record) {
      // Touch lastAccessedAt in background for LRU retention
      touchChainAccessTime(db, record).catch(() => {});
    }
    return record;
  } catch (err) {
    console.warn('[PostVersionsCache] Failed to read cached version chain:', err);
    return null;
  }
}

async function touchChainAccessTime(
  db: IDBDatabase,
  record: CachedPostVersionChain
): Promise<void> {
  const now = Date.now();
  // Avoid redundant writes if accessed within last 60s
  if (now - (record.lastAccessedAt || 0) < 60_000) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_POST_VERSION_CHAINS, 'readwrite');
      const store = tx.objectStore(STORE_POST_VERSION_CHAINS);
      store.put({ ...toPlainClone(record), lastAccessedAt: now });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveCachedPostVersionChain(
  postId: string,
  versions: CachedVersionNode[],
  isComplete: boolean
): Promise<void> {
  if (!postId || !Array.isArray(versions) || versions.length === 0) return;

  try {
    const db = await initPostVersionsDB();
    const normalized: CachedVersionNode[] = versions.map((v, idx) => ({
      versionIndex: idx + 1,
      set: v.set ? String(v.set) : null,
      pset: v.pset ? String(v.pset) : null,
      propAll: toPlainClone(v.propAll ?? {}),
      data: toPlainClone(v.data ?? {}),
      fetchedAt: v.fetchedAt != null ? String(v.fetchedAt) : null,
    }));

    const head = normalized[0];
    const tail = normalized[normalized.length - 1];
    const now = Date.now();

    const record: CachedPostVersionChain = {
      postId,
      headSet: head?.set ?? null,
      headPset: head?.pset ?? null,
      tailSet: tail?.set ?? null,
      tailPset: tail?.pset ?? null,
      isComplete: Boolean(isComplete),
      versions: normalized,
      updatedAt: now,
      lastAccessedAt: now,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_POST_VERSION_CHAINS, 'readwrite');
      const store = tx.objectStore(STORE_POST_VERSION_CHAINS);
      const req = store.put(record);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Enforce bounded LRU cache asynchronously
    pruneOldestChainsIfNeeded(db).catch(() => {});
  } catch (err) {
    console.warn('[PostVersionsCache] Failed to save cached version chain:', err);
  }
}

async function pruneOldestChainsIfNeeded(db: IDBDatabase): Promise<void> {
  const count = await new Promise<number>((resolve) => {
    try {
      const tx = db.transaction(STORE_POST_VERSION_CHAINS, 'readonly');
      const req = tx.objectStore(STORE_POST_VERSION_CHAINS).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });

  if (count <= MAX_CACHED_POST_CHAINS) return;
  const toDelete = count - Math.floor(MAX_CACHED_POST_CHAINS * 0.85);

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_POST_VERSION_CHAINS, 'readwrite');
      const index = tx.objectStore(STORE_POST_VERSION_CHAINS).index('by_last_accessed');
      let deleted = 0;
      const cursorReq = index.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || deleted >= toDelete) return;
        cursor.delete();
        deleted++;
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteCachedPostVersionChain(postId: string): Promise<void> {
  if (!postId) return;
  try {
    const db = await initPostVersionsDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_POST_VERSION_CHAINS, 'readwrite');
      tx.objectStore(STORE_POST_VERSION_CHAINS).delete(postId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

/**
 * Safely parses `prop` / `x-gos-prop-all` in any format (object, JSON string, URL-encoded JSON, or key-value text).
 */
function parsePropLike(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      if (trimmed.startsWith('{')) return JSON.parse(trimmed);
      const decoded = decodeURIComponent(trimmed);
      if (decoded.startsWith('{')) return JSON.parse(decoded);
    } catch {
      // Fall through to regex extraction
    }
    const result: Record<string, any> = {};
    const psetMatch = /"?(?:x-gos-pset|pset)"?\s*[:=]\s*"?([^"\s,&;\}]+)"?/i.exec(trimmed);
    if (psetMatch && psetMatch[1]) {
      result['x-gos-pset'] = psetMatch[1];
    }
    const setMatch = /"?(?:x-gos-set)"?\s*[:=]\s*"?([^"\s,&;\}]+)"?/i.exec(trimmed);
    if (setMatch && setMatch[1]) {
      result['x-gos-set'] = setMatch[1];
    }
    return result;
  }
  return {};
}

function normalizeSetId(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  return str.length > 0 ? str : null;
}

/**
 * Extracts Set, PSet, mtime, and views hints from the incoming `post` parameter passed
 * to `openOldVersionsModal(post)` so we can detect cache hits vs. newer Set/PSet chains.
 */
export function extractPostVersionHint(post: any): PostVersionHint {
  if (!post || typeof post !== 'object') {
    return { set: null, pset: null, mtimeMs: null, views: null };
  }

  const propSources = [
    post.prop,
    post.propAll,
    post.data?.prop,
    post.data?.['x-gos-prop-all'],
    post['x-gos-prop-all'],
  ];

  let propSet: string | null = null;
  let propPset: string | null = null;

  for (const src of propSources) {
    if (!src) continue;
    const parsed = parsePropLike(src);
    if (!propSet) {
      propSet = normalizeSetId(parsed['x-gos-set'] ?? parsed['set']);
    }
    if (!propPset) {
      propPset = normalizeSetId(parsed['x-gos-pset'] ?? parsed['pset']);
    }
  }

  const set =
    normalizeSetId(
      post.set ??
        post['x-gos-set'] ??
        post.data?.set ??
        post.data?.['x-gos-set'] ??
        propSet
    ) ?? null;

  const pset =
    normalizeSetId(
      post.pset ??
        post['x-gos-pset'] ??
        post.data?.pset ??
        post.data?.['x-gos-pset'] ??
        propPset
    ) ?? null;

  const mtimeMs =
    parseTimestampMs(post.mtime) ??
    parseTimestampMs(post.data?.mtime) ??
    parseTimestampMs(post.data?.data?.mtime) ??
    null;

  const views =
    parseViewsCount(post.data?.views) ??
    parseViewsCount(post.views) ??
    parseViewsCount(post.data?.data?.views) ??
    null;

  return { set, pset, mtimeMs, views };
}

/**
 * Indexes cached version nodes by their `set` ID while preserving strict Set -> PSet chain integrity.
 */
export function indexCachedVersionsBySet(
  cached: CachedPostVersionChain | null
): Map<string, CachedVersionNode> {
  const bySet = new Map<string, CachedVersionNode>();
  if (!cached || !Array.isArray(cached.versions)) return bySet;

  for (const node of cached.versions) {
    const s = normalizeSetId(node?.set);
    if (s && !bySet.has(s)) {
      bySet.set(s, node);
    }
  }
  return bySet;
}

/**
 * Walks an intact Set -> PSet suffix starting from `startSet` inside `bySet`.
 * Guarantees every stitched link preserves `node.pset -> nextNode.set` order without cycles.
 */
export function spliceCachedChainSuffix(
  startSet: string,
  bySet: Map<string, CachedVersionNode>,
  visitedSets: Set<string>
): {
  nodes: CachedVersionNode[];
  nextUncachedPset: string | null;
  reachedEnd: boolean;
} {
  const nodes: CachedVersionNode[] = [];
  let cursor: string | null = normalizeSetId(startSet);

  while (cursor && !visitedSets.has(cursor) && bySet.has(cursor)) {
    const cachedNode = bySet.get(cursor)!;
    const nodeSet = normalizeSetId(cachedNode.set);
    const nodePset = normalizeSetId(cachedNode.pset);

    visitedSets.add(cursor);
    if (nodeSet) visitedSets.add(nodeSet);

    nodes.push({
      versionIndex: 0, // Re-numbered strictly 1..N after full assembly
      set: nodeSet,
      pset: nodePset,
      propAll: toPlainClone(cachedNode.propAll ?? {}),
      data: toPlainClone(cachedNode.data ?? {}),
      fetchedAt: cachedNode.fetchedAt ?? null,
    });

    cursor = nodePset;
  }

  if (!cursor || visitedSets.has(cursor)) {
    return {
      nodes,
      nextUncachedPset: null,
      reachedEnd: true,
    };
  }

  return {
    nodes,
    nextUncachedPset: cursor,
    reachedEnd: false,
  };
}

/**
 * Evaluates whether the cached chain can be served immediately without network calls,
 * or whether an incremental rebuild from server HEAD is needed because the post parameter
 * carries a newer Set/PSet (or newer snapshot metadata).
 */
export function evaluatePostVersionCacheState(
  cached: CachedPostVersionChain | null,
  hint: PostVersionHint
): CacheMatchDecision {
  if (!cached || !Array.isArray(cached.versions) || cached.versions.length === 0) {
    return 'miss';
  }

  // Incomplete cached chain must resume to fetch missing older tail (while still reusing cached nodes)
  if (!cached.isComplete) {
    return 'needs-rebuild';
  }

  const head = cached.versions[0];
  const headSet = normalizeSetId(cached.headSet ?? head?.set);
  const headPset = normalizeSetId(cached.headPset ?? head?.pset);

  const headMtimeMs =
    parseTimestampMs(head?.data?.mtime) ??
    parseTimestampMs(head?.data?.data?.mtime) ??
    parseTimestampMs(head?.propAll?.mtime) ??
    parseTimestampMs(head?.fetchedAt);

  const headViews =
    parseViewsCount(head?.data?.views) ??
    parseViewsCount(head?.data?.data?.views);

  // Check if incoming post looks strictly fresher in mtime or views
  const paramLooksNewerByMeta =
    (hint.mtimeMs !== null && headMtimeMs !== null && hint.mtimeMs > headMtimeMs + 1000) ||
    (hint.views !== null && headViews !== null && hint.views > headViews);

  // 1) If parameter supplies an explicit Set ID
  if (hint.set !== null) {
    if (hint.set === headSet) {
      if (hint.pset !== null && headPset !== null && hint.pset !== headPset) {
        return 'needs-rebuild';
      }
      return paramLooksNewerByMeta ? 'needs-rebuild' : 'exact-hit';
    }

    // Check if the incoming post card is an OLDER snapshot already contained inside our newer cached chain
    const inChain = cached.versions.some((v) => normalizeSetId(v.set) === hint.set);
    if (inChain && !paramLooksNewerByMeta) {
      return 'cache-is-newer';
    }

    // Genuinely new Set -> rebuild the new prefix
    return 'needs-rebuild';
  }

  // 2) If parameter supplies PSet (common on Listen/Search post cards via `post.prop['x-gos-pset']`)
  if (hint.pset !== null) {
    if (hint.pset === headPset) {
      return paramLooksNewerByMeta ? 'needs-rebuild' : 'exact-hit';
    }

    // If hint.pset matches the cached head's OWN `set`, the incoming post is strictly 1 version newer!
    if (hint.pset === headSet) {
      return 'needs-rebuild';
    }

    // If hint.pset is an older ancestor already in our chain AND metadata isn't newer, cached chain is already ahead
    const isOlderCachedAncestor = cached.versions.some(
      (v, idx) => idx > 0 && (normalizeSetId(v.pset) === hint.pset || normalizeSetId(v.set) === hint.pset)
    );
    if (isOlderCachedAncestor && !paramLooksNewerByMeta) {
      return 'cache-is-newer';
    }

    // New PSet not matching our cached head -> rebuild new prefix
    return 'needs-rebuild';
  }

  // 3) No Set/PSet hint on parameter at all: verify against server head (1 request, reuses entire cached suffix)
  return 'needs-rebuild';
}
