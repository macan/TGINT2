/**
 * Pre-Computed Sharded & Bucketed Channel Similarity Web Worker
 *
 * Architecture designed for INSTANT (~5–25ms) cold-start lookups across 100K–500K+ channels
 * without ever loading the full dataset into RAM during suggestion queries:
 *
 * Dedicated IndexedDB (`GingkoChannelSimilarityDB`, completely isolated from `GingkoTypesDB`):
 *   1. `meta`:
 *      - "index_meta": versionTag, totalChannels, vocabs, bucketManifest (counts per bucket), builtAt
 *      - "handles_index": compact handle list for autocomplete (loaded lazily only when searching handles)
 *   2. `shards` (256 hash-sharded records "00".."ff"):
 *      - O(1) single-key channel profile & vector lookup (~1-2ms) for target channel and forward-graph peers
 *   3. `buckets` (~150-250 pre-normalized `(topicIdx:countryIdx)` CSR TypedArray partitions):
 *      - Lookup fetches ONLY the target channel's top relevant topic×country buckets (~3K-12K candidates,
 *        ~5-12ms) instead of scanning all 250K+ channels!
 *   4. `results_cache`:
 *      - Per-query cached Top-K results (~1-2ms instant hit across page reloads)
 *
 * Pre-Computation Builder:
 *   - Primary path (blazing fast ~1.5-3s for 200K+ channels): streams & decompresses the single
 *     `lz4_blob` ("latest_blob") from `GingkoTypesDB` using `StreamingLz4FrameDecoder` — zero per-row
 *     IndexedDB deserialization!
 *   - Fallback path (when raw JSON was streamed without LZ4 blob): 5,000-row batched `getAll()` scan.
 *   - Streams live progress events (`phase`, `processed`, `total`, `percent`) to all UI listeners.
 */

import { StreamingLz4FrameDecoder } from "../utils/lz4Stream";

const TYPES_DB_NAME = "GingkoTypesDB";
const TYPES_STORE_CHANNELS = "classified_channels";
const TYPES_STORE_LZ4_BLOB = "lz4_blob";
const TYPES_STORE_META = "meta";

const SIM_DB_NAME = "GingkoChannelSimilarityDB";
const SIM_DB_VERSION = 1;
const SIM_STORE_META = "meta";
const SIM_STORE_SHARDS = "shards";
const SIM_STORE_BUCKETS = "buckets";
const SIM_STORE_RESULTS = "results_cache";

const INDEX_META_KEY = "index_meta";
const HANDLES_INDEX_KEY = "handles_index";
const INDEX_SCHEMA_VERSION = 2;

export type GraphRelation = "mutual" | "forwards_from" | "forwards_to" | null;

export type IndexingPhase =
  | "idle"
  | "checking"
  | "loading_cache"
  | "reading"
  | "packing"
  | "saving_cache"
  | "ready";

export interface IndexingProgressEvent {
  phase: IndexingPhase;
  processed: number;
  total: number;
  percent: number;
}

export interface SimilarityIndexStatus {
  ready: boolean;
  total: number;
  builtAt: number | null;
  versionTag: string | null;
  isBuilding: boolean;
  progress: IndexingProgressEvent;
}

export interface ForwardGraphInput {
  forwards: string[];
  fto: string[];
}

export interface SimilarityFilterOptions {
  sameTopic?: boolean;
  sameCountry?: boolean;
  highReadValue?: boolean;
  forwardLinkedOnly?: boolean;
  excludeHandles?: string[];
  useForwardGraph?: boolean;
}

export interface SimilarityQueryPayload {
  targetChannel: string;
  topK: number;
  filters?: SimilarityFilterOptions;
  forwardGraph?: ForwardGraphInput | null;
  bypassResultCache?: boolean;
}

export interface TargetProfileSummary {
  channel: string;
  source: "types_db" | "forward_graph_proxy";
  proxyNeighborCount?: number;
  topic: string;
  topicConf: number;
  country: string;
  countryConf: number;
  domestic: number;
  hasReadValue: boolean;
  readValueScore: number | null;
  topTopics: Array<{ key: string; prob: number }>;
  topCountries: Array<{ key: string; prob: number }>;
  forwardLinksCount: number;
}

export interface SimilarChannelHit {
  channel: string;
  score: number;
  distributionScore: number;
  breakdown: {
    topic: number;
    country: number;
    readValue: number | null;
    domestic: number;
    graph: number;
  };
  graphRelation: GraphRelation;
  metadata: {
    topic: string;
    topicConf: number;
    country: string;
    countryConf: number;
    domestic: number;
    hasReadValue: boolean;
    readValueScore: number | null;
  };
  sharedTopics: string[];
  sharedCountries: string[];
}

export interface SimilarityQueryResult {
  status: "ready" | "not_found" | "cache_empty";
  totalIndexed: number;
  candidatePoolCount: number;
  elapsedMs: number;
  target: TargetProfileSummary | null;
  results: SimilarChannelHit[];
  fromCache?: boolean;
}

interface CsrMatrix {
  offsets: Uint32Array;
  cols: Uint16Array;
  vals: Float32Array;
  rawProbs: Float32Array;
}

/** Compact vector entry stored inside one of the 256 hash shards */
interface ShardChannelEntry {
  ch: string;
  t: number; // primaryTopicIdx
  tc: number; // primaryTopicConf
  c: number; // primaryCountryIdx
  cc: number; // primaryCountryConf
  d: number; // domestic (0..1)
  rv: number; // readValueScore (0..3) or -1 if absent
  tp: number[]; // interleaved [colIdx, prob, colIdx, prob, ...]
  cp: number[]; // interleaved [colIdx, prob, ...]
  rp: number[]; // interleaved [colIdx, prob, ...]
  bk: string; // "${t}:${c}"
}

interface ShardRecord {
  id: string; // "00".."ff"
  entries: Record<string, ShardChannelEntry>;
}

interface BucketRecord {
  id: string; // "${topicIdx}:${countryIdx}"
  topicIdx: number;
  countryIdx: number;
  count: number;
  channelsPacked: string;
  topicCsr: CsrMatrix;
  countryCsr: CsrMatrix;
  rvCsr: CsrMatrix;
  primaryTopicIdx: Uint16Array;
  primaryTopicConf: Float32Array;
  primaryCountryIdx: Uint16Array;
  primaryCountryConf: Float32Array;
  domesticScores: Float32Array;
  hasReadValueMask: Uint8Array;
  readValueScores: Float32Array;
}

interface DecodedBucket extends BucketRecord {
  channels: string[];
  channelsLower: string[];
}

interface IndexMetaDoc {
  id: string;
  schemaVersion: number;
  versionTag: string;
  totalChannels: number;
  bucketCount: number;
  builtAt: number;
  topicVocab: string[];
  countryVocab: string[];
  rvVocab: string[];
  bucketManifest: Record<string, number>;
}

interface HandlesIndexDoc {
  id: string;
  versionTag: string;
  total: number;
  channelsPacked: string;
  topicVocab: string[];
  countryVocab: string[];
  primaryTopicIdx: Uint16Array;
  primaryCountryIdx: Uint16Array;
  hasReadValueMask: Uint8Array;
  readValueScores: Float32Array;
}

interface DecodedHandlesIndex {
  versionTag: string;
  total: number;
  channels: string[];
  channelsLower: string[];
  topicVocab: string[];
  countryVocab: string[];
  primaryTopicIdx: Uint16Array;
  primaryCountryIdx: Uint16Array;
  hasReadValueMask: Uint8Array;
  readValueScores: Float32Array;
}

interface CachedResultRecord {
  id: string;
  versionTag: string;
  updatedAt: number;
  result: SimilarityQueryResult;
}

interface WorkerRequestMessage {
  id: number;
  type: "query" | "search_handles" | "invalidate" | "status" | "warm" | "rebuild";
  payload?: any;
}

// Worker runtime state
let simDbInstance: IDBDatabase | null = null;
let simDbPromise: Promise<IDBDatabase> | null = null;
let cachedMeta: IndexMetaDoc | null = null;
let buildPromise: Promise<IndexMetaDoc | null> | null = null;
let decodedHandlesCache: DecodedHandlesIndex | null = null;
let hasCheckedFreshnessOnce = false;

// Small hot LRU caches in worker RAM for sub-millisecond repeated lookups
const MAX_SHARD_LRU = 48;
const MAX_BUCKET_LRU = 28;
const shardLru = new Map<string, Record<string, ShardChannelEntry>>();
const bucketLru = new Map<string, DecodedBucket>();

let lastProgress: IndexingProgressEvent = {
  phase: "idle",
  processed: 0,
  total: 0,
  percent: 0,
};

function broadcastProgress(phase: IndexingPhase, processed: number, total: number, percent?: number) {
  const safeTotal = Math.max(0, total);
  const safeProcessed = Math.max(0, Math.min(processed, safeTotal || processed));
  const computedPct =
    percent !== undefined
      ? Math.max(0, Math.min(100, Math.round(percent)))
      : safeTotal > 0
      ? Math.max(0, Math.min(100, Math.round((safeProcessed / safeTotal) * 100)))
      : 0;
  lastProgress = {
    phase,
    processed: safeProcessed,
    total: safeTotal,
    percent: computedPct,
  };
  self.postMessage({ type: "progress", progress: lastProgress });
}

function cleanChannelHandle(raw: string): string {
  if (!raw) return "";
  return String(raw)
    .trim()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "")
    .trim();
}

function normalizeHandle(raw: string): string {
  return cleanChannelHandle(raw).toLowerCase();
}

/** Deterministic FNV-1a 32-bit hash -> 256 shards ("00".."ff") */
function shardIdForHandle(lower: string): string {
  let h = 2166136261;
  for (let i = 0; i < lower.length; i++) {
    h ^= lower.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) & 0xff).toString(16).padStart(2, "0");
}

function buildWorkerQueryCacheKey(payload: SimilarityQueryPayload): string {
  const target = normalizeHandle(payload.targetChannel);
  const f = payload.filters || {};
  const excluded = Array.isArray(f.excludeHandles)
    ? `${f.excludeHandles.length}:${f.excludeHandles.slice(0, 8).join(",")}`
    : "";
  const fwdLen = payload.forwardGraph?.forwards?.length || 0;
  const ftoLen = payload.forwardGraph?.fto?.length || 0;
  const fwdSig = `${fwdLen}:${ftoLen}:${(payload.forwardGraph?.forwards || []).slice(0, 3).join(",")}:${(payload.forwardGraph?.fto || []).slice(0, 3).join(",")}`;
  return [
    target,
    Math.max(1, Math.min(50, Math.floor(Number(payload.topK) || 10))),
    f.sameTopic ? "1" : "0",
    f.sameCountry ? "1" : "0",
    f.highReadValue ? "1" : "0",
    f.forwardLinkedOnly ? "1" : "0",
    f.useForwardGraph === false ? "0" : "1",
    excluded,
    fwdSig,
  ].join("|");
}

function putShardLru(id: string, entries: Record<string, ShardChannelEntry>) {
  if (shardLru.size >= MAX_SHARD_LRU) {
    const oldest = shardLru.keys().next().value;
    if (oldest) shardLru.delete(oldest);
  }
  shardLru.set(id, entries);
}

function putBucketLru(id: string, bucket: DecodedBucket) {
  if (bucketLru.size >= MAX_BUCKET_LRU) {
    const oldest = bucketLru.keys().next().value;
    if (oldest) bucketLru.delete(oldest);
  }
  bucketLru.set(id, bucket);
}

function clearWorkerMemoryCaches() {
  cachedMeta = null;
  decodedHandlesCache = null;
  shardLru.clear();
  bucketLru.clear();
}

// ============================================================================
// Dedicated Pre-Computed Similarity DB (`GingkoChannelSimilarityDB`)
// ============================================================================

function openSimDB(): Promise<IDBDatabase> {
  if (simDbInstance) return Promise.resolve(simDbInstance);
  if (simDbPromise) return simDbPromise;

  simDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      simDbPromise = null;
      reject(new Error("IndexedDB is unavailable in this worker"));
      return;
    }

    const req = indexedDB.open(SIM_DB_NAME, SIM_DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SIM_STORE_META)) {
        db.createObjectStore(SIM_STORE_META, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(SIM_STORE_SHARDS)) {
        db.createObjectStore(SIM_STORE_SHARDS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(SIM_STORE_BUCKETS)) {
        db.createObjectStore(SIM_STORE_BUCKETS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(SIM_STORE_RESULTS)) {
        db.createObjectStore(SIM_STORE_RESULTS, { keyPath: "id" });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        if (simDbInstance === db) {
          simDbInstance = null;
          simDbPromise = null;
        }
      };
      db.onclose = () => {
        if (simDbInstance === db) {
          simDbInstance = null;
          simDbPromise = null;
        }
      };
      simDbInstance = db;
      resolve(db);
    };

    req.onerror = () => {
      simDbPromise = null;
      reject(req.error || new Error("Failed to open GingkoChannelSimilarityDB"));
    };
  });

  return simDbPromise;
}

async function readIndexMeta(simDb: IDBDatabase): Promise<IndexMetaDoc | null> {
  if (cachedMeta) return cachedMeta;
  return new Promise((resolve) => {
    try {
      const tx = simDb.transaction(SIM_STORE_META, "readonly");
      const req = tx.objectStore(SIM_STORE_META).get(INDEX_META_KEY);
      req.onsuccess = () => {
        const doc = req.result as IndexMetaDoc | undefined;
        if (
          doc &&
          doc.schemaVersion === INDEX_SCHEMA_VERSION &&
          doc.totalChannels > 0 &&
          Array.isArray(doc.topicVocab) &&
          Array.isArray(doc.countryVocab) &&
          doc.bucketManifest
        ) {
          cachedMeta = doc;
          resolve(doc);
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

async function readCachedResult(
  simDb: IDBDatabase,
  cacheKey: string,
  versionTag: string
): Promise<SimilarityQueryResult | null> {
  return new Promise((resolve) => {
    try {
      const tx = simDb.transaction(SIM_STORE_RESULTS, "readonly");
      const req = tx.objectStore(SIM_STORE_RESULTS).get(cacheKey);
      req.onsuccess = () => {
        const rec = req.result as CachedResultRecord | undefined;
        if (rec && rec.versionTag === versionTag && rec.result?.status === "ready") {
          resolve(rec.result);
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

function writeCachedResult(
  simDb: IDBDatabase,
  cacheKey: string,
  versionTag: string,
  result: SimilarityQueryResult
): void {
  try {
    const tx = simDb.transaction(SIM_STORE_RESULTS, "readwrite");
    const rec: CachedResultRecord = {
      id: cacheKey,
      versionTag,
      updatedAt: Date.now(),
      result,
    };
    tx.objectStore(SIM_STORE_RESULTS).put(rec);
  } catch {
    // ignore cache write errors
  }
}

async function clearSimDB(): Promise<void> {
  clearWorkerMemoryCaches();
  try {
    const simDb = await openSimDB();
    await new Promise<void>((resolve) => {
      const tx = simDb.transaction(
        [SIM_STORE_META, SIM_STORE_SHARDS, SIM_STORE_BUCKETS, SIM_STORE_RESULTS],
        "readwrite"
      );
      tx.objectStore(SIM_STORE_META).clear();
      tx.objectStore(SIM_STORE_SHARDS).clear();
      tx.objectStore(SIM_STORE_BUCKETS).clear();
      tx.objectStore(SIM_STORE_RESULTS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore
  }
}

// ============================================================================
// Source Database (`GingkoTypesDB`) — Only touched during Index Build / Freshness Check
// ============================================================================

function openTypesDBReadOnly(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 30000);

    // Open WITHOUT version argument so we never trigger schema upgrades or block TypesTab
    const req = indexedDB.open(TYPES_DB_NAME);
    req.onsuccess = () => {
      const db = req.result;
      if (settled) {
        try {
          db.close();
        } catch {
          // ignore
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (!db.objectStoreNames.contains(TYPES_STORE_CHANNELS) && !db.objectStoreNames.contains(TYPES_STORE_LZ4_BLOB)) {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve(null);
        return;
      }
      resolve(db);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(null);
    };
  });
}

async function readTypesSourceMeta(typesDb: IDBDatabase): Promise<{
  versionTag: string;
  channelCount: number;
  hasLz4Blob: boolean;
}> {
  return new Promise((resolve) => {
    try {
      const stores: string[] = [];
      if (typesDb.objectStoreNames.contains(TYPES_STORE_META)) stores.push(TYPES_STORE_META);
      if (typesDb.objectStoreNames.contains(TYPES_STORE_CHANNELS)) stores.push(TYPES_STORE_CHANNELS);
      if (stores.length === 0) {
        resolve({ versionTag: "empty", channelCount: 0, hasLz4Blob: false });
        return;
      }
      const tx = typesDb.transaction(stores, "readonly");
      let metaCachedAt = 0;
      let metaTotal = 0;
      let isUsingLz4 = false;
      let storeCount = 0;

      if (typesDb.objectStoreNames.contains(TYPES_STORE_META)) {
        const metaReq = tx.objectStore(TYPES_STORE_META).get("classify_meta");
        metaReq.onsuccess = () => {
          const m = metaReq.result;
          if (m) {
            metaCachedAt = Number(m.cachedAt || 0);
            metaTotal = Number(m.totalChannels || 0);
            isUsingLz4 = Boolean(m.isUsingLz4);
          }
        };
      }
      if (typesDb.objectStoreNames.contains(TYPES_STORE_CHANNELS)) {
        const cReq = tx.objectStore(TYPES_STORE_CHANNELS).count();
        cReq.onsuccess = () => {
          storeCount = Number(cReq.result || 0);
        };
      }

      tx.oncomplete = () => {
        const total = Math.max(storeCount, metaTotal);
        resolve({
          versionTag: `${metaCachedAt}:${metaTotal}:${storeCount}`,
          channelCount: total,
          hasLz4Blob: isUsingLz4 && typesDb.objectStoreNames.contains(TYPES_STORE_LZ4_BLOB),
        });
      };
      tx.onerror = () => resolve({ versionTag: "err", channelCount: 0, hasLz4Blob: false });
    } catch {
      resolve({ versionTag: "err", channelCount: 0, hasLz4Blob: false });
    }
  });
}

async function readTypesLz4Blob(typesDb: IDBDatabase): Promise<Blob | null> {
  if (!typesDb.objectStoreNames.contains(TYPES_STORE_LZ4_BLOB)) return null;
  return new Promise((resolve) => {
    try {
      const tx = typesDb.transaction(TYPES_STORE_LZ4_BLOB, "readonly");
      const req = tx.objectStore(TYPES_STORE_LZ4_BLOB).get("latest_blob");
      req.onsuccess = () => {
        const b = req.result?.blob;
        resolve(b instanceof Blob && b.size > 0 ? b : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// ============================================================================
// Pre-Computed Index Builder (Streaming LZ4 Blob Fast Path + Batched DB Fallback)
// ============================================================================

interface RawParsedRow {
  channel: string;
  lower: string;
  topic: string;
  topicConf: number;
  topicProbs: Record<string, number> | null | undefined;
  country: string;
  countryConf: number;
  countryProbs: Record<string, number> | null | undefined;
  domestic: number;
  hasReadValue: boolean;
  readValueScore: number | null;
  readValueProbs: Record<string, number> | null | undefined;
}

function parseNdjsonLineToRaw(raw: string): RawParsedRow | null {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.channel || !parsed.res || !parsed.res.answers) return null;
    const channel = cleanChannelHandle(parsed.channel);
    if (!channel) return null;
    const answers = parsed.res.answers;
    const readVal = answers.read_value;
    const hasReadValue = Boolean(readVal && typeof readVal.score === "number");
    return {
      channel,
      lower: channel.toLowerCase(),
      topic: answers.topic?.choice || "unknown",
      topicConf: Number(answers.topic?.confidence || 0),
      topicProbs: answers.topic?.probabilities || null,
      country: answers.target_country?.choice || "unknown",
      countryConf: Number(answers.target_country?.confidence || 0),
      countryProbs: answers.target_country?.probabilities || null,
      domestic: Number(answers.is_domestic_affairs?.noul ?? 0),
      hasReadValue,
      readValueScore: hasReadValue ? Number(readVal.score) : null,
      readValueProbs: hasReadValue && readVal.probabilities ? readVal.probabilities : null,
    };
  } catch {
    return null;
  }
}

async function collectRowsFromLz4Blob(
  blob: Blob,
  expectedTotal: number
): Promise<Map<string, RawParsedRow> | null> {
  const rowsByLower = new Map<string, RawParsedRow>();
  const textDecoder = new TextDecoder("utf-8");
  let remainder = "";

  const lz4Decoder = new StreamingLz4FrameDecoder((decompBlock) => {
    const chunkText = textDecoder.decode(decompBlock, { stream: true });
    const lines = (remainder + chunkText).split("\n");
    remainder = lines.pop() || "";
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const row = parseNdjsonLineToRaw(line);
      if (row) {
        rowsByLower.set(row.lower, row);
      }
    }
  });

  const CHUNK_BYTES = 256 * 1024;
  const totalBytes = blob.size;
  let offset = 0;
  broadcastProgress("reading", 0, expectedTotal, 2);

  while (offset < totalBytes) {
    const slice = blob.slice(offset, Math.min(offset + CHUNK_BYTES, totalBytes));
    const buf = await slice.arrayBuffer();
    lz4Decoder.append(new Uint8Array(buf));
    offset += buf.byteLength;

    const pct = totalBytes > 0 ? Math.min(72, Math.max(2, Math.round((offset / totalBytes) * 72))) : 35;
    broadcastProgress("reading", rowsByLower.size, Math.max(expectedTotal, rowsByLower.size), pct);
  }

  lz4Decoder.finish();
  const tail = textDecoder.decode();
  const finalLine = (remainder + tail).trim();
  if (finalLine) {
    const row = parseNdjsonLineToRaw(finalLine);
    if (row) rowsByLower.set(row.lower, row);
  }

  if (rowsByLower.size === 0) return null;
  return rowsByLower;
}

async function collectRowsFromClassifiedStore(
  typesDb: IDBDatabase,
  expectedTotal: number
): Promise<Map<string, RawParsedRow> | null> {
  if (!typesDb.objectStoreNames.contains(TYPES_STORE_CHANNELS)) return null;
  const rowsByLower = new Map<string, RawParsedRow>();
  const BATCH_SIZE = 4000;
  let lastKey: string | undefined = undefined;
  let scanned = 0;

  broadcastProgress("reading", 0, expectedTotal, 2);

  while (true) {
    const batch: any[] = await new Promise((resolve, reject) => {
      const tx = typesDb.transaction(TYPES_STORE_CHANNELS, "readonly");
      const store = tx.objectStore(TYPES_STORE_CHANNELS);
      const range = lastKey !== undefined ? IDBKeyRange.lowerBound(lastKey, true) : undefined;
      const req = store.getAll(range, BATCH_SIZE);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error("Batched getAll failed"));
    });

    if (batch.length === 0) break;

    for (let i = 0; i < batch.length; i++) {
      const val = batch[i];
      if (!val || !val.channel) continue;
      const channel = cleanChannelHandle(val.channel);
      if (!channel) continue;
      const lower = channel.toLowerCase();
      const hasRv =
        Boolean(val.hasReadValue) && val.readValueScore !== null && val.readValueScore !== undefined;
      rowsByLower.set(lower, {
        channel,
        lower,
        topic: String(val.topic || "unknown"),
        topicConf: Number.isFinite(Number(val.topicConf)) ? Number(val.topicConf) : 0,
        topicProbs: val.topicProbs || null,
        country: String(val.country || "unknown"),
        countryConf: Number.isFinite(Number(val.countryConf)) ? Number(val.countryConf) : 0,
        countryProbs: val.countryProbs || null,
        domestic: Number.isFinite(Number(val.domestic))
          ? Math.max(0, Math.min(1, Number(val.domestic)))
          : 0,
        hasReadValue: hasRv,
        readValueScore:
          hasRv && Number.isFinite(Number(val.readValueScore))
            ? Math.max(0, Math.min(3, Number(val.readValueScore)))
            : null,
        readValueProbs: val.readValueProbs || null,
      });
    }

    scanned += batch.length;
    const denom = Math.max(expectedTotal, scanned);
    const pct = denom > 0 ? Math.min(72, Math.max(2, Math.round((scanned / denom) * 72))) : 40;
    broadcastProgress("reading", scanned, denom, pct);

    const tail = batch[batch.length - 1];
    const nextKey = tail && typeof tail.channel === "string" ? tail.channel : undefined;
    if (!nextKey || batch.length < BATCH_SIZE) break;
    lastKey = nextKey;
  }

  return rowsByLower.size > 0 ? rowsByLower : null;
}

async function buildAndPersistPrecomputedIndex(forceRebuild = false): Promise<IndexMetaDoc | null> {
  if (buildPromise) {
    self.postMessage({ type: "progress", progress: lastProgress });
    return await buildPromise;
  }

  buildPromise = (async (): Promise<IndexMetaDoc | null> => {
    const simDb = await openSimDB();
    const typesDb = await openTypesDBReadOnly();

    if (!typesDb) {
      // Fall back to whatever is already pre-computed in simDb if TypesDB is temporarily unavailable
      const existing = await readIndexMeta(simDb);
      if (existing) {
        broadcastProgress("ready", existing.totalChannels, existing.totalChannels, 100);
        return existing;
      }
      broadcastProgress("ready", 0, 0, 100);
      return null;
    }

    try {
      const sourceInfo = await readTypesSourceMeta(typesDb);
      if (sourceInfo.channelCount === 0 && !sourceInfo.hasLz4Blob) {
        await clearSimDB();
        broadcastProgress("ready", 0, 0, 100);
        return null;
      }

      if (!forceRebuild) {
        const existing = await readIndexMeta(simDb);
        if (existing && existing.versionTag === sourceInfo.versionTag) {
          broadcastProgress("ready", existing.totalChannels, existing.totalChannels, 100);
          return existing;
        }
      }

      // 1. Collect all classified rows — FAST PATH: stream single LZ4 blob (~1.5-3s for 200K+ rows!)
      let rowsByLower: Map<string, RawParsedRow> | null = null;
      const lz4Blob = await readTypesLz4Blob(typesDb);
      if (lz4Blob) {
        try {
          rowsByLower = await collectRowsFromLz4Blob(lz4Blob, sourceInfo.channelCount);
        } catch (err) {
          console.warn("[SimilarityWorker] LZ4 blob decode failed, falling back to DB store:", err);
          rowsByLower = null;
        }
      }

      if (!rowsByLower) {
        rowsByLower = await collectRowsFromClassifiedStore(typesDb, sourceInfo.channelCount);
      }

      if (!rowsByLower || rowsByLower.size === 0) {
        broadcastProgress("ready", 0, 0, 100);
        return null;
      }

      const total = rowsByLower.size;
      broadcastProgress("packing", total, total, 76);

      // 2. Pack into 256 hash shards + (topicIdx:countryIdx) CSR vector buckets + handles_index
      const topicVocab: string[] = ["unknown"];
      const topicMap = new Map<string, number>([["unknown", 0]]);
      const countryVocab: string[] = ["unknown"];
      const countryMap = new Map<string, number>([["unknown", 0]]);
      const rvVocab: string[] = ["0", "1", "2", "3"];
      const rvMap = new Map<string, number>([
        ["0", 0],
        ["1", 1],
        ["2", 2],
        ["3", 3],
      ]);

      const intern = (vocab: string[], map: Map<string, number>, key: string): number => {
        const clean = key || "unknown";
        const existing = map.get(clean);
        if (existing !== undefined) return existing;
        const idx = vocab.length;
        vocab.push(clean);
        map.set(clean, idx);
        return idx;
      };

      const shardsMap = new Map<string, Record<string, ShardChannelEntry>>();

      interface BucketAccumulator {
        topicIdx: number;
        countryIdx: number;
        channels: string[];
        pTopicIdx: number[];
        pTopicConf: number[];
        pCountryIdx: number[];
        pCountryConf: number[];
        dom: number[];
        hasRv: number[];
        rvScore: number[];
        tOff: number[];
        tCols: number[];
        tVals: number[];
        tRaw: number[];
        cOff: number[];
        cCols: number[];
        cVals: number[];
        cRaw: number[];
        rOff: number[];
        rCols: number[];
        rVals: number[];
        rRaw: number[];
      }

      const bucketAccs = new Map<string, BucketAccumulator>();
      const allChannels = new Array<string>(total);
      const allTopicIdx = new Uint16Array(total);
      const allCountryIdx = new Uint16Array(total);
      const allHasRv = new Uint8Array(total);
      const allRvScore = new Float32Array(total);

      const getBucketAcc = (tIdx: number, cIdx: number): BucketAccumulator => {
        const bk = `${tIdx}:${cIdx}`;
        let acc = bucketAccs.get(bk);
        if (!acc) {
          acc = {
            topicIdx: tIdx,
            countryIdx: cIdx,
            channels: [],
            pTopicIdx: [],
            pTopicConf: [],
            pCountryIdx: [],
            pCountryConf: [],
            dom: [],
            hasRv: [],
            rvScore: [],
            tOff: [0],
            tCols: [],
            tVals: [],
            tRaw: [],
            cOff: [0],
            cCols: [],
            cVals: [],
            cRaw: [],
            rOff: [0],
            rCols: [],
            rVals: [],
            rRaw: [],
          };
          bucketAccs.set(bk, acc);
        }
        return acc;
      };

      const appendDist = (
        probsObj: Record<string, number> | null | undefined,
        fallbackKey: string,
        fallbackConf: number,
        vocab: string[],
        vocabMap: Map<string, number>,
        offsets: number[],
        cols: number[],
        vals: number[],
        rawProbs: number[],
        sparseOut: number[]
      ) => {
        const startLen = cols.length;
        let sumSq = 0;

        if (probsObj && typeof probsObj === "object") {
          for (const k in probsObj) {
            const p = Number(probsObj[k]);
            if (!Number.isFinite(p) || p <= 0.0005) continue;
            const idx = intern(vocab, vocabMap, k);
            const sq = Math.sqrt(p);
            cols.push(idx);
            vals.push(sq);
            rawProbs.push(p);
            sparseOut.push(idx, Math.round(p * 10000) / 10000);
            sumSq += sq * sq;
          }
        }

        if (cols.length === startLen) {
          const idx = intern(vocab, vocabMap, fallbackKey || "unknown");
          const p = fallbackConf > 0 ? fallbackConf : 1;
          const sq = Math.sqrt(p);
          cols.push(idx);
          vals.push(sq);
          rawProbs.push(p);
          sparseOut.push(idx, Math.round(p * 10000) / 10000);
          sumSq = sq * sq;
        }

        if (sumSq > 0) {
          const invNorm = 1 / Math.sqrt(sumSq);
          for (let i = startLen; i < vals.length; i++) {
            vals[i] *= invNorm;
          }
        }
        offsets.push(cols.length);
      };

      let globalIdx = 0;
      for (const row of rowsByLower.values()) {
        const tIdx = intern(topicVocab, topicMap, row.topic);
        const cIdx = intern(countryVocab, countryMap, row.country);
        const bk = `${tIdx}:${cIdx}`;
        const acc = getBucketAcc(tIdx, cIdx);

        const dom = Number.isFinite(row.domestic) ? Math.max(0, Math.min(1, row.domestic)) : 0;
        const hasRv = row.hasReadValue && row.readValueScore !== null && Number.isFinite(row.readValueScore);
        const rvScore = hasRv ? Math.max(0, Math.min(3, Number(row.readValueScore))) : -1;

        allChannels[globalIdx] = row.channel;
        allTopicIdx[globalIdx] = tIdx;
        allCountryIdx[globalIdx] = cIdx;
        allHasRv[globalIdx] = hasRv ? 1 : 0;
        allRvScore[globalIdx] = rvScore;
        globalIdx++;

        acc.channels.push(row.channel);
        acc.pTopicIdx.push(tIdx);
        acc.pTopicConf.push(row.topicConf);
        acc.pCountryIdx.push(cIdx);
        acc.pCountryConf.push(row.countryConf);
        acc.dom.push(dom);
        acc.hasRv.push(hasRv ? 1 : 0);
        acc.rvScore.push(rvScore);

        const tpSparse: number[] = [];
        const cpSparse: number[] = [];
        const rpSparse: number[] = [];

        appendDist(row.topicProbs, row.topic, row.topicConf, topicVocab, topicMap, acc.tOff, acc.tCols, acc.tVals, acc.tRaw, tpSparse);
        appendDist(row.countryProbs, row.country, row.countryConf, countryVocab, countryMap, acc.cOff, acc.cCols, acc.cVals, acc.cRaw, cpSparse);

        if (hasRv && row.readValueProbs && typeof row.readValueProbs === "object") {
          appendDist(row.readValueProbs, "0", 1, rvVocab, rvMap, acc.rOff, acc.rCols, acc.rVals, acc.rRaw, rpSparse);
        } else {
          acc.rOff.push(acc.rCols.length);
        }

        const sId = shardIdForHandle(row.lower);
        let shardEntries = shardsMap.get(sId);
        if (!shardEntries) {
          shardEntries = {};
          shardsMap.set(sId, shardEntries);
        }
        shardEntries[row.lower] = {
          ch: row.channel,
          t: tIdx,
          tc: row.topicConf,
          c: cIdx,
          cc: row.countryConf,
          d: dom,
          rv: rvScore,
          tp: tpSparse,
          cp: cpSparse,
          rp: rpSparse,
          bk,
        };
      }

      // Free intermediate map early to keep peak RAM low
      rowsByLower.clear();

      broadcastProgress("saving_cache", total, total, 84);

      // 3. Persist shards + buckets + handles_index + meta into GingkoChannelSimilarityDB
      // Clear old stores first so no stale shards/buckets/results remain
      await new Promise<void>((resolve, reject) => {
        const tx = simDb.transaction(
          [SIM_STORE_META, SIM_STORE_SHARDS, SIM_STORE_BUCKETS, SIM_STORE_RESULTS],
          "readwrite"
        );
        tx.objectStore(SIM_STORE_META).clear();
        tx.objectStore(SIM_STORE_SHARDS).clear();
        tx.objectStore(SIM_STORE_BUCKETS).clear();
        tx.objectStore(SIM_STORE_RESULTS).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("Failed to clear old similarity index"));
      });
      clearWorkerMemoryCaches();

      // Write 256 shards in small 64-shard batches
      const shardEntriesList = Array.from(shardsMap.entries());
      for (let i = 0; i < shardEntriesList.length; i += 64) {
        const chunk = shardEntriesList.slice(i, i + 64);
        await new Promise<void>((resolve, reject) => {
          const tx = simDb.transaction(SIM_STORE_SHARDS, "readwrite");
          const store = tx.objectStore(SIM_STORE_SHARDS);
          for (const [id, entries] of chunk) {
            const rec: ShardRecord = { id, entries };
            store.put(rec);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
      broadcastProgress("saving_cache", total, total, 91);

      // Build and write bucket records in 40-bucket batches
      const bucketManifest: Record<string, number> = {};
      const bucketList = Array.from(bucketAccs.entries());
      for (let i = 0; i < bucketList.length; i += 40) {
        const chunk = bucketList.slice(i, i + 40);
        await new Promise<void>((resolve, reject) => {
          const tx = simDb.transaction(SIM_STORE_BUCKETS, "readwrite");
          const store = tx.objectStore(SIM_STORE_BUCKETS);
          for (const [bk, acc] of chunk) {
            bucketManifest[bk] = acc.channels.length;
            const rec: BucketRecord = {
              id: bk,
              topicIdx: acc.topicIdx,
              countryIdx: acc.countryIdx,
              count: acc.channels.length,
              channelsPacked: acc.channels.join("\n"),
              topicCsr: {
                offsets: new Uint32Array(acc.tOff),
                cols: new Uint16Array(acc.tCols),
                vals: new Float32Array(acc.tVals),
                rawProbs: new Float32Array(acc.tRaw),
              },
              countryCsr: {
                offsets: new Uint32Array(acc.cOff),
                cols: new Uint16Array(acc.cCols),
                vals: new Float32Array(acc.cVals),
                rawProbs: new Float32Array(acc.cRaw),
              },
              rvCsr: {
                offsets: new Uint32Array(acc.rOff),
                cols: new Uint16Array(acc.rCols),
                vals: new Float32Array(acc.rVals),
                rawProbs: new Float32Array(acc.rRaw),
              },
              primaryTopicIdx: new Uint16Array(acc.pTopicIdx),
              primaryTopicConf: new Float32Array(acc.pTopicConf),
              primaryCountryIdx: new Uint16Array(acc.pCountryIdx),
              primaryCountryConf: new Float32Array(acc.pCountryConf),
              domesticScores: new Float32Array(acc.dom),
              hasReadValueMask: new Uint8Array(acc.hasRv),
              readValueScores: new Float32Array(acc.rvScore),
            };
            store.put(rec);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
      broadcastProgress("saving_cache", total, total, 96);

      // Write handles_index + index_meta atomically
      const handlesDoc: HandlesIndexDoc = {
        id: HANDLES_INDEX_KEY,
        versionTag: sourceInfo.versionTag,
        total,
        channelsPacked: allChannels.join("\n"),
        topicVocab,
        countryVocab,
        primaryTopicIdx: allTopicIdx,
        primaryCountryIdx: allCountryIdx,
        hasReadValueMask: allHasRv,
        readValueScores: allRvScore,
      };

      const metaDoc: IndexMetaDoc = {
        id: INDEX_META_KEY,
        schemaVersion: INDEX_SCHEMA_VERSION,
        versionTag: sourceInfo.versionTag,
        totalChannels: total,
        bucketCount: bucketList.length,
        builtAt: Date.now(),
        topicVocab,
        countryVocab,
        rvVocab,
        bucketManifest,
      };

      await new Promise<void>((resolve, reject) => {
        const tx = simDb.transaction(SIM_STORE_META, "readwrite");
        const store = tx.objectStore(SIM_STORE_META);
        store.put(handlesDoc);
        store.put(metaDoc);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

      cachedMeta = metaDoc;
      hasCheckedFreshnessOnce = true;
      broadcastProgress("ready", total, total, 100);
      return metaDoc;
    } finally {
      try {
        typesDb.close();
      } catch {
        // ignore
      }
    }
  })().finally(() => {
    buildPromise = null;
  });

  return await buildPromise;
}

/**
 * Quiet background freshness check: if GingkoTypesDB's versionTag changed since the pre-computed
 * index was built, rebuilds in the background without blocking the active instant lookup.
 */
async function checkFreshnessInBackground(currentMeta: IndexMetaDoc): Promise<void> {
  if (hasCheckedFreshnessOnce || buildPromise) return;
  hasCheckedFreshnessOnce = true;
  try {
    const typesDb = await openTypesDBReadOnly();
    if (!typesDb) return;
    try {
      const info = await readTypesSourceMeta(typesDb);
      if (info.channelCount > 0 && info.versionTag !== currentMeta.versionTag) {
        void buildAndPersistPrecomputedIndex(true);
      }
    } finally {
      try {
        typesDb.close();
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore background check failure
  }
}

// ============================================================================
// O(1) Pre-Computed Index Lookups (Shards & Buckets)
// ============================================================================

async function lookupChannelsByHandles(
  simDb: IDBDatabase,
  handlesLower: string[]
): Promise<Map<string, ShardChannelEntry>> {
  const result = new Map<string, ShardChannelEntry>();
  if (handlesLower.length === 0) return result;

  const byShard = new Map<string, string[]>();
  const missingShards: string[] = [];

  for (const lower of handlesLower) {
    if (!lower) continue;
    const sId = shardIdForHandle(lower);
    const cached = shardLru.get(sId);
    if (cached) {
      const hit = cached[lower];
      if (hit) result.set(lower, hit);
    } else {
      let arr = byShard.get(sId);
      if (!arr) {
        arr = [];
        byShard.set(sId, arr);
        missingShards.push(sId);
      }
      arr.push(lower);
    }
  }

  if (missingShards.length > 0) {
    await new Promise<void>((resolve) => {
      try {
        const tx = simDb.transaction(SIM_STORE_SHARDS, "readonly");
        const store = tx.objectStore(SIM_STORE_SHARDS);
        let pending = missingShards.length;
        const doneOne = () => {
          pending--;
          if (pending <= 0) resolve();
        };
        for (const sId of missingShards) {
          const req = store.get(sId);
          req.onsuccess = () => {
            const rec = req.result as ShardRecord | undefined;
            const entries = rec?.entries || {};
            putShardLru(sId, entries);
            const wanted = byShard.get(sId) || [];
            for (const lower of wanted) {
              const hit = entries[lower];
              if (hit) result.set(lower, hit);
            }
            doneOne();
          };
          req.onerror = () => doneOne();
        }
      } catch {
        resolve();
      }
    });
  }

  return result;
}

async function loadBucketsByKeys(simDb: IDBDatabase, bucketKeys: string[]): Promise<DecodedBucket[]> {
  if (bucketKeys.length === 0) return [];
  const loaded: DecodedBucket[] = [];
  const missing: string[] = [];

  for (const bk of bucketKeys) {
    const hit = bucketLru.get(bk);
    if (hit) {
      loaded.push(hit);
    } else {
      missing.push(bk);
    }
  }

  if (missing.length > 0) {
    await new Promise<void>((resolve) => {
      try {
        const tx = simDb.transaction(SIM_STORE_BUCKETS, "readonly");
        const store = tx.objectStore(SIM_STORE_BUCKETS);
        let pending = missing.length;
        const doneOne = () => {
          pending--;
          if (pending <= 0) resolve();
        };
        for (const bk of missing) {
          const req = store.get(bk);
          req.onsuccess = () => {
            const rec = req.result as BucketRecord | undefined;
            if (rec && rec.count > 0) {
              const channels = rec.channelsPacked ? rec.channelsPacked.split("\n") : [];
              const channelsLower = new Array<string>(channels.length);
              for (let i = 0; i < channels.length; i++) {
                channelsLower[i] = channels[i].toLowerCase();
              }
              const decoded: DecodedBucket = { ...rec, channels, channelsLower };
              putBucketLru(bk, decoded);
              loaded.push(decoded);
            }
            doneOne();
          };
          req.onerror = () => doneOne();
        }
      } catch {
        resolve();
      }
    });
  }

  return loaded;
}

// ============================================================================
// Vector Scoring & Top-K Lookup Engine
// ============================================================================

interface DenseTargetVectors {
  topicNorm: Float32Array;
  topicRaw: Float32Array;
  countryNorm: Float32Array;
  countryRaw: Float32Array;
  rvNorm: Float32Array;
  hasReadValue: boolean;
  readValueScore: number | null;
  domestic: number;
  primaryTopicIdx: number;
  primaryTopicConf: number;
  primaryCountryIdx: number;
  primaryCountryConf: number;
  source: "types_db" | "forward_graph_proxy";
  proxyNeighborCount?: number;
  displayChannel: string;
}

function buildDenseFromShardEntry(meta: IndexMetaDoc, entry: ShardChannelEntry): DenseTargetVectors {
  const topicNorm = new Float32Array(meta.topicVocab.length);
  const topicRaw = new Float32Array(meta.topicVocab.length);
  let sumSq = 0;
  for (let i = 0; i < entry.tp.length; i += 2) {
    const col = entry.tp[i];
    const p = entry.tp[i + 1];
    if (col < topicRaw.length && p > 0) {
      topicRaw[col] = p;
      const sq = Math.sqrt(p);
      topicNorm[col] = sq;
      sumSq += sq * sq;
    }
  }
  if (sumSq > 0) {
    const inv = 1 / Math.sqrt(sumSq);
    for (let i = 0; i < topicNorm.length; i++) if (topicNorm[i] > 0) topicNorm[i] *= inv;
  }

  const countryNorm = new Float32Array(meta.countryVocab.length);
  const countryRaw = new Float32Array(meta.countryVocab.length);
  sumSq = 0;
  for (let i = 0; i < entry.cp.length; i += 2) {
    const col = entry.cp[i];
    const p = entry.cp[i + 1];
    if (col < countryRaw.length && p > 0) {
      countryRaw[col] = p;
      const sq = Math.sqrt(p);
      countryNorm[col] = sq;
      sumSq += sq * sq;
    }
  }
  if (sumSq > 0) {
    const inv = 1 / Math.sqrt(sumSq);
    for (let i = 0; i < countryNorm.length; i++) if (countryNorm[i] > 0) countryNorm[i] *= inv;
  }

  const rvNorm = new Float32Array(meta.rvVocab.length);
  const hasReadValue = entry.rv >= 0;
  if (hasReadValue && entry.rp.length > 0) {
    sumSq = 0;
    for (let i = 0; i < entry.rp.length; i += 2) {
      const col = entry.rp[i];
      const p = entry.rp[i + 1];
      if (col < rvNorm.length && p > 0) {
        const sq = Math.sqrt(p);
        rvNorm[col] = sq;
        sumSq += sq * sq;
      }
    }
    if (sumSq > 0) {
      const inv = 1 / Math.sqrt(sumSq);
      for (let i = 0; i < rvNorm.length; i++) if (rvNorm[i] > 0) rvNorm[i] *= inv;
    }
  }

  return {
    topicNorm,
    topicRaw,
    countryNorm,
    countryRaw,
    rvNorm,
    hasReadValue,
    readValueScore: hasReadValue ? entry.rv : null,
    domestic: entry.d,
    primaryTopicIdx: entry.t,
    primaryTopicConf: entry.tc,
    primaryCountryIdx: entry.c,
    primaryCountryConf: entry.cc,
    source: "types_db",
    displayChannel: entry.ch,
  };
}

function synthesizeProxyFromShardEntries(
  meta: IndexMetaDoc,
  displayChannel: string,
  peerEntries: Map<string, ShardChannelEntry>,
  forwardsSet: Set<string>,
  ftoSet: Set<string>
): DenseTargetVectors | null {
  if (peerEntries.size === 0) return null;

  const topicRaw = new Float32Array(meta.topicVocab.length);
  const countryRaw = new Float32Array(meta.countryVocab.length);
  const rvRaw = new Float32Array(meta.rvVocab.length);
  let totalWeight = 0;
  let domWeighted = 0;
  let rvScoreWeighted = 0;
  let rvWeight = 0;

  for (const [lower, entry] of peerEntries.entries()) {
    const weight = forwardsSet.has(lower) && ftoSet.has(lower) ? 1.5 : 1.0;
    totalWeight += weight;
    domWeighted += entry.d * weight;

    for (let i = 0; i < entry.tp.length; i += 2) {
      const col = entry.tp[i];
      if (col < topicRaw.length) topicRaw[col] += entry.tp[i + 1] * weight;
    }
    for (let i = 0; i < entry.cp.length; i += 2) {
      const col = entry.cp[i];
      if (col < countryRaw.length) countryRaw[col] += entry.cp[i + 1] * weight;
    }
    if (entry.rv >= 0) {
      rvWeight += weight;
      rvScoreWeighted += entry.rv * weight;
      for (let i = 0; i < entry.rp.length; i += 2) {
        const col = entry.rp[i];
        if (col < rvRaw.length) rvRaw[col] += entry.rp[i + 1] * weight;
      }
    }
  }

  const normalizeSqrt = (
    rawArr: Float32Array,
    divisor: number
  ): { norm: Float32Array; maxIdx: number; maxProb: number } => {
    const norm = new Float32Array(rawArr.length);
    let sumSq = 0;
    let maxIdx = 0;
    let maxProb = 0;
    for (let i = 0; i < rawArr.length; i++) {
      if (rawArr[i] <= 0) continue;
      const p = rawArr[i] / divisor;
      rawArr[i] = p;
      if (p > maxProb) {
        maxProb = p;
        maxIdx = i;
      }
      const sq = Math.sqrt(p);
      norm[i] = sq;
      sumSq += sq * sq;
    }
    if (sumSq > 0) {
      const inv = 1 / Math.sqrt(sumSq);
      for (let i = 0; i < norm.length; i++) if (norm[i] > 0) norm[i] *= inv;
    }
    return { norm, maxIdx, maxProb };
  };

  const tRes = normalizeSqrt(topicRaw, totalWeight);
  const cRes = normalizeSqrt(countryRaw, totalWeight);
  const hasReadValue = rvWeight > 0;
  const rRes = hasReadValue ? normalizeSqrt(rvRaw, rvWeight) : { norm: new Float32Array(meta.rvVocab.length) };

  return {
    topicNorm: tRes.norm,
    topicRaw,
    countryNorm: cRes.norm,
    countryRaw,
    rvNorm: rRes.norm,
    hasReadValue,
    readValueScore: hasReadValue ? rvScoreWeighted / rvWeight : null,
    domestic: domWeighted / totalWeight,
    primaryTopicIdx: tRes.maxIdx,
    primaryTopicConf: tRes.maxProb,
    primaryCountryIdx: cRes.maxIdx,
    primaryCountryConf: cRes.maxProb,
    source: "forward_graph_proxy",
    proxyNeighborCount: peerEntries.size,
    displayChannel,
  };
}

function selectRelevantBucketKeys(
  meta: IndexMetaDoc,
  target: DenseTargetVectors,
  filters: SimilarityFilterOptions
): string[] {
  if (filters.forwardLinkedOnly) return [];

  const manifest = meta.bucketManifest;
  const selected = new Set<string>();

  const topTopics: number[] = [];
  const topicPairs: Array<{ idx: number; p: number }> = [];
  for (let i = 0; i < target.topicRaw.length; i++) {
    if (target.topicRaw[i] >= 0.06) topicPairs.push({ idx: i, p: target.topicRaw[i] });
  }
  topicPairs.sort((a, b) => b.p - a.p);
  if (!topicPairs.some((x) => x.idx === target.primaryTopicIdx)) {
    topicPairs.unshift({ idx: target.primaryTopicIdx, p: target.primaryTopicConf || 1 });
  }
  for (const x of topicPairs.slice(0, 3)) topTopics.push(x.idx);

  const topCountries: number[] = [];
  const countryPairs: Array<{ idx: number; p: number }> = [];
  for (let i = 0; i < target.countryRaw.length; i++) {
    if (target.countryRaw[i] >= 0.06) countryPairs.push({ idx: i, p: target.countryRaw[i] });
  }
  countryPairs.sort((a, b) => b.p - a.p);
  if (!countryPairs.some((x) => x.idx === target.primaryCountryIdx)) {
    countryPairs.unshift({ idx: target.primaryCountryIdx, p: target.primaryCountryConf || 1 });
  }
  for (const x of countryPairs.slice(0, 3)) topCountries.push(x.idx);

  if (filters.sameTopic && filters.sameCountry) {
    const bk = `${target.primaryTopicIdx}:${target.primaryCountryIdx}`;
    if (manifest[bk]) selected.add(bk);
    return Array.from(selected);
  }

  if (filters.sameTopic) {
    // Include all existing country buckets for primary topic (ordered by target's country prob desc)
    const prefix = `${target.primaryTopicIdx}:`;
    const candidates: Array<{ bk: string; prob: number; count: number }> = [];
    for (const bk in manifest) {
      if (bk.startsWith(prefix)) {
        const cIdx = Number(bk.slice(prefix.length));
        candidates.push({ bk, prob: target.countryRaw[cIdx] || 0, count: manifest[bk] });
      }
    }
    candidates.sort((a, b) => b.prob - a.prob || b.count - a.count);
    for (const c of candidates.slice(0, 14)) selected.add(c.bk);
    return Array.from(selected);
  }

  if (filters.sameCountry) {
    const suffix = `:${target.primaryCountryIdx}`;
    const candidates: Array<{ bk: string; prob: number; count: number }> = [];
    for (const bk in manifest) {
      if (bk.endsWith(suffix)) {
        const tIdx = Number(bk.slice(0, bk.length - suffix.length));
        candidates.push({ bk, prob: target.topicRaw[tIdx] || 0, count: manifest[bk] });
      }
    }
    candidates.sort((a, b) => b.prob - a.prob || b.count - a.count);
    for (const c of candidates.slice(0, 10)) selected.add(c.bk);
    return Array.from(selected);
  }

  // Default: Cartesian product of top 3 topics × top 3 countries
  let totalInSelected = 0;
  for (const tIdx of topTopics) {
    for (const cIdx of topCountries) {
      const bk = `${tIdx}:${cIdx}`;
      if (manifest[bk]) {
        selected.add(bk);
        totalInSelected += manifest[bk];
      }
    }
  }

  // If sparse (< 1500 candidates), broaden to additional country buckets for primary topic
  if (totalInSelected < 1500) {
    const prefix = `${target.primaryTopicIdx}:`;
    const extras: Array<{ bk: string; count: number }> = [];
    for (const bk in manifest) {
      if (bk.startsWith(prefix) && !selected.has(bk)) {
        extras.push({ bk, count: manifest[bk] });
      }
    }
    extras.sort((a, b) => b.count - a.count);
    for (const e of extras.slice(0, 6)) {
      selected.add(e.bk);
      totalInSelected += e.count;
      if (totalInSelected >= 3000) break;
    }
  }

  return Array.from(selected);
}

function topEntriesFromDense(
  rawArr: Float32Array,
  vocab: string[],
  limit: number
): Array<{ key: string; prob: number }> {
  const list: Array<{ key: string; prob: number }> = [];
  for (let i = 0; i < rawArr.length; i++) {
    const p = rawArr[i];
    if (p >= 0.05) list.push({ key: vocab[i], prob: p });
  }
  list.sort((a, b) => b.prob - a.prob);
  return list.slice(0, limit);
}

async function runPrecomputedLookupQuery(
  simDb: IDBDatabase,
  meta: IndexMetaDoc,
  payload: SimilarityQueryPayload
): Promise<SimilarityQueryResult> {
  const t0 = performance.now();
  const cleanTarget = cleanChannelHandle(payload.targetChannel);
  const targetLower = cleanTarget.toLowerCase();
  const topK = Math.max(1, Math.min(50, Math.floor(Number(payload.topK) || 10)));
  const filters = payload.filters || {};
  const useForwardGraph = filters.useForwardGraph !== false;

  const forwardsSet = new Set<string>();
  const ftoSet = new Set<string>();
  if (payload.forwardGraph) {
    if (Array.isArray(payload.forwardGraph.forwards)) {
      for (const h of payload.forwardGraph.forwards) {
        const n = normalizeHandle(h);
        if (n && n !== targetLower) forwardsSet.add(n);
      }
    }
    if (Array.isArray(payload.forwardGraph.fto)) {
      for (const h of payload.forwardGraph.fto) {
        const n = normalizeHandle(h);
        if (n && n !== targetLower) ftoSet.add(n);
      }
    }
  }
  const uniqueGraphLinks = new Set<string>([...forwardsSet, ...ftoSet]);

  // 1. O(1) Shard lookup for target channel + all forward-graph peers in a single batched tx (~2-5ms)
  const handlesToLookup = [targetLower, ...uniqueGraphLinks];
  const shardHits = await lookupChannelsByHandles(simDb, handlesToLookup);

  const targetShardEntry = shardHits.get(targetLower);
  const peerEntries = new Map<string, ShardChannelEntry>();
  for (const h of uniqueGraphLinks) {
    const hit = shardHits.get(h);
    if (hit) peerEntries.set(h, hit);
  }

  let targetVec: DenseTargetVectors | null = null;
  if (targetShardEntry) {
    targetVec = buildDenseFromShardEntry(meta, targetShardEntry);
  } else if (peerEntries.size > 0) {
    targetVec = synthesizeProxyFromShardEntries(meta, cleanTarget, peerEntries, forwardsSet, ftoSet);
  }

  if (!targetVec) {
    return {
      status: "not_found",
      totalIndexed: meta.totalChannels,
      candidatePoolCount: 0,
      elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
      target: null,
      results: [],
    };
  }

  const excludedSet = new Set<string>();
  if (Array.isArray(filters.excludeHandles)) {
    for (const h of filters.excludeHandles) {
      const n = normalizeHandle(h);
      if (n) excludedSet.add(n);
    }
  }

  // 2. Load ONLY targeted pre-computed topic×country buckets (~5-12ms)
  const bucketKeys = selectRelevantBucketKeys(meta, targetVec, filters);
  const buckets = await loadBucketsByKeys(simDb, bucketKeys);

  const {
    topicNorm: tVec,
    countryNorm: cVec,
    rvNorm: rVec,
    hasReadValue: targetHasRv,
    readValueScore: targetRvScore,
    domestic: targetDom,
    primaryTopicIdx: targetTopicIdx,
    primaryCountryIdx: targetCountryIdx,
  } = targetVec;

  const sameTopicOnly = Boolean(filters.sameTopic);
  const sameCountryOnly = Boolean(filters.sameCountry);
  const highReadValueOnly = Boolean(filters.highReadValue);
  const forwardLinkedOnly = Boolean(filters.forwardLinkedOnly);
  const hasExclude = excludedSet.size > 0;
  const hasGraph = uniqueGraphLinks.size > 0;

  interface TopCandidate {
    channel: string;
    lower: string;
    score: number;
    distScore: number;
    topicSim: number;
    countrySim: number;
    rvSim: number | null;
    domSim: number;
    graphScore: number;
    graphRelation: GraphRelation;
    topicIdx: number;
    topicConf: number;
    countryIdx: number;
    countryConf: number;
    domestic: number;
    hasReadValue: boolean;
    readValueScore: number | null;
    sharedTopics: string[];
    sharedCountries: string[];
  }

  const topList: TopCandidate[] = [];
  let minTopScore = -1;
  let candidatePoolCount = 0;
  const evaluatedPeers = new Set<string>();

  const pushCandidate = (cand: TopCandidate) => {
    if (topList.length < topK) {
      topList.push(cand);
      if (topList.length === topK) {
        topList.sort((a, b) => a.score - b.score);
        minTopScore = topList[0].score;
      }
    } else if (cand.score > minTopScore) {
      let pos = 0;
      while (pos + 1 < topList.length && topList[pos + 1].score < cand.score) {
        topList[pos] = topList[pos + 1];
        pos++;
      }
      topList[pos] = cand;
      minTopScore = topList[0].score;
    }
  };

  // Score targeted pre-computed CSR buckets
  for (let b = 0; b < buckets.length; b++) {
    const bucket = buckets[b];
    const { offsets: tOff, cols: tCols, vals: tVals, rawProbs: tRaw } = bucket.topicCsr;
    const { offsets: cOff, cols: cCols, vals: cVals, rawProbs: cRaw } = bucket.countryCsr;
    const { offsets: rOff, cols: rCols, vals: rVals } = bucket.rvCsr;
    const pTopic = bucket.primaryTopicIdx;
    const pTopicConf = bucket.primaryTopicConf;
    const pCountry = bucket.primaryCountryIdx;
    const pCountryConf = bucket.primaryCountryConf;
    const domArr = bucket.domesticScores;
    const hasRvMask = bucket.hasReadValueMask;
    const rvScores = bucket.readValueScores;
    const channels = bucket.channels;
    const channelsLower = bucket.channelsLower;

    for (let i = 0; i < bucket.count; i++) {
      const candLower = channelsLower[i];
      if (candLower === targetLower) continue;
      if (sameTopicOnly && pTopic[i] !== targetTopicIdx) continue;
      if (sameCountryOnly && pCountry[i] !== targetCountryIdx) continue;
      if (highReadValueOnly && (hasRvMask[i] !== 1 || rvScores[i] < 1.5)) continue;
      if (hasExclude && excludedSet.has(candLower)) continue;

      let graphRelation: GraphRelation = null;
      let graphScore = 0;
      let residualBoostWeight = 0;
      if (hasGraph) {
        const inFwd = forwardsSet.has(candLower);
        const inFto = ftoSet.has(candLower);
        if (inFwd && inFto) {
          graphRelation = "mutual";
          graphScore = 1.0;
          residualBoostWeight = 0.55;
        } else if (inFwd) {
          graphRelation = "forwards_from";
          graphScore = 0.72;
          residualBoostWeight = 0.36;
        } else if (inFto) {
          graphRelation = "forwards_to";
          graphScore = 0.72;
          residualBoostWeight = 0.36;
        }
        if (graphRelation) evaluatedPeers.add(candLower);
      }

      if (forwardLinkedOnly && !graphRelation) continue;
      candidatePoolCount++;

      let topicSim = 0;
      for (let p = tOff[i], end = tOff[i + 1]; p < end; p++) {
        topicSim += tVec[tCols[p]] * tVals[p];
      }
      if (topicSim > 1) topicSim = 1;

      let countrySim = 0;
      for (let p = cOff[i], end = cOff[i + 1]; p < end; p++) {
        countrySim += cVec[cCols[p]] * cVals[p];
      }
      if (countrySim > 1) countrySim = 1;

      const domSim = 1 - Math.min(1, Math.abs(targetDom - domArr[i]));

      let rvSim: number | null = null;
      let distScore: number;
      if (targetHasRv && targetRvScore !== null && hasRvMask[i] === 1) {
        let rvHellinger = 0;
        const rStart = rOff[i];
        const rEnd = rOff[i + 1];
        if (rEnd > rStart) {
          for (let p = rStart; p < rEnd; p++) rvHellinger += rVec[rCols[p]] * rVals[p];
          if (rvHellinger > 1) rvHellinger = 1;
        }
        const scoreProx = 1 - Math.min(1, Math.abs(targetRvScore - rvScores[i]) / 3.0);
        rvSim = rEnd > rStart ? 0.65 * rvHellinger + 0.35 * scoreProx : scoreProx;
        distScore = 0.50 * topicSim + 0.30 * countrySim + 0.12 * rvSim + 0.08 * domSim;
      } else {
        distScore = 0.57 * topicSim + 0.34 * countrySim + 0.09 * domSim;
      }

      let finalScore = distScore;
      if (useForwardGraph && residualBoostWeight > 0) {
        const alignGate = Math.min(1, distScore / 0.45);
        finalScore = Math.min(0.999, distScore + (1 - distScore) * residualBoostWeight * alignGate);
      }

      if (topList.length < topK || finalScore > minTopScore) {
        const sharedTopicPairs: Array<{ key: string; overlap: number }> = [];
        for (let p = tOff[i], end = tOff[i + 1]; p < end; p++) {
          const col = tCols[p];
          const candP = tRaw[p];
          const tgtP = targetVec.topicRaw[col];
          if (candP >= 0.08 && tgtP >= 0.08) {
            sharedTopicPairs.push({ key: meta.topicVocab[col], overlap: Math.min(candP, tgtP) });
          }
        }
        sharedTopicPairs.sort((a, b) => b.overlap - a.overlap);

        const sharedCountryPairs: Array<{ key: string; overlap: number }> = [];
        for (let p = cOff[i], end = cOff[i + 1]; p < end; p++) {
          const col = cCols[p];
          const candP = cRaw[p];
          const tgtP = targetVec.countryRaw[col];
          if (candP >= 0.08 && tgtP >= 0.08) {
            sharedCountryPairs.push({ key: meta.countryVocab[col], overlap: Math.min(candP, tgtP) });
          }
        }
        sharedCountryPairs.sort((a, b) => b.overlap - a.overlap);

        const hasRv = hasRvMask[i] === 1;
        pushCandidate({
          channel: channels[i],
          lower: candLower,
          score: finalScore,
          distScore,
          topicSim,
          countrySim,
          rvSim,
          domSim,
          graphScore,
          graphRelation,
          topicIdx: pTopic[i],
          topicConf: pTopicConf[i],
          countryIdx: pCountry[i],
          countryConf: pCountryConf[i],
          domestic: domArr[i],
          hasReadValue: hasRv,
          readValueScore: hasRv ? rvScores[i] : null,
          sharedTopics: sharedTopicPairs.slice(0, 2).map((x) => x.key),
          sharedCountries: sharedCountryPairs.slice(0, 2).map((x) => x.key),
        });
      }
    }
  }

  // Score any forward-graph peers whose bucket wasn't loaded (always included accurately!)
  for (const [peerLower, entry] of peerEntries.entries()) {
    if (peerLower === targetLower || evaluatedPeers.has(peerLower)) continue;
    if (sameTopicOnly && entry.t !== targetTopicIdx) continue;
    if (sameCountryOnly && entry.c !== targetCountryIdx) continue;
    if (highReadValueOnly && (entry.rv < 0 || entry.rv < 1.5)) continue;
    if (hasExclude && excludedSet.has(peerLower)) continue;

    const inFwd = forwardsSet.has(peerLower);
    const inFto = ftoSet.has(peerLower);
    let graphRelation: GraphRelation = null;
    let graphScore = 0;
    let residualBoostWeight = 0;
    if (inFwd && inFto) {
      graphRelation = "mutual";
      graphScore = 1.0;
      residualBoostWeight = 0.55;
    } else if (inFwd) {
      graphRelation = "forwards_from";
      graphScore = 0.72;
      residualBoostWeight = 0.36;
    } else if (inFto) {
      graphRelation = "forwards_to";
      graphScore = 0.72;
      residualBoostWeight = 0.36;
    }
    if (forwardLinkedOnly && !graphRelation) continue;
    candidatePoolCount++;

    // Sparse Hellinger dot products
    let topicSumSq = 0;
    let topicDot = 0;
    for (let i = 0; i < entry.tp.length; i += 2) {
      const sq = Math.sqrt(Math.max(0, entry.tp[i + 1]));
      topicSumSq += sq * sq;
      topicDot += tVec[entry.tp[i]] * sq;
    }
    const topicSim = topicSumSq > 0 ? Math.min(1, topicDot / Math.sqrt(topicSumSq)) : 0;

    let countrySumSq = 0;
    let countryDot = 0;
    for (let i = 0; i < entry.cp.length; i += 2) {
      const sq = Math.sqrt(Math.max(0, entry.cp[i + 1]));
      countrySumSq += sq * sq;
      countryDot += cVec[entry.cp[i]] * sq;
    }
    const countrySim = countrySumSq > 0 ? Math.min(1, countryDot / Math.sqrt(countrySumSq)) : 0;

    const domSim = 1 - Math.min(1, Math.abs(targetDom - entry.d));

    let rvSim: number | null = null;
    let distScore: number;
    const hasRv = entry.rv >= 0;
    if (targetHasRv && targetRvScore !== null && hasRv) {
      let rvSumSq = 0;
      let rvDot = 0;
      for (let i = 0; i < entry.rp.length; i += 2) {
        const sq = Math.sqrt(Math.max(0, entry.rp[i + 1]));
        rvSumSq += sq * sq;
        rvDot += rVec[entry.rp[i]] * sq;
      }
      const rvHellinger = rvSumSq > 0 ? Math.min(1, rvDot / Math.sqrt(rvSumSq)) : 0;
      const scoreProx = 1 - Math.min(1, Math.abs(targetRvScore - entry.rv) / 3.0);
      rvSim = entry.rp.length > 0 ? 0.65 * rvHellinger + 0.35 * scoreProx : scoreProx;
      distScore = 0.50 * topicSim + 0.30 * countrySim + 0.12 * rvSim + 0.08 * domSim;
    } else {
      distScore = 0.57 * topicSim + 0.34 * countrySim + 0.09 * domSim;
    }

    let finalScore = distScore;
    if (useForwardGraph && residualBoostWeight > 0) {
      const alignGate = Math.min(1, distScore / 0.45);
      finalScore = Math.min(0.999, distScore + (1 - distScore) * residualBoostWeight * alignGate);
    }

    if (topList.length < topK || finalScore > minTopScore) {
      const sharedTopics: string[] = [];
      for (let i = 0; i < entry.tp.length; i += 2) {
        const col = entry.tp[i];
        if (entry.tp[i + 1] >= 0.08 && targetVec.topicRaw[col] >= 0.08) {
          sharedTopics.push(meta.topicVocab[col]);
          if (sharedTopics.length >= 2) break;
        }
      }
      const sharedCountries: string[] = [];
      for (let i = 0; i < entry.cp.length; i += 2) {
        const col = entry.cp[i];
        if (entry.cp[i + 1] >= 0.08 && targetVec.countryRaw[col] >= 0.08) {
          sharedCountries.push(meta.countryVocab[col]);
          if (sharedCountries.length >= 2) break;
        }
      }
      pushCandidate({
        channel: entry.ch,
        lower: peerLower,
        score: finalScore,
        distScore,
        topicSim,
        countrySim,
        rvSim,
        domSim,
        graphScore,
        graphRelation,
        topicIdx: entry.t,
        topicConf: entry.tc,
        countryIdx: entry.c,
        countryConf: entry.cc,
        domestic: entry.d,
        hasReadValue: hasRv,
        readValueScore: hasRv ? entry.rv : null,
        sharedTopics,
        sharedCountries,
      });
    }
  }

  topList.sort((a, b) => b.score - a.score);

  const results: SimilarChannelHit[] = topList.map((entry) => ({
    channel: entry.channel,
    score: Math.round(entry.score * 1000) / 1000,
    distributionScore: Math.round(entry.distScore * 1000) / 1000,
    breakdown: {
      topic: Math.round(entry.topicSim * 1000) / 1000,
      country: Math.round(entry.countrySim * 1000) / 1000,
      readValue: entry.rvSim !== null ? Math.round(entry.rvSim * 1000) / 1000 : null,
      domestic: Math.round(entry.domSim * 1000) / 1000,
      graph: Math.round(entry.graphScore * 1000) / 1000,
    },
    graphRelation: entry.graphRelation,
    metadata: {
      topic: meta.topicVocab[entry.topicIdx] || "unknown",
      topicConf: entry.topicConf,
      country: meta.countryVocab[entry.countryIdx] || "unknown",
      countryConf: entry.countryConf,
      domestic: entry.domestic,
      hasReadValue: entry.hasReadValue,
      readValueScore: entry.readValueScore,
    },
    sharedTopics: entry.sharedTopics,
    sharedCountries: entry.sharedCountries,
  }));

  const targetSummary: TargetProfileSummary = {
    channel: targetVec.displayChannel,
    source: targetVec.source,
    proxyNeighborCount: targetVec.proxyNeighborCount,
    topic: meta.topicVocab[targetVec.primaryTopicIdx] || "unknown",
    topicConf: targetVec.primaryTopicConf,
    country: meta.countryVocab[targetVec.primaryCountryIdx] || "unknown",
    countryConf: targetVec.primaryCountryConf,
    domestic: targetVec.domestic,
    hasReadValue: targetVec.hasReadValue,
    readValueScore: targetVec.readValueScore,
    topTopics: topEntriesFromDense(targetVec.topicRaw, meta.topicVocab, 3),
    topCountries: topEntriesFromDense(targetVec.countryRaw, meta.countryVocab, 3),
    forwardLinksCount: uniqueGraphLinks.size,
  };

  return {
    status: "ready",
    totalIndexed: meta.totalChannels,
    candidatePoolCount,
    elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
    target: targetSummary,
    results,
    fromCache: false,
  };
}

// ============================================================================
// Lazy Handle Autocomplete Search
// ============================================================================

async function loadHandlesIndex(simDb: IDBDatabase, versionTag: string): Promise<DecodedHandlesIndex | null> {
  if (decodedHandlesCache && decodedHandlesCache.versionTag === versionTag) {
    return decodedHandlesCache;
  }

  const doc = await new Promise<HandlesIndexDoc | null>((resolve) => {
    try {
      const tx = simDb.transaction(SIM_STORE_META, "readonly");
      const req = tx.objectStore(SIM_STORE_META).get(HANDLES_INDEX_KEY);
      req.onsuccess = () => resolve((req.result as HandlesIndexDoc) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  if (!doc || !doc.channelsPacked) return null;
  const channels = doc.channelsPacked.split("\n");
  const total = Math.min(doc.total, channels.length);
  const channelsLower = new Array<string>(total);
  for (let i = 0; i < total; i++) {
    channelsLower[i] = channels[i].toLowerCase();
  }

  decodedHandlesCache = {
    versionTag: doc.versionTag,
    total,
    channels,
    channelsLower,
    topicVocab: doc.topicVocab,
    countryVocab: doc.countryVocab,
    primaryTopicIdx: doc.primaryTopicIdx,
    primaryCountryIdx: doc.primaryCountryIdx,
    hasReadValueMask: doc.hasReadValueMask,
    readValueScores: doc.readValueScores,
  };
  return decodedHandlesCache;
}

function searchHandlesInDecoded(
  idx: DecodedHandlesIndex,
  query: string,
  limit: number = 10
): Array<{ channel: string; topic: string; country: string; readValueScore: number | null }> {
  const q = normalizeHandle(query);
  if (!q) return [];
  const cap = Math.max(1, Math.min(25, limit));
  const prefixMatches: number[] = [];
  const substringMatches: number[] = [];

  for (let i = 0; i < idx.total; i++) {
    const lower = idx.channelsLower[i];
    if (lower.startsWith(q)) {
      prefixMatches.push(i);
      if (prefixMatches.length >= cap) break;
    } else if (substringMatches.length < cap && lower.includes(q)) {
      substringMatches.push(i);
    }
  }

  const combined = [...prefixMatches, ...substringMatches].slice(0, cap);
  return combined.map((row) => ({
    channel: idx.channels[row],
    topic: idx.topicVocab[idx.primaryTopicIdx[row]] || "unknown",
    country: idx.countryVocab[idx.primaryCountryIdx[row]] || "unknown",
    readValueScore: idx.hasReadValueMask[row] === 1 ? idx.readValueScores[row] : null,
  }));
}

// ============================================================================
// Worker RPC Message Handler
// ============================================================================

self.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
  const { id, type, payload } = event.data || {};
  try {
    if (type === "invalidate") {
      await clearSimDB();
      hasCheckedFreshnessOnce = false;
      broadcastProgress("idle", 0, 0, 0);
      self.postMessage({ id, type: "result", data: { ok: true } });
      return;
    }

    if (type === "status") {
      const simDb = await openSimDB();
      const meta = await readIndexMeta(simDb);
      const statusData: SimilarityIndexStatus = {
        ready: Boolean(meta && meta.totalChannels > 0),
        total: meta?.totalChannels || 0,
        builtAt: meta?.builtAt || null,
        versionTag: meta?.versionTag || null,
        isBuilding: Boolean(buildPromise),
        progress: lastProgress,
      };
      self.postMessage({ id, type: "result", data: statusData });
      return;
    }

    if (type === "warm" || type === "rebuild") {
      const meta = await buildAndPersistPrecomputedIndex(type === "rebuild");
      self.postMessage({
        id,
        type: "result",
        data: {
          ready: Boolean(meta && meta.totalChannels > 0),
          total: meta?.totalChannels || 0,
          builtAt: meta?.builtAt || null,
        },
      });
      return;
    }

    if (type === "search_handles") {
      const simDb = await openSimDB();
      let meta = await readIndexMeta(simDb);
      if (!meta) {
        meta = await buildAndPersistPrecomputedIndex(false);
      }
      if (!meta) {
        self.postMessage({ id, type: "result", data: [] });
        return;
      }
      const handlesIdx = await loadHandlesIndex(simDb, meta.versionTag);
      if (!handlesIdx) {
        self.postMessage({ id, type: "result", data: [] });
        return;
      }
      const matches = searchHandlesInDecoded(
        handlesIdx,
        String(payload?.query || ""),
        Number(payload?.limit || 10)
      );
      self.postMessage({ id, type: "result", data: matches });
      return;
    }

    if (type === "query") {
      const qPayload = payload as SimilarityQueryPayload;
      const simDb = await openSimDB();

      // 1. Check dedicated pre-computed index FIRST (~1-2ms, never touches GingkoTypesDB!)
      let meta = await readIndexMeta(simDb);
      if (!meta) {
        // First time ever: stream-build the pre-computed index from lz4_blob (~1.5-3s)
        meta = await buildAndPersistPrecomputedIndex(false);
      } else {
        // Quietly verify freshness in the background once per session without delaying this lookup
        void checkFreshnessInBackground(meta);
      }

      if (!meta || meta.totalChannels === 0) {
        const emptyRes: SimilarityQueryResult = {
          status: "cache_empty",
          totalIndexed: 0,
          candidatePoolCount: 0,
          elapsedMs: 0,
          target: null,
          results: [],
        };
        self.postMessage({ id, type: "result", data: emptyRes });
        return;
      }

      // 2. Check per-query results cache (~1-2ms!)
      const cacheKey = buildWorkerQueryCacheKey(qPayload);
      if (!qPayload.bypassResultCache) {
        const cachedHit = await readCachedResult(simDb, cacheKey, meta.versionTag);
        if (cachedHit) {
          self.postMessage({
            id,
            type: "result",
            data: { ...cachedHit, fromCache: true, elapsedMs: 0.2 },
          });
          return;
        }
      }

      // 3. Execute O(1) shard + targeted bucket lookup (~10-25ms even on completely cold start!)
      const res = await runPrecomputedLookupQuery(simDb, meta, qPayload);
      if (res.status === "ready") {
        writeCachedResult(simDb, cacheKey, meta.versionTag, res);
      }
      self.postMessage({ id, type: "result", data: res });
      return;
    }
  } catch (err: any) {
    self.postMessage({
      id,
      type: "error",
      error: err?.message || "Channel similarity worker failed",
    });
  }
};
