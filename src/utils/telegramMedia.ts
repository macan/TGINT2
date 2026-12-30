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

export const getRawPostDocuments = (post: any): any[] => {
  if (!post?.data) return [];
  if (Array.isArray(post.data.documents)) return post.data.documents;
  if (post.data.document && typeof post.data.document === "object") {
    return [post.data.document];
  }
  return [];
};

export const hasVideoDocument = (post: any): boolean => {
  const docs = getRawPostDocuments(post);
  if (docs.length === 0) return false;
  return docs.some(
    (doc) =>
      typeof doc?.mime_type === "string" && doc.mime_type.startsWith("video/")
  );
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
  if (typeof firstMime !== "string" || !firstMime.startsWith("image/")) {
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
 * Called from `<source @error>` inside `<video>` elements.
 * When `telegram-doc/{POST_ID}` fails to load, record the fallback to `telegram-video/{POST_ID}-0`
 * so document links and future modals immediately use the working video endpoint.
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
    if (videoExists === true) {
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
  const hasVideos = Array.isArray(post?.data?.videos) && post.data.videos.length > 0;
  if ((hasVideos && hasVideoDocument(post)) || (!hasVideos && hasVideoDocument(post))) {
    return `${getTelegramDocUrl(postKey)}#t=0.1`;
  }
  return `${getTelegramVideoUrl(postKey, 0)}#t=0.1`;
};

/**
 * Returns ordered candidate `<source>` URLs for `<video>` elements.
 * When a post has a video `.documents` entry (or `.documents` resolved to video),
 * returns `[telegram-doc/{POST_ID}#t=0.1, telegram-video/{POST_ID}-0#t=0.1]` unless
 * already confirmed as `"video"`, in which case it returns `[telegram-video/{POST_ID}-0#t=0.1]`.
 *
 * Uses non-reactive `resolvedDocMirror` so an already-mounted `<video>` keeps stable
 * `<source>` children while the browser natively falls through from source #1 to source #2.
 */
export const getPostVideoSources = (post: any): Array<{ src: string; type: string }> => {
  const postKey = post?.key;
  if (!postKey) return [];

  const videoUrl = `${getTelegramVideoUrl(postKey, 0)}#t=0.1`;
  const docUrl = `${getTelegramDocUrl(postKey)}#t=0.1`;
  const docs = getRawPostDocuments(post);
  const videoDoc = docs.find(
    (doc) => typeof doc?.mime_type === "string" && doc.mime_type.startsWith("video/")
  );
  const docMime =
    typeof videoDoc?.mime_type === "string" && videoDoc.mime_type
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
          mimeType.startsWith("video/") ||
          mimeType.startsWith("image/") ||
          mimeType === "application/pdf")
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
