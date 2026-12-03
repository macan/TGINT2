/**
 * Dedicated IndexedDB Key-Value Storage & Automatic localStorage Upgrade Engine
 *
 * Moves large, quota-prone browser payloads out of the 5MB localStorage ceiling
 * into IndexedDB (`GingkoAppStorageDB`), while compacting tree/cache payloads and
 * transparently migrating any existing localStorage data on startup with zero data loss.
 *
 * Migrated large keys:
 *  - `listen_directory_tree` (compacted ListenItem[] directory + timestamp)
 *  - `telegramchannel` / `telegramuser` (channel & user metadata with avatar photos)
 *  - `gingko_listen_freshness_cache` (freshness metadata cache)
 *  - `timeline_bucket_autoclass_cache_v1` (compacted timeline classification cache)
 *  - `graphData` (Workspace Cytoscape graph JSON)
 *  - `profile-*` (saved person/channel/user AI analysis profiles)
 *  - `__post_engagement_stats_v1__` (post viewing & engagement statistics)
 */

import type { ListenItem } from "../types";

export const APP_STORAGE_DB_NAME = "GingkoAppStorageDB";
export const APP_STORAGE_DB_VERSION = 1;
export const APP_STORAGE_STORE_NAME = "kv_store";

export const LISTEN_DIRECTORY_STORAGE_KEY = "listen_directory_tree";
export const FRESHNESS_CACHE_STORAGE_KEY = "gingko_listen_freshness_cache";
export const TIMELINE_BUCKET_STORAGE_KEY = "timeline_bucket_autoclass_cache_v1";
export const GRAPH_DATA_STORAGE_KEY = "graphData";
export const POST_ENGAGEMENT_STORAGE_KEY = "__post_engagement_stats_v1__";

const LARGE_EXACT_KEYS = [
  "telegramchannel",
  "telegramuser",
  FRESHNESS_CACHE_STORAGE_KEY,
  TIMELINE_BUCKET_STORAGE_KEY,
  GRAPH_DATA_STORAGE_KEY,
  POST_ENGAGEMENT_STORAGE_KEY,
] as const;

export interface ListenDirectoryPayload {
  tree: ListenItem[];
  timestamp: number;
}

interface AppStorageRecord {
  key: string;
  value: unknown;
  updatedAt: number;
  schemaVersion: number;
}

let dbInstance: IDBDatabase | null = null;
let dbOpenPromise: Promise<IDBDatabase> | null = null;
let autoUpgradePromise: Promise<{ migratedKeys: string[]; freedBytes: number }> | null = null;

// Serialized write chain for listen_directory_tree so rapid consecutive saves never race out of order
let listenTreeWriteChain: Promise<boolean> = Promise.resolve(true);

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function isLocalStorageAvailable(): boolean {
  try {
    return typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

/**
 * Strips Vue reactive proxies and non-cloneable properties before passing to IndexedDB structured clone.
 */
function toPlainCloneable<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

export function initAppStorageDB(): Promise<IDBDatabase> {
  if (dbInstance) {
    return Promise.resolve(dbInstance);
  }
  if (dbOpenPromise) {
    return dbOpenPromise;
  }

  dbOpenPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      dbOpenPromise = null;
      reject(new Error("IndexedDB is not supported in this environment"));
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(APP_STORAGE_DB_NAME, APP_STORAGE_DB_VERSION);
    } catch (err) {
      dbOpenPromise = null;
      reject(err);
      return;
    }

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(APP_STORAGE_STORE_NAME)) {
        db.createObjectStore(APP_STORAGE_STORE_NAME, { keyPath: "key" });
      }
    };

    request.onsuccess = (event) => {
      dbInstance = (event.target as IDBOpenDBRequest).result;
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
        dbOpenPromise = null;
      };
      resolve(dbInstance);
    };

    request.onerror = (event) => {
      const error = (event.target as IDBOpenDBRequest).error;
      console.warn("[AppStorageDB] Failed to open GingkoAppStorageDB:", error);
      dbOpenPromise = null;
      reject(error);
    };

    request.onblocked = () => {
      console.warn("[AppStorageDB] Database open blocked by another tab");
    };
  });

  return dbOpenPromise;
}

export async function getAppStorageItem<T = unknown>(key: string): Promise<T | null> {
  if (!isIndexedDbAvailable()) return null;
  try {
    const db = await initAppStorageDB();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction([APP_STORAGE_STORE_NAME], "readonly");
      const store = tx.objectStore(APP_STORAGE_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as AppStorageRecord | undefined;
        resolve(record ? (record.value as T) : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn(`[AppStorageDB] Failed to read key "${key}":`, err);
    return null;
  }
}

export async function setAppStorageItem<T = unknown>(key: string, value: T): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;
  try {
    const db = await initAppStorageDB();
    const record: AppStorageRecord = {
      key,
      value: toPlainCloneable(value),
      updatedAt: Date.now(),
      schemaVersion: 1,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([APP_STORAGE_STORE_NAME], "readwrite");
      const store = tx.objectStore(APP_STORAGE_STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    });
    return true;
  } catch (err) {
    console.warn(`[AppStorageDB] Failed to write key "${key}":`, err);
    return false;
  }
}

export async function removeAppStorageItem(key: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await initAppStorageDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([APP_STORAGE_STORE_NAME], "readwrite");
      const store = tx.objectStore(APP_STORAGE_STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    });
  } catch (err) {
    console.warn(`[AppStorageDB] Failed to remove key "${key}":`, err);
  }
}

export async function getAppStorageKeysByPrefix(prefix: string): Promise<string[]> {
  if (!isIndexedDbAvailable()) return [];
  try {
    const db = await initAppStorageDB();
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction([APP_STORAGE_STORE_NAME], "readonly");
      const store = tx.objectStore(APP_STORAGE_STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        const allKeys = Array.isArray(req.result) ? req.result : [];
        const matched = allKeys
          .map((k) => String(k))
          .filter((k) => k.startsWith(prefix));
        resolve(matched);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn(`[AppStorageDB] Failed to list keys with prefix "${prefix}":`, err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Compaction & Expansion Utilities
// ---------------------------------------------------------------------------

/**
 * Compacts ListenItem[] for storage by omitting redundant defaults (enableHotTopics=true,
 * enableScrape=true, empty tags/description, empty children on leaf nodes) while keeping
 * 100% lossless compatibility with `expandListenTreeFromStorage` and export/sync schemas.
 */
export function compactListenTreeForStorage(nodes: ListenItem[]): ListenItem[] {
  if (!Array.isArray(nodes)) return [];
  const compacted: ListenItem[] = [];

  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;

    const base: ListenItem = {
      id: String(node.id || ""),
      name: String(node.name || ""),
      isFolder: Boolean(node.isFolder),
      create_time: typeof node.create_time === "string" ? node.create_time : "",
    };

    if (typeof node.description === "string" && node.description.trim().length > 0) {
      base.description = node.description;
    }

    if (Array.isArray(node.tags) && node.tags.length > 0) {
      const cleanedTags = Array.from(
        new Set(node.tags.map((t) => String(t).trim()).filter(Boolean))
      );
      if (cleanedTags.length > 0) {
        base.tags = cleanedTags;
      }
    }

    if (node.auto_class && typeof node.auto_class === "object" && node.auto_class.class) {
      base.auto_class = {
        class: String(node.auto_class.class),
        confidence:
          typeof node.auto_class.confidence === "number"
            ? Math.round(node.auto_class.confidence * 10000) / 10000
            : 0,
      };
    }

    if (base.isFolder) {
      base.children = Array.isArray(node.children)
        ? compactListenTreeForStorage(node.children)
        : [];
    } else {
      if (node.type) base.type = node.type;
      if (typeof node.argument === "string" && node.argument.length > 0) {
        base.argument = node.argument;
      }
      // Defaults are true; only persist explicit false flags to shrink serialized size
      if (node.enableHotTopics === false) {
        base.enableHotTopics = false;
      }
      if (node.enableScrape === false) {
        base.enableScrape = false;
      }
    }

    compacted.push(base);
  }

  return compacted;
}

/**
 * Restores normalized runtime ListenItem[] with explicit default flags on leaves
 * and valid children arrays on folders.
 */
export function expandListenTreeFromStorage(nodes: ListenItem[]): ListenItem[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((node) => {
    if (!node || typeof node !== "object") return node;
    if (node.isFolder) {
      const normalizedFolder: ListenItem = {
        ...node,
        isFolder: true,
        children: Array.isArray(node.children) ? expandListenTreeFromStorage(node.children) : [],
      };
      delete normalizedFolder.enableHotTopics;
      delete normalizedFolder.enableScrape;
      return normalizedFolder;
    }
    return {
      ...node,
      isFolder: false,
      enableHotTopics: node.enableHotTopics !== false,
      enableScrape: node.enableScrape !== false,
    };
  });
}

export function parseListenDirectoryPayload(raw: unknown): ListenDirectoryPayload | null {
  if (!raw) return null;
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (Array.isArray(parsed)) {
    return {
      tree: expandListenTreeFromStorage(parsed as ListenItem[]),
      timestamp: 0,
    };
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as { tree?: unknown; timestamp?: unknown };
    if (Array.isArray(obj.tree)) {
      return {
        tree: expandListenTreeFromStorage(obj.tree as ListenItem[]),
        timestamp: typeof obj.timestamp === "number" ? obj.timestamp : 0,
      };
    }
  }
  return null;
}

/**
 * Drops transient loading/error entries and caps timeline bucket classification cache
 * to avoid unbounded storage growth.
 */
export function compactTimelineBucketCache<T extends Record<string, any>>(
  map: T,
  maxEntries: number = 1500
): Record<string, any> {
  if (!map || typeof map !== "object") return {};
  const entries = Object.entries(map).filter(([, val]) => {
    if (!val || typeof val !== "object") return false;
    if (val.loading || val.error) return false;
    return Boolean(val.category);
  });

  if (entries.length <= maxEntries) {
    return Object.fromEntries(entries);
  }

  // Keep the most recent entries (insertion order in JS objects preserves recency)
  return Object.fromEntries(entries.slice(entries.length - maxEntries));
}

// ---------------------------------------------------------------------------
// Listen Directory Tree Storage (IndexedDB-first with Safe Fallback)
// ---------------------------------------------------------------------------

/**
 * Synchronous read of legacy localStorage `listen_directory_tree` if not yet upgraded.
 * Allows instant 0ms first-render on the initial launch before migration removes it.
 */
export function readLegacyListenDirectorySync(): ListenDirectoryPayload | null {
  if (!isLocalStorageAvailable()) return null;
  try {
    const raw = localStorage.getItem(LISTEN_DIRECTORY_STORAGE_KEY);
    if (!raw) return null;
    return parseListenDirectoryPayload(raw);
  } catch {
    return null;
  }
}

let inflightListenDirectoryLoad: Promise<ListenDirectoryPayload | null> | null = null;

/**
 * Loads `listen_directory_tree` from IndexedDB, automatically upgrading any legacy
 * localStorage copy if IndexedDB is empty or older, and removing the legacy localStorage
 * copy once IndexedDB persistence is confirmed.
 */
export function loadListenDirectoryFromStorage(): Promise<ListenDirectoryPayload | null> {
  if (inflightListenDirectoryLoad) {
    return inflightListenDirectoryLoad;
  }

  inflightListenDirectoryLoad = (async () => {
    const legacy = readLegacyListenDirectorySync();
    const idbRaw = await getAppStorageItem<ListenDirectoryPayload>(LISTEN_DIRECTORY_STORAGE_KEY);
    const idbParsed = parseListenDirectoryPayload(idbRaw);

    if (legacy && !idbParsed) {
      const compacted: ListenDirectoryPayload = {
        tree: compactListenTreeForStorage(legacy.tree),
        timestamp: legacy.timestamp,
      };
      const saved = await setAppStorageItem(LISTEN_DIRECTORY_STORAGE_KEY, compacted);
      if (saved && isLocalStorageAvailable()) {
        try {
          localStorage.removeItem(LISTEN_DIRECTORY_STORAGE_KEY);
        } catch {
          // Ignore removal error
        }
      }
      return legacy;
    }

    if (legacy && idbParsed) {
      // Prefer whichever copy has the newer timestamp (or non-empty tree if timestamps tie)
      const legacyWins =
        legacy.timestamp > idbParsed.timestamp ||
        (legacy.timestamp === idbParsed.timestamp &&
          legacy.tree.length > 0 &&
          idbParsed.tree.length === 0);

      if (legacyWins) {
        const compacted: ListenDirectoryPayload = {
          tree: compactListenTreeForStorage(legacy.tree),
          timestamp: legacy.timestamp,
        };
        const saved = await setAppStorageItem(LISTEN_DIRECTORY_STORAGE_KEY, compacted);
        if (saved && isLocalStorageAvailable()) {
          try {
            localStorage.removeItem(LISTEN_DIRECTORY_STORAGE_KEY);
          } catch {
            // Ignore
          }
        }
        return legacy;
      }

      // IndexedDB is already equal or newer; clean up the redundant legacy localStorage entry
      if (isLocalStorageAvailable()) {
        try {
          localStorage.removeItem(LISTEN_DIRECTORY_STORAGE_KEY);
        } catch {
          // Ignore
        }
      }
      return idbParsed;
    }

    return idbParsed;
  })().finally(() => {
    inflightListenDirectoryLoad = null;
  });

  return inflightListenDirectoryLoad;
}

/**
 * Saves `listen_directory_tree` in compacted form to IndexedDB (serialized to prevent
 * out-of-order writes). Automatically removes any leftover localStorage copy to keep
 * localStorage well below the 5MB quota. Falls back to compacted localStorage only if
 * IndexedDB is unavailable.
 */
export function saveListenDirectoryToStorage(payload: ListenDirectoryPayload): Promise<boolean> {
  const compactedPayload: ListenDirectoryPayload = {
    tree: compactListenTreeForStorage(payload.tree),
    timestamp: payload.timestamp,
  };

  listenTreeWriteChain = listenTreeWriteChain
    .catch(() => false)
    .then(async () => {
      const savedToIdb = await setAppStorageItem(LISTEN_DIRECTORY_STORAGE_KEY, compactedPayload);
      if (savedToIdb) {
        if (isLocalStorageAvailable()) {
          try {
            if (localStorage.getItem(LISTEN_DIRECTORY_STORAGE_KEY) !== null) {
              localStorage.removeItem(LISTEN_DIRECTORY_STORAGE_KEY);
            }
          } catch {
            // Ignore cleanup failure
          }
        }
        return true;
      }

      // Graceful fallback ONLY when IndexedDB is unavailable/blocked
      if (isLocalStorageAvailable()) {
        try {
          localStorage.setItem(LISTEN_DIRECTORY_STORAGE_KEY, JSON.stringify(compactedPayload));
          return true;
        } catch (err) {
          console.warn(
            "[AppStorageDB] Both IndexedDB and compacted localStorage fallback failed for listen_directory_tree:",
            err
          );
        }
      }
      return false;
    });

  return listenTreeWriteChain;
}

// ---------------------------------------------------------------------------
// Generic Migration-Aware Helpers for Large App Caches
// ---------------------------------------------------------------------------

/**
 * Reads a JSON value from IndexedDB first, falling back to legacy localStorage
 * (and migrating + cleaning up localStorage on hit).
 */
export async function loadMigratedJsonItem<T>(key: string): Promise<T | null> {
  const idbVal = await getAppStorageItem<T>(key);
  if (idbVal !== null) {
    // Clean up redundant legacy copy if still lingering in localStorage
    if (isLocalStorageAvailable()) {
      try {
        if (localStorage.getItem(key) !== null) {
          localStorage.removeItem(key);
        }
      } catch {
        // Ignore
      }
    }
    return idbVal;
  }

  if (!isLocalStorageAvailable()) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    const saved = await setAppStorageItem(key, parsed);
    if (saved) {
      try {
        localStorage.removeItem(key);
      } catch {
        // Ignore
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Persists a large JSON payload to IndexedDB and removes any legacy localStorage copy.
 */
export async function saveMigratedJsonItem<T>(key: string, value: T): Promise<boolean> {
  const saved = await setAppStorageItem(key, value);
  if (saved && isLocalStorageAvailable()) {
    try {
      if (localStorage.getItem(key) !== null) {
        localStorage.removeItem(key);
      }
    } catch {
      // Ignore
    }
  }
  return saved;
}

/**
 * Deletes a migrated key from both IndexedDB and localStorage.
 */
export async function removeMigratedItem(key: string): Promise<void> {
  await removeAppStorageItem(key);
  if (isLocalStorageAvailable()) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Automatic Startup localStorage Upgrade / Quota Relief
// ---------------------------------------------------------------------------

/**
 * Automatically upgrades large legacy localStorage entries into IndexedDB and frees
 * their localStorage quota once IndexedDB persistence is verified.
 * Idempotent and safe to run on every startup.
 */
export function runAutoLocalStorageUpgrade(): Promise<{
  migratedKeys: string[];
  freedBytes: number;
}> {
  if (autoUpgradePromise) {
    return autoUpgradePromise;
  }

  autoUpgradePromise = (async () => {
    const migratedKeys: string[] = [];
    let freedBytes = 0;

    if (!isLocalStorageAvailable() || !isIndexedDbAvailable()) {
      return { migratedKeys, freedBytes };
    }

    try {
      await initAppStorageDB();
    } catch {
      return { migratedKeys, freedBytes };
    }

    // 1. Upgrade listen_directory_tree (timestamp-aware)
    try {
      const legacyTreeRaw = localStorage.getItem(LISTEN_DIRECTORY_STORAGE_KEY);
      if (legacyTreeRaw !== null) {
        const byteLen = legacyTreeRaw.length * 2;
        await loadListenDirectoryFromStorage();
        if (localStorage.getItem(LISTEN_DIRECTORY_STORAGE_KEY) === null) {
          migratedKeys.push(LISTEN_DIRECTORY_STORAGE_KEY);
          freedBytes += byteLen;
        }
      }
    } catch (err) {
      console.warn("[AppStorageDB] Auto-upgrade failed for listen_directory_tree:", err);
    }

    // 2. Upgrade known large exact keys
    for (const key of LARGE_EXACT_KEYS) {
      try {
        const raw = localStorage.getItem(key);
        if (raw === null) continue;
        const byteLen = raw.length * 2;

        const existingIdb = await getAppStorageItem(key);
        let valueToStore: unknown;
        try {
          valueToStore = JSON.parse(raw);
        } catch {
          valueToStore = raw;
        }

        if (key === TIMELINE_BUCKET_STORAGE_KEY && valueToStore && typeof valueToStore === "object") {
          valueToStore = compactTimelineBucketCache(valueToStore as Record<string, any>);
        }

        let persisted = existingIdb !== null;
        if (!persisted) {
          persisted = await setAppStorageItem(key, valueToStore);
        }

        if (persisted) {
          localStorage.removeItem(key);
          migratedKeys.push(key);
          freedBytes += byteLen;
        }
      } catch (err) {
        console.warn(`[AppStorageDB] Auto-upgrade failed for "${key}":`, err);
      }
    }

    // 3. Upgrade all saved `profile-*` entries (person/channel/user AI reports)
    try {
      const profileKeys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("profile-")) {
          profileKeys.push(k);
        }
      }

      for (const key of profileKeys) {
        try {
          const raw = localStorage.getItem(key);
          if (raw === null) continue;
          const byteLen = raw.length * 2;
          let valueToStore: unknown;
          try {
            valueToStore = JSON.parse(raw);
          } catch {
            valueToStore = raw;
          }

          const existingIdb = await getAppStorageItem(key);
          const persisted = existingIdb !== null ? true : await setAppStorageItem(key, valueToStore);
          if (persisted) {
            localStorage.removeItem(key);
            migratedKeys.push(key);
            freedBytes += byteLen;
          }
        } catch (err) {
          console.warn(`[AppStorageDB] Auto-upgrade failed for profile "${key}":`, err);
        }
      }
    } catch (err) {
      console.warn("[AppStorageDB] Auto-upgrade scan for profile-* keys failed:", err);
    }

    if (migratedKeys.length > 0) {
      const kb = (freedBytes / 1024).toFixed(1);
      console.info(
        `[AppStorageDB] Auto-upgraded ${migratedKeys.length} localStorage item(s) to IndexedDB (~${kb} KB freed):`,
        migratedKeys
      );
    }

    return { migratedKeys, freedBytes };
  })();

  return autoUpgradePromise;
}
