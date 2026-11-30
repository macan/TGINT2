/**
 * High-performance IndexedDB database for Types classification dataset:
 * - Database: GingkoTypesDB (version 2)
 * - Object stores:
 *   1. 'classified_channels': Full ClassifiedChannel objects keyed by original-case channel handle
 *      (with a 'by_channel_lower' secondary index for case-insensitive lookup)
 *   2. 'lz4_blob': Raw compressed classify.json.lz4 blob for instant offline recovery & rebuild
 *   3. 'meta': Metadata tracking ETag, Last-Modified, record counts, and sync timestamps
 */

export interface ClassifiedChannel {
  channel: string;
  channelLower?: string;
  topic: string;
  topicConf: number;
  topicProbs: Record<string, number>;
  country: string;
  countryConf: number;
  countryProbs: Record<string, number>;
  domestic: number;
  hasReadValue: boolean;
  readValueScore: number | null;
  readValueProbs: Record<string, number>;
  readValueLegend?: Record<string, string> | null;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  model: string;
}

export const TYPES_DB_NAME = "GingkoTypesDB";
export const TYPES_DB_VERSION = 2;

export const STORE_CHANNELS = "classified_channels";
export const STORE_LZ4_BLOB = "lz4_blob";
export const STORE_META = "meta";

export interface TypesCacheMeta {
  id: string; // usually "classify_meta"
  etag: string | null;
  lastModified: string | null;
  contentLength: number | null;
  totalChannels: number;
  cachedAt: number;
  lastCheckedAt: number;
  isUsingLz4: boolean;
  /** True when classified_channels stores original-case channel names (v2 schema) */
  channelCasePreserved?: boolean;
}

export interface CompactChannelRecord {
  channel: string;
  topic: string;
  country: string;
  topicConf: number;
  countryConf: number;
  domestic: number;
  hasReadValue: boolean;
  readValueScore: number | null;
  latencyMs: number;
}

let dbInstance: IDBDatabase | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * Initializes and opens GingkoTypesDB with required object stores and indexes.
 */
export function initTypesDB(): Promise<IDBDatabase> {
  if (dbInstance) {
    return Promise.resolve(dbInstance);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not supported in this environment"));
      return;
    }

    const request = indexedDB.open(TYPES_DB_NAME, TYPES_DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      const oldVersion = event.oldVersion || 0;

      // Upgrade v1 -> v2: v1 stored channel names lowercased in classified_channels.
      // Rebuild the classified_channels table from scratch while preserving lz4_blob
      // so the client can immediately re-populate original-case channel names locally.
      if (oldVersion > 0 && oldVersion < 2 && db.objectStoreNames.contains(STORE_CHANNELS)) {
        db.deleteObjectStore(STORE_CHANNELS);
      }

      // 1. Channels table (keyed by original-case channel handle)
      if (!db.objectStoreNames.contains(STORE_CHANNELS)) {
        const channelStore = db.createObjectStore(STORE_CHANNELS, { keyPath: "channel" });
        channelStore.createIndex("by_channel_lower", "channelLower", { unique: false });
        channelStore.createIndex("by_topic", "topic", { unique: false });
        channelStore.createIndex("by_country", "country", { unique: false });
        channelStore.createIndex("by_read_value", "readValueScore", { unique: false });
        channelStore.createIndex("by_domestic", "domestic", { unique: false });
      }

      // 2. Raw LZ4 blob store (single record keyed by "latest_blob")
      if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) {
        db.createObjectStore(STORE_LZ4_BLOB, { keyPath: "id" });
      }

      // 3. Metadata store
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "id" });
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

    request.onerror = (event) => {
      console.warn("Failed to open GingkoTypesDB:", (event.target as IDBOpenDBRequest).error);
      dbPromise = null;
      reject((event.target as IDBOpenDBRequest).error);
    };
  });

  return dbPromise;
}

/**
 * Cleans a channel identifier while preserving its original casing
 * (trims whitespace, strips t.me/telegram.me URL prefix, leading @, and trailing slashes).
 */
export function cleanChannelHandle(channel: string): string {
  if (!channel) return "";
  let clean = String(channel).trim();
  clean = clean.replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "");
  clean = clean.replace(/^@/, "");
  clean = clean.replace(/\/+$/, "");
  return clean.trim();
}

/**
 * Normalizes a channel identifier for case-insensitive lookup/deduplication only
 * (lowercased, no @, trimmed). Never use this for displaying or storing the canonical channel name.
 */
export function normalizeChannelKey(channel: string): string {
  return cleanChannelHandle(channel).toLowerCase();
}

/**
 * Saves or updates cache metadata record.
 */
export async function saveTypesCacheMeta(meta: TypesCacheMeta): Promise<void> {
  const db = await initTypesDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, "readwrite");
    const store = tx.objectStore(STORE_META);
    const req = store.put(meta);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/**
 * Retrieves cache metadata record if present.
 */
export async function getTypesCacheMeta(): Promise<TypesCacheMeta | null> {
  const db = await initTypesDB();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, "readonly");
      const store = tx.objectStore(STORE_META);
      const req = store.get("classify_meta");
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Saves a batch of parsed ClassifiedChannel records into IndexedDB.
 * Uses a single readwrite transaction for high throughput (thousands per sec).
 */
export async function batchSaveClassifiedChannels(channels: ClassifiedChannel[]): Promise<number> {
  if (!channels || channels.length === 0) return 0;
  const db = await initTypesDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHANNELS, "readwrite");
    const store = tx.objectStore(STORE_CHANNELS);
    let count = 0;

    for (let i = 0; i < channels.length; i++) {
      const item = channels[i];
      if (!item || !item.channel) continue;
      // Preserve exact original casing of the channel handle
      const originalChannel = cleanChannelHandle(item.channel);
      if (!originalChannel) continue;

      const record: ClassifiedChannel = {
        ...item,
        channel: originalChannel,
        channelLower: originalChannel.toLowerCase()
      };

      store.put(record);
      count++;
    }

    tx.oncomplete = () => resolve(count);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Stores the compressed LZ4 blob.
 */
export async function saveLz4Blob(blob: Blob): Promise<void> {
  const db = await initTypesDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_LZ4_BLOB, "readwrite");
    const store = tx.objectStore(STORE_LZ4_BLOB);
    const req = store.put({
      id: "latest_blob",
      blob,
      size: blob.size,
      updatedAt: Date.now()
    });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/**
 * Retrieves the cached LZ4 blob if available.
 */
export async function getLz4Blob(): Promise<Blob | null> {
  const db = await initTypesDB();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_LZ4_BLOB, "readonly");
      const store = tx.objectStore(STORE_LZ4_BLOB);
      const req = store.get("latest_blob");
      req.onsuccess = () => {
        resolve(req.result?.blob || null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Retrieves the total count of cached channels in IndexedDB.
 */
export async function getCachedChannelsCount(): Promise<number> {
  const db = await initTypesDB();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_CHANNELS, "readonly");
      const store = tx.objectStore(STORE_CHANNELS);
      const req = store.count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
}

/**
 * Extracts a lightweight compact index of ALL channels from IndexedDB using a cursor.
 * Only pulls minimal fields into memory (~5MB for 100K channels), avoiding
 * the heavy nested dictionaries.
 */
export async function loadAllCompactRecords(): Promise<{
  records: CompactChannelRecord[];
  total: number;
}> {
  const db = await initTypesDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHANNELS, "readonly");
    const store = tx.objectStore(STORE_CHANNELS);
    const records: CompactChannelRecord[] = [];

    const request = store.openCursor();

    request.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        const val = cursor.value;
        if (val && val.channel) {
          records.push({
            channel: cleanChannelHandle(val.channel),
            topic: val.topic || "unknown",
            country: val.country || "unknown",
            topicConf: Number(val.topicConf || 0),
            countryConf: Number(val.countryConf || 0),
            domestic: Number(val.domestic || 0),
            hasReadValue: Boolean(val.hasReadValue),
            readValueScore: val.readValueScore !== undefined ? val.readValueScore : null,
            latencyMs: Number(val.latencyMs || 0)
          });
        }
        cursor.continue();
      } else {
        resolve({ records, total: records.length });
      }
    };

    request.onerror = () => reject(request.error);
  });
}

/**
 * Retrieves full ClassifiedChannel records for an array of channel handles (e.g. current page).
 * Matches exact original-case key first, with case-insensitive secondary index fallback.
 */
export async function getChannelsByHandles(
  channels: string[]
): Promise<Record<string, ClassifiedChannel>> {
  if (!channels || channels.length === 0) return {};
  const db = await initTypesDB();

  return new Promise((resolve) => {
    const tx = db.transaction(STORE_CHANNELS, "readonly");
    const store = tx.objectStore(STORE_CHANNELS);
    const lowerIndex = store.indexNames.contains("by_channel_lower")
      ? store.index("by_channel_lower")
      : null;
    const result: Record<string, ClassifiedChannel> = {};
    let pending = channels.length;

    const finishOne = () => {
      pending--;
      if (pending === 0) {
        resolve(result);
      }
    };

    for (const rawCh of channels) {
      const exactCh = cleanChannelHandle(rawCh);
      if (!exactCh) {
        finishOne();
        continue;
      }
      const req = store.get(exactCh);
      req.onsuccess = () => {
        if (req.result) {
          result[exactCh] = req.result;
          finishOne();
        } else if (lowerIndex) {
          const fallbackReq = lowerIndex.get(exactCh.toLowerCase());
          fallbackReq.onsuccess = () => {
            if (fallbackReq.result) {
              result[exactCh] = fallbackReq.result;
            }
            finishOne();
          };
          fallbackReq.onerror = () => finishOne();
        } else {
          finishOne();
        }
      };
      req.onerror = () => finishOne();
    }
  });
}

/**
 * Retrieves a single full channel record from IndexedDB (e.g. for inspection drawer).
 * Matches exact original-case key first, with case-insensitive secondary index fallback.
 */
export async function getChannelByHandle(channel: string): Promise<ClassifiedChannel | null> {
  const exact = cleanChannelHandle(channel);
  if (!exact) return null;
  const db = await initTypesDB();

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_CHANNELS, "readonly");
      const store = tx.objectStore(STORE_CHANNELS);
      const lowerIndex = store.indexNames.contains("by_channel_lower")
        ? store.index("by_channel_lower")
        : null;
      const req = store.get(exact);
      req.onsuccess = () => {
        if (req.result) {
          resolve(req.result);
        } else if (lowerIndex) {
          const fallbackReq = lowerIndex.get(exact.toLowerCase());
          fallbackReq.onsuccess = () => resolve(fallbackReq.result || null);
          fallbackReq.onerror = () => resolve(null);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Clears only the classified_channels table while preserving lz4_blob and meta
 * (used when rebuilding the table locally from the cached LZ4 blob).
 */
export async function clearChannelsStoreOnly(): Promise<void> {
  const db = await initTypesDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHANNELS, "readwrite");
    tx.objectStore(STORE_CHANNELS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Clears all cached channels, blobs, and metadata.
 */
export async function clearTypesCache(): Promise<void> {
  const db = await initTypesDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_CHANNELS, STORE_LZ4_BLOB, STORE_META], "readwrite");
    tx.objectStore(STORE_CHANNELS).clear();
    tx.objectStore(STORE_LZ4_BLOB).clear();
    tx.objectStore(STORE_META).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Returns overall statistics of the Types database.
 */
export async function getTypesDbStats(): Promise<{
  channelCount: number;
  blobSize: number | null;
  hasLz4Blob: boolean;
  lastSyncTime: number | null;
  etag: string | null;
  contentLength: number | null;
  isUsingLz4: boolean;
  channelCasePreserved: boolean;
}> {
  try {
    const [meta, count, blob] = await Promise.all([
      getTypesCacheMeta(),
      getCachedChannelsCount(),
      getLz4Blob()
    ]);

    return {
      channelCount: count,
      blobSize: blob ? blob.size : null,
      hasLz4Blob: Boolean(blob && blob.size > 0),
      lastSyncTime: meta?.cachedAt || null,
      etag: meta?.etag || null,
      contentLength: meta?.contentLength ?? (blob ? blob.size : null),
      isUsingLz4: meta?.isUsingLz4 ?? Boolean(blob),
      channelCasePreserved: Boolean(meta?.channelCasePreserved)
    };
  } catch {
    return {
      channelCount: 0,
      blobSize: null,
      hasLz4Blob: false,
      lastSyncTime: null,
      etag: null,
      contentLength: null,
      isUsingLz4: false,
      channelCasePreserved: false
    };
  }
}
