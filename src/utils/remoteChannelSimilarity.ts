/**
 * Server-Backed Multi-Attribute Channel Classification Similarity Client
 *
 * Integrates with the TG-Hots Public API (`https://tg-hots-mc.gogingko.net/api/v1/channels/similar/*`):
 *  1. Index status & taxonomy:  `GET  /api/v1/channels/similar/status`
 *  2. Similar by channel:       `GET  /api/v1/channels/similar/{channel_key}`
 *  3. Similar by custom profile:`POST /api/v1/channels/similar/profile`
 */

import { parseExplorerChannelInput } from "./telegramChannelInput";

export const CHANNEL_SIMILARITY_API_ORIGIN = "https://tg-hots-mc.gogingko.net";

export interface ChannelSimilarityWeights {
  topic: number;
  region: number;
  read_value: number;
  domestic: number;
  sentiment: number;
}

export const DEFAULT_CHANNEL_SIMILARITY_WEIGHTS: ChannelSimilarityWeights = {
  topic: 0.38,
  region: 0.28,
  read_value: 0.16,
  domestic: 0.08,
  sentiment: 0.1,
};

export const FALLBACK_SIMILARITY_TOPICS = [
  "general_news",
  "political",
  "military",
  "financial",
  "technology",
  "social_movements",
  "university",
  "blog",
  "game",
  "spam",
] as const;

export const FALLBACK_SIMILARITY_REGIONS = [
  "china",
  "taiwan",
  "united_states",
  "us_allies_asia",
  "european_union",
  "russia",
  "ukraine",
  "israel_palestine",
  "iran",
  "africa",
  "international",
  "other",
] as const;

export const FALLBACK_SIMILARITY_SENTIMENTS = [
  "positive",
  "neutral",
  "mixed",
  "negative",
] as const;

export interface ChannelSimilarityStatusResponse {
  loaded: boolean;
  building: boolean;
  stale: boolean;
  backend: string;
  dim: number;
  indexed_count: number;
  db_classified_count: number;
  with_read_value_count: number;
  with_domestic_count: number;
  with_sentiment_count: number;
  in_listen_count: number;
  has_linked_group_count: number;
  built_at?: number;
  build_ms?: number;
  index_bytes?: number;
  default_weights?: Partial<ChannelSimilarityWeights>;
  topics?: string[];
  regions?: string[];
  sentiments?: string[];
}

export interface ChannelSimilarityBreakdown {
  topic_sim: number | null;
  region_sim: number | null;
  read_value_sim: number | null;
  domestic_sim: number | null;
  sentiment_sim: number | null;
}

export interface ChannelClassificationProfile {
  channel_key: string;
  channel_key_lower: string;
  display_name?: string;
  channel_id?: string;
  channel_url?: string;
  explore_url?: string;
  avatar_url?: string;
  model?: string;
  topic?: string;
  topic_confidence?: number;
  secondary_topic?: string;
  secondary_topic_confidence?: number;
  target_country?: string;
  target_country_confidence?: number;
  secondary_country?: string;
  secondary_country_confidence?: number;
  is_domestic_affairs?: number | null;
  read_value_score?: number | null;
  sentiment?: string;
  sentiment_score?: number | null;
  sentiment_source?: string;
  topic_probs?: Record<string, number>;
  country_probs?: Record<string, number>;
  read_value_probs?: Record<string, number>;
  sentiment_probs?: Record<string, number>;
  in_listen?: boolean;
  listen_folder_path?: string;
  has_linked_group?: boolean;
  group_username?: string;
  group_url?: string;
  group_title?: string;
  group_chat_id?: string;
}

export interface ChannelSimilarityHit extends ChannelClassificationProfile {
  similarity: number;
  breakdown: ChannelSimilarityBreakdown;
}

export interface ChannelSimilarityByChannelResponse {
  mode: "channel";
  query: ChannelClassificationProfile;
  weights?: Record<string, number>;
  search_ms: number;
  total_ms: number;
  indexed_count: number;
  count: number;
  results: ChannelSimilarityHit[];
}

export interface ChannelSimilarityByProfileResponse {
  mode: "profile";
  query_profile?: Record<string, unknown>;
  weights?: Record<string, number>;
  search_ms: number;
  total_ms: number;
  indexed_count: number;
  count: number;
  results: ChannelSimilarityHit[];
}

export interface ChannelSimilarityByChannelParams {
  top_k?: number;
  min_score?: number;
  topic?: string;
  region?: string;
  sentiment?: string;
  min_read_value?: number | null;
  max_read_value?: number | null;
  in_listen_only?: boolean;
  has_linked_group?: boolean;
  w_topic?: number | null;
  w_region?: number | null;
  w_read_value?: number | null;
  w_domestic?: number | null;
  w_sentiment?: number | null;
}

export interface ChannelSimilarityByProfileRequest {
  topic?: string;
  topic_probs?: Record<string, number>;
  region?: string;
  country_probs?: Record<string, number>;
  read_value_score?: number | null;
  read_value_probs?: Record<string, number>;
  is_domestic_affairs?: number | null;
  sentiment?: string;
  sentiment_score?: number | null;
  sentiment_probs?: Record<string, number>;
  weights?: Partial<ChannelSimilarityWeights> | null;
  top_k?: number;
  min_score?: number;
  filter_topic?: string;
  filter_region?: string;
  filter_sentiment?: string;
  min_read_value?: number | null;
  max_read_value?: number | null;
  in_listen_only?: boolean;
  has_linked_group?: boolean;
}

export class ChannelSimilarityApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ChannelSimilarityApiError";
    this.status = status;
    this.code = code;
  }
}

export function normalizeChannelSimilarityKey(raw: string): string {
  const parsed = parseExplorerChannelInput(raw || "");
  if (parsed.name) return parsed.name;
  return String(raw || "")
    .trim()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\/(?:s\/)?/i, "")
    .replace(/^@+/, "")
    .replace(/\/+$/, "")
    .trim();
}

const TOPIC_DISPLAY_LABELS: Record<string, string> = {
  general_news: "General News",
  political: "Political",
  military: "Military",
  financial: "Financial",
  technology: "Technology",
  social_movements: "Social Movements",
  university: "University",
  blog: "Blog",
  game: "Gaming",
  spam: "Spam",
  unknown: "Unknown",
};

const REGION_DISPLAY_LABELS: Record<string, string> = {
  china: "China",
  taiwan: "Taiwan",
  united_states: "United States",
  us_allies_asia: "US Allies Asia",
  european_union: "European Union",
  russia: "Russia",
  ukraine: "Ukraine",
  israel_palestine: "Israel / Palestine",
  iran: "Iran",
  africa: "Africa",
  international: "International",
  other: "Other",
  none: "Global",
  unknown: "Global",
};

const SENTIMENT_DISPLAY_LABELS: Record<string, string> = {
  positive: "Positive",
  neutral: "Neutral",
  mixed: "Mixed",
  negative: "Negative",
};

export function formatSimilarityTopicLabel(slug?: string | null): string {
  if (!slug) return "Unknown";
  const key = slug.trim().toLowerCase();
  if (!key || key === "none") return "Unknown";
  if (TOPIC_DISPLAY_LABELS[key]) return TOPIC_DISPLAY_LABELS[key];
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function formatSimilarityRegionLabel(slug?: string | null): string {
  if (!slug) return "Global";
  const key = slug.trim().toLowerCase();
  if (!key || key === "none" || key === "unknown") return "Global";
  if (REGION_DISPLAY_LABELS[key]) return REGION_DISPLAY_LABELS[key];
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function formatSimilaritySentimentLabel(slug?: string | null): string {
  if (!slug) return "";
  const key = slug.trim().toLowerCase();
  if (!key || key === "none") return "";
  if (SENTIMENT_DISPLAY_LABELS[key]) return SENTIMENT_DISPLAY_LABELS[key];
  return key.charAt(0).toUpperCase() + key.slice(1);
}

export function getSimilarityAvatarCandidates(hit: {
  channel_key: string;
  channel_id?: string;
  avatar_url?: string;
}): string[] {
  const out: string[] = [];
  const pushUnique = (url?: string) => {
    const clean = (url || "").trim();
    if (clean && !out.includes(clean)) out.push(clean);
  };

  pushUnique(hit.avatar_url);

  const cleanKey = normalizeChannelSimilarityKey(hit.channel_key);
  if (cleanKey) {
    pushUnique(`https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(cleanKey)}`);
  }

  const rawId = (hit.channel_id || "").trim();
  if (rawId) {
    pushUnique(`https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(rawId)}`);
    if (!rawId.startsWith("-100")) {
      const bare = rawId.startsWith("-") ? rawId.slice(1) : rawId;
      if (bare) {
        pushUnique(`https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(`-100${bare}`)}`);
      }
    }
  } else if (/^-?\d+$/.test(cleanKey)) {
    const toggled = cleanKey.startsWith("-100") ? cleanKey.slice(4) : `-100${cleanKey}`;
    if (toggled) {
      pushUnique(`https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(toggled)}`);
    }
  }

  if (cleanKey) {
    pushUnique(`https://i.gogingko.net/api/v1/v/avatars/${encodeURIComponent(cleanKey)}`);
  }

  return out;
}

async function parseErrorResponse(res: Response): Promise<ChannelSimilarityApiError> {
  let detail = `${res.status} ${res.statusText}`.trim();
  let code: string | undefined;
  try {
    const payload = await res.json();
    if (typeof payload?.detail === "string") {
      detail = payload.detail;
    } else if (Array.isArray(payload?.detail) && payload.detail.length > 0) {
      detail = payload.detail.map((d: any) => d?.msg || JSON.stringify(d)).join("; ");
    } else if (typeof payload?.message === "string") {
      detail = payload.message;
    } else if (typeof payload?.error === "string") {
      detail = payload.error;
    }
    if (typeof payload?.code === "string") {
      code = payload.code;
    }
  } catch {
    // keep status fallback
  }
  return new ChannelSimilarityApiError(detail, res.status, code);
}

// Short TTL cache for /channels/similar/status
const STATUS_CACHE_TTL_MS = 30 * 1000;
let cachedStatus: { data: ChannelSimilarityStatusResponse; fetchedAt: number } | null = null;
let inflightStatus: Promise<ChannelSimilarityStatusResponse> | null = null;

export async function fetchChannelSimilarityStatus(
  options?: { force?: boolean; signal?: AbortSignal }
): Promise<ChannelSimilarityStatusResponse> {
  if (!options?.force && cachedStatus && Date.now() - cachedStatus.fetchedAt < STATUS_CACHE_TTL_MS) {
    return cachedStatus.data;
  }
  if (!options?.force && inflightStatus) {
    return inflightStatus;
  }

  const req = (async () => {
    const res = await fetch(`${CHANNEL_SIMILARITY_API_ORIGIN}/api/v1/channels/similar/status`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: options?.signal,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    const data = (await res.json()) as ChannelSimilarityStatusResponse;
    cachedStatus = { data, fetchedAt: Date.now() };
    return data;
  })();

  inflightStatus = req;
  try {
    return await req;
  } finally {
    if (inflightStatus === req) {
      inflightStatus = null;
    }
  }
}

// In-memory LRU cache for GET /channels/similar/{channel_key}
const CHANNEL_SIM_CACHE_TTL_MS = 3 * 60 * 1000;
const CHANNEL_SIM_CACHE_MAX = 60;
const channelSimilarityCache = new Map<
  string,
  { data: ChannelSimilarityByChannelResponse; fetchedAt: number }
>();

function setChannelSimCache(key: string, data: ChannelSimilarityByChannelResponse) {
  if (channelSimilarityCache.size >= CHANNEL_SIM_CACHE_MAX) {
    const oldest = channelSimilarityCache.keys().next().value;
    if (oldest) channelSimilarityCache.delete(oldest);
  }
  channelSimilarityCache.set(key, { data, fetchedAt: Date.now() });
}

export async function searchSimilarChannelsByChannel(
  channelKey: string,
  params?: ChannelSimilarityByChannelParams,
  options?: { signal?: AbortSignal; bypassCache?: boolean }
): Promise<ChannelSimilarityByChannelResponse> {
  const cleanKey = normalizeChannelSimilarityKey(channelKey);
  if (!cleanKey) {
    throw new ChannelSimilarityApiError("Channel username is required", 400);
  }

  const qs = new URLSearchParams();
  if (params?.top_k != null) qs.set("top_k", String(Math.min(200, Math.max(1, Math.round(params.top_k)))));
  if (params?.min_score != null && params.min_score > 0) {
    qs.set("min_score", String(Math.min(1, Math.max(0, Number(params.min_score.toFixed(4))))));
  }
  if (params?.topic && params.topic.trim()) qs.set("topic", params.topic.trim());
  if (params?.region && params.region.trim()) qs.set("region", params.region.trim());
  if (params?.sentiment && params.sentiment.trim()) qs.set("sentiment", params.sentiment.trim());
  if (params?.min_read_value != null) qs.set("min_read_value", String(params.min_read_value));
  if (params?.max_read_value != null) qs.set("max_read_value", String(params.max_read_value));
  if (params?.in_listen_only) qs.set("in_listen_only", "true");
  if (params?.has_linked_group) qs.set("has_linked_group", "true");
  if (params?.w_topic != null) qs.set("w_topic", String(params.w_topic));
  if (params?.w_region != null) qs.set("w_region", String(params.w_region));
  if (params?.w_read_value != null) qs.set("w_read_value", String(params.w_read_value));
  if (params?.w_domestic != null) qs.set("w_domestic", String(params.w_domestic));
  if (params?.w_sentiment != null) qs.set("w_sentiment", String(params.w_sentiment));

  const queryStr = qs.toString();
  const url = `${CHANNEL_SIMILARITY_API_ORIGIN}/api/v1/channels/similar/${encodeURIComponent(cleanKey)}${queryStr ? `?${queryStr}` : ""}`;
  const cacheKey = `${cleanKey.toLowerCase()}?${queryStr}`;

  if (!options?.bypassCache) {
    const cached = channelSimilarityCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CHANNEL_SIM_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: options?.signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  const data = (await res.json()) as ChannelSimilarityByChannelResponse;
  setChannelSimCache(cacheKey, data);
  return data;
}

export async function searchSimilarChannelsByProfile(
  body: ChannelSimilarityByProfileRequest,
  options?: { signal?: AbortSignal }
): Promise<ChannelSimilarityByProfileResponse> {
  const payload: Record<string, unknown> = {
    top_k: body.top_k != null ? Math.min(200, Math.max(1, Math.round(body.top_k))) : 24,
    min_score: body.min_score != null ? Math.min(1, Math.max(0, body.min_score)) : 0,
  };

  if (body.topic_probs && Object.keys(body.topic_probs).length > 0) {
    payload.topic_probs = body.topic_probs;
  } else if (body.topic && body.topic.trim()) {
    payload.topic = body.topic.trim();
  }

  if (body.country_probs && Object.keys(body.country_probs).length > 0) {
    payload.country_probs = body.country_probs;
  } else if (body.region && body.region.trim()) {
    payload.region = body.region.trim();
  }

  if (body.read_value_probs && Object.keys(body.read_value_probs).length > 0) {
    payload.read_value_probs = body.read_value_probs;
  } else if (body.read_value_score != null) {
    payload.read_value_score = body.read_value_score;
  }

  if (body.is_domestic_affairs != null) {
    payload.is_domestic_affairs = body.is_domestic_affairs;
  }

  if (body.sentiment_probs && Object.keys(body.sentiment_probs).length > 0) {
    payload.sentiment_probs = body.sentiment_probs;
  } else {
    if (body.sentiment && body.sentiment.trim()) {
      payload.sentiment = body.sentiment.trim();
    }
    if (body.sentiment_score != null) {
      payload.sentiment_score = body.sentiment_score;
    }
  }

  if (body.weights) {
    payload.weights = body.weights;
  }

  if (body.filter_topic && body.filter_topic.trim()) payload.filter_topic = body.filter_topic.trim();
  if (body.filter_region && body.filter_region.trim()) payload.filter_region = body.filter_region.trim();
  if (body.filter_sentiment && body.filter_sentiment.trim()) {
    payload.filter_sentiment = body.filter_sentiment.trim();
  }
  if (body.min_read_value != null) payload.min_read_value = body.min_read_value;
  if (body.max_read_value != null) payload.max_read_value = body.max_read_value;
  if (body.in_listen_only) payload.in_listen_only = true;
  if (body.has_linked_group) payload.has_linked_group = true;

  const res = await fetch(`${CHANNEL_SIMILARITY_API_ORIGIN}/api/v1/channels/similar/profile`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: options?.signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  return (await res.json()) as ChannelSimilarityByProfileResponse;
}

// Forward-graph helper (kept lightweight for Explorer/Similar Channels relation badges)
export interface ForwardGraphInput {
  forwards: string[];
  fto: string[];
}

export type GraphRelation = "mutual" | "forwards_from" | "forwards_to" | null;

const FORWARD_GRAPH_TTL_MS = 10 * 60 * 1000;
const MAX_FORWARD_GRAPH_CACHE = 250;
const forwardGraphCache = new Map<string, { data: ForwardGraphInput; fetchedAt: number }>();
const inflightForwardGraph = new Map<string, Promise<ForwardGraphInput>>();

export async function fetchChannelForwardGraphLightweight(
  channelHandle: string,
  signal?: AbortSignal
): Promise<ForwardGraphInput> {
  const clean = normalizeChannelSimilarityKey(channelHandle);
  if (!clean) return { forwards: [], fto: [] };

  const key = clean.toLowerCase();
  const cached = forwardGraphCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < FORWARD_GRAPH_TTL_MS) {
    return cached.data;
  }

  const existing = inflightForwardGraph.get(key);
  if (existing) return existing;

  const promise = (async (): Promise<ForwardGraphInput> => {
    try {
      const res = await fetch(
        `https://i.gogingko.net/api/v1/v/profiles/CG-${encodeURIComponent(clean)}`,
        { signal }
      );
      if (!res.ok) {
        const empty = { forwards: [], fto: [] };
        if (res.status === 404) {
          cacheForwardGraph(key, empty);
        }
        return empty;
      }
      const json = await res.json();
      const data: ForwardGraphInput = {
        forwards: Array.isArray(json?.forwards) ? json.forwards.map(String) : [],
        fto: Array.isArray(json?.fto) ? json.fto.map(String) : [],
      };
      cacheForwardGraph(key, data);
      return data;
    } catch {
      return { forwards: [], fto: [] };
    } finally {
      inflightForwardGraph.delete(key);
    }
  })();

  inflightForwardGraph.set(key, promise);
  return promise;
}

function cacheForwardGraph(key: string, data: ForwardGraphInput) {
  if (forwardGraphCache.size >= MAX_FORWARD_GRAPH_CACHE) {
    const oldest = forwardGraphCache.keys().next().value;
    if (oldest) forwardGraphCache.delete(oldest);
  }
  forwardGraphCache.set(key, { data, fetchedAt: Date.now() });
}
