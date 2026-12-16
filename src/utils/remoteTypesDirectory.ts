/**
 * Server-Backed Types Directory HTTP Client (`https://tg-hots-mc.gogingko.net/api/v1/directory/*`)
 *
 * Powers fast, responsive API-first rendering of the Types tab across 339k+ classified channels,
 * with automatic timeout & error detection so the UI seamlessly falls back to local IndexedDB cache.
 *
 * Endpoints used:
 *  - GET /api/v1/directory/summary              (global & filtered facet counts, cached on server)
 *  - GET /api/v1/directory/channels             (fast paginated multi-domain filter & search)
 *  - GET /api/v1/directory/channels/{key}       (single channel full probability profile)
 *  - GET /api/v1/directory/export               (streaming NDJSON / CSV / keys export URL)
 */

import type { ClassifiedChannel } from "./indexedDbTypes";

export const TYPES_DIRECTORY_API_ORIGIN = "https://tg-hots-mc.gogingko.net";

export type DirectorySortOption =
  | "read_value_desc"
  | "read_value_asc"
  | "topic_confidence_desc"
  | "country_confidence_desc"
  | "domestic_desc"
  | "domestic_asc"
  | "channel_asc"
  | "updated_desc";

export interface DirectoryFacetBucket {
  key: string;
  label: string;
  count: number;
  share: number;
  avg_read_value?: number | null;
  avg_confidence?: number | null;
}

export interface DirectoryRangeBucket {
  key: string;
  label: string;
  min_score?: number | null;
  max_score?: number | null;
  count: number;
  share: number;
}

export interface DirectoryNumericStats {
  count: number;
  avg: number | null;
  min: number | null;
  max: number | null;
}

export interface DirectorySummaryResponse {
  matched_channels: number;
  with_read_value_count: number;
  with_domestic_count: number;
  with_sentiment_count: number;
  in_listen_count?: number;
  has_linked_group_count?: number;
  read_value_stats: DirectoryNumericStats;
  domestic_stats: DirectoryNumericStats;
  topics: DirectoryFacetBucket[];
  target_countries: DirectoryFacetBucket[];
  read_value_tiers: DirectoryRangeBucket[];
  domestic_orientations: DirectoryRangeBucket[];
  sentiments?: DirectoryFacetBucket[];
  models?: DirectoryFacetBucket[];
  total_channels: number;
  filtered_channels: number;
  filters_applied?: Record<string, unknown>;
  source_file?: string;
  last_synced_at?: number;
  cached?: boolean;
  query_ms?: number;
}

export interface SystemOneDirectoryChannel {
  channel_key: string;
  channel_key_lower: string;
  display_name?: string;
  channel_id?: string;
  channel_url?: string;
  explore_url?: string;
  avatar_url?: string;
  model?: string;
  topic?: string;
  topic_label?: string;
  topic_confidence?: number;
  secondary_topic?: string;
  secondary_topic_confidence?: number;
  target_country?: string;
  target_country_label?: string;
  target_country_confidence?: number;
  secondary_country?: string;
  secondary_country_confidence?: number;
  read_value_score?: number | null;
  read_value_tier?: string;
  is_domestic_affairs?: number | null;
  domestic_orientation?: string;
  sentiment?: string;
  sentiment_score?: number | null;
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
  input_tokens?: number;
  output_tokens?: number;
  latency_ms?: number;
  source_file?: string;
  updated_at?: number;
}

export interface DirectoryChannelsListResponse {
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
  sort: string;
  filters_applied?: Record<string, unknown>;
  query_ms: number;
  facets?: DirectorySummaryResponse | null;
  channels: SystemOneDirectoryChannel[];
}

export interface DirectoryChannelLookupResponse {
  found?: boolean;
  channel?: SystemOneDirectoryChannel | null;
  // Some responses may return fields directly at top level
  channel_key?: string;
}

export interface DirectoryFilterParams {
  topics?: string[];
  exclude_topics?: string[];
  include_secondary_topic?: boolean;
  min_topic_confidence?: number | null;
  target_countries?: string[];
  exclude_countries?: string[];
  include_secondary_country?: boolean;
  min_country_confidence?: number | null;
  read_value_tiers?: string[];
  min_read_value?: number | null;
  max_read_value?: number | null;
  domestic_orientations?: string[];
  min_domestic?: number | null;
  max_domestic?: number | null;
  sentiments?: string[];
  model?: string;
  in_listen?: boolean | null;
  has_linked_group?: boolean | null;
  has_public_group?: boolean | null;
  q?: string;
}

export interface DirectoryChannelsQueryParams extends DirectoryFilterParams {
  sort?: DirectorySortOption;
  include_probs?: boolean;
  include_facets?: boolean;
  limit?: number;
  offset?: number;
}

export interface EnrichedClassifiedChannel extends ClassifiedChannel {
  displayName?: string;
  avatarUrl?: string;
  secondaryTopic?: string;
  secondaryCountry?: string;
  sentiment?: string;
  inListenRemote?: boolean;
  listenFolderPath?: string;
  hasLinkedGroup?: boolean;
  groupUsername?: string;
  groupTitle?: string;
  groupUrl?: string;
  source?: "api" | "local";
}

export class TypesDirectoryApiError extends Error {
  status: number;
  isTimeout: boolean;
  isNetwork: boolean;

  constructor(
    message: string,
    options?: { status?: number; isTimeout?: boolean; isNetwork?: boolean }
  ) {
    super(message);
    this.name = "TypesDirectoryApiError";
    this.status = options?.status ?? 0;
    this.isTimeout = Boolean(options?.isTimeout);
    this.isNetwork = Boolean(options?.isNetwork);
  }
}

export function buildDirectoryFilterSearchParams(
  params?: DirectoryFilterParams
): URLSearchParams {
  const qs = new URLSearchParams();
  if (!params) return qs;

  if (params.topics && params.topics.length > 0) {
    qs.set("topic", params.topics.join(","));
  }
  if (params.exclude_topics && params.exclude_topics.length > 0) {
    qs.set("exclude_topic", params.exclude_topics.join(","));
  }
  if (params.include_secondary_topic) {
    qs.set("include_secondary_topic", "true");
  }
  if (params.min_topic_confidence != null) {
    qs.set("min_topic_confidence", String(params.min_topic_confidence));
  }

  if (params.target_countries && params.target_countries.length > 0) {
    qs.set("target_country", params.target_countries.join(","));
  }
  if (params.exclude_countries && params.exclude_countries.length > 0) {
    qs.set("exclude_country", params.exclude_countries.join(","));
  }
  if (params.include_secondary_country) {
    qs.set("include_secondary_country", "true");
  }
  if (params.min_country_confidence != null) {
    qs.set("min_country_confidence", String(params.min_country_confidence));
  }

  if (params.read_value_tiers && params.read_value_tiers.length > 0) {
    qs.set("read_value_tier", params.read_value_tiers.join(","));
  }
  if (params.min_read_value != null) {
    qs.set("min_read_value", String(params.min_read_value));
  }
  if (params.max_read_value != null) {
    qs.set("max_read_value", String(params.max_read_value));
  }

  if (params.domestic_orientations && params.domestic_orientations.length > 0) {
    qs.set("domestic_orientation", params.domestic_orientations.join(","));
  }
  if (params.min_domestic != null) {
    qs.set("min_domestic", String(params.min_domestic));
  }
  if (params.max_domestic != null) {
    qs.set("max_domestic", String(params.max_domestic));
  }

  if (params.sentiments && params.sentiments.length > 0) {
    qs.set("sentiment", params.sentiments.join(","));
  }
  if (params.model && params.model.trim()) {
    qs.set("model", params.model.trim());
  }
  if (params.in_listen === true) {
    qs.set("in_listen", "true");
  } else if (params.in_listen === false) {
    qs.set("in_listen", "false");
  }
  if (params.has_linked_group === true) {
    qs.set("has_linked_group", "true");
  } else if (params.has_linked_group === false) {
    qs.set("has_linked_group", "false");
  }
  if (params.has_public_group === true) {
    qs.set("has_public_group", "true");
  } else if (params.has_public_group === false) {
    qs.set("has_public_group", "false");
  }
  if (params.q && params.q.trim()) {
    qs.set("q", params.q.trim());
  }

  return qs;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? 8500;
  const timeoutController = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, timeoutMs);

  const onExternalAbort = () => timeoutController.abort();
  if (options?.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new DOMException("Aborted", "AbortError");
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: timeoutController.signal,
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status} ${res.statusText}`.trim();
      try {
        const body = await res.json();
        if (typeof body?.detail === "string") detail = body.detail;
        else if (typeof body?.message === "string") detail = body.message;
      } catch {
        // ignore JSON parse errors
      }
      throw new TypesDirectoryApiError(detail, { status: res.status });
    }
    return (await res.json()) as T;
  } catch (err: any) {
    if (err instanceof TypesDirectoryApiError) throw err;
    if (options?.signal?.aborted) {
      throw err;
    }
    if (timedOut) {
      throw new TypesDirectoryApiError("Types directory API timed out", {
        isTimeout: true,
        isNetwork: true,
      });
    }
    if (err?.name === "AbortError") {
      throw err;
    }
    throw new TypesDirectoryApiError(err?.message || "Network error contacting Types directory API", {
      isNetwork: true,
    });
  } finally {
    clearTimeout(timer);
    if (options?.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

// Short TTL cache for global / filtered summary responses
const SUMMARY_CACHE_TTL_MS = 2 * 60 * 1000;
const summaryCache = new Map<string, { data: DirectorySummaryResponse; fetchedAt: number }>();

export async function fetchDirectorySummary(
  params?: DirectoryFilterParams,
  options?: { signal?: AbortSignal; force?: boolean; timeoutMs?: number }
): Promise<DirectorySummaryResponse> {
  const qs = buildDirectoryFilterSearchParams(params);
  const queryStr = qs.toString();
  const cacheKey = queryStr || "__global__";

  if (!options?.force) {
    const cached = summaryCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < SUMMARY_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const url = `${TYPES_DIRECTORY_API_ORIGIN}/api/v1/directory/summary${queryStr ? `?${queryStr}` : ""}`;
  const data = await fetchJsonWithTimeout<DirectorySummaryResponse>(url, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? (queryStr ? 18000 : 8000),
  });

  if (summaryCache.size >= 40) {
    const oldest = summaryCache.keys().next().value;
    if (oldest) summaryCache.delete(oldest);
  }
  summaryCache.set(cacheKey, { data, fetchedAt: Date.now() });
  return data;
}

// Fast LRU cache for GET /api/v1/directory/channels
const CHANNELS_CACHE_TTL_MS = 90 * 1000;
const CHANNELS_CACHE_MAX = 80;
const channelsCache = new Map<string, { data: DirectoryChannelsListResponse; fetchedAt: number }>();

export function clearDirectoryChannelsCache(): void {
  channelsCache.clear();
  summaryCache.clear();
}

export async function queryDirectoryChannels(
  params: DirectoryChannelsQueryParams,
  options?: { signal?: AbortSignal; bypassCache?: boolean; timeoutMs?: number }
): Promise<DirectoryChannelsListResponse> {
  const qs = buildDirectoryFilterSearchParams(params);
  if (params.sort) qs.set("sort", params.sort);
  qs.set("include_probs", params.include_probs === false ? "false" : "true");
  qs.set("include_facets", params.include_facets === true ? "true" : "false");
  qs.set("limit", String(Math.min(200, Math.max(1, params.limit ?? 24))));
  qs.set("offset", String(Math.max(0, params.offset ?? 0)));

  const queryStr = qs.toString();
  if (!options?.bypassCache) {
    const cached = channelsCache.get(queryStr);
    if (cached && Date.now() - cached.fetchedAt < CHANNELS_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const url = `${TYPES_DIRECTORY_API_ORIGIN}/api/v1/directory/channels?${queryStr}`;
  const data = await fetchJsonWithTimeout<DirectoryChannelsListResponse>(url, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? 9000,
  });

  if (channelsCache.size >= CHANNELS_CACHE_MAX) {
    const oldest = channelsCache.keys().next().value;
    if (oldest) channelsCache.delete(oldest);
  }
  channelsCache.set(queryStr, { data, fetchedAt: Date.now() });
  return data;
}

export async function lookupDirectoryChannel(
  channelKey: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<SystemOneDirectoryChannel | null> {
  const clean = channelKey.replace(/^@+/, "").trim();
  if (!clean) return null;
  const url = `${TYPES_DIRECTORY_API_ORIGIN}/api/v1/directory/channels/${encodeURIComponent(clean)}?include_probs=true`;
  try {
    const res = await fetchJsonWithTimeout<DirectoryChannelLookupResponse & SystemOneDirectoryChannel>(
      url,
      {
        signal: options?.signal,
        timeoutMs: options?.timeoutMs ?? 6000,
      }
    );
    if (res?.channel && res.channel.channel_key) {
      return res.channel;
    }
    if (res?.channel_key) {
      return res;
    }
    return null;
  } catch (err) {
    if (err instanceof TypesDirectoryApiError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

export function buildDirectoryExportUrl(
  params: DirectoryFilterParams & { sort?: DirectorySortOption },
  format: "csv" | "ndjson" | "keys",
  limit = 5000
): string {
  const qs = buildDirectoryFilterSearchParams(params);
  qs.set("format", format);
  if (params.sort) qs.set("sort", params.sort);
  qs.set("limit", String(Math.min(50000, Math.max(1, limit))));
  if (format === "ndjson") {
    qs.set("include_probs", "true");
  }
  return `${TYPES_DIRECTORY_API_ORIGIN}/api/v1/directory/export?${qs.toString()}`;
}

export function mapDirectoryChannelToClassified(
  ch: SystemOneDirectoryChannel
): EnrichedClassifiedChannel {
  const topic = ch.topic && ch.topic !== "none" ? ch.topic : "unknown";
  const country = ch.target_country && ch.target_country !== "none" ? ch.target_country : "other";
  const topicProbs =
    ch.topic_probs && Object.keys(ch.topic_probs).length > 0
      ? ch.topic_probs
      : { [topic]: ch.topic_confidence ?? 1 };
  const countryProbs =
    ch.country_probs && Object.keys(ch.country_probs).length > 0
      ? ch.country_probs
      : { [country]: ch.target_country_confidence ?? 1 };
  const readValueProbs = ch.read_value_probs || {};
  const hasReadValue = ch.read_value_score !== null && ch.read_value_score !== undefined;

  return {
    channel: ch.channel_key,
    channelLower: ch.channel_key_lower || ch.channel_key.toLowerCase(),
    topic,
    topicConf: Number(ch.topic_confidence ?? topicProbs[topic] ?? 0),
    topicProbs,
    country,
    countryConf: Number(ch.target_country_confidence ?? countryProbs[country] ?? 0),
    countryProbs,
    domestic: Number(ch.is_domestic_affairs ?? 0),
    hasReadValue,
    readValueScore: hasReadValue ? Number(ch.read_value_score) : null,
    readValueProbs,
    readValueLegend: null,
    tokensIn: Number(ch.input_tokens ?? 0),
    tokensOut: Number(ch.output_tokens ?? 0),
    latencyMs: Number(ch.latency_ms ?? 0),
    model: ch.model || "kev-latest",
    displayName: ch.display_name || undefined,
    avatarUrl: ch.avatar_url || undefined,
    secondaryTopic:
      ch.secondary_topic && ch.secondary_topic !== "none" ? ch.secondary_topic : undefined,
    secondaryCountry:
      ch.secondary_country && ch.secondary_country !== "none" ? ch.secondary_country : undefined,
    sentiment: ch.sentiment || undefined,
    inListenRemote: Boolean(ch.in_listen),
    listenFolderPath: ch.listen_folder_path || undefined,
    hasLinkedGroup: Boolean(ch.has_linked_group),
    groupUsername: ch.group_username || undefined,
    groupTitle: ch.group_title || undefined,
    groupUrl: ch.group_url || undefined,
    source: "api",
  };
}

export function mapUiSortToDirectorySort(uiSort: string): DirectorySortOption {
  switch (uiSort) {
    case "readValAsc":
      return "read_value_asc";
    case "topicConf":
      return "topic_confidence_desc";
    case "countryConf":
      return "country_confidence_desc";
    case "domesticDesc":
      return "domestic_desc";
    case "domesticAsc":
      return "domestic_asc";
    case "channelAsc":
      return "channel_asc";
    case "updatedDesc":
      return "updated_desc";
    case "readValDesc":
    case "aiRelevance":
    default:
      return "read_value_desc";
  }
}
