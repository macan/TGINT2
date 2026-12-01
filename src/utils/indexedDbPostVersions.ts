/**
 * IndexedDB cache for Post & Channel Profile Version History Set/PSet chains.
 *
 * Database: GingkoPostVersionsDB (version 2)
 * Object stores:
 *   1. 'post_version_chains'    (keyPath: 'postId')
 *   2. 'channel_version_chains' (keyPath: 'channelKey')
 *
 * Each item's version history forms a singly-linked chain from newest to oldest:
 *   head (set_1, pset = set_2) -> (set_2, pset = set_3) -> ... -> oldest (set_N, pset = null)
 *
 * Caching strategy:
 * - Instant zero-network hit when cached chain is complete and matches (or is newer than)
 *   the incoming parameter's Set/PSet metadata.
 * - Incremental prefix rebuild when the parameter carries a newer Set/PSet (or on manual refresh):
 *   fetches only the newly created versions from server HEAD until `pset` rejoins any cached `set`,
 *   then splices the intact cached Set->PSet tail in strict chain order.
 * - Incomplete chains (e.g., interrupted fetch) automatically resume fetching the missing older tail.
 */

import { parseTimestampMs, parseViewsCount } from './postViewsTrajectory';

export const POST_VERSIONS_DB_NAME = 'GingkoPostVersionsDB';
export const POST_VERSIONS_DB_VERSION = 2;
export const STORE_POST_VERSION_CHAINS = 'post_version_chains';
export const STORE_CHANNEL_VERSION_CHAINS = 'channel_version_chains';
const MAX_CACHED_POST_CHAINS = 2000;
const MAX_CACHED_CHANNEL_CHAINS = 1000;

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

export interface CachedChannelVersionChain {
  channelKey: string;
  channelName: string;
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

export interface ChannelVersionHint {
  set: string | null;
  pset: string | null;
  mtimeMs: number | null;
  members: number | null;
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

export function normalizeChannelCacheKey(channelName: string): string {
  return String(channelName || '').trim().replace(/^@/, '').toLowerCase();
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
      if (!db.objectStoreNames.contains(STORE_CHANNEL_VERSION_CHAINS)) {
        const channelStore = db.createObjectStore(STORE_CHANNEL_VERSION_CHAINS, {
          keyPath: 'channelKey',
        });
        channelStore.createIndex('by_last_accessed', 'lastAccessedAt', { unique: false });
        channelStore.createIndex('by_updated_at', 'updatedAt', { unique: false });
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
      touchRecordAccessTime(db, STORE_POST_VERSION_CHAINS, record).catch(() => {});
    }
    return record;
  } catch (err) {
    console.warn('[PostVersionsCache] Failed to read cached version chain:', err);
    return null;
  }
}

export async function getCachedChannelVersionChain(
  channelName: string
): Promise<CachedChannelVersionChain | null> {
  const channelKey = normalizeChannelCacheKey(channelName);
  if (!channelKey) return null;
  try {
    const db = await initPostVersionsDB();
    const record = await new Promise<CachedChannelVersionChain | null>((resolve, reject) => {
      const tx = db.transaction(STORE_CHANNEL_VERSION_CHAINS, 'readonly');
      const store = tx.objectStore(STORE_CHANNEL_VERSION_CHAINS);
      const req = store.get(channelKey);
      req.onsuccess = () => resolve((req.result as CachedChannelVersionChain) || null);
      req.onerror = () => reject(req.error);
    });

    if (record) {
      touchRecordAccessTime(db, STORE_CHANNEL_VERSION_CHAINS, record).catch(() => {});
    }
    return record;
  } catch (err) {
    console.warn('[ChannelVersionsCache] Failed to read cached channel version chain:', err);
    return null;
  }
}

async function touchRecordAccessTime<T extends { lastAccessedAt: number }>(
  db: IDBDatabase,
  storeName: string,
  record: T
): Promise<void> {
  const now = Date.now();
  if (now - (record.lastAccessedAt || 0) < 60_000) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.put({ ...toPlainClone(record), lastAccessedAt: now });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function normalizeVersionNodes(versions: CachedVersionNode[]): CachedVersionNode[] {
  return versions.map((v, idx) => ({
    versionIndex: idx + 1,
    set: v.set ? String(v.set) : null,
    pset: v.pset ? String(v.pset) : null,
    propAll: toPlainClone(v.propAll ?? {}),
    data: toPlainClone(v.data ?? {}),
    fetchedAt: v.fetchedAt != null ? String(v.fetchedAt) : null,
  }));
}

export async function saveCachedPostVersionChain(
  postId: string,
  versions: CachedVersionNode[],
  isComplete: boolean
): Promise<void> {
  if (!postId || !Array.isArray(versions) || versions.length === 0) return;

  try {
    const db = await initPostVersionsDB();
    const normalized = normalizeVersionNodes(versions);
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

    pruneOldestStoreChainsIfNeeded(db, STORE_POST_VERSION_CHAINS, MAX_CACHED_POST_CHAINS).catch(() => {});
  } catch (err) {
    console.warn('[PostVersionsCache] Failed to save cached version chain:', err);
  }
}

export async function saveCachedChannelVersionChain(
  channelName: string,
  versions: CachedVersionNode[],
  isComplete: boolean
): Promise<void> {
  const channelKey = normalizeChannelCacheKey(channelName);
  if (!channelKey || !Array.isArray(versions) || versions.length === 0) return;

  try {
    const db = await initPostVersionsDB();
    const normalized = normalizeVersionNodes(versions);
    const head = normalized[0];
    const tail = normalized[normalized.length - 1];
    const now = Date.now();

    const record: CachedChannelVersionChain = {
      channelKey,
      channelName: String(channelName).trim().replace(/^@/, ''),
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
      const tx = db.transaction(STORE_CHANNEL_VERSION_CHAINS, 'readwrite');
      const store = tx.objectStore(STORE_CHANNEL_VERSION_CHAINS);
      const req = store.put(record);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    pruneOldestStoreChainsIfNeeded(
      db,
      STORE_CHANNEL_VERSION_CHAINS,
      MAX_CACHED_CHANNEL_CHAINS
    ).catch(() => {});
  } catch (err) {
    console.warn('[ChannelVersionsCache] Failed to save cached channel version chain:', err);
  }
}

async function pruneOldestStoreChainsIfNeeded(
  db: IDBDatabase,
  storeName: string,
  maxItems: number
): Promise<void> {
  const count = await new Promise<number>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });

  if (count <= maxItems) return;
  const toDelete = count - Math.floor(maxItems * 0.85);

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const index = tx.objectStore(storeName).index('by_last_accessed');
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

export async function deleteCachedChannelVersionChain(channelName: string): Promise<void> {
  const channelKey = normalizeChannelCacheKey(channelName);
  if (!channelKey) return;
  try {
    const db = await initPostVersionsDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_CHANNEL_VERSION_CHAINS, 'readwrite');
      tx.objectStore(STORE_CHANNEL_VERSION_CHAINS).delete(channelKey);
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

function parseMemberLikeCount(obj: any): number | null {
  if (!obj || typeof obj !== 'object') return null;
  const candidates = [
    obj.members,
    obj.subscribers,
    obj.participants_count,
    obj.members_count,
    obj.member_count,
    obj.subscribers_count,
    obj.data?.members,
    obj.data?.subscribers,
    obj.data?.participants_count,
    obj.data?.members_count,
  ];
  for (const c of candidates) {
    const n = parseViewsCount(c);
    if (n !== null) return n;
  }
  return null;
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
 * Extracts Set, PSet, mtime/Last-Modified, and member count hints from channel metadata
 * passed to `openChannelOldVersionsModal(channelName, channelMeta)`.
 */
export function extractChannelVersionHint(channelMeta: any): ChannelVersionHint {
  if (!channelMeta || typeof channelMeta !== 'object') {
    return { set: null, pset: null, mtimeMs: null, members: null };
  }

  const propSources = [
    channelMeta._gosPropAll,
    channelMeta.prop,
    channelMeta.propAll,
    channelMeta.data?.prop,
    channelMeta.data?.['x-gos-prop-all'],
    channelMeta['x-gos-prop-all'],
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
      channelMeta._gosSet ??
        channelMeta.set ??
        channelMeta['x-gos-set'] ??
        channelMeta.data?.set ??
        propSet
    ) ?? null;

  const pset =
    normalizeSetId(
      channelMeta._gosPset ??
        channelMeta.pset ??
        channelMeta['x-gos-pset'] ??
        channelMeta.data?.pset ??
        propPset
    ) ?? null;

  const mtimeMs =
    parseTimestampMs(channelMeta._gosLastModified) ??
    parseTimestampMs(channelMeta.mtime) ??
    parseTimestampMs(channelMeta.data?.mtime) ??
    null;

  const members = parseMemberLikeCount(channelMeta);

  return { set, pset, mtimeMs, members };
}

/**
 * Indexes cached version nodes by their `set` ID while preserving strict Set -> PSet chain integrity.
 */
export function indexCachedVersionsBySet(
  cached: { versions?: CachedVersionNode[] } | null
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

function evaluateVersionChainCacheGeneric(
  cached: {
    headSet: string | null;
    headPset: string | null;
    isComplete: boolean;
    versions: CachedVersionNode[];
  } | null,
  hint: {
    set: string | null;
    pset: string | null;
    mtimeMs: number | null;
    metricDiffers: boolean;
  }
): CacheMatchDecision {
  if (!cached || !Array.isArray(cached.versions) || cached.versions.length === 0) {
    return 'miss';
  }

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

  const paramLooksNewerByMeta =
    (hint.mtimeMs !== null && headMtimeMs !== null && hint.mtimeMs > headMtimeMs + 1000) ||
    hint.metricDiffers;

  // 1) Explicit Set ID provided
  if (hint.set !== null) {
    if (hint.set === headSet) {
      if (hint.pset !== null && headPset !== null && hint.pset !== headPset) {
        return 'needs-rebuild';
      }
      return paramLooksNewerByMeta ? 'needs-rebuild' : 'exact-hit';
    }

    const inChain = cached.versions.some((v) => normalizeSetId(v.set) === hint.set);
    if (inChain && !paramLooksNewerByMeta) {
      return 'cache-is-newer';
    }
    return 'needs-rebuild';
  }

  // 2) Parent Set ID (PSet) provided
  if (hint.pset !== null) {
    if (hint.pset === headPset) {
      return paramLooksNewerByMeta ? 'needs-rebuild' : 'exact-hit';
    }

    if (hint.pset === headSet) {
      return 'needs-rebuild';
    }

    const isOlderCachedAncestor = cached.versions.some(
      (v, idx) =>
        idx > 0 &&
        (normalizeSetId(v.pset) === hint.pset || normalizeSetId(v.set) === hint.pset)
    );
    if (isOlderCachedAncestor && !paramLooksNewerByMeta) {
      return 'cache-is-newer';
    }

    return 'needs-rebuild';
  }

  // 3) No Set/PSet hint on parameter -> verify server HEAD (1 request, reuses cached tail)
  return 'needs-rebuild';
}

/**
 * Evaluates whether a cached post version chain can be served immediately without network calls.
 */
export function evaluatePostVersionCacheState(
  cached: CachedPostVersionChain | null,
  hint: PostVersionHint
): CacheMatchDecision {
  const head = cached?.versions?.[0];
  const headViews =
    parseViewsCount(head?.data?.views) ??
    parseViewsCount(head?.data?.data?.views);
  const metricDiffers =
    hint.views !== null && headViews !== null && hint.views > headViews;

  return evaluateVersionChainCacheGeneric(cached, {
    set: hint.set,
    pset: hint.pset,
    mtimeMs: hint.mtimeMs,
    metricDiffers,
  });
}

/**
 * Evaluates whether a cached channel profile version chain can be served immediately without network calls.
 * Note: channel members can both increase AND decrease, so any member count delta triggers incremental sync.
 */
export function evaluateChannelVersionCacheState(
  cached: CachedChannelVersionChain | null,
  hint: ChannelVersionHint
): CacheMatchDecision {
  const head = cached?.versions?.[0];
  const headMembers = parseMemberLikeCount(head?.data);
  const metricDiffers =
    hint.members !== null && headMembers !== null && hint.members !== headMembers;

  return evaluateVersionChainCacheGeneric(cached, {
    set: hint.set,
    pset: hint.pset,
    mtimeMs: hint.mtimeMs,
    metricDiffers,
  });
}
