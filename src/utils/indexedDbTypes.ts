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

export type PartialLz4Scope = "fg" | "bg";

export interface PartialLz4Checkpoint {
  id: string;
  blob: Blob;
  loadedBytes: number;
  totalBytes: number | null;
  etag: string | null;
  lastModified: string | null;
  updatedAt: number;
}

const PARTIAL_LZ4_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function partialLz4Key(scope: PartialLz4Scope): string {
  return scope === "bg" ? "partial_lz4_bg" : "partial_lz4_fg";
}

/**
 * Persists an in-progress partial LZ4 download blob + metadata so Range resumption
 * can continue from the last downloaded byte even after stalls, pauses, or reloads.
 */
export async function savePartialLz4Checkpoint(
  scope: PartialLz4Scope,
  checkpoint: Omit<PartialLz4Checkpoint, "id" | "updatedAt">
): Promise<void> {
  if (!checkpoint.blob || checkpoint.loadedBytes <= 0) return;
  try {
    const db = await initTypesDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_LZ4_BLOB, "readwrite");
      const store = tx.objectStore(STORE_LZ4_BLOB);
      store.put({
        id: partialLz4Key(scope),
        blob: checkpoint.blob,
        loadedBytes: checkpoint.loadedBytes,
        totalBytes: checkpoint.totalBytes,
        etag: checkpoint.etag,
        lastModified: checkpoint.lastModified,
        updatedAt: Date.now()
      } satisfies PartialLz4Checkpoint);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch (err) {
    console.warn(`[Types Cache] Failed to save partial LZ4 checkpoint (${scope}):`, err);
  }
}

/**
 * Retrieves an in-progress partial LZ4 checkpoint if present and still fresh.
 */
export async function getPartialLz4Checkpoint(
  scope: PartialLz4Scope
): Promise<PartialLz4Checkpoint | null> {
  try {
    const db = await initTypesDB();
    return await new Promise<PartialLz4Checkpoint | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_LZ4_BLOB, "readonly");
        const store = tx.objectStore(STORE_LZ4_BLOB);
        const req = store.get(partialLz4Key(scope));
        req.onsuccess = () => {
          const rec = req.result as PartialLz4Checkpoint | undefined;
          if (
            rec &&
            rec.blob instanceof Blob &&
            rec.blob.size > 0 &&
            typeof rec.loadedBytes === "number" &&
            rec.loadedBytes === rec.blob.size &&
            Date.now() - (rec.updatedAt || 0) <= PARTIAL_LZ4_TTL_MS
          ) {
            resolve(rec);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

/**
 * Removes an in-progress partial LZ4 checkpoint once download completes or restarts from 0.
 */
export async function clearPartialLz4Checkpoint(scope: PartialLz4Scope): Promise<void> {
  try {
    const db = await initTypesDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_LZ4_BLOB, "readwrite");
      tx.objectStore(STORE_LZ4_BLOB).delete(partialLz4Key(scope));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore
  }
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

export const SNAPSHOT_COMPACT_RECORDS_ID = "compact_records_v1";
export const SNAPSHOT_SIMILARITY_INDEX_ID = "similarity_index_v1";
export const SNAPSHOT_SIMILARITY_RESULTS_ID = "similarity_results_cache_v1";

interface CompactRecordsSnapshot {
  id: string;
  versionTag: string;
  total: number;
  updatedAt: number;
  channelsPacked: string;
  topicVocab: string[];
  countryVocab: string[];
  topicIdx: Uint16Array;
  countryIdx: Uint16Array;
  topicConf: Float32Array;
  countryConf: Float32Array;
  domestic: Float32Array;
  hasReadValue: Uint8Array;
  readValueScore: Float32Array;
  latencyMs: Uint32Array;
}

async function computeTypesVersionTag(db: IDBDatabase): Promise<{ tag: string; count: number }> {
  return new Promise((resolve) => {
    try {
      const storeNames = db.objectStoreNames.contains(STORE_META)
        ? [STORE_META, STORE_CHANNELS]
        : [STORE_CHANNELS];
      const tx = db.transaction(storeNames, "readonly");
      let metaCachedAt = 0;
      let metaTotal = 0;
      let storeCount = 0;

      if (db.objectStoreNames.contains(STORE_META)) {
        const metaReq = tx.objectStore(STORE_META).get("classify_meta");
        metaReq.onsuccess = () => {
          const m = metaReq.result;
          if (m) {
            metaCachedAt = Number(m.cachedAt || 0);
            metaTotal = Number(m.totalChannels || 0);
          }
        };
      }

      const countReq = tx.objectStore(STORE_CHANNELS).count();
      countReq.onsuccess = () => {
        storeCount = Number(countReq.result || 0);
      };

      tx.oncomplete = () => {
        resolve({
          tag: `${metaCachedAt}:${metaTotal}:${storeCount}`,
          count: storeCount
        });
      };
      tx.onerror = () => resolve({ tag: `err:${Date.now()}`, count: 0 });
    } catch {
      resolve({ tag: `err:${Date.now()}`, count: 0 });
    }
  });
}

function packCompactSnapshot(
  records: CompactChannelRecord[],
  versionTag: string
): CompactRecordsSnapshot {
  const n = records.length;
  const channels = new Array<string>(n);
  const topicVocab: string[] = [];
  const topicMap = new Map<string, number>();
  const countryVocab: string[] = [];
  const countryMap = new Map<string, number>();

  const topicIdx = new Uint16Array(n);
  const countryIdx = new Uint16Array(n);
  const topicConf = new Float32Array(n);
  const countryConf = new Float32Array(n);
  const domestic = new Float32Array(n);
  const hasReadValue = new Uint8Array(n);
  const readValueScore = new Float32Array(n);
  const latencyMs = new Uint32Array(n);

  const intern = (vocab: string[], map: Map<string, number>, val: string): number => {
    const key = val || "unknown";
    const existing = map.get(key);
    if (existing !== undefined) return existing;
    const idx = vocab.length;
    vocab.push(key);
    map.set(key, idx);
    return idx;
  };

  for (let i = 0; i < n; i++) {
    const r = records[i];
    channels[i] = r.channel;
    topicIdx[i] = intern(topicVocab, topicMap, r.topic);
    countryIdx[i] = intern(countryVocab, countryMap, r.country);
    topicConf[i] = Number(r.topicConf || 0);
    countryConf[i] = Number(r.countryConf || 0);
    domestic[i] = Number(r.domestic || 0);
    const hasRv = Boolean(r.hasReadValue) && r.readValueScore !== null && r.readValueScore !== undefined;
    hasReadValue[i] = hasRv ? 1 : 0;
    readValueScore[i] = hasRv ? Number(r.readValueScore) : -1;
    latencyMs[i] = Math.max(0, Math.round(Number(r.latencyMs || 0)));
  }

  return {
    id: SNAPSHOT_COMPACT_RECORDS_ID,
    versionTag,
    total: n,
    updatedAt: Date.now(),
    channelsPacked: channels.join("\n"),
    topicVocab,
    countryVocab,
    topicIdx,
    countryIdx,
    topicConf,
    countryConf,
    domestic,
    hasReadValue,
    readValueScore,
    latencyMs
  };
}

function unpackCompactSnapshot(snap: CompactRecordsSnapshot): CompactChannelRecord[] {
  const channels = snap.channelsPacked ? snap.channelsPacked.split("\n") : [];
  const n = Math.min(snap.total, channels.length);
  const records = new Array<CompactChannelRecord>(n);
  const {
    topicVocab,
    countryVocab,
    topicIdx,
    countryIdx,
    topicConf,
    countryConf,
    domestic,
    hasReadValue,
    readValueScore,
    latencyMs
  } = snap;

  for (let i = 0; i < n; i++) {
    const hasRv = hasReadValue[i] === 1;
    records[i] = {
      channel: channels[i],
      topic: topicVocab[topicIdx[i]] || "unknown",
      country: countryVocab[countryIdx[i]] || "unknown",
      topicConf: topicConf[i],
      countryConf: countryConf[i],
      domestic: domestic[i],
      hasReadValue: hasRv,
      readValueScore: hasRv ? readValueScore[i] : null,
      latencyMs: latencyMs[i]
    };
  }
  return records;
}

async function readCompactSnapshot(
  db: IDBDatabase,
  expectedVersionTag: string
): Promise<CompactRecordsSnapshot | null> {
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) {
        resolve(null);
        return;
      }
      const tx = db.transaction(STORE_LZ4_BLOB, "readonly");
      const req = tx.objectStore(STORE_LZ4_BLOB).get(SNAPSHOT_COMPACT_RECORDS_ID);
      req.onsuccess = () => {
        const res = req.result as CompactRecordsSnapshot | undefined;
        if (
          res &&
          res.versionTag === expectedVersionTag &&
          typeof res.channelsPacked === "string" &&
          res.topicIdx instanceof Uint16Array
        ) {
          resolve(res);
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

async function writeCompactSnapshot(db: IDBDatabase, snapshot: CompactRecordsSnapshot): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) {
        resolve();
        return;
      }
      const tx = db.transaction(STORE_LZ4_BLOB, "readwrite");
      tx.objectStore(STORE_LZ4_BLOB).put(snapshot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Persists a compact columnar snapshot of Types records into IndexedDB
 * so subsequent page loads restore 100K+ channels in ~30-60ms instead of scanning all records.
 */
export async function saveCompactRecordsSnapshot(records: CompactChannelRecord[]): Promise<void> {
  if (!records || records.length === 0) return;
  try {
    const db = await initTypesDB();
    const { tag } = await computeTypesVersionTag(db);
    const snap = packCompactSnapshot(records, tag);
    await writeCompactSnapshot(db, snap);
  } catch (err) {
    console.warn("[Types Cache] Failed to persist compact snapshot:", err);
  }
}

/**
 * Extracts a lightweight compact index of ALL channels from IndexedDB.
 * - Fast path: loads the pre-packed columnar TypedArray snapshot (~30-60ms for 100K+ rows).
 * - Fallback path: scans classified_channels in 5,000-row batched getAll() chunks (15-30x faster
 *   than openCursor()), streams progress callbacks, and persists the snapshot for future loads.
 */
export async function loadAllCompactRecords(
  onProgress?: (loaded: number, total: number) => void
): Promise<{
  records: CompactChannelRecord[];
  total: number;
  fromSnapshot?: boolean;
}> {
  const db = await initTypesDB();
  const { tag, count: expectedTotal } = await computeTypesVersionTag(db);

  if (expectedTotal === 0) {
    return { records: [], total: 0, fromSnapshot: false };
  }

  // 1. Fast path: single-read columnar snapshot
  const snapshot = await readCompactSnapshot(db, tag);
  if (snapshot) {
    const records = unpackCompactSnapshot(snapshot);
    onProgress?.(records.length, records.length);
    return { records, total: records.length, fromSnapshot: true };
  }

  // 2. Fallback path: batched getAll() key-range pagination (orders of magnitude faster than openCursor)
  const BATCH_SIZE = 5000;
  const records: CompactChannelRecord[] = [];
  let lastKey: string | undefined = undefined;

  while (true) {
    const batch: any[] = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CHANNELS, "readonly");
      const store = tx.objectStore(STORE_CHANNELS);
      const range = lastKey !== undefined ? IDBKeyRange.lowerBound(lastKey, true) : undefined;
      const req = store.getAll(range, BATCH_SIZE);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error("Batched getAll failed"));
    });

    if (batch.length === 0) break;

    for (let i = 0; i < batch.length; i++) {
      const val = batch[i];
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
    }

    const tail = batch[batch.length - 1];
    const nextKey = tail && typeof tail.channel === "string" ? tail.channel : undefined;
    onProgress?.(records.length, Math.max(expectedTotal, records.length));

    if (!nextKey || batch.length < BATCH_SIZE) break;
    lastKey = nextKey;
  }

  // Persist columnar snapshot asynchronously so subsequent reloads are instant
  if (records.length > 0) {
    const snap = packCompactSnapshot(records, tag);
    void writeCompactSnapshot(db, snap);
  }

  return { records, total: records.length, fromSnapshot: false };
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
    const stores = db.objectStoreNames.contains(STORE_LZ4_BLOB)
      ? [STORE_CHANNELS, STORE_LZ4_BLOB]
      : [STORE_CHANNELS];
    const tx = db.transaction(stores, "readwrite");
    tx.objectStore(STORE_CHANNELS).clear();
    if (db.objectStoreNames.contains(STORE_LZ4_BLOB)) {
      const blobStore = tx.objectStore(STORE_LZ4_BLOB);
      blobStore.delete(SNAPSHOT_COMPACT_RECORDS_ID);
      blobStore.delete(SNAPSHOT_SIMILARITY_INDEX_ID);
      blobStore.delete(SNAPSHOT_SIMILARITY_RESULTS_ID);
    }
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
    const [meta, count] = await Promise.all([
      getTypesCacheMeta(),
      getCachedChannelsCount()
    ]);

    const casePreserved = Boolean(meta?.channelCasePreserved);
    // Avoid reading the multi-megabyte raw LZ4 Blob from disk when channels are already cached & valid.
    let blob: Blob | null = null;
    if (count === 0 || !casePreserved) {
      blob = await getLz4Blob();
    }

    const blobSize = blob ? blob.size : meta?.contentLength ?? null;
    const hasLz4Blob = blob ? blob.size > 0 : Boolean(meta?.isUsingLz4);

    return {
      channelCount: count,
      blobSize,
      hasLz4Blob,
      lastSyncTime: meta?.cachedAt || null,
      etag: meta?.etag || null,
      contentLength: meta?.contentLength ?? (blob ? blob.size : null),
      isUsingLz4: meta?.isUsingLz4 ?? Boolean(blob),
      channelCasePreserved: casePreserved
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
