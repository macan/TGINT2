/**
 * Singleton Client Facade for Off-Main-Thread Channel Similarity Discovery
 *
 * - Manages a lazy Web Worker instance scanning GingkoTypesDB without blocking UI rendering
 * - Persists both the packed binary CSR index and recently computed Top-K results in IndexedDB
 * - Broadcasts live indexing progress events to all mounted UI panels
 * - Provides an in-memory TTL-cached fetcher for channel forward-graph edges (forwards / fto)
 */

import type {
  ForwardGraphInput,
  GraphRelation,
  IndexingPhase,
  IndexingProgressEvent,
  SimilarChannelHit,
  SimilarityFilterOptions,
  SimilarityIndexStatus,
  SimilarityQueryPayload,
  SimilarityQueryResult,
  TargetProfileSummary,
} from "../workers/channelSimilarity.worker";
import {
  registerComputeWorkerActions,
  updateComputeWorkerState,
} from "./computeWorkerRegistry";

export type {
  ForwardGraphInput,
  GraphRelation,
  IndexingPhase,
  IndexingProgressEvent,
  SimilarChannelHit,
  SimilarityFilterOptions,
  SimilarityIndexStatus,
  SimilarityQueryPayload,
  SimilarityQueryResult,
  TargetProfileSummary,
};

export interface ChannelHandleMatch {
  channel: string;
  topic: string;
  country: string;
  readValueScore: number | null;
}

interface PendingRpc {
  resolve: (val: any) => void;
  reject: (err: Error) => void;
}

type ProgressListener = (progress: IndexingProgressEvent) => void;

let workerInstance: Worker | null = null;
let rpcSeq = 0;
const pendingRpcs = new Map<number, PendingRpc>();
const progressListeners = new Set<ProgressListener>();
let latestProgress: IndexingProgressEvent = {
  phase: "idle",
  processed: 0,
  total: 0,
  percent: 0,
};

const MAX_RESULT_CACHE = 80;
const queryResultCache = new Map<string, SimilarityQueryResult>();

interface ForwardGraphCacheEntry {
  data: ForwardGraphInput;
  fetchedAt: number;
}

const FORWARD_GRAPH_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_FORWARD_GRAPH_CACHE = 250;
const forwardGraphCache = new Map<string, ForwardGraphCacheEntry>();
const inflightForwardGraphRequests = new Map<string, Promise<ForwardGraphInput>>();

function cleanHandle(raw: string): string {
  if (!raw) return "";
  return String(raw)
    .trim()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "")
    .trim();
}

function toPlainStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (let i = 0; i < val.length; i++) {
    const item = val[i];
    if (typeof item === "string") {
      out.push(item);
    } else if (item != null) {
      out.push(String(item));
    }
  }
  return out;
}

function notifyProgressListeners(progress: IndexingProgressEvent) {
  latestProgress = progress;
  const activePhase =
    progress.phase === "reading" ||
    progress.phase === "packing" ||
    progress.phase === "saving_cache" ||
    progress.phase === "loading_cache";
  updateComputeWorkerState("channel-similarity", {
    workerAlive: Boolean(workerInstance),
    status: activePhase ? "running" : workerInstance ? "idle" : "stopped",
    provider: workerInstance ? "cpu" : null,
    detail: activePhase
      ? `${progress.phase === "reading" ? "Indexing" : progress.phase === "packing" ? "Packing" : "Caching"} ${progress.percent}%`
      : workerInstance
        ? progress.total > 0
          ? `Index ready (${progress.total.toLocaleString()} ch)`
          : "Worker idle"
        : "Not started",
  });
  for (const listener of progressListeners) {
    try {
      listener(progress);
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Subscribe to real-time indexing progress broadcasts from the similarity Web Worker.
 * Returns an unsubscribe function.
 */
export function subscribeSimilarityIndexProgress(listener: ProgressListener): () => void {
  progressListeners.add(listener);
  if (latestProgress.phase !== "idle") {
    try {
      listener(latestProgress);
    } catch {
      // ignore
    }
  }
  return () => {
    progressListeners.delete(listener);
  };
}

export function getLatestSimilarityIndexProgress(): IndexingProgressEvent {
  return latestProgress;
}

function getWorker(): Worker {
  if (workerInstance) return workerInstance;

  const w = new Worker(new URL("../workers/channelSimilarity.worker.ts", import.meta.url), {
    type: "module",
  });

  w.onmessage = (event: MessageEvent) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === "progress" && msg.progress) {
      notifyProgressListeners({
        phase: msg.progress.phase || "reading",
        processed: Number(msg.progress.processed || 0),
        total: Number(msg.progress.total || 0),
        percent: Number(msg.progress.percent || 0),
      });
      return;
    }

    if (typeof msg.id !== "number") return;
    const pending = pendingRpcs.get(msg.id);
    if (!pending) return;

    pendingRpcs.delete(msg.id);
    if (msg.type === "error") {
      pending.reject(new Error(msg.error || "Channel similarity worker error"));
    } else {
      pending.resolve(msg.data);
    }
  };

  w.onerror = (err) => {
    const error = new Error(err?.message || "Channel similarity worker crashed");
    for (const p of pendingRpcs.values()) {
      p.reject(error);
    }
    pendingRpcs.clear();
    workerInstance = null;
    updateComputeWorkerState("channel-similarity", {
      workerAlive: false,
      status: "error",
      provider: null,
      detail: error.message,
    });
  };

  workerInstance = w;
  updateComputeWorkerState("channel-similarity", {
    workerAlive: true,
    status: "idle",
    provider: "cpu",
    detail: "Worker active",
  });
  return w;
}

export function terminateChannelSimilarityWorker(): void {
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      // ignore
    }
    workerInstance = null;
  }
  for (const p of pendingRpcs.values()) {
    p.reject(new DOMException("Similarity worker unloaded by user", "AbortError") as unknown as Error);
  }
  pendingRpcs.clear();
  latestProgress = { phase: "idle", processed: 0, total: 0, percent: 0 };
  updateComputeWorkerState("channel-similarity", {
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Unloaded (memory freed)",
  });
}

registerComputeWorkerActions("channel-similarity", {
  stop: () => terminateChannelSimilarityWorker(),
});

function sendRpc<T>(
  type: "query" | "search_handles" | "invalidate" | "status" | "warm" | "rebuild",
  payload?: any
): Promise<T> {
  const id = ++rpcSeq;
  const worker = getWorker();
  return new Promise<T>((resolve, reject) => {
    pendingRpcs.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, type, payload });
    } catch (err) {
      pendingRpcs.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function buildQueryCacheKey(payload: SimilarityQueryPayload): string {
  const target = cleanHandle(payload.targetChannel).toLowerCase();
  const f = payload.filters || {};
  const excluded = Array.isArray(f.excludeHandles)
    ? `${f.excludeHandles.length}:${f.excludeHandles.slice(0, 8).join(",")}`
    : "";
  const fwdLen = payload.forwardGraph?.forwards?.length || 0;
  const ftoLen = payload.forwardGraph?.fto?.length || 0;
  const fwdSig = `${fwdLen}:${ftoLen}:${(payload.forwardGraph?.forwards || []).slice(0, 3).join(",")}:${(payload.forwardGraph?.fto || []).slice(0, 3).join(",")}`;
  return [
    target,
    payload.topK,
    f.sameTopic ? "1" : "0",
    f.sameCountry ? "1" : "0",
    f.highReadValue ? "1" : "0",
    f.forwardLinkedOnly ? "1" : "0",
    f.useForwardGraph === false ? "0" : "1",
    excluded,
    fwdSig,
  ].join("|");
}

function putLruCache(key: string, value: SimilarityQueryResult) {
  if (queryResultCache.size >= MAX_RESULT_CACHE) {
    const oldest = queryResultCache.keys().next().value;
    if (oldest) queryResultCache.delete(oldest);
  }
  queryResultCache.set(key, value);
}

/**
 * Computes the Top-K most similar channels to `targetChannel` across all cached Types channels.
 */
export async function findSimilarChannels(
  payload: SimilarityQueryPayload,
  options?: {
    onProgress?: (progress: IndexingProgressEvent) => void;
    bypassCache?: boolean;
  }
): Promise<SimilarityQueryResult> {
  const cleanTarget = cleanHandle(payload.targetChannel);
  if (!cleanTarget) {
    return {
      status: "not_found",
      totalIndexed: 0,
      candidatePoolCount: 0,
      elapsedMs: 0,
      target: null,
      results: [],
    };
  }

  // Deep-clone into plain primitives/arrays so Vue reactive Proxy objects never reach worker.postMessage
  const rawFilters = payload.filters;
  const plainExcludeHandles =
    rawFilters && Array.isArray(rawFilters.excludeHandles)
      ? toPlainStringArray(rawFilters.excludeHandles)
      : undefined;

  const plainFilters: SimilarityFilterOptions | undefined = rawFilters
    ? {
        sameTopic: Boolean(rawFilters.sameTopic),
        sameCountry: Boolean(rawFilters.sameCountry),
        highReadValue: Boolean(rawFilters.highReadValue),
        forwardLinkedOnly: Boolean(rawFilters.forwardLinkedOnly),
        useForwardGraph: rawFilters.useForwardGraph !== false,
        excludeHandles: plainExcludeHandles,
      }
    : undefined;

  const rawFg = payload.forwardGraph;
  const plainForwardGraph: ForwardGraphInput | null = rawFg
    ? {
        forwards: toPlainStringArray(rawFg.forwards),
        fto: toPlainStringArray(rawFg.fto),
      }
    : null;

  const normalizedPayload: SimilarityQueryPayload = {
    targetChannel: cleanTarget,
    topK: Number(payload.topK) || 10,
    filters: plainFilters,
    forwardGraph: plainForwardGraph,
    bypassResultCache: Boolean(options?.bypassCache),
  };

  const cacheKey = buildQueryCacheKey(normalizedPayload);
  if (!options?.bypassCache) {
    const cached = queryResultCache.get(cacheKey);
    if (cached && cached.status === "ready") {
      return cached;
    }
  }

  const unsub = options?.onProgress
    ? subscribeSimilarityIndexProgress(options.onProgress)
    : null;

  try {
    const res = await sendRpc<SimilarityQueryResult>("query", normalizedPayload);
    if (res && res.status === "ready") {
      putLruCache(cacheKey, res);
    }
    return res;
  } finally {
    if (unsub) unsub();
  }
}

/**
 * Returns the current status of the pre-computed sharded/bucketed similarity index
 * stored in GingkoChannelSimilarityDB (~1-2ms, never touches GingkoTypesDB).
 */
export async function getSimilarityIndexStatus(): Promise<SimilarityIndexStatus> {
  try {
    return await sendRpc<SimilarityIndexStatus>("status");
  } catch {
    return {
      ready: false,
      total: 0,
      builtAt: null,
      versionTag: null,
      isBuilding: false,
      progress: latestProgress,
    };
  }
}

/**
 * Builds (or force-rebuilds) the pre-computed sharded + bucketed similarity index in
 * GingkoChannelSimilarityDB so subsequent channel lookups are O(1) (~10-25ms cold, ~1-2ms cached).
 */
export async function buildPrecomputedSimilarityIndex(
  forceRebuild = false
): Promise<{ ready: boolean; total: number; builtAt: number | null }> {
  if (forceRebuild) {
    queryResultCache.clear();
  }
  try {
    return await sendRpc<{ ready: boolean; total: number; builtAt: number | null }>(
      forceRebuild ? "rebuild" : "warm"
    );
  } catch {
    return { ready: false, total: 0, builtAt: null };
  }
}

/**
 * Triggers a non-blocking background warm-up that ensures the pre-computed similarity index
 * exists in IndexedDB so channel lookups are instantaneous.
 */
export async function warmChannelSimilarityIndex(): Promise<{ ready: boolean; total: number }> {
  const res = await buildPrecomputedSimilarityIndex(false);
  return { ready: res.ready, total: res.total };
}

/**
 * Autocomplete search over cached channel handles inside GingkoChannelSimilarityDB.
 */
export async function searchCachedChannelHandles(
  query: string,
  limit: number = 10
): Promise<ChannelHandleMatch[]> {
  const clean = cleanHandle(query);
  if (!clean) return [];
  try {
    return await sendRpc<ChannelHandleMatch[]>("search_handles", {
      query: clean,
      limit: Number(limit) || 10,
    });
  } catch {
    return [];
  }
}

/**
 * Invalidates in-memory and IndexedDB pre-computed similarity caches.
 * Call after GingkoTypesDB is cleared.
 */
export function invalidateChannelSimilarityCache(): void {
  queryResultCache.clear();
  latestProgress = { phase: "idle", processed: 0, total: 0, percent: 0 };
  void sendRpc("invalidate").catch(() => {
    // ignore
  });
}

/**
 * Fetches forward-graph edges (forwards-from and forwards-to / fto) for a channel
 * from Gingko's channel profile endpoint with in-memory TTL caching and request deduplication.
 */
export async function fetchChannelForwardGraph(
  channelHandle: string,
  signal?: AbortSignal
): Promise<ForwardGraphInput> {
  const clean = cleanHandle(channelHandle);
  if (!clean) return { forwards: [], fto: [] };

  const cacheKey = clean.toLowerCase();
  const cached = forwardGraphCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < FORWARD_GRAPH_TTL_MS) {
    return cached.data;
  }

  const inflight = inflightForwardGraphRequests.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const reqPromise = (async (): Promise<ForwardGraphInput> => {
    try {
      const res = await fetch(
        `https://i.gogingko.net/api/v1/v/profiles/CG-${encodeURIComponent(clean)}`,
        { signal }
      );
      if (!res.ok) {
        const empty = { forwards: [], fto: [] };
        if (res.status === 404) {
          cacheForwardGraph(cacheKey, empty);
        }
        return empty;
      }
      const json = await res.json();
      const data: ForwardGraphInput = {
        forwards: Array.isArray(json?.forwards) ? json.forwards.map(String) : [],
        fto: Array.isArray(json?.fto) ? json.fto.map(String) : [],
      };
      cacheForwardGraph(cacheKey, data);
      return data;
    } catch {
      return { forwards: [], fto: [] };
    } finally {
      inflightForwardGraphRequests.delete(cacheKey);
    }
  })();

  inflightForwardGraphRequests.set(cacheKey, reqPromise);
  return reqPromise;
}

function cacheForwardGraph(key: string, data: ForwardGraphInput) {
  if (forwardGraphCache.size >= MAX_FORWARD_GRAPH_CACHE) {
    const oldest = forwardGraphCache.keys().next().value;
    if (oldest) forwardGraphCache.delete(oldest);
  }
  forwardGraphCache.set(key, { data, fetchedAt: Date.now() });
}
