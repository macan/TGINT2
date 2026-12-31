/**
 * Reactive Telegram document & video media URL resolver.
 *
 * Some scraped Telegram posts have a non-empty `.documents` field whose media
 * was already stored under `/api/v1/v/telegram-video/{POST_ID}-0` rather than
 * `/api/v1/v/telegram-doc/{POST_ID}`. This module provides:
 *   1. Ordered `<video>` `<source>` lists so browsers natively fall back from
 *      `telegram-doc/{POST_ID}` to `telegram-video/{POST_ID}-0`.
 *   2. A shared reactive resolution map + throttled lightweight HTTP probe
 *      (`HEAD` with aborted-`GET` fallback) so document links (`<a :href>`),
 *      document images, and video players automatically switch to
 *      `telegram-video/{POST_ID}-0` whenever `telegram-doc/{POST_ID}` is missing.
 */

import { reactive } from "vue";

export const TELEGRAM_DOC_BASE = "https://i.gogingko.net/api/v1/v/telegram-doc";
export const TELEGRAM_VIDEO_BASE = "https://i.gogingko.net/api/v1/v/telegram-video";

export type ResolvedDocTarget = "doc" | "video";

export interface ResolvedPostDocument {
  title: string;
  url: string;
  fallbackUrl: string;
  mimeType: string;
  isResolvedToVideo: boolean;
}

// Reactive map: postKey -> "doc" (telegram-doc exists) | "video" (fell back to telegram-video/{key}-0)
export const resolvedDocMediaMap = reactive<Record<string, ResolvedDocTarget>>({});

// Non-reactive mirror for reading current status inside <video> <source> lists
// without mutating existing mounted <source> children mid-playback.
const resolvedDocMirror = new Map<string, ResolvedDocTarget>();

const inFlightProbes = new Map<string, Promise<ResolvedDocTarget>>();
const queuedProbeKeys = new Set<string>();
const probeQueue: Array<{
  postKey: string;
  resolve: (target: ResolvedDocTarget) => void;
}> = [];

const MAX_CONCURRENT_PROBES = 4;
const PROBE_TIMEOUT_MS = 8000;

let activeProbeCount = 0;
let headUnsupported = false;

export const getTelegramDocUrl = (postKey: string): string =>
  `${TELEGRAM_DOC_BASE}/${postKey}`;

export const getTelegramVideoUrl = (postKey: string, index = 0): string =>
  `${TELEGRAM_VIDEO_BASE}/${postKey}-${index}`;

const isVideoMimeType = (mime: unknown): boolean => {
  if (typeof mime !== "string") return false;
  const normalized = mime.trim().toLowerCase();
  return normalized === "video" || normalized.startsWith("video/");
};

const isImageMimeType = (mime: unknown): boolean => {
  if (typeof mime !== "string") return false;
  const normalized = mime.trim().toLowerCase();
  return normalized === "image" || normalized.startsWith("image/");
};

export const getRawPostDocuments = (post: any): any[] => {
  if (!post || typeof post !== "object") return [];
  const data = post.data && typeof post.data === "object" ? post.data : post;

  if (Array.isArray(data.documents) && data.documents.length > 0) {
    return data.documents;
  }
  if (data.documents && typeof data.documents === "object" && !Array.isArray(data.documents)) {
    return [data.documents];
  }
  if (Array.isArray(data.document) && data.document.length > 0) {
    return data.document;
  }
  if (data.document && typeof data.document === "object" && !Array.isArray(data.document)) {
    return [data.document];
  }
  return [];
};

export const hasVideoDocument = (post: any): boolean => {
  const docs = getRawPostDocuments(post);
  if (docs.length === 0) return false;
  return docs.some((doc) => isVideoMimeType(doc?.mime_type));
};

export const isTelegramDocResolvedToVideo = (postKey?: string): boolean => {
  if (!postKey) return false;
  return resolvedDocMediaMap[postKey] === "video";
};

export const peekTelegramDocResolution = (
  postKey?: string
): ResolvedDocTarget | undefined => {
  if (!postKey) return undefined;
  return resolvedDocMirror.get(postKey);
};

export const hasImageDocument = (post: any): boolean => {
  const docs = getRawPostDocuments(post);
  if (docs.length === 0) return false;
  const firstMime = docs[0]?.mime_type;
  if (!isImageMimeType(firstMime)) {
    return false;
  }
  // If telegram-doc was confirmed missing and saved as telegram-video, render video instead of broken <img>
  if (post?.key && resolvedDocMediaMap[post.key] === "video") {
    return false;
  }
  return true;
};

export const hasPostVideo = (post: any): boolean => {
  if (!post?.key) return false;
  if (Array.isArray(post.data?.videos) && post.data.videos.length > 0) {
    return true;
  }
  if (hasVideoDocument(post)) {
    return true;
  }
  const docs = getRawPostDocuments(post);
  if (docs.length > 0 && resolvedDocMediaMap[post.key] === "video") {
    return true;
  }
  return false;
};

const setResolvedTarget = (postKey: string, target: ResolvedDocTarget): void => {
  if (!postKey) return;
  resolvedDocMirror.set(postKey, target);
  if (resolvedDocMediaMap[postKey] !== target) {
    resolvedDocMediaMap[postKey] = target;
  }
};

export const markTelegramDocFallbackToVideo = (postKey?: string): void => {
  if (!postKey) return;
  setResolvedTarget(postKey, "video");
};

export const markTelegramDocAvailable = (postKey?: string): void => {
  if (!postKey) return;
  setResolvedTarget(postKey, "doc");
};

export const extractPostKeyFromTelegramDocUrl = (url: string): string | null => {
  if (!url) return null;
  const marker = "/telegram-doc/";
  const idx = url.indexOf(marker);
  if (idx === -1) return null;
  const tail = url.slice(idx + marker.length);
  const clean = tail.split(/[?#]/)[0];
  return clean || null;
};

/**
 * Called from `<video @error>` when using `<video :src="getResolvedVideoUrl(post)">`.
 * If `telegram-doc/{POST_ID}` fails (e.g. HTTP 404 because tgb skipped saving to telegram-doc
 * when telegram-video/{POST_ID}-0 already existed), this immediately switches the reactive
 * resolution map and reloads the video player with `/api/v1/v/telegram-video/{POST_ID}-0#t=0.1`.
 */
export const handleTelegramVideoError = (
  event: Event,
  postKey?: string
): boolean => {
  const videoEl = (event?.currentTarget || event?.target) as HTMLVideoElement | null;
  const failedSrc =
    videoEl?.currentSrc || videoEl?.getAttribute?.("src") || "";

  if (!failedSrc.includes("/telegram-doc/")) {
    return false;
  }

  const resolvedPostKey =
    (postKey ? String(postKey) : "") ||
    extractPostKeyFromTelegramDocUrl(failedSrc) ||
    "";
  if (!resolvedPostKey) return false;

  if (videoEl?.dataset?.tgVideoFallbackKey === resolvedPostKey) {
    return false;
  }
  if (videoEl?.dataset) {
    videoEl.dataset.tgVideoFallbackKey = resolvedPostKey;
  }

  const fallbackUrl = `${getTelegramVideoUrl(resolvedPostKey, 0)}#t=0.1`;
  const shouldResumePlay = Boolean(videoEl && !videoEl.paused);

  markTelegramDocFallbackToVideo(resolvedPostKey);

  if (videoEl) {
    const ensureVideoReloaded = () => {
      if (!videoEl.isConnected) return;
      const currentAttrSrc = videoEl.getAttribute("src") || "";
      if (!currentAttrSrc.includes("/telegram-video/")) {
        videoEl.setAttribute("src", fallbackUrl);
        videoEl.load();
      } else if (
        videoEl.error ||
        videoEl.networkState === 3 /* NETWORK_NO_SOURCE */
      ) {
        videoEl.load();
      }
      if (shouldResumePlay) {
        const playResult = videoEl.play?.();
        if (playResult && typeof playResult.catch === "function") {
          playResult.catch(() => {});
        }
      }
    };

    if (typeof queueMicrotask === "function") {
      queueMicrotask(() => setTimeout(ensureVideoReloaded, 0));
    } else {
      setTimeout(ensureVideoReloaded, 0);
    }
  }

  return true;
};

/**
 * Backward-compatible helper for `<source @error>` inside `<video>` elements.
 */
export const handleTelegramVideoSourceError = (
  postKey?: string,
  failedSrc?: string
): void => {
  if (!postKey || !failedSrc) return;
  if (failedSrc.includes("/telegram-doc/")) {
    markTelegramDocFallbackToVideo(postKey);
  }
};

async function probeUrlExists(url: string): Promise<boolean | null> {
  if (typeof fetch !== "function") return null;

  // 1. Try lightweight CORS-safelisted HEAD first (zero body bytes)
  if (!headUnsupported) {
    const headController = new AbortController();
    const headTimer = setTimeout(() => headController.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: "HEAD",
        signal: headController.signal,
      });
      clearTimeout(headTimer);
      if (res.ok) return true;
      if (res.status === 404 || res.status === 410) return false;
      if (res.status === 405 || res.status === 501) {
        headUnsupported = true;
      } else if (res.status >= 400 && res.status < 500) {
        return false;
      } else {
        return null;
      }
    } catch {
      clearTimeout(headTimer);
      // Fall through to aborted GET in case server rejects HEAD on CORS
    }
  }

  // 2. Fallback: plain CORS-safelisted GET, immediately cancel/abort once headers arrive
  const getController = new AbortController();
  const getTimer = setTimeout(() => getController.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "GET",
      signal: getController.signal,
    });
    clearTimeout(getTimer);
    const ok = res.ok;
    const status = res.status;
    try {
      await res.body?.cancel();
    } catch {
      // ignore cancel errors
    }
    getController.abort();
    if (ok) return true;
    if (status === 404 || status === 410 || (status >= 400 && status < 500)) {
      return false;
    }
    return null;
  } catch {
    clearTimeout(getTimer);
    return null;
  }
}

async function runSingleDocProbe(postKey: string): Promise<ResolvedDocTarget> {
  const existing = resolvedDocMirror.get(postKey);
  if (existing) return existing;

  const docExists = await probeUrlExists(getTelegramDocUrl(postKey));
  if (docExists === true) {
    setResolvedTarget(postKey, "doc");
    return "doc";
  }

  if (docExists === false) {
    const videoExists = await probeUrlExists(getTelegramVideoUrl(postKey, 0));
    if (videoExists !== false) {
      setResolvedTarget(postKey, "video");
      return "video";
    }
  }

  setResolvedTarget(postKey, "doc");
  return "doc";
}

function drainProbeQueue(): void {
  while (activeProbeCount < MAX_CONCURRENT_PROBES && probeQueue.length > 0) {
    const job = probeQueue.shift()!;
    queuedProbeKeys.delete(job.postKey);

    const existing = resolvedDocMirror.get(job.postKey);
    if (existing) {
      job.resolve(existing);
      continue;
    }

    activeProbeCount += 1;
    runSingleDocProbe(job.postKey)
      .then((target) => {
        job.resolve(target);
      })
      .catch(() => {
        setResolvedTarget(job.postKey, "doc");
        job.resolve("doc");
      })
      .finally(() => {
        activeProbeCount -= 1;
        inFlightProbes.delete(job.postKey);
        drainProbeQueue();
      });
  }
}

/**
 * Schedules a deduplicated, concurrency-limited probe to verify whether
 * `telegram-doc/{postKey}` exists or should fall back to `telegram-video/{postKey}-0`.
 */
export const probeTelegramDocMedia = (
  postKey?: string
): Promise<ResolvedDocTarget> => {
  if (!postKey) return Promise.resolve("doc");
  const existing = resolvedDocMirror.get(postKey);
  if (existing) return Promise.resolve(existing);

  const inFlight = inFlightProbes.get(postKey);
  if (inFlight) return inFlight;

  const promise = new Promise<ResolvedDocTarget>((resolve) => {
    if (!queuedProbeKeys.has(postKey)) {
      queuedProbeKeys.add(postKey);
      probeQueue.push({ postKey, resolve });
    }
    queueMicrotask(() => {
      drainProbeQueue();
    });
  });

  inFlightProbes.set(postKey, promise);
  return promise;
};

/**
 * Returns the primary video URL for a post (backward-compatible string helper).
 * Automatically returns `telegram-video/{POST_ID}-0#t=0.1` once `telegram-doc/{POST_ID}`
 * is known to be missing.
 */
export const getResolvedVideoUrl = (post: any): string => {
  const postKey = post?.key;
  if (!postKey) return "";
  const docTarget = resolvedDocMediaMap[postKey];
  if (docTarget === "video") {
    return `${getTelegramVideoUrl(postKey, 0)}#t=0.1`;
  }
  if (hasVideoDocument(post)) {
    return `${getTelegramDocUrl(postKey)}#t=0.1`;
  }
  return `${getTelegramVideoUrl(postKey, 0)}#t=0.1`;
};

/**
 * Returns ordered candidate `<source>` URLs for `<video>` elements.
 * Prefer binding `<video :src="getResolvedVideoUrl(post)" @error="handleTelegramVideoError($event, post.key)">`
 * so 404 fallback cleanly reloads the video player without mutating `<source>` children mid-load.
 */
export const getPostVideoSources = (post: any): Array<{ src: string; type: string }> => {
  const postKey = post?.key;
  if (!postKey) return [];

  const videoUrl = `${getTelegramVideoUrl(postKey, 0)}#t=0.1`;
  const docUrl = `${getTelegramDocUrl(postKey)}#t=0.1`;
  const docs = getRawPostDocuments(post);
  const videoDoc = docs.find((doc) => isVideoMimeType(doc?.mime_type));
  const docMime =
    typeof videoDoc?.mime_type === "string" && videoDoc.mime_type.includes("/")
      ? videoDoc.mime_type
      : "video/mp4";

  const resolved = resolvedDocMirror.get(postKey);
  if (resolved === "video") {
    return [{ src: videoUrl, type: "video/mp4" }];
  }

  if (videoDoc) {
    return [
      { src: docUrl, type: docMime },
      { src: videoUrl, type: "video/mp4" },
    ];
  }

  return [{ src: videoUrl, type: "video/mp4" }];
};

/**
 * Returns the resolved list of document cards for a post.
 * Reads `resolvedDocMediaMap[post.key]` reactively and schedules a lightweight
 * background probe when unresolved so `<a :href="doc.url">` automatically switches
 * from `telegram-doc/{POST_ID}` to `telegram-video/{POST_ID}-0` when needed.
 */
export const getResolvedPostDocuments = (post: any): ResolvedPostDocument[] => {
  const docs = getRawPostDocuments(post);
  if (docs.length === 0) return [];

  const postKey = post?.key ? String(post.key) : "";
  const resolved = postKey ? resolvedDocMediaMap[postKey] : undefined;
  const docUrl = postKey ? getTelegramDocUrl(postKey) : "";
  const videoUrl = postKey ? getTelegramVideoUrl(postKey, 0) : "";

  let shouldProbe = false;

  const items = docs.map((document: any) => {
    const fileName = document?.attributes?.find(
      (attr: any) => attr?._ === "DocumentAttributeFilename"
    )?.file_name;
    const mimeType =
      typeof document?.mime_type === "string" ? document.mime_type : "";
    const title =
      fileName ||
      `${document?.title || ""}${document?.extra ? " " + document.extra : ""}`.trim() ||
      "Document";

    const hasMediaLink = Boolean(
      postKey &&
        (fileName ||
          isVideoMimeType(mimeType) ||
          isImageMimeType(mimeType) ||
          mimeType.trim().toLowerCase() === "application/pdf")
    );

    if (hasMediaLink && !resolved) {
      shouldProbe = true;
    }

    const isResolvedToVideo = hasMediaLink && resolved === "video";
    const url = !hasMediaLink ? "" : isResolvedToVideo ? videoUrl : docUrl;

    return {
      title,
      url,
      fallbackUrl: hasMediaLink ? videoUrl : "",
      mimeType,
      isResolvedToVideo,
    };
  });

  if (shouldProbe && postKey && typeof window !== "undefined") {
    void probeTelegramDocMedia(postKey);
  }

  return items;
};
