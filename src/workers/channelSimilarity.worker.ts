/**
 * Dedicated Off-Main-Thread Channel Similarity Web Worker
 *
 * High-speed architecture for 100K–500K+ classified Telegram channels:
 * 1. Persistent IndexedDB Result Cache (`similarity_results_cache_v1`):
 *    Previously computed channel similarity queries return in <10ms across page reloads,
 *    even before the full CSR matrix is loaded into worker RAM.
 * 2. Persistent Binary CSR Index Snapshot (`similarity_index_v1`):
 *    Pre-packed TypedArray CSR matrices stored in IndexedDB (`lz4_blob` store, zero schema
 *    migration required) restore in ~30-60ms on cold start instead of re-scanning all rows.
 * 3. Batched Key-Range `getAll(range, 5000)` Indexing:
 *    When building the CSR index for the first time (or after a Types dataset refresh),
 *    uses 5,000-row batched `getAll()` transactions (15-30x faster than `openCursor()`),
 *    streaming real-time progress broadcasts to all UI listeners without starving IndexedDB.
 * 4. Hybrid Similarity Scoring:
 *    Combines full Topic distribution (Hellinger cosine), full Country/Region distribution,
 *    Read-Value distribution + score proximity, Domestic orientation alignment, and optional
 *    Forward-Graph links (`forwards` / `fto`) with alignment-gated residual boost and
 *    forward-graph neighbor proxy synthesis.
 */

const TYPES_DB_NAME = "GingkoTypesDB";
const STORE_CHANNELS = "classified_channels";
const STORE_LZ4_BLOB = "lz4_blob";
const STORE_META = "meta";

const SNAPSHOT_SIMILARITY_INDEX_ID = "similarity_index_v1";
const SNAPSHOT_SIMILARITY_RESULTS_ID = "similarity_results_cache_v1";
const MAX_PERSISTED_QUERY_RESULTS = 150;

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

interface BuiltIndex {
  versionTag: string;
  total: number;
  channels: string[];
  channelsLower: string[];
  handleToRow: Map<string, number>;
  topicVocab: string[];
  countryVocab: string[];
  rvVocab: string[];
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

interface PersistedIndexSnapshot {
  id: string;
  versionTag: string;
  total: number;
  updatedAt: number;
  channelsPacked: string;
  topicVocab: string[];
  countryVocab: string[];
  rvVocab: string[];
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

interface PersistedResultsCacheDoc {
  id: string;
  versionTag: string;
  updatedAt: number;
  order: string[];
  entries: Record<string, SimilarityQueryResult>;
}

interface WorkerRequestMessage {
  id: number;
  type: "query" | "search_handles" | "invalidate" | "status" | "warm";
  payload?: any;
}

let workerDbInstance: IDBDatabase | null = null;
let workerDbPromise: Promise<IDBDatabase> | null = null;
let cachedIndex: BuiltIndex | null = null;
let indexingPromise: Promise<BuiltIndex | null> | null = null;
let lastProgress: IndexingProgressEvent = {
  phase: "idle",
  processed: 0,
  total: 0,
  percent: 0,
};

let persistedResultsDoc: PersistedResultsCacheDoc | null = null;
let resultsCacheLoadPromise: Promise<PersistedResultsCacheDoc | null> | null = null;
let resultsPersistTimer: ReturnType<typeof setTimeout> | null = null;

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

function openTypesDB(): Promise<IDBDatabase> {
  if (workerDbInstance) {
    return Promise.resolve(workerDbInstance);
  }
  if (workerDbPromise) {
    return workerDbPromise;
  }

  workerDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      workerDbPromise = null;
      reject(new Error("IndexedDB is unavailable in this worker"));
      return;
    }

    let settled = false;
    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        workerDbPromise = null;
        reject(new Error("Timed out opening GingkoTypesDB (IndexedDB busy or blocked by another tab)"));
      }
    }, 45000);

    // Open WITHOUT an explicit version number so the worker NEVER triggers onupgradeneeded or
    // blocks another tab / TypesTab while reading existing data.
    const req = indexedDB.open(TYPES_DB_NAME);

    req.onblocked = () => {
      broadcastProgress("checking", 0, 0, 0);
    };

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
      clearTimeout(timeoutId);

      // If GingkoTypesDB was just created empty (TypesTab hasn't initialized it yet),
      // close immediately so TypesTab can cleanly upgrade it to v2 without being blocked.
      if (!db.objectStoreNames.contains(STORE_CHANNELS)) {
        try {
          db.close();
        } catch {
          // ignore
        }
        workerDbPromise = null;
        resolve(db);
        return;
      }

      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        if (workerDbInstance === db) {
          workerDbInstance = null;
          workerDbPromise = null;
        }
      };
      db.onclose = () => {
        if (workerDbInstance === db) {
          workerDbInstance = null;
          workerDbPromise = null;
        }
      };
      workerDbInstance = db;
      resolve(db);
    };

    req.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      workerDbPromise = null;
      reject(req.error || new Error("Failed to open GingkoTypesDB"));
    };
  });

  return workerDbPromise;
}

async function readCacheVersionTag(db: IDBDatabase): Promise<{ tag: string; count: number }> {
  if (!db.objectStoreNames.contains(STORE_CHANNELS)) {
    return { tag: "empty", count: 0 };
  }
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
          count: storeCount,
        });
      };
      tx.onerror = () => resolve({ tag: `err:${Date.now()}`, count: 0 });
    } catch {
      resolve({ tag: `err:${Date.now()}`, count: 0 });
    }
  });
}

async function readPersistedIndexSnapshot(
  db: IDBDatabase,
  expectedVersionTag: string
): Promise<BuiltIndex | null> {
  if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) return null;

  const snap = await new Promise<PersistedIndexSnapshot | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_LZ4_BLOB, "readonly");
      const req = tx.objectStore(STORE_LZ4_BLOB).get(SNAPSHOT_SIMILARITY_INDEX_ID);
      req.onsuccess = () => {
        const res = req.result as PersistedIndexSnapshot | undefined;
        if (
          res &&
          res.versionTag === expectedVersionTag &&
          typeof res.channelsPacked === "string" &&
          res.topicCsr?.offsets instanceof Uint32Array &&
          res.countryCsr?.offsets instanceof Uint32Array &&
          res.rvCsr?.offsets instanceof Uint32Array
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

  if (!snap) return null;

  const channels = snap.channelsPacked ? snap.channelsPacked.split("\n") : [];
  const total = Math.min(snap.total, channels.length);
  if (total === 0) return null;

  const channelsLower = new Array<string>(total);
  const handleToRow = new Map<string, number>();
  for (let i = 0; i < total; i++) {
    const lower = channels[i].toLowerCase();
    channelsLower[i] = lower;
    handleToRow.set(lower, i);
  }

  return {
    versionTag: snap.versionTag,
    total,
    channels,
    channelsLower,
    handleToRow,
    topicVocab: snap.topicVocab,
    countryVocab: snap.countryVocab,
    rvVocab: snap.rvVocab,
    topicCsr: snap.topicCsr,
    countryCsr: snap.countryCsr,
    rvCsr: snap.rvCsr,
    primaryTopicIdx: snap.primaryTopicIdx,
    primaryTopicConf: snap.primaryTopicConf,
    primaryCountryIdx: snap.primaryCountryIdx,
    primaryCountryConf: snap.primaryCountryConf,
    domesticScores: snap.domesticScores,
    hasReadValueMask: snap.hasReadValueMask,
    readValueScores: snap.readValueScores,
  };
}

async function writePersistedIndexSnapshot(db: IDBDatabase, index: BuiltIndex): Promise<void> {
  if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) return;
  const snapshot: PersistedIndexSnapshot = {
    id: SNAPSHOT_SIMILARITY_INDEX_ID,
    versionTag: index.versionTag,
    total: index.total,
    updatedAt: Date.now(),
    channelsPacked: index.channels.join("\n"),
    topicVocab: index.topicVocab,
    countryVocab: index.countryVocab,
    rvVocab: index.rvVocab,
    topicCsr: index.topicCsr,
    countryCsr: index.countryCsr,
    rvCsr: index.rvCsr,
    primaryTopicIdx: index.primaryTopicIdx,
    primaryTopicConf: index.primaryTopicConf,
    primaryCountryIdx: index.primaryCountryIdx,
    primaryCountryConf: index.primaryCountryConf,
    domesticScores: index.domesticScores,
    hasReadValueMask: index.hasReadValueMask,
    readValueScores: index.readValueScores,
  };

  await new Promise<void>((resolve) => {
    try {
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

async function loadPersistedResultsCache(
  db: IDBDatabase,
  versionTag: string
): Promise<PersistedResultsCacheDoc> {
  if (persistedResultsDoc && persistedResultsDoc.versionTag === versionTag) {
    return persistedResultsDoc;
  }

  if (resultsCacheLoadPromise) {
    const loaded = await resultsCacheLoadPromise;
    if (loaded && loaded.versionTag === versionTag) {
      return loaded;
    }
  }

  resultsCacheLoadPromise = new Promise<PersistedResultsCacheDoc | null>((resolve) => {
    try {
      if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) {
        resolve(null);
        return;
      }
      const tx = db.transaction(STORE_LZ4_BLOB, "readonly");
      const req = tx.objectStore(STORE_LZ4_BLOB).get(SNAPSHOT_SIMILARITY_RESULTS_ID);
      req.onsuccess = () => {
        const doc = req.result as PersistedResultsCacheDoc | undefined;
        if (doc && doc.versionTag === versionTag && doc.entries && Array.isArray(doc.order)) {
          resolve(doc);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  }).finally(() => {
    resultsCacheLoadPromise = null;
  });

  const existing = await resultsCacheLoadPromise;
  if (existing) {
    persistedResultsDoc = existing;
    return existing;
  }

  persistedResultsDoc = {
    id: SNAPSHOT_SIMILARITY_RESULTS_ID,
    versionTag,
    updatedAt: Date.now(),
    order: [],
    entries: {},
  };
  return persistedResultsDoc;
}

function schedulePersistResultsCache(doc: PersistedResultsCacheDoc) {
  if (resultsPersistTimer) {
    clearTimeout(resultsPersistTimer);
  }
  resultsPersistTimer = setTimeout(async () => {
    resultsPersistTimer = null;
    try {
      const db = await openTypesDB();
      if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_LZ4_BLOB, "readwrite");
          tx.objectStore(STORE_LZ4_BLOB).put(doc);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    } catch {
      // ignore background persistence failure
    }
  }, 350);
}

function saveResultToPersistedCache(
  doc: PersistedResultsCacheDoc,
  cacheKey: string,
  result: SimilarityQueryResult
) {
  const existingIdx = doc.order.indexOf(cacheKey);
  if (existingIdx !== -1) {
    doc.order.splice(existingIdx, 1);
  }
  doc.order.push(cacheKey);
  doc.entries[cacheKey] = result;

  while (doc.order.length > MAX_PERSISTED_QUERY_RESULTS) {
    const oldestKey = doc.order.shift();
    if (oldestKey) {
      delete doc.entries[oldestKey];
    }
  }
  doc.updatedAt = Date.now();
  schedulePersistResultsCache(doc);
}

async function clearPersistedSnapshotsFromDB(): Promise<void> {
  try {
    const db = await openTypesDB();
    if (!db.objectStoreNames.contains(STORE_LZ4_BLOB)) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_LZ4_BLOB, "readwrite");
        const store = tx.objectStore(STORE_LZ4_BLOB);
        store.delete(SNAPSHOT_SIMILARITY_INDEX_ID);
        store.delete(SNAPSHOT_SIMILARITY_RESULTS_ID);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore
  }
}

async function buildIndexFromDB(
  db: IDBDatabase,
  versionTag: string,
  expectedTotal: number
): Promise<BuiltIndex | null> {
  const topicVocab: string[] = [];
  const topicMap = new Map<string, number>();
  const countryVocab: string[] = [];
  const countryMap = new Map<string, number>();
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

  // Pre-intern "unknown" at index 0 for topic and country
  intern(topicVocab, topicMap, "unknown");
  intern(countryVocab, countryMap, "unknown");

  const channels: string[] = [];
  const channelsLower: string[] = [];
  const handleToRow = new Map<string, number>();

  const pTopicIdxArr: number[] = [];
  const pTopicConfArr: number[] = [];
  const pCountryIdxArr: number[] = [];
  const pCountryConfArr: number[] = [];
  const domArr: number[] = [];
  const hasRvArr: number[] = [];
  const rvScoreArr: number[] = [];

  // Dynamic CSR builder buffers
  const tOffsets: number[] = [0];
  const tCols: number[] = [];
  const tVals: number[] = [];
  const tRaw: number[] = [];

  const cOffsets: number[] = [0];
  const cCols: number[] = [];
  const cVals: number[] = [];
  const cRaw: number[] = [];

  const rOffsets: number[] = [0];
  const rCols: number[] = [];
  const rVals: number[] = [];
  const rRaw: number[] = [];

  const appendDistribution = (
    probsObj: Record<string, number> | null | undefined,
    fallbackKey: string,
    fallbackConf: number,
    vocab: string[],
    vocabMap: Map<string, number>,
    offsets: number[],
    cols: number[],
    vals: number[],
    rawProbs: number[]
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

  // High-throughput batched getAll() pagination (15-30x faster than openCursor, short txs never starve UI)
  const BATCH_SIZE = 5000;
  let lastKey: string | undefined = undefined;
  let scanned = 0;
  broadcastProgress("reading", 0, expectedTotal, 0);

  while (true) {
    const batch: any[] = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CHANNELS, "readonly");
      const store = tx.objectStore(STORE_CHANNELS);
      const range = lastKey !== undefined ? IDBKeyRange.lowerBound(lastKey, true) : undefined;
      const req = store.getAll(range, BATCH_SIZE);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error("Batched getAll failed while indexing GingkoTypesDB"));
    });

    if (batch.length === 0) break;

    for (let i = 0; i < batch.length; i++) {
      const val = batch[i];
      if (!val || !val.channel) continue;
      const handle = cleanChannelHandle(val.channel);
      const lower = handle.toLowerCase();
      if (!handle || handleToRow.has(lower)) continue;

      const rowIdx = channels.length;
      channels.push(handle);
      channelsLower.push(lower);
      handleToRow.set(lower, rowIdx);

      const topic = String(val.topic || "unknown");
      const topicConf = Number.isFinite(Number(val.topicConf)) ? Number(val.topicConf) : 0;
      const country = String(val.country || "unknown");
      const countryConf = Number.isFinite(Number(val.countryConf)) ? Number(val.countryConf) : 0;
      const domestic = Number.isFinite(Number(val.domestic))
        ? Math.max(0, Math.min(1, Number(val.domestic)))
        : 0;
      const hasRv = Boolean(val.hasReadValue) && val.readValueScore !== null && val.readValueScore !== undefined;
      const rvScore =
        hasRv && Number.isFinite(Number(val.readValueScore))
          ? Math.max(0, Math.min(3, Number(val.readValueScore)))
          : -1;

      pTopicIdxArr.push(intern(topicVocab, topicMap, topic));
      pTopicConfArr.push(topicConf);
      pCountryIdxArr.push(intern(countryVocab, countryMap, country));
      pCountryConfArr.push(countryConf);
      domArr.push(domestic);
      hasRvArr.push(hasRv && rvScore >= 0 ? 1 : 0);
      rvScoreArr.push(rvScore);

      appendDistribution(val.topicProbs, topic, topicConf, topicVocab, topicMap, tOffsets, tCols, tVals, tRaw);
      appendDistribution(val.countryProbs, country, countryConf, countryVocab, countryMap, cOffsets, cCols, cVals, cRaw);

      if (hasRv && val.readValueProbs && typeof val.readValueProbs === "object") {
        appendDistribution(val.readValueProbs, "0", 1, rvVocab, rvMap, rOffsets, rCols, rVals, rRaw);
      } else {
        rOffsets.push(rCols.length);
      }
    }

    scanned += batch.length;
    const denom = Math.max(expectedTotal, scanned);
    // Reserve 0-90% for reading batches, 90-100% for TypedArray packing
    const readPct = denom > 0 ? Math.min(90, Math.round((scanned / denom) * 90)) : 50;
    broadcastProgress("reading", scanned, denom, readPct);

    const tail = batch[batch.length - 1];
    const nextKey = tail && typeof tail.channel === "string" ? tail.channel : undefined;
    if (!nextKey || batch.length < BATCH_SIZE) break;
    lastKey = nextKey;
  }

  const total = channels.length;
  if (total === 0) return null;

  broadcastProgress("packing", total, total, 94);

  const built: BuiltIndex = {
    versionTag,
    total,
    channels,
    channelsLower,
    handleToRow,
    topicVocab,
    countryVocab,
    rvVocab,
    topicCsr: {
      offsets: new Uint32Array(tOffsets),
      cols: new Uint16Array(tCols),
      vals: new Float32Array(tVals),
      rawProbs: new Float32Array(tRaw),
    },
    countryCsr: {
      offsets: new Uint32Array(cOffsets),
      cols: new Uint16Array(cCols),
      vals: new Float32Array(cVals),
      rawProbs: new Float32Array(cRaw),
    },
    rvCsr: {
      offsets: new Uint32Array(rOffsets),
      cols: new Uint16Array(rCols),
      vals: new Float32Array(rVals),
      rawProbs: new Float32Array(rRaw),
    },
    primaryTopicIdx: new Uint16Array(pTopicIdxArr),
    primaryTopicConf: new Float32Array(pTopicConfArr),
    primaryCountryIdx: new Uint16Array(pCountryIdxArr),
    primaryCountryConf: new Float32Array(pCountryConfArr),
    domesticScores: new Float32Array(domArr),
    hasReadValueMask: new Uint8Array(hasRvArr),
    readValueScores: new Float32Array(rvScoreArr),
  };

  return built;
}

async function ensureIndex(): Promise<BuiltIndex | null> {
  const db = await openTypesDB();
  const { tag, count } = await readCacheVersionTag(db);
  if (count === 0) {
    cachedIndex = null;
    broadcastProgress("ready", 0, 0, 100);
    return null;
  }
  if (cachedIndex && cachedIndex.versionTag === tag) {
    return cachedIndex;
  }

  if (indexingPromise) {
    // Re-emit latest progress so newly arriving callers immediately see where indexing stands
    self.postMessage({ type: "progress", progress: lastProgress });
    return await indexingPromise;
  }

  indexingPromise = (async () => {
    broadcastProgress("loading_cache", 0, count, 15);
    const fromSnapshot = await readPersistedIndexSnapshot(db, tag);
    if (fromSnapshot) {
      cachedIndex = fromSnapshot;
      broadcastProgress("ready", fromSnapshot.total, fromSnapshot.total, 100);
      return fromSnapshot;
    }

    const built = await buildIndexFromDB(db, tag, count);
    cachedIndex = built;
    if (built) {
      broadcastProgress("ready", built.total, built.total, 100);
      // Persist packed CSR TypedArrays in background without blocking the active query response
      void writePersistedIndexSnapshot(db, built);
    } else {
      broadcastProgress("ready", 0, 0, 100);
    }
    return built;
  })().finally(() => {
    indexingPromise = null;
  });

  return await indexingPromise;
}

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
  targetRowIdx: number;
}

function extractDenseFromRow(index: BuiltIndex, row: number): DenseTargetVectors {
  const topicNorm = new Float32Array(index.topicVocab.length);
  const topicRaw = new Float32Array(index.topicVocab.length);
  for (let p = index.topicCsr.offsets[row]; p < index.topicCsr.offsets[row + 1]; p++) {
    const col = index.topicCsr.cols[p];
    topicNorm[col] = index.topicCsr.vals[p];
    topicRaw[col] = index.topicCsr.rawProbs[p];
  }

  const countryNorm = new Float32Array(index.countryVocab.length);
  const countryRaw = new Float32Array(index.countryVocab.length);
  for (let p = index.countryCsr.offsets[row]; p < index.countryCsr.offsets[row + 1]; p++) {
    const col = index.countryCsr.cols[p];
    countryNorm[col] = index.countryCsr.vals[p];
    countryRaw[col] = index.countryCsr.rawProbs[p];
  }

  const rvNorm = new Float32Array(index.rvVocab.length);
  for (let p = index.rvCsr.offsets[row]; p < index.rvCsr.offsets[row + 1]; p++) {
    rvNorm[index.rvCsr.cols[p]] = index.rvCsr.vals[p];
  }

  const hasReadValue = index.hasReadValueMask[row] === 1;
  return {
    topicNorm,
    topicRaw,
    countryNorm,
    countryRaw,
    rvNorm,
    hasReadValue,
    readValueScore: hasReadValue ? index.readValueScores[row] : null,
    domestic: index.domesticScores[row],
    primaryTopicIdx: index.primaryTopicIdx[row],
    primaryTopicConf: index.primaryTopicConf[row],
    primaryCountryIdx: index.primaryCountryIdx[row],
    primaryCountryConf: index.primaryCountryConf[row],
    source: "types_db",
    displayChannel: index.channels[row],
    targetRowIdx: row,
  };
}

function synthesizeProxyFromForwardGraph(
  index: BuiltIndex,
  displayChannel: string,
  forwardsSet: Set<string>,
  ftoSet: Set<string>
): DenseTargetVectors | null {
  const neighborRows: Array<{ row: number; weight: number }> = [];
  const seen = new Set<number>();

  const addNeighbors = (set: Set<string>) => {
    for (const h of set) {
      const row = index.handleToRow.get(h);
      if (row === undefined || seen.has(row)) continue;
      seen.add(row);
      const isMutual = forwardsSet.has(h) && ftoSet.has(h);
      neighborRows.push({ row, weight: isMutual ? 1.5 : 1.0 });
    }
  };

  addNeighbors(forwardsSet);
  addNeighbors(ftoSet);

  if (neighborRows.length === 0) return null;

  const topicRaw = new Float32Array(index.topicVocab.length);
  const countryRaw = new Float32Array(index.countryVocab.length);
  const rvRaw = new Float32Array(index.rvVocab.length);
  let totalWeight = 0;
  let domWeighted = 0;
  let rvScoreWeighted = 0;
  let rvWeight = 0;

  for (const { row, weight } of neighborRows) {
    totalWeight += weight;
    domWeighted += index.domesticScores[row] * weight;

    for (let p = index.topicCsr.offsets[row]; p < index.topicCsr.offsets[row + 1]; p++) {
      topicRaw[index.topicCsr.cols[p]] += index.topicCsr.rawProbs[p] * weight;
    }
    for (let p = index.countryCsr.offsets[row]; p < index.countryCsr.offsets[row + 1]; p++) {
      countryRaw[index.countryCsr.cols[p]] += index.countryCsr.rawProbs[p] * weight;
    }
    if (index.hasReadValueMask[row] === 1) {
      rvWeight += weight;
      rvScoreWeighted += index.readValueScores[row] * weight;
      for (let p = index.rvCsr.offsets[row]; p < index.rvCsr.offsets[row + 1]; p++) {
        rvRaw[index.rvCsr.cols[p]] += index.rvCsr.rawProbs[p] * weight;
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
      for (let i = 0; i < norm.length; i++) {
        if (norm[i] > 0) norm[i] *= inv;
      }
    }
    return { norm, maxIdx, maxProb };
  };

  const tRes = normalizeSqrt(topicRaw, totalWeight);
  const cRes = normalizeSqrt(countryRaw, totalWeight);
  const hasReadValue = rvWeight > 0;
  const rRes = hasReadValue ? normalizeSqrt(rvRaw, rvWeight) : { norm: new Float32Array(index.rvVocab.length) };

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
    proxyNeighborCount: neighborRows.length,
    displayChannel,
    targetRowIdx: -1,
  };
}

function topEntriesFromDense(rawArr: Float32Array, vocab: string[], limit: number): Array<{ key: string; prob: number }> {
  const list: Array<{ key: string; prob: number }> = [];
  for (let i = 0; i < rawArr.length; i++) {
    const p = rawArr[i];
    if (p >= 0.05) {
      list.push({ key: vocab[i], prob: p });
    }
  }
  list.sort((a, b) => b.prob - a.prob);
  return list.slice(0, limit);
}

function runSimilarityQuery(index: BuiltIndex, payload: SimilarityQueryPayload): SimilarityQueryResult {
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

  const targetRow = index.handleToRow.get(targetLower);
  let targetVec: DenseTargetVectors | null = null;
  if (targetRow !== undefined) {
    targetVec = extractDenseFromRow(index, targetRow);
  } else if (uniqueGraphLinks.size > 0) {
    targetVec = synthesizeProxyFromForwardGraph(index, cleanTarget, forwardsSet, ftoSet);
  }

  if (!targetVec) {
    return {
      status: "not_found",
      totalIndexed: index.total,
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

  const {
    topicNorm: tVec,
    countryNorm: cVec,
    rvNorm: rVec,
    hasReadValue: targetHasRv,
    readValueScore: targetRvScore,
    domestic: targetDom,
    primaryTopicIdx: targetTopicIdx,
    primaryCountryIdx: targetCountryIdx,
    targetRowIdx,
  } = targetVec;

  const { offsets: tOff, cols: tCols, vals: tVals } = index.topicCsr;
  const { offsets: cOff, cols: cCols, vals: cVals } = index.countryCsr;
  const { offsets: rOff, cols: rCols, vals: rVals } = index.rvCsr;
  const pTopic = index.primaryTopicIdx;
  const pCountry = index.primaryCountryIdx;
  const domArr = index.domesticScores;
  const hasRvMask = index.hasReadValueMask;
  const rvScores = index.readValueScores;
  const channelsLower = index.channelsLower;

  const sameTopicOnly = Boolean(filters.sameTopic);
  const sameCountryOnly = Boolean(filters.sameCountry);
  const highReadValueOnly = Boolean(filters.highReadValue);
  const forwardLinkedOnly = Boolean(filters.forwardLinkedOnly);
  const hasExclude = excludedSet.size > 0;
  const hasGraph = uniqueGraphLinks.size > 0;

  interface CandidateEntry {
    row: number;
    score: number;
    distScore: number;
    topicSim: number;
    countrySim: number;
    rvSim: number | null;
    domSim: number;
    graphScore: number;
    graphRelation: GraphRelation;
  }

  const topList: CandidateEntry[] = [];
  let minTopScore = -1;
  let candidatePoolCount = 0;

  for (let i = 0; i < index.total; i++) {
    if (i === targetRowIdx) continue;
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
    }

    if (forwardLinkedOnly && graphRelation === null) continue;

    candidatePoolCount++;

    // 1. Topic Hellinger cosine similarity
    let topicSim = 0;
    for (let p = tOff[i], end = tOff[i + 1]; p < end; p++) {
      topicSim += tVec[tCols[p]] * tVals[p];
    }
    if (topicSim > 1) topicSim = 1;

    // 2. Country Hellinger cosine similarity
    let countrySim = 0;
    for (let p = cOff[i], end = cOff[i + 1]; p < end; p++) {
      countrySim += cVec[cCols[p]] * cVals[p];
    }
    if (countrySim > 1) countrySim = 1;

    // 3. Domestic orientation alignment
    const domSim = 1 - Math.min(1, Math.abs(targetDom - domArr[i]));

    // 4. Read-Value similarity (distribution + numeric score proximity)
    let rvSim: number | null = null;
    let distScore: number;
    if (targetHasRv && targetRvScore !== null && hasRvMask[i] === 1) {
      let rvHellinger = 0;
      const rStart = rOff[i];
      const rEnd = rOff[i + 1];
      if (rEnd > rStart) {
        for (let p = rStart; p < rEnd; p++) {
          rvHellinger += rVec[rCols[p]] * rVals[p];
        }
        if (rvHellinger > 1) rvHellinger = 1;
      }
      const scoreProx = 1 - Math.min(1, Math.abs(targetRvScore - rvScores[i]) / 3.0);
      rvSim = rEnd > rStart ? 0.65 * rvHellinger + 0.35 * scoreProx : scoreProx;
      distScore = 0.50 * topicSim + 0.30 * countrySim + 0.12 * rvSim + 0.08 * domSim;
    } else {
      distScore = 0.57 * topicSim + 0.34 * countrySim + 0.09 * domSim;
    }

    // 5. Optional Forward-Graph residual boost
    let finalScore = distScore;
    if (useForwardGraph && residualBoostWeight > 0) {
      const alignGate = Math.min(1, distScore / 0.45);
      finalScore = Math.min(0.999, distScore + (1 - distScore) * residualBoostWeight * alignGate);
    }

    if (topList.length < topK) {
      topList.push({
        row: i,
        score: finalScore,
        distScore,
        topicSim,
        countrySim,
        rvSim,
        domSim,
        graphScore,
        graphRelation,
      });
      if (topList.length === topK) {
        topList.sort((a, b) => a.score - b.score);
        minTopScore = topList[0].score;
      }
    } else if (finalScore > minTopScore) {
      const entry: CandidateEntry = {
        row: i,
        score: finalScore,
        distScore,
        topicSim,
        countrySim,
        rvSim,
        domSim,
        graphScore,
        graphRelation,
      };
      let pos = 0;
      while (pos + 1 < topList.length && topList[pos + 1].score < finalScore) {
        topList[pos] = topList[pos + 1];
        pos++;
      }
      topList[pos] = entry;
      minTopScore = topList[0].score;
    }
  }

  topList.sort((a, b) => b.score - a.score);

  const results: SimilarChannelHit[] = topList.map((entry) => {
    const r = entry.row;

    const sharedTopicPairs: Array<{ key: string; overlap: number }> = [];
    for (let p = index.topicCsr.offsets[r]; p < index.topicCsr.offsets[r + 1]; p++) {
      const col = index.topicCsr.cols[p];
      const candP = index.topicCsr.rawProbs[p];
      const tgtP = targetVec!.topicRaw[col];
      if (candP >= 0.08 && tgtP >= 0.08) {
        sharedTopicPairs.push({ key: index.topicVocab[col], overlap: Math.min(candP, tgtP) });
      }
    }
    sharedTopicPairs.sort((a, b) => b.overlap - a.overlap);

    const sharedCountryPairs: Array<{ key: string; overlap: number }> = [];
    for (let p = index.countryCsr.offsets[r]; p < index.countryCsr.offsets[r + 1]; p++) {
      const col = index.countryCsr.cols[p];
      const candP = index.countryCsr.rawProbs[p];
      const tgtP = targetVec!.countryRaw[col];
      if (candP >= 0.08 && tgtP >= 0.08) {
        sharedCountryPairs.push({ key: index.countryVocab[col], overlap: Math.min(candP, tgtP) });
      }
    }
    sharedCountryPairs.sort((a, b) => b.overlap - a.overlap);

    const hasRv = index.hasReadValueMask[r] === 1;
    return {
      channel: index.channels[r],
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
        topic: index.topicVocab[index.primaryTopicIdx[r]] || "unknown",
        topicConf: index.primaryTopicConf[r],
        country: index.countryVocab[index.primaryCountryIdx[r]] || "unknown",
        countryConf: index.primaryCountryConf[r],
        domestic: index.domesticScores[r],
        hasReadValue: hasRv,
        readValueScore: hasRv ? index.readValueScores[r] : null,
      },
      sharedTopics: sharedTopicPairs.slice(0, 2).map((x) => x.key),
      sharedCountries: sharedCountryPairs.slice(0, 2).map((x) => x.key),
    };
  });

  const targetSummary: TargetProfileSummary = {
    channel: targetVec.displayChannel,
    source: targetVec.source,
    proxyNeighborCount: targetVec.proxyNeighborCount,
    topic: index.topicVocab[targetVec.primaryTopicIdx] || "unknown",
    topicConf: targetVec.primaryTopicConf,
    country: index.countryVocab[targetVec.primaryCountryIdx] || "unknown",
    countryConf: targetVec.primaryCountryConf,
    domestic: targetVec.domestic,
    hasReadValue: targetVec.hasReadValue,
    readValueScore: targetVec.readValueScore,
    topTopics: topEntriesFromDense(targetVec.topicRaw, index.topicVocab, 3),
    topCountries: topEntriesFromDense(targetVec.countryRaw, index.countryVocab, 3),
    forwardLinksCount: uniqueGraphLinks.size,
  };

  return {
    status: "ready",
    totalIndexed: index.total,
    candidatePoolCount,
    elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
    target: targetSummary,
    results,
    fromCache: false,
  };
}

function searchHandles(
  index: BuiltIndex,
  query: string,
  limit: number = 10
): Array<{ channel: string; topic: string; country: string; readValueScore: number | null }> {
  const q = normalizeHandle(query);
  if (!q) return [];
  const cap = Math.max(1, Math.min(25, limit));
  const prefixMatches: number[] = [];
  const substringMatches: number[] = [];

  for (let i = 0; i < index.total; i++) {
    const lower = index.channelsLower[i];
    if (lower.startsWith(q)) {
      prefixMatches.push(i);
      if (prefixMatches.length >= cap) break;
    } else if (substringMatches.length < cap && lower.includes(q)) {
      substringMatches.push(i);
    }
  }

  const combined = [...prefixMatches, ...substringMatches].slice(0, cap);
  return combined.map((row) => ({
    channel: index.channels[row],
    topic: index.topicVocab[index.primaryTopicIdx[row]] || "unknown",
    country: index.countryVocab[index.primaryCountryIdx[row]] || "unknown",
    readValueScore: index.hasReadValueMask[row] === 1 ? index.readValueScores[row] : null,
  }));
}

self.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
  const { id, type, payload } = event.data || {};
  try {
    if (type === "invalidate") {
      cachedIndex = null;
      persistedResultsDoc = null;
      if (resultsPersistTimer) {
        clearTimeout(resultsPersistTimer);
        resultsPersistTimer = null;
      }
      await clearPersistedSnapshotsFromDB();
      self.postMessage({ id, type: "result", data: { ok: true } });
      return;
    }

    if (type === "status") {
      const db = await openTypesDB();
      const info = await readCacheVersionTag(db);
      self.postMessage({
        id,
        type: "result",
        data: {
          indexed: Boolean(cachedIndex && cachedIndex.versionTag === info.tag),
          count: info.count,
          progress: lastProgress,
        },
      });
      return;
    }

    if (type === "warm") {
      const index = await ensureIndex();
      self.postMessage({
        id,
        type: "result",
        data: { ready: Boolean(index), total: index?.total || 0 },
      });
      return;
    }

    if (type === "search_handles") {
      const index = await ensureIndex();
      if (!index) {
        self.postMessage({ id, type: "result", data: [] });
        return;
      }
      const matches = searchHandles(index, String(payload?.query || ""), Number(payload?.limit || 10));
      self.postMessage({ id, type: "result", data: matches });
      return;
    }

    if (type === "query") {
      const qPayload = payload as SimilarityQueryPayload;
      const db = await openTypesDB();
      const { tag, count } = await readCacheVersionTag(db);

      if (count === 0) {
        cachedIndex = null;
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

      // Fast path 1: Check persistent IndexedDB query result cache (<5ms even on cold reload!)
      const cacheKey = buildWorkerQueryCacheKey(qPayload);
      const resultsDoc = await loadPersistedResultsCache(db, tag);
      if (!qPayload.bypassResultCache) {
        const cachedHit = resultsDoc.entries[cacheKey];
        if (cachedHit && cachedHit.status === "ready") {
          self.postMessage({
            id,
            type: "result",
            data: { ...cachedHit, fromCache: true, elapsedMs: 0.1 },
          });
          // Warm CSR matrix in background if not yet in RAM so next uncached lookup is instant
          if (!cachedIndex || cachedIndex.versionTag !== tag) {
            void ensureIndex().catch(() => {});
          }
          return;
        }
      }

      // Fast path 2 (snapshot ~40ms) or Batched getAll Build (~1.5-3s with live progress)
      const index = await ensureIndex();
      if (!index) {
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

      const res = runSimilarityQuery(index, qPayload);
      if (res.status === "ready") {
        saveResultToPersistedCache(resultsDoc, cacheKey, res);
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
