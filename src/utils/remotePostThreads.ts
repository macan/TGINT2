/**
 * Server-Backed Post Threads Lookup & Linked-Group Comment Post Fetcher
 *
 * - Thread Lookup API:
 *     POST https://tg-hots-mc.gogingko.net/api/v1/threads/lookup
 *     Always sends `resolve_comment: false` so parent channel post IDs match
 *     strictly on `input_post_id` without colliding with linked-group `top_msg_id`
 *     or `comment_id` values.
 *
 * - Comment Content Fetcher:
 *     GET https://i.gogingko.net/api/v1/v/telegram-post/{group_username}.{comment_id}
 *     Fetches individual comment post records from the linked discussion group
 *     using bounded concurrency, in-memory TTL caching, and graceful 404 handling.
 */

export const POST_THREADS_API_ORIGIN = "https://tg-hots-mc.gogingko.net";
export const TELEGRAM_POST_API_BASE = "https://i.gogingko.net/api/v1/v/telegram-post";
export const TELEGRAM_PHOTO_API_BASE = "https://i.gogingko.net/api/v1/v/telegram-photo";
export const TELEGRAM_VIDEO_API_BASE = "https://i.gogingko.net/api/v1/v/telegram-video";
export const TELEGRAM_DOC_API_BASE = "https://i.gogingko.net/api/v1/v/telegram-doc";

export interface PostThreadRecord {
  target?: string;
  input_post_id: number;
  top_msg_id?: number | null;
  discussion_url?: string;
  available?: boolean;
  chat_id?: string;
  group_telegram_id?: string;
  linked_group_matched?: boolean;
  group_username?: string;
  group_has_username?: boolean;
  group_title?: string;
  group_url?: string;
  parent_channel_key?: string;
  parent_channel_title?: string;
  comments_cnt: number;
  comment_ids: number[];
  thread_post_ids?: number[];
  error?: string;
  updated_at?: number;
}

export interface PostThreadBatchLookupItem {
  target?: string;
  chat?: string;
  post_id: number;
  found: boolean;
  matched_by?: "input_post_id" | "top_msg_id" | "comment_id" | null;
  thread: PostThreadRecord | null;
}

export interface PostThreadBatchLookupResponse {
  requested: number;
  found: number;
  missing: number;
  items: PostThreadBatchLookupItem[];
}

export type CommentFetchStatus = "loaded" | "not_found" | "error";

export interface CommentReactionItem {
  emoji: string;
  count: number;
}

export interface CommentLinkPreview {
  title: string;
  description: string;
  siteName: string;
  url: string;
}

export interface CommentPhotoItem {
  index: number;
  url: string;
}

export interface CommentVideoItem {
  index: number;
  url: string;
  fallbackUrl?: string;
  mimeType: string;
}

export interface FetchedCommentPost {
  commentId: number;
  postKey: string;
  groupUsername: string;
  status: CommentFetchStatus;
  author: string;
  authorHandle: string;
  authorUrl: string;
  date: string;
  content: string;
  url: string;
  replyTargetId: number | null;
  replyPreviewText: string;
  photos: CommentPhotoItem[];
  videos: CommentVideoItem[];
  videoCount: number;
  documentCount: number;
  documentNames: string[];
  linkPreview: CommentLinkPreview | null;
  reactions: CommentReactionItem[];
  raw?: Record<string, any> | null;
}

const THREAD_CACHE_TTL_MS = 10 * 60 * 1000;
const THREAD_CACHE_MAX_ENTRIES = 2500;
const COMMENT_CACHE_TTL_MS = 15 * 60 * 1000;
const COMMENT_CACHE_MAX_ENTRIES = 1500;
const THREAD_BATCH_CHUNK_SIZE = 100;
const DEFAULT_THREAD_TIMEOUT_MS = 9000;
const DEFAULT_COMMENT_TIMEOUT_MS = 8000;

interface ThreadCacheEntry {
  thread: PostThreadRecord | null;
  expiresAt: number;
}

interface CommentCacheEntry {
  post: FetchedCommentPost;
  expiresAt: number;
}

const threadCache = new Map<string, ThreadCacheEntry>();
const commentCache = new Map<string, CommentCacheEntry>();

function cleanChatName(raw: string): string {
  let value = String(raw || "").trim();
  if (!value) return "";
  value = value
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\/s\//i, "")
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@+/, "");
  const slashIdx = value.indexOf("/");
  if (slashIdx !== -1) value = value.slice(0, slashIdx);
  const queryIdx = value.indexOf("?");
  if (queryIdx !== -1) value = value.slice(0, queryIdx);
  return value.trim();
}

function threadCacheKey(chat: string, postId: number): string {
  return `${cleanChatName(chat).toLowerCase()}:${postId}`;
}

function commentCacheKey(groupUsername: string, commentId: number): string {
  return `${cleanChatName(groupUsername).toLowerCase()}.${commentId}`;
}

function pruneMapIfNeeded<K, V extends { expiresAt: number }>(
  map: Map<K, V>,
  maxEntries: number
): void {
  if (map.size <= maxEntries) return;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (v.expiresAt <= now) map.delete(k);
  }
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function extractPostNumericId(post: any): number | null {
  if (!post || typeof post !== "object") return null;

  if (typeof post.key === "string" && post.key.includes(".")) {
    const lastPart = post.key.split(".").pop()?.trim() || "";
    if (/^\d+$/.test(lastPart)) {
      const n = Number(lastPart);
      if (Number.isSafeInteger(n) && n > 0) return n;
    }
  }

  const candidateUrls = [post.url, post.link, post.data?.url];
  for (const rawUrl of candidateUrls) {
    if (typeof rawUrl !== "string") continue;
    const match = rawUrl.match(/\/(\d+)(?:[/?#]|$)/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n) && n > 0) return n;
    }
  }

  return null;
}

export function hasThreadComments(thread: PostThreadRecord | null | undefined): boolean {
  if (!thread) return false;
  const idsCount = Array.isArray(thread.comment_ids) ? thread.comment_ids.length : 0;
  return idsCount > 0 || Number(thread.comments_cnt || 0) > 0;
}

export function resolveThreadGroupUsername(
  thread: PostThreadRecord | null | undefined,
  fallbackGroupUsername?: string
): string {
  const fromThread = cleanChatName(thread?.group_username || "");
  if (fromThread && !/^-?\d+$/.test(fromThread)) {
    return fromThread;
  }
  const fromGroupUrl = cleanChatName(thread?.group_url || "");
  if (fromGroupUrl && !/^-?\d+$/.test(fromGroupUrl) && !fromGroupUrl.startsWith("+")) {
    return fromGroupUrl;
  }
  const fromFallback = cleanChatName(fallbackGroupUsername || "");
  if (fromFallback && !/^-?\d+$/.test(fromFallback) && !fromFallback.startsWith("+")) {
    return fromFallback;
  }
  return "";
}

function createTimedSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

/**
 * Batch-lookup thread metadata for parent channel posts via
 * POST https://tg-hots-mc.gogingko.net/api/v1/threads/lookup
 *
 * Returns a Map<post_id, PostThreadRecord> containing only posts that have
 * an indexed thread record with comments.
 */
export async function lookupPostThreadsBatch(
  chat: string,
  postIds: number[],
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<Map<number, PostThreadRecord>> {
  const result = new Map<number, PostThreadRecord>();
  const normalizedChat = cleanChatName(chat);
  if (!normalizedChat || !Array.isArray(postIds) || postIds.length === 0) {
    return result;
  }

  const uniqueIds: number[] = [];
  const seen = new Set<number>();
  const now = Date.now();
  const toFetch: number[] = [];

  for (const rawId of postIds) {
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    uniqueIds.push(id);

    const cached = threadCache.get(threadCacheKey(normalizedChat, id));
    if (cached && cached.expiresAt > now) {
      if (cached.thread && hasThreadComments(cached.thread)) {
        result.set(id, cached.thread);
      }
    } else {
      toFetch.push(id);
    }
  }

  if (toFetch.length === 0) {
    return result;
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_THREAD_TIMEOUT_MS;

  for (let offset = 0; offset < toFetch.length; offset += THREAD_BATCH_CHUNK_SIZE) {
    if (options?.signal?.aborted) break;
    const chunk = toFetch.slice(offset, offset + THREAD_BATCH_CHUNK_SIZE);
    const { signal, cleanup } = createTimedSignal(options?.signal, timeoutMs);

    try {
      const response = await fetch(`${POST_THREADS_API_ORIGIN}/api/v1/threads/lookup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          chat: normalizedChat,
          post_ids: chunk,
          resolve_comment: false,
        }),
        signal,
      });

      if (!response.ok) {
        continue;
      }

      const payload = (await response.json()) as PostThreadBatchLookupResponse;
      const items = Array.isArray(payload?.items) ? payload.items : [];
      const expiresAt = Date.now() + THREAD_CACHE_TTL_MS;
      const returnedIds = new Set<number>();

      for (const item of items) {
        const pid = Number(item?.post_id);
        if (!Number.isSafeInteger(pid) || pid <= 0) continue;
        returnedIds.add(pid);

        const thread = item.found && item.thread ? item.thread : null;
        threadCache.set(threadCacheKey(normalizedChat, pid), {
          thread,
          expiresAt,
        });

        if (thread && hasThreadComments(thread)) {
          result.set(pid, thread);
        }
      }

      // Cache any chunk IDs omitted from items as null misses so we don't re-query
      for (const pid of chunk) {
        if (!returnedIds.has(pid)) {
          threadCache.set(threadCacheKey(normalizedChat, pid), {
            thread: null,
            expiresAt,
          });
        }
      }
      pruneMapIfNeeded(threadCache, THREAD_CACHE_MAX_ENTRIES);
    } catch (err: any) {
      if (err?.name === "AbortError") {
        break;
      }
      // Transient network error: do not poison cache so future retries work
    } finally {
      cleanup();
    }
  }

  return result;
}

function stripHtmlFallback(html: string): string {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

function parseReactions(raw: any): CommentReactionItem[] {
  if (!raw) return [];
  const items: CommentReactionItem[] = [];

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const emoji = String(entry.emoji || entry.reaction || entry.name || "").trim();
      const count = Number(entry.count ?? entry.total ?? 0);
      if (emoji && Number.isFinite(count) && count > 0) {
        items.push({ emoji, count });
      }
    }
  } else if (typeof raw === "object") {
    for (const [emoji, rawCount] of Object.entries(raw)) {
      const count = Number(rawCount);
      if (emoji && Number.isFinite(count) && count > 0) {
        items.push({ emoji, count });
      }
    }
  }

  return items.sort((a, b) => b.count - a.count).slice(0, 6);
}

function parseAuthorHandle(rawUser: unknown): { handle: string; url: string } {
  if (typeof rawUser !== "string" || !rawUser.trim()) {
    return { handle: "", url: "" };
  }
  const trimmed = rawUser.trim();
  const handle = cleanChatName(trimmed);
  const url = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : handle
      ? `https://t.me/${handle}`
      : "";
  return { handle, url };
}

function parseReplyInfo(rawReply: any): { targetId: number | null; previewText: string } {
  if (!rawReply) return { targetId: null, previewText: "" };

  if (Array.isArray(rawReply)) {
    const rawLink = typeof rawReply[0] === "string" ? rawReply[0] : "";
    const rawPreview = typeof rawReply[1] === "string" ? rawReply[1].trim() : "";
    const match = rawLink.match(/\/(\d+)(?:[/?#]|$)/);
    const targetId = match ? Number(match[1]) : null;
    return {
      targetId: targetId && Number.isSafeInteger(targetId) ? targetId : null,
      previewText: rawPreview,
    };
  }

  if (typeof rawReply === "string") {
    const match = rawReply.match(/\/(\d+)(?:[/?#]|$)/);
    const targetId = match ? Number(match[1]) : null;
    return {
      targetId: targetId && Number.isSafeInteger(targetId) ? targetId : null,
      previewText: "",
    };
  }

  return { targetId: null, previewText: "" };
}

function parseCommentPostPayload(
  groupUsername: string,
  commentId: number,
  rawPayload: any
): FetchedCommentPost {
  const data =
    rawPayload && typeof rawPayload === "object" && rawPayload.data && typeof rawPayload.data === "object"
      ? rawPayload.data
      : rawPayload && typeof rawPayload === "object"
        ? rawPayload
        : {};

  const postKey = `${groupUsername}.${commentId}`;
  const { handle, url: authorUrl } = parseAuthorHandle(data.user);
  const author =
    String(data.author || "").trim() ||
    (handle ? `@${handle}` : "") ||
    "Telegram User";

  const contentText =
    typeof data.content === "string" && data.content.trim().length > 0
      ? data.content.trim()
      : typeof data.rawcontent === "string" && data.rawcontent.trim().length > 0
        ? stripHtmlFallback(data.rawcontent)
        : "";

  const photosArr = Array.isArray(data.photos) ? data.photos : [];
  const videosArr = Array.isArray(data.videos) ? data.videos : [];
  const docsArr = Array.isArray(data.documents)
    ? data.documents
    : data.document && typeof data.document === "object"
      ? [data.document]
      : [];
  const firstDocMime =
    docsArr.length > 0 && docsArr[0] && typeof docsArr[0] === "object" && typeof docsArr[0].mime_type === "string"
      ? docsArr[0].mime_type
      : "";
  const firstDocIsVideo = firstDocMime.startsWith("video/");
  const firstDocIsImage = firstDocMime.startsWith("image/");

  const encodedPostKey = encodeURIComponent(postKey);
  const photos: CommentPhotoItem[] = photosArr.slice(0, 4).map((_: any, idx: number) => ({
    index: idx,
    url: `${TELEGRAM_PHOTO_API_BASE}/${encodedPostKey}_${idx}`,
  }));
  if (photos.length === 0 && firstDocIsImage) {
    photos.push({
      index: 0,
      url: `${TELEGRAM_DOC_API_BASE}/${encodedPostKey}`,
    });
  }

  const videos: CommentVideoItem[] = [];
  if (videosArr.length > 0) {
    const maxVideos = Math.min(videosArr.length, 4);
    for (let idx = 0; idx < maxVideos; idx++) {
      if (idx === 0 && firstDocIsVideo) {
        videos.push({
          index: idx,
          url: `${TELEGRAM_DOC_API_BASE}/${encodedPostKey}#t=0.1`,
          fallbackUrl: `${TELEGRAM_VIDEO_API_BASE}/${encodedPostKey}-0#t=0.1`,
          mimeType: firstDocMime || "video/mp4",
        });
      } else {
        videos.push({
          index: idx,
          url: `${TELEGRAM_VIDEO_API_BASE}/${encodedPostKey}-${idx}#t=0.1`,
          mimeType: "video/mp4",
        });
      }
    }
  } else if (firstDocIsVideo) {
    videos.push({
      index: 0,
      url: `${TELEGRAM_DOC_API_BASE}/${encodedPostKey}#t=0.1`,
      fallbackUrl: `${TELEGRAM_VIDEO_API_BASE}/${encodedPostKey}-0#t=0.1`,
      mimeType: firstDocMime || "video/mp4",
    });
  }

  const nonEmbeddedDocs = docsArr.filter((_: any, idx: number) => {
    if (idx === 0 && (firstDocIsVideo || (photosArr.length === 0 && firstDocIsImage))) {
      return false;
    }
    return true;
  });

  const documentNames = nonEmbeddedDocs
    .map((doc: any) => {
      if (typeof doc === "string") return doc.trim();
      if (doc && typeof doc === "object") {
        return String(doc.title || doc.name || doc.filename || "").trim();
      }
      return "";
    })
    .filter(Boolean)
    .slice(0, 3);

  const lp = data.linkPreview && typeof data.linkPreview === "object" ? data.linkPreview : null;
  const linkPreview: CommentLinkPreview | null =
    lp && (lp.title || lp.description || lp.url)
      ? {
          title: String(lp.title || "").trim(),
          description: String(lp.description || "").trim(),
          siteName: String(lp.siteName || lp.site_name || "").trim(),
          url: String(lp.url || "").trim(),
        }
      : null;

  const { targetId: replyTargetId, previewText: replyPreviewText } = parseReplyInfo(data.reply);

  const directUrl =
    typeof data.url === "string" && /^https?:\/\//i.test(data.url)
      ? data.url
      : `https://t.me/${groupUsername}/${commentId}`;

  return {
    commentId,
    postKey,
    groupUsername,
    status: "loaded",
    author,
    authorHandle: handle,
    authorUrl,
    date: typeof data.date === "string" ? data.date : "",
    content: contentText,
    url: directUrl,
    replyTargetId,
    replyPreviewText,
    photos,
    videos,
    videoCount: Math.max(videosArr.length, videos.length),
    documentCount: nonEmbeddedDocs.length,
    documentNames,
    linkPreview,
    reactions: parseReactions(data.reactions),
    raw: data,
  };
}

function makeUnavailableCommentPost(
  groupUsername: string,
  commentId: number,
  status: "not_found" | "error"
): FetchedCommentPost {
  return {
    commentId,
    postKey: `${groupUsername}.${commentId}`,
    groupUsername,
    status,
    author: "",
    authorHandle: "",
    authorUrl: "",
    date: "",
    content: "",
    url: `https://t.me/${groupUsername}/${commentId}`,
    replyTargetId: null,
    replyPreviewText: "",
    photos: [],
    videos: [],
    videoCount: 0,
    documentCount: 0,
    documentNames: [],
    linkPreview: null,
    reactions: [],
    raw: null,
  };
}

export async function fetchSingleThreadCommentPost(
  groupUsername: string,
  commentId: number,
  options?: { signal?: AbortSignal; timeoutMs?: number; forceRefresh?: boolean }
): Promise<FetchedCommentPost> {
  const cleanedGroup = cleanChatName(groupUsername);
  const key = commentCacheKey(cleanedGroup, commentId);

  if (!options?.forceRefresh) {
    const cached = commentCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.post;
    }
  }

  const postKey = `${cleanedGroup}.${commentId}`;
  const url = `${TELEGRAM_POST_API_BASE}/${encodeURIComponent(postKey)}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
  };

  const { signal, cleanup } = createTimedSignal(
    options?.signal,
    options?.timeoutMs ?? DEFAULT_COMMENT_TIMEOUT_MS
  );

  try {
    const response = await fetch(url, { headers, signal });
    if (response.status === 404) {
      const notFoundPost = makeUnavailableCommentPost(cleanedGroup, commentId, "not_found");
      commentCache.set(key, {
        post: notFoundPost,
        expiresAt: Date.now() + 3 * 60 * 1000,
      });
      pruneMapIfNeeded(commentCache, COMMENT_CACHE_MAX_ENTRIES);
      return notFoundPost;
    }

    if (!response.ok) {
      return makeUnavailableCommentPost(cleanedGroup, commentId, "error");
    }

    const payload = await response.json();
    const parsed = parseCommentPostPayload(cleanedGroup, commentId, payload);
    commentCache.set(key, {
      post: parsed,
      expiresAt: Date.now() + COMMENT_CACHE_TTL_MS,
    });
    pruneMapIfNeeded(commentCache, COMMENT_CACHE_MAX_ENTRIES);
    return parsed;
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw err;
    }
    return makeUnavailableCommentPost(cleanedGroup, commentId, "error");
  } finally {
    cleanup();
  }
}

/**
 * Fetch a batch of comment posts for a thread using `{group_username}.{comment_id}`
 * with bounded concurrency (default 4). Preserves input ordering.
 */
export async function fetchThreadCommentPosts(
  groupUsername: string,
  commentIds: number[],
  options?: {
    signal?: AbortSignal;
    concurrency?: number;
    forceRefresh?: boolean;
  }
): Promise<FetchedCommentPost[]> {
  const cleanedGroup = cleanChatName(groupUsername);
  if (!cleanedGroup || !Array.isArray(commentIds) || commentIds.length === 0) {
    return [];
  }

  const results = new Array<FetchedCommentPost>(commentIds.length);
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 4, 6));
  let cursor = 0;

  const worker = async () => {
    while (cursor < commentIds.length) {
      if (options?.signal?.aborted) return;
      const idx = cursor++;
      const cid = Number(commentIds[idx]);
      if (!Number.isSafeInteger(cid) || cid <= 0) {
        results[idx] = makeUnavailableCommentPost(cleanedGroup, cid || 0, "error");
        continue;
      }
      try {
        results[idx] = await fetchSingleThreadCommentPost(cleanedGroup, cid, {
          signal: options?.signal,
          forceRefresh: options?.forceRefresh,
        });
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        results[idx] = makeUnavailableCommentPost(cleanedGroup, cid, "error");
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, commentIds.length) }, () => worker())
  );

  return results.filter(Boolean);
}
