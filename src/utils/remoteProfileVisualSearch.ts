/**
 * Server-Backed SigLIP Channel Profile Visual Search Client
 *
 * Integrates with the TG-Hots Public API (`https://tg-hots-mc.gogingko.net/api/v1/profiles/*`):
 *  1. By channel username: `GET /api/v1/profiles/similar/channel/{channel_key}`
 *  2. By text prompt:      `GET /api/v1/profiles/similar/text?q=...`
 *  3. By uploaded image:   `POST /api/v1/profiles/similar/upload` (multipart/form-data)
 *  4. Index status:        `GET /api/v1/profiles/status`
 */

import { parseExplorerChannelInput } from "./telegramChannelInput";

export const PROFILE_VISUAL_API_ORIGIN = "https://tg-hots-mc.gogingko.net";
export const PROFILE_VISUAL_MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB per OpenAPI spec
export const PROFILE_VISUAL_ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export type ProfileVisualSearchMode = "channel" | "text" | "upload";

export const PROFILE_VISUAL_TOPICS = [
  "political",
  "military",
  "financial",
  "technology",
  "blog",
  "general_news",
  "university",
  "game",
  "spam",
  "social_movements",
] as const;

export type ProfileVisualTopic = (typeof PROFILE_VISUAL_TOPICS)[number];

export const PROFILE_VISUAL_REGIONS = [
  "china",
  "us_allies_asia",
  "united_states",
  "european_union",
  "russia",
  "ukraine",
  "taiwan",
  "israel_palestine",
  "iran",
  "africa",
  "international",
  "other",
  "none",
] as const;

export type ProfileVisualRegion = (typeof PROFILE_VISUAL_REGIONS)[number];

export interface ProfileIndexStats {
  loaded: boolean;
  backend: string;
  usearch_available: boolean;
  indexed_count: number;
  dim: number;
  model_id: string;
  built_at: number | null;
  build_ms: number;
  index_size_mb: number;
  dirty: boolean;
}

export interface ProfileStatusCounts {
  total?: number;
  embedded?: number;
  pending?: number;
  missing?: number;
  errors?: number;
  clone_groups?: number;
  clone_channels?: number;
  [key: string]: unknown;
}

export interface ProfilePublicStatusResponse {
  counts?: ProfileStatusCounts;
  index: ProfileIndexStats;
  embedder?: Record<string, unknown>;
  worker?: Record<string, unknown> | null;
}

export interface ProfileSimilarityHit {
  channel_key: string;
  channel_key_lower: string;
  display_name?: string;
  channel_url?: string;
  image_url?: string;
  status?: string;
  priority?: number;
  source_tables?: string[];
  in_listen?: boolean;
  listen_folder_path?: string;
  width?: number;
  height?: number;
  image_bytes?: number;
  image_sha256?: string;
  phash?: string;
  model_id?: string;
  embedded_at?: number | null;
  topic?: string;
  topic_confidence?: number | null;
  target_country?: string;
  read_value_score?: number | null;
  has_linked_group?: boolean;
  group_username?: string;
  group_url?: string;
  group_title?: string;
  similarity?: number | null;
  exact_clone?: boolean;
}

export interface ProfileChannelQueryRef {
  channel_key: string;
  channel_key_lower?: string;
  display_name?: string;
  channel_url?: string;
  image_url?: string;
  image_sha256?: string;
  topic?: string;
  target_country?: string;
  in_listen?: boolean;
}

export interface ProfileTextQueryRef {
  text: string;
}

export interface ProfileImageQueryRef {
  width?: number;
  height?: number;
  image_sha256?: string;
  phash?: string;
  image_url?: string;
  filename?: string;
}

export interface ProfileChannelSearchResponse {
  mode: "channel";
  query: ProfileChannelQueryRef;
  on_the_fly?: boolean;
  search_ms: number;
  total_ms: number;
  index: ProfileIndexStats;
  count: number;
  results: ProfileSimilarityHit[];
}

export interface ProfileTextSearchResponse {
  mode: "text";
  query: ProfileTextQueryRef;
  encode_ms: number;
  search_ms: number;
  total_ms: number;
  index: ProfileIndexStats;
  count: number;
  results: ProfileSimilarityHit[];
}

export interface ProfileImageSearchResponse {
  mode: "image";
  query: ProfileImageQueryRef;
  encode_ms: number;
  search_ms: number;
  total_ms: number;
  index: ProfileIndexStats;
  count: number;
  results: ProfileSimilarityHit[];
}

export interface ProfileVisualSearchOptions {
  topK?: number;
  minScore?: number | null;
  topic?: string;
  region?: string;
  fetchIfMissing?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function normalizeChannelQueryKey(rawInput: string): string {
  const parsed = parseExplorerChannelInput(rawInput);
  return parsed.name.replace(/^@+/, "").trim();
}

export function validateUploadImageFile(file: File): string | null {
  if (!file) return "No image file selected.";
  if (file.size <= 0) return "The selected image file is empty.";
  if (file.size > PROFILE_VISUAL_MAX_UPLOAD_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return `Image file is too large (${mb} MB). Maximum supported size is 15 MB.`;
  }
  const mime = (file.type || "").toLowerCase();
  if (mime && !PROFILE_VISUAL_ALLOWED_MIME_TYPES.has(mime)) {
    return `Unsupported image format (${mime}). Please use JPEG, PNG, WebP, or GIF.`;
  }
  return null;
}

function createCombinedAbortSignal(
  externalSignal?: AbortSignal,
  timeoutMs: number = 60000
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Visual search request timed out", "TimeoutError"));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException("Aborted", "AbortError"));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

async function parseErrorMessage(res: Response): Promise<string> {
  const fallback = `Request failed (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""})`;
  try {
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const body = await res.json();
      if (typeof body?.detail === "string" && body.detail.trim()) {
        return body.detail.trim();
      }
      if (Array.isArray(body?.detail) && body.detail.length > 0) {
        const msgs = body.detail
          .map((item: any) => (typeof item?.msg === "string" ? item.msg : ""))
          .filter(Boolean);
        if (msgs.length > 0) return msgs.join("; ");
      }
      if (typeof body?.error === "string" && body.error.trim()) {
        return body.error.trim();
      }
    } else {
      const text = (await res.text()).trim();
      if (text && text.length < 300) return text;
    }
  } catch {
    // fallback
  }
  return fallback;
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal,
  timeoutMs: number = 60000
): Promise<T> {
  const { signal, cleanup, didTimeout } = createCombinedAbortSignal(externalSignal, timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal,
    });
    if (!res.ok) {
      const message = await parseErrorMessage(res);
      throw new Error(message);
    }
    return (await res.json()) as T;
  } catch (err: any) {
    if (didTimeout()) {
      throw new Error("Visual search server timed out. Please try again.");
    }
    throw err;
  } finally {
    cleanup();
  }
}

export async function fetchVisualProfileIndexStatus(
  signal?: AbortSignal
): Promise<ProfilePublicStatusResponse> {
  return requestJson<ProfilePublicStatusResponse>(
    `${PROFILE_VISUAL_API_ORIGIN}/api/v1/profiles/status`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
    },
    signal,
    15000
  );
}

export async function searchVisualProfilesByChannel(
  rawChannelKey: string,
  options: ProfileVisualSearchOptions = {}
): Promise<ProfileChannelSearchResponse> {
  const channelKey = normalizeChannelQueryKey(rawChannelKey);
  if (!channelKey) {
    throw new Error("Please enter a valid Telegram channel username.");
  }

  const params = new URLSearchParams();
  if (typeof options.topK === "number" && options.topK >= 1 && options.topK <= 200) {
    params.set("top_k", String(Math.round(options.topK)));
  }
  if (typeof options.minScore === "number" && Number.isFinite(options.minScore)) {
    params.set("min_score", String(options.minScore));
  }
  if (options.topic && options.topic.trim()) {
    params.set("topic", options.topic.trim());
  }
  if (options.region && options.region.trim()) {
    params.set("region", options.region.trim());
  }
  params.set("fetch_if_missing", options.fetchIfMissing === false ? "false" : "true");

  const encodedKey = encodeURIComponent(channelKey);
  const url = `${PROFILE_VISUAL_API_ORIGIN}/api/v1/profiles/similar/channel/${encodedKey}?${params.toString()}`;

  return requestJson<ProfileChannelSearchResponse>(
    url,
    {
      method: "GET",
      headers: { Accept: "application/json" },
    },
    options.signal,
    options.timeoutMs ?? 60000
  );
}

export async function searchVisualProfilesByText(
  rawQuery: string,
  options: ProfileVisualSearchOptions = {}
): Promise<ProfileTextSearchResponse> {
  const query = String(rawQuery || "").trim();
  if (!query) {
    throw new Error("Please enter a text prompt describing the avatar style or object.");
  }

  const params = new URLSearchParams();
  params.set("q", query);
  if (typeof options.topK === "number" && options.topK >= 1 && options.topK <= 200) {
    params.set("top_k", String(Math.round(options.topK)));
  }
  if (typeof options.minScore === "number" && Number.isFinite(options.minScore)) {
    params.set("min_score", String(options.minScore));
  }
  if (options.topic && options.topic.trim()) {
    params.set("topic", options.topic.trim());
  }
  if (options.region && options.region.trim()) {
    params.set("region", options.region.trim());
  }

  const url = `${PROFILE_VISUAL_API_ORIGIN}/api/v1/profiles/similar/text?${params.toString()}`;

  return requestJson<ProfileTextSearchResponse>(
    url,
    {
      method: "GET",
      headers: { Accept: "application/json" },
    },
    options.signal,
    options.timeoutMs ?? 60000
  );
}

export async function searchVisualProfilesByUpload(
  file: File,
  options: ProfileVisualSearchOptions = {}
): Promise<ProfileImageSearchResponse> {
  const validationError = validateUploadImageFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const formData = new FormData();
  formData.append("file", file, file.name || "query-image.png");
  if (typeof options.topK === "number" && options.topK >= 1 && options.topK <= 200) {
    formData.append("top_k", String(Math.round(options.topK)));
  }
  if (typeof options.minScore === "number" && Number.isFinite(options.minScore)) {
    formData.append("min_score", String(options.minScore));
  }
  if (options.topic && options.topic.trim()) {
    formData.append("topic", options.topic.trim());
  }
  if (options.region && options.region.trim()) {
    formData.append("region", options.region.trim());
  }

  const url = `${PROFILE_VISUAL_API_ORIGIN}/api/v1/profiles/similar/upload`;

  return requestJson<ProfileImageSearchResponse>(
    url,
    {
      method: "POST",
      headers: { Accept: "application/json" },
      body: formData,
    },
    options.signal,
    options.timeoutMs ?? 60000
  );
}

export function formatVisualTopicLabel(topic: string): string {
  if (!topic) return "";
  return topic
    .split("_")
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

export function formatVisualRegionLabel(region: string): string {
  if (!region) return "";
  const map: Record<string, string> = {
    china: "China",
    us_allies_asia: "US Allies (Asia)",
    united_states: "United States",
    european_union: "European Union",
    russia: "Russia",
    ukraine: "Ukraine",
    taiwan: "Taiwan",
    israel_palestine: "Israel / Palestine",
    iran: "Iran",
    africa: "Africa",
    international: "International",
    other: "Other",
    none: "None",
  };
  return map[region] || formatVisualTopicLabel(region);
}
