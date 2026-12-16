/**
 * Explorer Feed Briefing Orchestrator (Non-Blocking)
 *
 * - Default mode: uses the locally cached multilingual neural model
 *   (`Xenova/paraphrase-multilingual-MiniLM-L12-v2` via WebGPU/WASM Web Worker)
 *   + off-thread `briefing.worker.ts` Neural LexRank/MMR synthesis.
 *   If the local neural model isn't cached yet, immediately runs off-thread
 *   fast LexRank synthesis without triggering a surprise 113 MB download.
 * - Gemini mode: automatically selected when the user has provided a Gemini API
 *   key (`localStorage.getItem('gemini_api_key')`), or when manually toggled on
 *   with a configured server key. Calls server-side `POST /api/gemini/briefing`
 *   using `gemini-3.1-flash-lite`.
 */

import { inspectHotsEmbedModelCache } from "./hotsVectorStore";
import {
  abortHotsEmbedWorker,
  embedBriefingItemsWithCachedModel,
  warmupHotsEmbedModel,
} from "./hotsWorkerClient";
import { probeApiBackend } from "./apiCapabilities";
import type {
  BriefingTakeawayItem,
  BriefingWorkerPostInput,
  BriefingWorkerRequest,
  BriefingWorkerResponse,
  BriefingWorkerResult,
} from "../workers/briefing.worker";
import {
  isWorkerAutoStartAllowed,
  registerComputeWorkerActions,
  updateComputeWorkerState,
} from "./computeWorkerRegistry";

export type BriefingEngineChoice = "auto" | "local" | "gemini";
export type BriefingEngineUsed = "gemini-3.1-flash-lite" | "local-neural" | "local-fast";

export interface ExplorerBriefingTakeaway {
  point: string;
  pointZh?: string;
  topic: string;
  topicZh?: string;
  postKeys: string[];
  postNumbers: number[]; // 1-based display positions in the fetched posts list
}

export interface ExplorerBriefingData {
  headline: string;
  headlineZh?: string;
  overview: string;
  overviewZh?: string;
  keyTakeaways: ExplorerBriefingTakeaway[];
  dominantThemes: string[];
  tone: string;
  engineUsed: BriefingEngineUsed;
  provider?: "webgpu" | "wasm" | null;
  postsAnalyzed: number;
  substantivePostsCount: number;
  generatedAt: number;
  fingerprint: string;
  localNeuralCached: boolean;
  cacheKey?: string;
}

export interface GenerateExplorerBriefingOptions {
  channelName: string;
  channelTitle: string;
  posts: any[];
  locale: string;
  engineChoice: BriefingEngineChoice;
  forceRefresh?: boolean;
  signal?: AbortSignal;
  onStageChange?: (stage: "idle-wait" | "embedding" | "synthesizing" | "gemini") => void;
}

// ---------------------------------------------------------------------------
// Singleton Briefing Web Worker
// ---------------------------------------------------------------------------

let briefingWorker: Worker | null = null;
let briefingRpcCounter = 0;
const pendingBriefingRejectors = new Set<(err: Error) => void>();

function rejectAllPendingBriefingRpcs(err: Error): void {
  const rejectors = Array.from(pendingBriefingRejectors);
  pendingBriefingRejectors.clear();
  for (const rejectFn of rejectors) {
    try {
      rejectFn(err);
    } catch {
      // ignore
    }
  }
}

function getBriefingWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  if (briefingWorker) return briefingWorker;
  try {
    const w = new Worker(new URL("../workers/briefing.worker.ts", import.meta.url), {
      type: "module",
    });
    w.addEventListener("error", () => {
      if (briefingWorker === w) {
        briefingWorker.terminate();
        briefingWorker = null;
        updateComputeWorkerState("explorer-briefing", {
          workerAlive: false,
          status: "error",
          provider: null,
          detail: "Worker crashed",
        });
        rejectAllPendingBriefingRpcs(new Error("Briefing worker crashed"));
      }
    });
    briefingWorker = w;
    updateComputeWorkerState("explorer-briefing", {
      workerAlive: true,
      status: "idle",
      provider: "cpu",
      detail: "Worker active",
    });
    return w;
  } catch (err) {
    console.warn("[ExplorerBriefing] Failed to spawn worker:", err);
    return null;
  }
}

export function terminateBriefingWorker(): void {
  if (briefingWorker) {
    try {
      briefingWorker.terminate();
    } catch {
      // ignore
    }
    briefingWorker = null;
  }
  rejectAllPendingBriefingRpcs(new DOMException("Briefing worker unloaded", "AbortError"));
  updateComputeWorkerState("explorer-briefing", {
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Unloaded (memory freed)",
  });
}

registerComputeWorkerActions("explorer-briefing", {
  stop: () => terminateBriefingWorker(),
});

function runBriefingWorker(
  payload: Omit<BriefingWorkerRequest, "id">,
  signal?: AbortSignal
): Promise<BriefingWorkerResult> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  const w = getBriefingWorker();
  if (!w) {
    return Promise.reject(new Error("Web Worker is unavailable in this browser"));
  }
  const id = ++briefingRpcCounter;
  updateComputeWorkerState("explorer-briefing", {
    workerAlive: true,
    status: "running",
    provider: "cpu",
    detail: "Synthesizing feed briefing...",
  });

  const BRIEFING_WORKER_TIMEOUT_MS = 15_000;

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      pendingBriefingRejectors.delete(onForceReject);
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      w.removeEventListener("message", onMsg);
      w.removeEventListener("error", onErr);
      signal?.removeEventListener("abort", onAbort);
      if (briefingWorker === w && pendingBriefingRejectors.size === 0) {
        updateComputeWorkerState("explorer-briefing", {
          workerAlive: true,
          status: "idle",
          provider: "cpu",
          detail: "Worker idle",
        });
      }
    };

    const onForceReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException("Briefing aborted", "AbortError"));
    };

    const onErr = (ev: ErrorEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(ev.message || "Briefing worker crashed"));
    };

    const onMsg = (ev: MessageEvent<BriefingWorkerResponse>) => {
      const m = ev.data;
      if (!m || m.id !== id) return;
      if (settled) return;
      settled = true;
      cleanup();
      if (m.ok) {
        resolve(m.result);
      } else {
        reject(new Error("error" in m ? m.error : "Briefing synthesis failed"));
      }
    };

    pendingBriefingRejectors.add(onForceReject);
    timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Feed briefing worker timed out"));
    }, BRIEFING_WORKER_TIMEOUT_MS);

    signal?.addEventListener("abort", onAbort, { once: true });
    w.addEventListener("message", onMsg);
    w.addEventListener("error", onErr);
    w.postMessage({ id, ...payload } satisfies BriefingWorkerRequest);
  });
}

// ---------------------------------------------------------------------------
// In-Memory LRU Cache
// ---------------------------------------------------------------------------

const MAX_CACHE_ENTRIES = 24;
const briefingCache = new Map<string, ExplorerBriefingData>();

function setBriefingCache(cacheKey: string, data: ExplorerBriefingData): void {
  if (briefingCache.has(cacheKey)) {
    briefingCache.delete(cacheKey);
  }
  briefingCache.set(cacheKey, data);
  if (briefingCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = briefingCache.keys().next().value;
    if (oldestKey) briefingCache.delete(oldestKey);
  }
}

// ---------------------------------------------------------------------------
// Key / Text Extraction & Idle Scheduling Helpers
// ---------------------------------------------------------------------------

export function getStoredUserGeminiKey(): string {
  try {
    if (typeof localStorage === "undefined") return "";
    return (localStorage.getItem("gemini_api_key") || "").trim();
  } catch {
    return "";
  }
}

export async function getBriefingEngineCapabilities(): Promise<{
  userHasGeminiKey: boolean;
  serverHasGeminiKey: boolean;
  hasApiBackend: boolean;
  localNeuralCached: boolean;
  localNeuralApproxBytes: number;
}> {
  const userHasGeminiKey = getStoredUserGeminiKey().length > 0;
  const [backend, modelCache] = await Promise.all([
    probeApiBackend().catch(() => ({
      hasApiBackend: false,
      serverHasGeminiKey: false,
    })),
    inspectHotsEmbedModelCache().catch(() => ({
      isCached: false,
      partialBytes: 0,
      totalBytes: 118_000_000,
      approxBytes: 118_000_000,
    })),
  ]);

  return {
    userHasGeminiKey,
    serverHasGeminiKey: Boolean(backend.serverHasGeminiKey),
    hasApiBackend: Boolean(backend.hasApiBackend),
    localNeuralCached: Boolean(modelCache.isCached),
    localNeuralApproxBytes: modelCache.approxBytes || 118_000_000,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&laquo;/gi, "«")
    .replace(/&raquo;/gi, "»")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "…")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    });
}

function htmlToCleanPlainText(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  return decodeHtmlEntities(
    raw
      .replace(/\r\n?/g, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|blockquote|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseCompactMetricCount(val: unknown): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val !== "string" || !val.trim()) return 0;
  const cleaned = val.trim().replace(/,/g, "").toUpperCase();
  const match = cleaned.match(/^(\d+(?:\.\d+)?)([KMB])?$/);
  if (match) {
    const base = parseFloat(match[1]);
    const mult = match[2] === "B" ? 1e9 : match[2] === "M" ? 1e6 : match[2] === "K" ? 1e3 : 1;
    return Number.isFinite(base) ? Math.round(base * mult) : 0;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

// Telegram web-preview / scraper placeholder banners injected on unsupported or oversized media posts
const TELEGRAM_MEDIA_PLACEHOLDER_PATTERNS: RegExp[] = [
  /\bthis\s+(?:media|video|audio|photo|file|voice\s+message|document|sticker)\s+is\s+not\s+supported\s+in\s+your\s+browser\.?/gi,
  /\b(?:this\s+)?(?:media|video|audio|photo|file|document)\s+is\s+too\s+big\.?/gi,
  /\bplease\s+open\s+telegram\s+to\s+view\s+(?:this\s+)?(?:post|media|message|video|photo|file)\.?/gi,
  /\bopen\s+in\s+telegram\s+to\s+view\.?/gi,
  /\b(?:view|open)\s+in\s+telegram\.?/gi,
  /\bdownload\s+telegram\.?/gi,
  /\bif\s+you\s+have\s+telegram,\s+you\s+can\s+view\s+and\s+join\b[^\n]*/gi,
  /\bthis\s+(?:message|channel)\s+(?:couldn't|can't|cannot)\s+be\s+displayed\b[^\n]*/gi,
  /\bchannel\s+(?:photo|title)\s+(?:updated|changed|removed)\b/gi,
  /\bchannel\s+created\b/gi,
];

const MEANINGLESS_FILLER_RE =
  /^(?:hello|hi|hey|gm|gn|good\s+(?:morning|afternoon|evening|night)|welcome|thanks?|thank\s+you|thx|ok(?:ay)?|yes|no|wow|lol|lmao|haha+|hehe+|nice|cool|great|awesome|agreed|true|facts|repost|update|photo|video|image|audio|voice|file|link|link\s+in\s+bio|watch|listen|check\s+(?:this\s+)?out|read\s+more|subscribe|follow\s+us|join\s+us|pinned|forwarded|привет|здравствуйте|доброе\s+утро|добрый\s+(?:день|вечер)|спокойной\s+ночи|спасибо|ок|да|нет|ахах+|хах+|круто|класс|фото|видео|аудио|репост|подписаться|подписывайтесь|подпишись|читать\s+далее|подробнее|источник|реклама|大家好|早上好|早安|中午好|晚上好|晚安|谢谢|感谢|好的|哈哈+|呵呵+|牛逼?|厉害|不错|转发|转|视频|图片|语音|文件|点击关注|关注|订阅|广告|投稿|こんにちは|おはよう|こんばんは|ありがとう|動画|画像|写真)$/iu;

function stripTelegramPlaceholders(text: string): string {
  if (!text) return "";
  let out = text;
  for (const re of TELEGRAM_MEDIA_PLACEHOLDER_PATTERNS) {
    out = out.replace(re, " ");
  }
  return out
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Filters out meaningless posts before summarization (both local & Gemini):
 * - Media-only placeholders ("This media is not supported in your browser", etc.)
 * - Emoji-only, symbol-only, punctuation-only, bare URL / @handle / #hashtag-only posts
 * - Pure digits, timestamps, or repeated-character / keyboard-mash noise ("哈哈哈哈", "aaaaa", "....")
 * - Very short fragments, greetings, reactions, or trivial captions
 */
export function isMeaningfulBriefingPost(
  text: string,
  hasSubstantiveLinkPreview = false
): boolean {
  const cleaned = stripTelegramPlaceholders(text);
  if (!cleaned) return false;

  // Strip URLs, @handles, #hashtags, markdown formatting, emojis, symbols, and punctuation
  const withoutRefs = cleaned
    .replace(/https?:\/\/\S+|t\.me\/\S+|www\.\S+/gi, " ")
    .replace(/@[\p{L}\p{N}_]+/gu, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/[*_`~>|[\]()«»“”"'【】《》（）]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!withoutRefs) return false;

  // Reject pure greetings / reactions / trivial one-phrase filler
  const strippedPunctuation = withoutRefs.replace(/[^\p{L}\p{N}\s]/gu, "").trim();
  if (!strippedPunctuation) return false;
  if (MEANINGLESS_FILLER_RE.test(strippedPunctuation)) return false;

  const lettersOnly = withoutRefs.match(/\p{L}/gu) || [];
  if (lettersOnly.length === 0) return false;

  const cjkChars = withoutRefs.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/g) || [];
  const cjkCount = cjkChars.length;

  // Reject repeated-character gibberish / laughter spam (e.g. "哈哈哈哈哈", "ааааааа", "lololol")
  const uniqueLetters = new Set(lettersOnly.map((ch) => ch.toLowerCase())).size;
  if (cjkCount >= 4) {
    if (uniqueLetters < 4) return false;
    const minCjk = hasSubstantiveLinkPreview ? 8 : 10;
    return cjkCount >= minCjk;
  }

  // Non-CJK scripts (English, Russian, Spanish, Arabic, etc.)
  if (uniqueLetters < 5) return false;
  if (lettersOnly.length < 30 && uniqueLetters / lettersOnly.length < 0.22) return false;

  const letterWords = withoutRefs
    .split(/[^\p{L}\p{N}'’-]+/u)
    .filter((w) => w.length >= 2 && /\p{L}/u.test(w));

  const minWords = hasSubstantiveLinkPreview ? 3 : 4;
  const minLetters = hasSubstantiveLinkPreview ? 18 : 24;
  return letterWords.length >= minWords && lettersOnly.length >= minLetters;
}

function detectQuickLangHint(text: string): string {
  if (!text) return "en";
  if (/[\u3040-\u30ff]/.test(text)) return "ja";
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(text)) return "zh";
  if (/[\u0400-\u04ff]/.test(text)) return "ru";
  return "en";
}

export function extractPostPlainText(post: any): string {
  if (!post || typeof post !== "object") return "";
  // Explorer posts store main text in post.data.rawcontent / post.data.content
  const rawCandidate =
    post.data?.rawcontent ??
    post.data?.content ??
    post.data?.message ??
    post.data?.text ??
    post.data?.caption ??
    post.rawcontent ??
    post.content ??
    post.message ??
    post.text ??
    post.caption ??
    "";

  let text = "";
  if (typeof rawCandidate === "string") {
    text = stripTelegramPlaceholders(htmlToCleanPlainText(rawCandidate));
  } else if (rawCandidate && typeof rawCandidate === "object") {
    text = stripTelegramPlaceholders(
      htmlToCleanPlainText(rawCandidate.text || rawCandidate.caption || rawCandidate.content || "")
    );
  }

  const lp = post.data?.linkPreview || post.data?.link_preview || post.linkPreview;
  if (lp && typeof lp === "object") {
    const lpTitle =
      typeof lp.title === "string" ? stripTelegramPlaceholders(htmlToCleanPlainText(lp.title)) : "";
    const lpDesc =
      typeof lp.description === "string"
        ? stripTelegramPlaceholders(htmlToCleanPlainText(lp.description))
        : "";
    if (lpTitle && !text.includes(lpTitle)) {
      text = text ? `${text}\n${lpTitle}` : lpTitle;
    }
    if (lpDesc && text.length < 180 && !text.includes(lpDesc)) {
      text = text ? `${text}\n${lpDesc}` : lpDesc;
    }
  }

  return text.trim();
}

function quickContentHash(text: string): string {
  let h = 2166136261;
  const len = Math.min(text.length, 320);
  for (let i = 0; i < len; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `br_${(h >>> 0).toString(36)}_${text.length}`;
}

export function computePostsBriefingFingerprint(channelName: string, posts: any[]): string {
  if (!Array.isArray(posts) || posts.length === 0) return `${channelName}:0`;
  const firstKey = String(posts[0]?.key || posts[0]?.id || "0");
  const lastKey = String(posts[posts.length - 1]?.key || posts[posts.length - 1]?.id || "0");
  return `${channelName.toLowerCase()}:${posts.length}:${firstKey}:${lastKey}`;
}

/**
 * Defers heavy work until the browser has painted and reached an idle frame,
 * preventing any jank when switching channels or rendering Explorer feeds.
 */
export function waitForBrowserIdle(signal?: AbortSignal, timeoutMs = 450): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (idleId !== null && typeof cancelIdleCallback === "function") {
        cancelIdleCallback(idleId);
      }
      if (timerId !== null) clearTimeout(timerId);
      reject(new DOMException("Aborted", "AbortError"));
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    let idleId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    if (typeof requestIdleCallback === "function") {
      idleId = requestIdleCallback(() => done(), { timeout: timeoutMs });
    } else {
      timerId = setTimeout(() => done(), 120);
    }
  });
}

// ---------------------------------------------------------------------------
// Main Generation Pipeline
// ---------------------------------------------------------------------------

export async function generateExplorerBriefing(
  options: GenerateExplorerBriefingOptions
): Promise<ExplorerBriefingData> {
  const {
    channelName,
    channelTitle,
    posts,
    locale,
    engineChoice,
    forceRefresh = false,
    signal,
    onStageChange,
  } = options;

  const sampledPosts = Array.isArray(posts) ? posts.slice(0, 45) : [];
  const fingerprint = computePostsBriefingFingerprint(channelName, sampledPosts);

  const userGeminiKey = getStoredUserGeminiKey();
  const shouldUseGemini =
    engineChoice === "gemini" || (engineChoice === "auto" && userGeminiKey.length > 0);

  const resolvedModeKey = shouldUseGemini ? "gemini" : "local";
  const cacheKey = `${fingerprint}::${resolvedModeKey}::${locale}`;

  if (!forceRefresh) {
    const cached = briefingCache.get(cacheKey);
    if (cached) {
      return cached;
    }
  }

  // Always yield to the browser first so the Explorer feed & timeline paint smoothly
  onStageChange?.("idle-wait");
  await waitForBrowserIdle(signal, 400);
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  // Extract clean plain-text payloads once (fast linear pass, capped at 45 posts),
  // filtering out media placeholders, emoji-only posts, and short/meaningless chatter.
  const extracted = sampledPosts
    .map((p, index) => {
      const text = extractPostPlainText(p);
      const lp = p?.data?.linkPreview || p?.data?.link_preview || p?.linkPreview;
      const hasSubstantiveLinkPreview = Boolean(
        lp &&
          typeof lp === "object" &&
          ((typeof lp.title === "string" && lp.title.trim().length >= 12) ||
            (typeof lp.description === "string" && lp.description.trim().length >= 24))
      );
      const rawDate = p?.data?.date || p?.date;
      const dateMs = rawDate ? new Date(rawDate).getTime() : undefined;
      const views = parseCompactMetricCount(p?.data?.views ?? p?.views);
      const forwards = parseCompactMetricCount(p?.data?.forwards ?? p?.forwards);
      return {
        index,
        key: String(p?.key || p?.id || `post-${index}`),
        text,
        hasSubstantiveLinkPreview,
        langHint: detectQuickLangHint(text),
        dateIso: rawDate ? String(rawDate) : "",
        dateMs: Number.isFinite(dateMs) ? dateMs : undefined,
        views,
        forwards,
      };
    })
    .filter((item) => isMeaningfulBriefingPost(item.text, item.hasSubstantiveLinkPreview));

  const modelCacheInfo = await inspectHotsEmbedModelCache().catch(() => ({
    isCached: false,
    partialBytes: 0,
    totalBytes: 118_000_000,
    approxBytes: 118_000_000,
  }));

  if (extracted.length === 0) {
    return {
      headline: "",
      overview: "",
      keyTakeaways: [],
      dominantThemes: [],
      tone: "",
      engineUsed: shouldUseGemini
        ? "gemini-3.1-flash-lite"
        : modelCacheInfo.isCached
          ? "local-neural"
          : "local-fast",
      provider: null,
      postsAnalyzed: sampledPosts.length,
      substantivePostsCount: 0,
      generatedAt: Date.now(),
      fingerprint,
      localNeuralCached: Boolean(modelCacheInfo.isCached),
    };
  }

  const indexToKey = new Map<number, string>();
  for (const item of extracted) {
    indexToKey.set(item.index, item.key);
  }

  const mapTakeaways = (
    items: Array<BriefingTakeawayItem & { pointZh?: string; topicZh?: string }>
  ): ExplorerBriefingTakeaway[] =>
    items.map((item) => {
      const validIndices = (item.postIndices || []).filter((idx) => indexToKey.has(idx));
      return {
        point: item.point,
        pointZh: item.pointZh ? item.pointZh.trim() : undefined,
        topic: item.topic,
        topicZh: item.topicZh ? item.topicZh.trim() : undefined,
        postKeys: validIndices.map((idx) => indexToKey.get(idx)!),
        postNumbers: validIndices.map((idx) => idx + 1),
      };
    });

  // -------------------------------------------------------------------------
  // Path 1: Gemini 3.1 Flash Lite (server-side proxy)
  // -------------------------------------------------------------------------
  if (shouldUseGemini) {
    onStageChange?.("gemini");
    const response = await fetch("/api/gemini/briefing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        channelName,
        channelTitle,
        language: locale,
        apiKey: userGeminiKey || undefined,
        posts: extracted.map((item) => ({
          index: item.index,
          date: item.dateIso,
          views: item.views,
          forwards: item.forwards,
          text: item.text.slice(0, 600),
        })),
      }),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.briefing) {
      throw new Error(
        data?.error || `Gemini 3.1 Flash Lite request failed (${response.status})`
      );
    }

    const result: ExplorerBriefingData = {
      headline: data.briefing.headline || "",
      headlineZh: data.briefing.headlineZh || undefined,
      overview: data.briefing.overview || "",
      overviewZh: data.briefing.overviewZh || undefined,
      keyTakeaways: mapTakeaways(data.briefing.keyTakeaways || []),
      dominantThemes: Array.isArray(data.briefing.dominantThemes)
        ? data.briefing.dominantThemes
        : [],
      tone: data.briefing.tone || "",
      engineUsed: "gemini-3.1-flash-lite",
      provider: null,
      postsAnalyzed: sampledPosts.length,
      substantivePostsCount: extracted.length,
      generatedAt: Date.now(),
      fingerprint,
      localNeuralCached: Boolean(modelCacheInfo.isCached),
      cacheKey,
    };

    setBriefingCache(cacheKey, result);
    return result;
  }

  // -------------------------------------------------------------------------
  // Path 2: Local Cached Neural Model (MiniLM ONNX Web Worker) + Briefing Worker
  // -------------------------------------------------------------------------
  let vectorsByKey = new Map<string, Float32Array>();
  let usedNeuralVectors = false;
  let neuralProvider: "webgpu" | "wasm" | null = null;

  const shouldAttemptLocalNeural =
    modelCacheInfo.isCached && (forceRefresh || isWorkerAutoStartAllowed("hots-embed"));

  if (shouldAttemptLocalNeural) {
    try {
      onStageChange?.("embedding");
      const embedItems = extracted.map((item) => ({
        postKey: item.key,
        text: item.text.slice(0, 420),
        contentHash: quickContentHash(item.text),
        langHint: item.langHint,
      }));
      const embedRes = await embedBriefingItemsWithCachedModel(embedItems, signal, "auto");
      for (const entry of embedRes.vectors) {
        if (entry.vector && entry.vector.length > 0) {
          vectorsByKey.set(entry.postKey, entry.vector);
        }
      }
      usedNeuralVectors = vectorsByKey.size >= Math.max(2, Math.floor(extracted.length * 0.5));
      neuralProvider = embedRes.provider;
    } catch (err: any) {
      if (signal?.aborted || err?.name === "AbortError") {
        throw err;
      }
      // If cached neural worker hits a transient runtime issue or timeout, degrade gracefully to fast worker LexRank
      console.warn("[ExplorerBriefing] Cached neural embed skipped, using fast worker:", err);
      usedNeuralVectors = false;
    }
  }

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  onStageChange?.("synthesizing");
  const workerPosts: BriefingWorkerPostInput[] = extracted.map((item) => ({
    index: item.index,
    key: item.key,
    text: item.text.slice(0, 1200),
    dateMs: item.dateMs,
    views: item.views,
    forwards: item.forwards,
    vector: vectorsByKey.get(item.key),
  }));

  const workerResult = await runBriefingWorker(
    {
      channelTitle: channelTitle || channelName,
      locale,
      usedNeuralVectors,
      posts: workerPosts,
    },
    signal
  );

  const result: ExplorerBriefingData = {
    headline: workerResult.headline,
    overview: workerResult.overview,
    keyTakeaways: mapTakeaways(workerResult.keyTakeaways),
    dominantThemes: workerResult.dominantThemes,
    tone: workerResult.tone,
    engineUsed: usedNeuralVectors ? "local-neural" : "local-fast",
    provider: usedNeuralVectors ? neuralProvider : null,
    postsAnalyzed: sampledPosts.length,
    substantivePostsCount: workerResult.substantiveCount,
    generatedAt: Date.now(),
    fingerprint,
    localNeuralCached: Boolean(modelCacheInfo.isCached),
    cacheKey,
  };

  setBriefingCache(cacheKey, result);
  return result;
}

// ---------------------------------------------------------------------------
// Non-Chinese Detection & Non-Blocking Chinese Translation Pipeline
// ---------------------------------------------------------------------------

const briefingZhCache = new Map<string, string>();
const MAX_ZH_CACHE = 200;

function putZhCache(src: string, zh: string): void {
  if (briefingZhCache.has(src)) briefingZhCache.delete(src);
  briefingZhCache.set(src, zh);
  if (briefingZhCache.size > MAX_ZH_CACHE) {
    const oldest = briefingZhCache.keys().next().value;
    if (oldest) briefingZhCache.delete(oldest);
  }
}

/**
 * Returns true if the text is already written primarily in Chinese (Han script
 * without significant Japanese Kana). Returns false for English, Russian,
 * Japanese, Spanish, Arabic, Korean, etc., signaling it should be translated.
 */
export function isPrimarilyChinese(text: string | undefined | null): boolean {
  const clean = String(text || "")
    .replace(/https?:\/\/\S+/gi, "")
    .trim();
  if (!clean) return true;

  const hanMatches = clean.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g);
  const kanaMatches = clean.match(/[\u3040-\u30ff\u31f0-\u31ff]/g);
  const letterMatches = clean.match(/\p{L}/gu);

  const hanCount = hanMatches?.length || 0;
  const kanaCount = kanaMatches?.length || 0;
  const totalLetters = letterMatches?.length || 0;

  if (totalLetters === 0) return true;
  // Japanese text mixes Kanji (Han) with Kana -> not Chinese, should translate
  if (kanaCount >= 2 || (kanaCount >= 1 && kanaCount / totalLetters >= 0.08)) {
    return false;
  }
  return hanCount >= 2 && hanCount / totalLetters >= 0.4;
}

export function shouldDisplayChineseTranslation(
  original: string | undefined | null,
  translated: string | undefined | null
): boolean {
  const orig = String(original || "").trim();
  const zh = String(translated || "").trim();
  if (!orig || !zh) return false;
  if (isPrimarilyChinese(orig)) return false;
  if (orig.toLowerCase() === zh.toLowerCase()) return false;
  return true;
}

export function briefingNeedsChineseTranslation(data: ExplorerBriefingData | null): boolean {
  if (!data || data.substantivePostsCount === 0) return false;
  if (data.headline && !isPrimarilyChinese(data.headline) && !data.headlineZh) return true;
  if (
    data.overview &&
    data.overview !== data.headline &&
    !isPrimarilyChinese(data.overview) &&
    !data.overviewZh
  ) {
    return true;
  }
  for (const item of data.keyTakeaways) {
    if (item.point && !isPrimarilyChinese(item.point) && !item.pointZh) return true;
    if (item.topic && !isPrimarilyChinese(item.topic) && !item.topicZh) return true;
  }
  return false;
}

async function translateTextsBatchToChinese(
  texts: string[],
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const unique = Array.from(new Set(texts.map((t) => t.trim()).filter(Boolean)));
  const result: Record<string, string> = {};
  const missing: string[] = [];

  for (const t of unique) {
    const cached = briefingZhCache.get(t);
    if (cached) {
      result[t] = cached;
    } else {
      missing.push(t);
    }
  }

  if (missing.length === 0) return result;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  // Tier 1: Server-side /api/translate-titles (uses Gemini 3.1 Flash Lite + GTX/MyMemory fallback)
  try {
    const backendCap = await probeApiBackend().catch(() => ({
      hasApiBackend: false,
      serverHasGeminiKey: false,
    }));
    if (backendCap.hasApiBackend) {
      const userKey = getStoredUserGeminiKey();
      const res = await fetch("/api/translate-titles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          titles: missing,
          apiKey: userKey || undefined,
        }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const map = data?.translations || {};
        for (const [k, v] of Object.entries(map)) {
          if (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== k.toLowerCase()) {
            result[k] = v.trim();
            putZhCache(k, v.trim());
          }
        }
      }
    }
  } catch (err: any) {
    if (signal?.aborted || err?.name === "AbortError") throw err;
  }

  // Tier 2: Direct client-side fallback (bounded concurrency = 3) for any remaining strings
  const remaining = missing.filter((t) => !result[t]);
  if (remaining.length > 0) {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, remaining.length) }, async () => {
      while (cursor < remaining.length) {
        if (signal?.aborted) return;
        const text = remaining[cursor++];
        if (!text) break;
        try {
          const gUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(text)}`;
          const gRes = await fetch(gUrl, { signal });
          if (gRes.ok) {
            const gData = await gRes.json();
            if (Array.isArray(gData) && Array.isArray(gData[0])) {
              const tr = gData[0].map((part: any) => part?.[0] || "").join("").trim();
              if (tr && tr.toLowerCase() !== text.toLowerCase()) {
                result[text] = tr;
                putZhCache(text, tr);
                continue;
              }
            }
          }
        } catch (err: any) {
          if (signal?.aborted || err?.name === "AbortError") return;
        }

        try {
          const langPair = /^[A-Za-z0-9\s.,:;!?'"()[\]{}\-_/&%$#@+=*]+$/.test(text)
            ? "en|zh-CN"
            : "autodetect|zh-CN";
          const mUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=${encodeURIComponent(langPair)}`;
          const mRes = await fetch(mUrl, { signal });
          if (mRes.ok) {
            const mData = await mRes.json();
            const tr = mData?.responseData?.translatedText;
            if (
              typeof tr === "string" &&
              tr.trim() &&
              !tr.includes("MYMEMORY WARNING") &&
              tr.trim().toLowerCase() !== text.toLowerCase()
            ) {
              result[text] = tr.trim();
              putZhCache(text, tr.trim());
            }
          }
        } catch (err: any) {
          if (signal?.aborted || err?.name === "AbortError") return;
        }
      }
    });
    await Promise.all(workers);
  }

  return result;
}

export async function translateBriefingToChineseIfNeeded(
  data: ExplorerBriefingData,
  signal?: AbortSignal
): Promise<ExplorerBriefingData> {
  if (!briefingNeedsChineseTranslation(data)) {
    return data;
  }

  const toTranslate: string[] = [];
  if (data.headline && !isPrimarilyChinese(data.headline) && !data.headlineZh) {
    toTranslate.push(data.headline);
  }
  if (
    data.overview &&
    data.overview !== data.headline &&
    !isPrimarilyChinese(data.overview) &&
    !data.overviewZh
  ) {
    toTranslate.push(data.overview);
  }
  for (const item of data.keyTakeaways) {
    if (item.point && !isPrimarilyChinese(item.point) && !item.pointZh) {
      toTranslate.push(item.point);
    }
    if (item.topic && !isPrimarilyChinese(item.topic) && !item.topicZh) {
      toTranslate.push(item.topic);
    }
  }

  if (toTranslate.length === 0) return data;

  const translations = await translateTextsBatchToChinese(toTranslate, signal);
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const updated: ExplorerBriefingData = {
    ...data,
    headlineZh:
      data.headlineZh ||
      (data.headline && !isPrimarilyChinese(data.headline)
        ? translations[data.headline]
        : undefined),
    overviewZh:
      data.overviewZh ||
      (data.overview && data.overview !== data.headline && !isPrimarilyChinese(data.overview)
        ? translations[data.overview]
        : undefined),
    keyTakeaways: data.keyTakeaways.map((item) => ({
      ...item,
      pointZh:
        item.pointZh ||
        (item.point && !isPrimarilyChinese(item.point) ? translations[item.point] : undefined),
      topicZh:
        item.topicZh ||
        (item.topic && !isPrimarilyChinese(item.topic) ? translations[item.topic] : undefined),
    })),
  };

  if (updated.cacheKey) {
    setBriefingCache(updated.cacheKey, updated);
  }
  return updated;
}

export async function warmupBriefingLocalNeuralModel(
  onProgress?: (percent: number, message: string) => void
): Promise<{ provider: "webgpu" | "wasm"; cached: boolean }> {
  return warmupHotsEmbedModel("auto", (p) => {
    onProgress?.(Math.max(0, Math.min(100, Math.round(p.percent || 0))), p.message || "");
  });
}

export function abortBriefingModelDownload(): void {
  abortHotsEmbedWorker();
}
