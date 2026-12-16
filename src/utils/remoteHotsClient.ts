/**
 * Standalone Remote Hots Computing Service Client & Data Transformer
 *
 * Connects directly to https://tg-hots-mc.gogingko.net/api.
 *
 * IMPORTANT: Remote computed clusters are NEVER persisted into local IndexedDB or localStorage.
 */

import { format } from 'date-fns';
import {
  type ClusterTag,
  type HotChannelItem,
  type HotPostItem,
  type HotTopicCluster,
  type HotsAnalysisResult,
  type HotsDateRange,
  type HotsRemoteHeatmapMeta,
  type RemoteActivityTopPost,
  computePostQualityScore,
  extractPostForwards,
  extractPostLinkPreview,
  extractPostReplies,
  extractPostText,
  getDateRangeBounds,
} from './hotsEngine';
import { normalizeSentimentLabel } from './hotsSentiment';
import {
  normalizeChannelId,
  upsertRawPostsIndexedDB,
  type UpsertRawPostsResult,
} from './indexedDbPosts';

export const REMOTE_HOTS_DIRECT_ORIGIN = 'https://tg-hots-mc.gogingko.net';

export type RemoteHotsTimescale = 'today' | 'yesterday' | '3d' | '7d' | '30d';
export type RemoteChannelSort = 'impact' | 'total_views' | 'avg_views' | 'post_count';
export type RemoteTopicPostsSort = 'views' | 'time_desc' | 'time_asc' | 'sim';

export interface RemoteHotsFilterParams {
  folder?: string;
  topicType?: string;
  sentiment?: string;
  q?: string;
  channelSort?: RemoteChannelSort;
}

export interface RemoteFolderEntry {
  name: string;
  count: number;
}

export interface RemoteHotsRunMeta {
  run_id?: number;
  timescale?: string;
  window_start?: number;
  window_end?: number;
  total_posts?: number;
  clean_posts?: number;
  embedded_posts?: number;
  topics_count?: number;
  channels_count?: number;
  duration_ms?: number;
  computed_at?: number;
  is_latest?: number | boolean;
}

export interface RemoteHotsStatusResponse {
  folders?: RemoteFolderEntry[];
  hots?: {
    runs?: Record<string, RemoteHotsRunMeta>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface RemoteTopicNer {
  text?: string;
  type?: string;
  count?: number;
  score?: number;
}

export interface RemoteTopicNumberFact {
  value?: string;
  kind?: string;
  context?: string;
  count?: number;
  score?: number;
}

export interface RemoteTopicTag {
  tag?: string;
  label?: string;
  source?: string;
  score?: number;
}

export interface RemoteTopicAnalysis {
  source?: string;
  model?: string;
  topic?: string;
  topic_confidence?: number;
  secondary_topic?: string;
  primary_region?: string;
  secondary_region?: string;
  domestic_orientation?: string;
  read_value_importance?: string;
  sentiment?: string;
  sentiment_confidence?: number;
  sentiment_score?: number;
  sentiment_polarity?: number;
  numbers?: RemoteTopicNumberFact[];
  ners?: RemoteTopicNer[];
  tags?: RemoteTopicTag[];
}

export interface RemoteTopicSamplePost {
  post_key?: string;
  channel_key?: string;
  post_id?: number | string;
  owner?: string;
  channel_name?: string;
  folder_path?: string;
  root_folder?: string;
  url?: string;
  views?: number;
  views_raw?: string;
  reactions_count?: number;
  reactions?: unknown;
  outlinks_count?: number;
  outlinks?: string[];
  forward_from?: unknown;
  published_at?: number;
  published_iso?: string;
  similarity?: number;
  preview?: string;
  content?: string;
  summary?: string;
  summary_zh?: string;
  headline?: string;
  photos?: unknown[];
  videos?: unknown[];
  documents?: unknown[];
  media_types?: string[];
  media_count?: number;
  raw_data?: Record<string, unknown> | string | null;
}

export interface RemoteHotsTopic {
  rank?: number;
  cluster_id: number;
  title?: string;
  briefing?: string;
  lang?: string;
  title_zh?: string;
  briefing_zh?: string;
  topic_type?: string;
  sentiment?: string;
  sentiment_score?: number;
  analysis?: RemoteTopicAnalysis;
  keywords?: string[];
  hot_score?: number;
  post_count?: number;
  posts_per_hour?: number;
  unique_channels?: number;
  total_views?: number;
  avg_views?: number;
  max_views?: number;
  total_reactions?: number;
  earliest_post_at?: number;
  latest_post_at?: number;
  channel_dist?: Array<{
    channel_key?: string;
    channel_name?: string;
    count?: number;
    views?: number;
  }>;
  folder_dist?: Array<{
    folder?: string;
    count?: number;
  }>;
  sample_posts?: RemoteTopicSamplePost[];
  activity?: {
    posts?: number[];
    views?: number[];
    channels?: number[];
    top_posts?: Array<
      Array<{
        post_key?: string;
        channel_key?: string;
        channel_name?: string;
        published_at?: number;
        views?: number;
        reactions_count?: number;
        url?: string;
        preview?: string;
        summary?: string;
        summary_zh?: string;
        headline?: string;
      }>
    >;
  };
}

export interface RemoteHotsPost {
  id?: number | string;
  post_id?: number | string;
  run_id?: number;
  timescale?: string;
  rank?: number;
  post_key?: string;
  channel_key?: string;
  owner?: string;
  channel_name?: string;
  folder_path?: string;
  root_folder?: string;
  views?: number;
  views_raw?: string;
  reactions_count?: number;
  reactions?: unknown;
  outlinks_count?: number;
  outlinks?: string[];
  forward_from?: unknown;
  published_at?: number;
  published_iso?: string;
  url?: string;
  content_preview?: string;
  content?: string;
  summary?: string;
  summary_zh?: string;
  headline?: string;
  photos?: unknown[];
  videos?: unknown[];
  documents?: unknown[];
  media_types?: string[];
  media_count?: number;
  raw_data?: Record<string, unknown> | string | null;
}

export interface RemoteHotsChannel {
  id?: number | string;
  run_id?: number;
  timescale?: string;
  rank?: number;
  channel_key?: string;
  channel_name?: string;
  folder_path?: string;
  root_folder?: string;
  impact_score?: number;
  post_count?: number;
  total_views?: number;
  avg_views?: number;
  median_views?: number;
  max_views?: number;
  total_reactions?: number;
  hot_topic_count?: number;
  avg_post_gap_sec?: number;
  latest_post_at?: number;
}

export interface RemoteHotsResponse {
  timescale: string;
  run?: RemoteHotsRunMeta | null;
  heatmap?: HotsRemoteHeatmapMeta | null;
  topics?: RemoteHotsTopic[];
  posts?: RemoteHotsPost[];
  channels?: RemoteHotsChannel[];
}

export interface RemoteHotsTopicPostsResponse {
  timescale?: string;
  run_id?: number;
  cluster_id?: number;
  returned_count?: number;
  posts?: RemoteTopicSamplePost[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function mapDateRangeToRemoteTimescale(range: HotsDateRange): RemoteHotsTimescale {
  switch (range) {
    case 'today':
      return 'today';
    case 'yesterday':
      return 'yesterday';
    case '3days':
      return '3d';
    case 'week':
      return '7d';
    case 'all':
    default:
      return '30d';
  }
}

export function normalizeRemoteTimestampMs(ts?: number | string | null): number {
  if (ts == null || ts === '') return 0;
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // Remote API emits Unix epoch seconds; normalize to milliseconds
  return num < 10_000_000_000 ? Math.round(num * 1000) : Math.round(num);
}

function cleanChannelKey(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\/(?:s\/)?/i, '')
    .replace(/^@+/, '')
    .split('/')[0]
    .trim();
}

function parsePostIdFromKeyOrUrl(postKey?: string, url?: string, fallback?: string | number): string {
  if (postKey && typeof postKey === 'string') {
    const dotIdx = postKey.lastIndexOf('.');
    if (dotIdx > 0 && /^\d+$/.test(postKey.slice(dotIdx + 1))) {
      return postKey.slice(dotIdx + 1);
    }
    const colonIdx = postKey.lastIndexOf(':');
    if (colonIdx > 0 && /^\d+$/.test(postKey.slice(colonIdx + 1))) {
      return postKey.slice(colonIdx + 1);
    }
  }
  if (url && typeof url === 'string') {
    const m = url.match(/\/(\d+)(?:[?#].*)?$/);
    if (m?.[1]) return m[1];
  }
  return String(fallback ?? postKey ?? '');
}

function formatRemoteDateStr(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  try {
    return format(new Date(ms), 'MMM d, yyyy HH:mm');
  } catch {
    return '';
  }
}

function formatCategoryLabel(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const cleaned = raw.trim();
  if (!cleaned) return undefined;
  return cleaned
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function extractNonTelegramDomains(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g) || [];
  const domains = new Set<string>();
  for (const m of matches) {
    try {
      const host = new URL(m).hostname.replace(/^www\./i, '').toLowerCase();
      if (host && host !== 't.me' && host !== 'telegram.me') {
        domains.add(host);
      }
    } catch {
      // ignore invalid URLs
    }
  }
  return Array.from(domains);
}

function resolveRemoteSentimentScore(topic: RemoteHotsTopic): number | undefined {
  const polarity = topic.analysis?.sentiment_polarity;
  if (typeof polarity === 'number' && Number.isFinite(polarity)) {
    return Math.max(-1, Math.min(1, polarity));
  }
  const rawScore = topic.analysis?.sentiment_score ?? topic.sentiment_score;
  if (typeof rawScore === 'number' && Number.isFinite(rawScore)) {
    // Kev sentiment_score often ranges around 0..4 with ~2 neutral; normalize softly to [-1, 1] if > 1
    if (rawScore >= -1 && rawScore <= 1) return rawScore;
    return Math.max(-1, Math.min(1, (rawScore - 2) / 2));
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Direct Remote API Fetchers (ZERO IndexedDB / localStorage Caching)
// ---------------------------------------------------------------------------

const REMOTE_HOTS_API_BASE = `${REMOTE_HOTS_DIRECT_ORIGIN}/api`;

async function fetchRemoteJson<T>(
  path: string,
  options: { method?: 'GET' | 'POST'; signal?: AbortSignal } = {}
): Promise<T> {
  const url = `${REMOTE_HOTS_API_BASE}${path}`;
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: options.signal,
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) {
    let errMsg = `Remote service returned HTTP ${res.status}`;
    try {
      if (contentType.includes('application/json')) {
        const body = await res.json();
        if (typeof body?.error === 'string' && body.error) errMsg = body.error;
        else if (typeof body?.detail === 'string' && body.detail) errMsg = body.detail;
      }
    } catch {
      // ignore parse failure
    }
    throw new Error(errMsg);
  }

  if (!contentType.includes('application/json')) {
    throw new Error('Remote hots service returned a non-JSON response');
  }

  return (await res.json()) as T;
}

export async function fetchRemoteHotsStatus(
  signal?: AbortSignal
): Promise<RemoteHotsStatusResponse> {
  return fetchRemoteJson<RemoteHotsStatusResponse>('/status', { signal });
}

export async function fetchRemoteHots(
  timescale: RemoteHotsTimescale,
  filters: RemoteHotsFilterParams = {},
  signal?: AbortSignal
): Promise<RemoteHotsResponse> {
  const params = new URLSearchParams();
  if (filters.folder?.trim()) params.set('folder', filters.folder.trim());
  if (filters.topicType?.trim()) params.set('topic_type', filters.topicType.trim());
  if (filters.sentiment?.trim()) params.set('sentiment', filters.sentiment.trim());
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  if (filters.channelSort?.trim()) params.set('channel_sort', filters.channelSort.trim());

  const qs = params.toString();
  return fetchRemoteJson<RemoteHotsResponse>(
    `/hots/${encodeURIComponent(timescale)}${qs ? `?${qs}` : ''}`,
    { signal }
  );
}

export interface FetchRemoteTopicPostsOptions {
  runId?: number;
  sort?: RemoteTopicPostsSort;
  bucketStart?: number;
  bucketEnd?: number;
  includeRawData?: boolean;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export async function fetchRemoteTopicPosts(
  timescale: RemoteHotsTimescale,
  clusterId: number,
  options: FetchRemoteTopicPostsOptions = {}
): Promise<RemoteHotsTopicPostsResponse> {
  const params = new URLSearchParams();
  if (typeof options.runId === 'number' && Number.isInteger(options.runId) && options.runId > 0) {
    params.set('run_id', String(options.runId));
  }
  if (options.sort) {
    params.set('sort', options.sort);
  }
  if (typeof options.bucketStart === 'number' && Number.isFinite(options.bucketStart)) {
    params.set('bucket_start', String(options.bucketStart));
  }
  if (typeof options.bucketEnd === 'number' && Number.isFinite(options.bucketEnd)) {
    params.set('bucket_end', String(options.bucketEnd));
  }
  if (typeof options.includeRawData === 'boolean') {
    params.set('include_raw_data', options.includeRawData ? 'true' : 'false');
  }
  if (typeof options.limit === 'number' && Number.isInteger(options.limit) && options.limit > 0) {
    params.set('limit', String(Math.min(500, options.limit)));
  }
  if (typeof options.offset === 'number' && Number.isInteger(options.offset) && options.offset > 0) {
    params.set('offset', String(options.offset));
  }
  const qs = params.toString();
  return fetchRemoteJson<RemoteHotsTopicPostsResponse>(
    `/hots/${encodeURIComponent(timescale)}/topics/${clusterId}/posts${qs ? `?${qs}` : ''}`,
    { signal: options.signal }
  );
}

const remoteBucketPostsCache = new Map<string, CachedRemoteTopicPostsEntry>();
const remoteBucketPostsInFlight = new Map<string, Promise<CachedRemoteTopicPostsEntry>>();

export function getCachedRemoteTopicBucketPosts(
  timescale: string,
  clusterId: number,
  bucketStartSec: number,
  bucketEndSec: number,
  runId?: number
): CachedRemoteTopicPostsEntry | null {
  const key = `${buildRemoteTopicPostsCacheKey(timescale, clusterId, runId)}:${Math.floor(bucketStartSec)}:${Math.floor(bucketEndSec)}`;
  const entry = remoteBucketPostsCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > REMOTE_TOPIC_POSTS_CACHE_TTL_MS) {
    remoteBucketPostsCache.delete(key);
    return null;
  }
  remoteBucketPostsCache.delete(key);
  remoteBucketPostsCache.set(key, entry);
  return entry;
}

export async function fetchRemoteTopicBucketPostsCached(
  timescale: RemoteHotsTimescale,
  clusterId: number,
  bucketStartSec: number,
  bucketEndSec: number,
  options: { runId?: number; limit?: number; sort?: RemoteTopicPostsSort } = {}
): Promise<CachedRemoteTopicPostsEntry> {
  const cached = getCachedRemoteTopicBucketPosts(
    timescale,
    clusterId,
    bucketStartSec,
    bucketEndSec,
    options.runId
  );
  if (cached) return cached;

  const key = `${buildRemoteTopicPostsCacheKey(timescale, clusterId, options.runId)}:${Math.floor(bucketStartSec)}:${Math.floor(bucketEndSec)}`;
  const existingFlight = remoteBucketPostsInFlight.get(key);
  if (existingFlight) return existingFlight;

  const flight = (async () => {
    const res = await fetchRemoteTopicPosts(timescale, clusterId, {
      runId: options.runId,
      sort: options.sort || 'views',
      bucketStart: bucketStartSec,
      bucketEnd: bucketEndSec,
      includeRawData: false,
      limit: options.limit ?? 3,
    });
    const posts = transformRemoteTopicPostsToHotPosts(res);
    const returnedCount =
      typeof res.returned_count === 'number' && res.returned_count >= 0
        ? res.returned_count
        : posts.length;
    const entry: CachedRemoteTopicPostsEntry = {
      posts,
      returnedCount,
      fetchedAt: Date.now(),
    };
    remoteBucketPostsCache.set(key, entry);
    while (remoteBucketPostsCache.size > 160) {
      const oldestKey = remoteBucketPostsCache.keys().next().value;
      if (oldestKey === undefined) break;
      remoteBucketPostsCache.delete(oldestKey);
    }
    return entry;
  })().finally(() => {
    remoteBucketPostsInFlight.delete(key);
  });

  remoteBucketPostsInFlight.set(key, flight);
  return flight;
}

export interface CachedRemoteTopicPostsEntry {
  posts: HotPostItem[];
  returnedCount: number;
  expectedCount?: number;
  fetchedAt: number;
}

const REMOTE_TOPIC_POSTS_CACHE_TTL_MS = 10 * 60 * 1000;
const REMOTE_TOPIC_POSTS_CACHE_MAX_ENTRIES = 80;
const remoteTopicPostsMemoryCache = new Map<string, CachedRemoteTopicPostsEntry>();
const remoteTopicPostsInFlight = new Map<string, Promise<CachedRemoteTopicPostsEntry>>();

export function buildRemoteTopicPostsCacheKey(
  timescale: string,
  clusterId: number,
  runId?: number
): string {
  return `${timescale}:${typeof runId === 'number' && runId > 0 ? runId : 'latest'}:${clusterId}`;
}

export function getCachedRemoteTopicPosts(
  timescale: string,
  clusterId: number,
  runId?: number
): CachedRemoteTopicPostsEntry | null {
  const key = buildRemoteTopicPostsCacheKey(timescale, clusterId, runId);
  const entry = remoteTopicPostsMemoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > REMOTE_TOPIC_POSTS_CACHE_TTL_MS) {
    remoteTopicPostsMemoryCache.delete(key);
    return null;
  }
  // Refresh LRU order
  remoteTopicPostsMemoryCache.delete(key);
  remoteTopicPostsMemoryCache.set(key, entry);
  return entry;
}

export function seedRemoteTopicPostsCache(
  timescale: string,
  clusterId: number,
  posts: HotPostItem[],
  options: { runId?: number; returnedCount?: number; expectedCount?: number } = {}
): void {
  if (!Array.isArray(posts) || posts.length === 0) return;
  const key = buildRemoteTopicPostsCacheKey(timescale, clusterId, options.runId);
  const entry: CachedRemoteTopicPostsEntry = {
    posts,
    returnedCount:
      typeof options.returnedCount === 'number' && options.returnedCount >= 0
        ? options.returnedCount
        : posts.length,
    expectedCount: options.expectedCount,
    fetchedAt: Date.now(),
  };
  if (remoteTopicPostsMemoryCache.has(key)) {
    remoteTopicPostsMemoryCache.delete(key);
  }
  remoteTopicPostsMemoryCache.set(key, entry);
  while (remoteTopicPostsMemoryCache.size > REMOTE_TOPIC_POSTS_CACHE_MAX_ENTRIES) {
    const oldestKey = remoteTopicPostsMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    remoteTopicPostsMemoryCache.delete(oldestKey);
  }
}

export async function fetchRemoteTopicPostsCached(
  timescale: RemoteHotsTimescale,
  clusterId: number,
  options: { runId?: number; sort?: RemoteTopicPostsSort; expectedCount?: number } = {}
): Promise<CachedRemoteTopicPostsEntry> {
  const cached = getCachedRemoteTopicPosts(timescale, clusterId, options.runId);
  if (cached) return cached;

  const key = buildRemoteTopicPostsCacheKey(timescale, clusterId, options.runId);
  const existingFlight = remoteTopicPostsInFlight.get(key);
  if (existingFlight) return existingFlight;

  const flight = (async () => {
    const res = await fetchRemoteTopicPosts(timescale, clusterId, {
      runId: options.runId,
      sort: options.sort || 'views',
    });
    const posts = transformRemoteTopicPostsToHotPosts(res);
    const returnedCount =
      typeof res.returned_count === 'number' && res.returned_count >= 0
        ? res.returned_count
        : posts.length;
    const expectedCount =
      typeof (res as Record<string, unknown>).post_count === 'number'
        ? Number((res as Record<string, unknown>).post_count)
        : options.expectedCount;
    const entry: CachedRemoteTopicPostsEntry = {
      posts,
      returnedCount,
      expectedCount,
      fetchedAt: Date.now(),
    };
    seedRemoteTopicPostsCache(timescale, clusterId, posts, {
      runId: options.runId,
      returnedCount,
      expectedCount,
    });
    return entry;
  })().finally(() => {
    remoteTopicPostsInFlight.delete(key);
  });

  remoteTopicPostsInFlight.set(key, flight);
  return flight;
}

export async function triggerRemoteHotsRecompute(
  timescale?: RemoteHotsTimescale,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const qs = timescale ? `?timescale=${encodeURIComponent(timescale)}` : '';
  return fetchRemoteJson<Record<string, unknown>>(`/control/recompute-hots${qs}`, {
    method: 'POST',
    signal,
  });
}

// ---------------------------------------------------------------------------
// Transformers: Remote OpenAPI Payloads -> Mature HotsDashboard UI Types
// ---------------------------------------------------------------------------

function parseRemoteRawData(rawData: unknown): Record<string, any> | null {
  if (!rawData) return null;
  if (typeof rawData === 'object' && !Array.isArray(rawData)) {
    return { ...(rawData as Record<string, any>) };
  }
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, any>;
        }
      } catch {
        // ignore malformed raw_data JSON string
      }
    }
  }
  return null;
}

export function transformRemotePostItem(
  raw: RemoteHotsPost | RemoteTopicSamplePost,
  fallbackIndex = 0
): HotPostItem {
  const parsedRawData = parseRemoteRawData(raw.raw_data);

  const channelKey = cleanChannelKey(
    raw.channel_key ||
      raw.owner ||
      (typeof parsedRawData?.user === 'string' ? parsedRawData.user : undefined)
  );
  const channelTitle = (
    raw.channel_name ||
    (typeof parsedRawData?.author === 'string' && parsedRawData.author.trim()
      ? parsedRawData.author
      : '') ||
    channelKey ||
    'Telegram Channel'
  ).trim();
  const postKey =
    (typeof raw.post_key === 'string' && raw.post_key.trim()) ||
    `${channelKey || 'remote'}.${raw.post_id ?? fallbackIndex + 1}`;
  const postId = parsePostIdFromKeyOrUrl(
    postKey,
    raw.url || (typeof parsedRawData?.url === 'string' ? parsedRawData.url : undefined),
    raw.post_id ?? (raw as RemoteHotsPost).id ?? fallbackIndex + 1
  );

  // Resolve timestamp from published_at or raw_data.date / published_iso
  let dateMs = normalizeRemoteTimestampMs(raw.published_at);
  if (!dateMs) {
    const isoCandidate = parsedRawData?.date || raw.published_iso;
    if (typeof isoCandidate === 'string' && isoCandidate) {
      const parsedTs = Date.parse(isoCandidate);
      if (Number.isFinite(parsedTs) && parsedTs > 0) {
        dateMs = parsedTs;
      }
    } else if (typeof isoCandidate === 'number') {
      dateMs = normalizeRemoteTimestampMs(isoCandidate);
    }
  }

  const views = Math.max(0, Number(raw.views) || 0);
  const reactionsCount = Math.max(0, Number(raw.reactions_count) || 0);
  const postUrl =
    (typeof parsedRawData?.url === 'string' && parsedRawData.url.trim()) ||
    (typeof raw.url === 'string' && raw.url.trim()) ||
    (channelKey && /^\d+$/.test(postId) ? `https://t.me/${channelKey}/${postId}` : undefined);

  // Build full post.data starting from raw_data (exact Global tab format) with safe fallbacks
  const mergedData: Record<string, any> = parsedRawData ? { ...parsedRawData } : {};

  if (!mergedData.url && postUrl) {
    mergedData.url = postUrl;
  }
  if (!mergedData.date) {
    if (raw.published_iso) {
      mergedData.date = raw.published_iso;
    } else if (dateMs > 0) {
      mergedData.date = Math.floor(dateMs / 1000);
    }
  }
  if (!mergedData.user && channelKey) {
    mergedData.user = `https://t.me/${channelKey}`;
  }
  if (mergedData.views == null || mergedData.views === '') {
    mergedData.views = raw.views_raw || views;
  }
  if (!mergedData.content && !mergedData.message && !mergedData.text) {
    const fallbackText = String(
      raw.content ||
        (raw as RemoteHotsPost).content_preview ||
        (raw as RemoteTopicSamplePost).preview ||
        ''
    ).trim();
    if (fallbackText) {
      mergedData.content = fallbackText;
    }
  }
  if ((!Array.isArray(mergedData.photos) || mergedData.photos.length === 0) && Array.isArray(raw.photos) && raw.photos.length > 0) {
    mergedData.photos = raw.photos;
  }
  if ((!Array.isArray(mergedData.videos) || mergedData.videos.length === 0) && Array.isArray(raw.videos) && raw.videos.length > 0) {
    mergedData.videos = raw.videos;
  }
  if ((!Array.isArray(mergedData.documents) || mergedData.documents.length === 0) && Array.isArray(raw.documents) && raw.documents.length > 0) {
    mergedData.documents = raw.documents;
  }
  if (!mergedData.reactions && raw.reactions) {
    mergedData.reactions = raw.reactions;
  }
  if (!mergedData.outlinks && Array.isArray(raw.outlinks) && raw.outlinks.length > 0) {
    mergedData.outlinks = raw.outlinks;
  }
  if (!mergedData.forward_from && raw.forward_from) {
    mergedData.forward_from = raw.forward_from;
  }
  if (!mergedData.linkPreview && mergedData.link_preview && typeof mergedData.link_preview === 'object') {
    mergedData.linkPreview = mergedData.link_preview;
  }
  if (raw.folder_path && !mergedData.folder_path) {
    mergedData.folder_path = raw.folder_path;
  }
  if (raw.root_folder && !mergedData.root_folder) {
    mergedData.root_folder = raw.root_folder;
  }

  const probeWrapper = { data: mergedData, content: raw.content, views };
  const fullText = (
    extractPostText(probeWrapper) ||
    String(
      raw.content ||
        (raw as RemoteHotsPost).content_preview ||
        (raw as RemoteTopicSamplePost).preview ||
        ''
    )
  ).trim();
  const cleanSnippet = fullText.replace(/\s+/g, ' ').trim().slice(0, 280);
  const linkPreview = extractPostLinkPreview(probeWrapper);

  const photosArr = Array.isArray(mergedData.photos) ? mergedData.photos : [];
  const videosArr = Array.isArray(mergedData.videos) ? mergedData.videos : [];
  const docsArr = Array.isArray(mergedData.documents) ? mergedData.documents : [];
  const hasPhoto = photosArr.length > 0;
  const hasVideo = videosArr.length > 0;
  const hasDoc = docsArr.length > 0;
  const hasMedia = hasPhoto || hasVideo || hasDoc || (Number(raw.media_count) || 0) > 0;
  let mediaType: HotPostItem['mediaType'];
  if (hasPhoto && hasVideo) mediaType = 'mixed';
  else if (hasVideo) mediaType = 'video';
  else if (hasPhoto) mediaType = 'photo';
  else if (hasDoc) mediaType = 'document';

  const forwards = extractPostForwards(probeWrapper);
  const replies = extractPostReplies(probeWrapper) || reactionsCount;
  const qualityScore = computePostQualityScore({
    data: mergedData,
    views,
    forwards,
    replies,
    text: fullText,
    linkPreview,
  });

  const serverSummaryRaw =
    (typeof raw.summary === 'string' && raw.summary.trim()) ||
    (typeof raw.headline === 'string' && raw.headline.trim()) ||
    (typeof raw.summary_zh === 'string' && raw.summary_zh.trim()) ||
    undefined;

  return {
    id: postId,
    key: postKey,
    channelId: channelKey || channelTitle,
    channelUsername: channelKey,
    channelName: channelKey || channelTitle,
    channelTitle,
    text: fullText,
    cleanSnippet,
    summary: serverSummaryRaw,
    views,
    forwards,
    replies,
    date: dateMs,
    dateStr: formatRemoteDateStr(dateMs),
    url: postUrl,
    linkPreview,
    hasMedia,
    mediaType,
    qualityScore,
    data: mergedData,
    raw,
  };
}

export function transformRemoteTopicPostsToHotPosts(
  response: RemoteHotsTopicPostsResponse
): HotPostItem[] {
  const list = Array.isArray(response?.posts) ? response.posts : [];
  return list.map((p, idx) => transformRemotePostItem(p, idx));
}

function buildRemoteTopicTags(topic: RemoteHotsTopic): {
  tags: ClusterTag[];
  persons: string[];
  entities: string[];
  facts: string[];
  keywords: string[];
} {
  const tags: ClusterTag[] = [];
  const persons: string[] = [];
  const entities: string[] = [];
  const facts: string[] = [];
  const keywords: string[] = [];
  const seen = new Set<string>();

  const pushTag = (type: ClusterTag['type'], rawLabel?: string) => {
    const label = (rawLabel || '').trim();
    if (!label) return;
    const dedupeKey = `${type}:${label.toLowerCase()}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    tags.push({ type, label });
  };

  const ners = Array.isArray(topic.analysis?.ners) ? topic.analysis!.ners! : [];
  for (const ner of ners.slice(0, 8)) {
    const label = (ner.text || '').trim();
    if (!label) continue;
    const nerType = String(ner.type || '').toUpperCase();
    if (nerType === 'PER' || nerType === 'PERSON') {
      if (persons.length < 4 && !persons.includes(label)) {
        persons.push(label);
        pushTag('person', label);
      }
    } else {
      if (entities.length < 5 && !entities.includes(label)) {
        entities.push(label);
        pushTag('entity', label);
      }
    }
  }

  const numbers = Array.isArray(topic.analysis?.numbers) ? topic.analysis!.numbers! : [];
  for (const fact of numbers.slice(0, 2)) {
    const val = (fact.value || '').trim();
    if (!val) continue;
    if (!facts.includes(val)) {
      facts.push(val);
      pushTag('fact', val);
    }
  }

  const analysisTags = Array.isArray(topic.analysis?.tags) ? topic.analysis!.tags! : [];
  for (const t of analysisTags.slice(0, 6)) {
    const label = (t.label || t.tag || '').trim();
    if (!label) continue;
    if (!keywords.includes(label)) {
      keywords.push(label);
      pushTag('keyword', label);
    }
  }

  const rawKeywords = Array.isArray(topic.keywords) ? topic.keywords : [];
  for (const kw of rawKeywords.slice(0, 6)) {
    const label = String(kw || '').trim();
    if (!label) continue;
    if (!keywords.includes(label)) {
      keywords.push(label);
      pushTag('keyword', label);
    }
  }

  return { tags, persons, entities, facts, keywords };
}

export function transformRemoteTopic(
  topic: RemoteHotsTopic,
  timescale: string,
  runId?: number
): HotTopicCluster {
  const samplePosts = Array.isArray(topic.sample_posts)
    ? topic.sample_posts.map((p, idx) => transformRemotePostItem(p, idx))
    : [];

  const title = (topic.title || topic.title_zh || `Cluster #${topic.cluster_id}`).trim();
  const rawTitleZh = (topic.title_zh || '').trim();
  const titleZh = rawTitleZh && rawTitleZh !== title ? rawTitleZh : undefined;

  const rawBriefing = (topic.briefing || '').trim();
  const rawBriefingZh = (topic.briefing_zh || '').trim();
  const summary = rawBriefing || rawBriefingZh || samplePosts[0]?.cleanSnippet || '';
  const briefingZh = rawBriefingZh && rawBriefingZh !== summary ? rawBriefingZh : undefined;

  const { tags, persons, entities, facts, keywords } = buildRemoteTopicTags(topic);

  const channelsFromDist = Array.isArray(topic.channel_dist)
    ? topic.channel_dist
        .map((c) => (c.channel_name || cleanChannelKey(c.channel_key) || '').trim())
        .filter(Boolean)
    : [];
  const channelsFallback = Array.from(
    new Set(samplePosts.map((p) => p.channelTitle || p.channelName).filter(Boolean))
  );
  const channels = channelsFromDist.length > 0 ? channelsFromDist : channelsFallback;

  const domainSet = new Set<string>();
  for (const sp of samplePosts) {
    if (sp.linkPreview?.domain) {
      domainSet.add(sp.linkPreview.domain);
    }
    const outlinks = Array.isArray(sp.data?.outlinks) ? sp.data.outlinks : [];
    for (const ol of outlinks) {
      if (typeof ol === 'string') {
        for (const d of extractNonTelegramDomains(ol)) {
          domainSet.add(d);
        }
      }
    }
    for (const d of extractNonTelegramDomains(sp.text)) {
      domainSet.add(d);
    }
  }

  const earliestMs = normalizeRemoteTimestampMs(topic.earliest_post_at);
  const latestMs = normalizeRemoteTimestampMs(topic.latest_post_at);
  const sampleTimes = samplePosts.map((p) => p.date).filter((d) => d > 0);
  const startTs = earliestMs || (sampleTimes.length ? Math.min(...sampleTimes) : Date.now());
  const endTs = latestMs || (sampleTimes.length ? Math.max(...sampleTimes) : startTs);

  const folderDist = Array.isArray(topic.folder_dist)
    ? topic.folder_dist
        .filter((f) => f && typeof f.folder === 'string' && f.folder.trim())
        .map((f) => ({ folder: f.folder!.trim(), count: Number(f.count) || 0 }))
    : [];

  const topPostsMatrix: RemoteActivityTopPost[][] | undefined =
    topic.activity && Array.isArray(topic.activity.top_posts)
      ? topic.activity.top_posts.map((bucketList) => {
          if (!Array.isArray(bucketList)) return [];
          return bucketList
            .filter((item) => item && typeof item === 'object')
            .map((item, itemIdx): RemoteActivityTopPost => {
              const chKey = cleanChannelKey(item.channel_key);
              const chName = (item.channel_name || chKey || 'Channel').trim();
              const postKey =
                (typeof item.post_key === 'string' && item.post_key.trim()) ||
                `${chKey || 'post'}.${itemIdx + 1}`;
              const serverSummary =
                (typeof item.summary === 'string' && item.summary.trim()) ||
                (typeof item.headline === 'string' && item.headline.trim()) ||
                (typeof item.summary_zh === 'string' && item.summary_zh.trim()) ||
                undefined;
              return {
                postKey,
                channelKey: chKey,
                channelName: chName,
                publishedAt: normalizeRemoteTimestampMs(item.published_at),
                views: Math.max(0, Number(item.views) || 0),
                reactionsCount: Math.max(0, Number(item.reactions_count) || 0),
                url: typeof item.url === 'string' && item.url.trim() ? item.url.trim() : undefined,
                preview: typeof item.preview === 'string' ? item.preview.trim() : '',
                summary: serverSummary,
              };
            });
        })
      : undefined;

  const activity =
    topic.activity &&
    Array.isArray(topic.activity.posts) &&
    Array.isArray(topic.activity.views) &&
    Array.isArray(topic.activity.channels)
      ? {
          posts: topic.activity.posts.map((n) => Math.max(0, Number(n) || 0)),
          views: topic.activity.views.map((n) => Math.max(0, Number(n) || 0)),
          channels: topic.activity.channels.map((n) => Math.max(0, Number(n) || 0)),
          topPosts: topPostsMatrix,
        }
      : undefined;

  const rawCategory = topic.topic_type || topic.analysis?.topic;
  const postCount = Math.max(samplePosts.length, Number(topic.post_count) || 0);

  return {
    id: `remote:${timescale}:${runId ?? 'latest'}:${topic.cluster_id}`,
    title,
    titleZh,
    summary,
    briefingZh,
    isAiGenerated: false,
    clusterSource: 'remote',
    category: formatCategoryLabel(rawCategory),
    sentiment: normalizeSentimentLabel(topic.sentiment || topic.analysis?.sentiment),
    sentimentScore: resolveRemoteSentimentScore(topic),
    keywords,
    domains: Array.from(domainSet),
    persons,
    entities,
    facts,
    tags,
    posts: samplePosts,
    postCount,
    totalViews: Math.max(0, Number(topic.total_views) || 0),
    totalForwards: 0,
    totalReplies: Math.max(0, Number(topic.total_reactions) || 0),
    channels,
    hotScore: Math.round((Number(topic.hot_score) || 0) * 10) / 10,
    representativePost: samplePosts[0],
    isRemote: true,
    remoteClusterId: topic.cluster_id,
    remoteRunId: runId,
    remoteTimescale: timescale,
    remoteLang: topic.lang,
    remoteRegion: formatCategoryLabel(topic.analysis?.primary_region),
    remoteFolderDist: folderDist.length > 0 ? folderDist : undefined,
    remoteActivity: activity,
    remotePostsLoaded: samplePosts.length >= postCount,
    timeSpan: {
      start: startTs,
      end: endTs,
    },
  };
}

export function transformRemoteChannel(channel: RemoteHotsChannel): HotChannelItem {
  const channelKey = cleanChannelKey(channel.channel_key);
  const title = (channel.channel_name || channelKey || 'Telegram Channel').trim();
  const isPrivate = channelKey.startsWith('-100');
  const postCount = Math.max(0, Number(channel.post_count) || 0);
  const totalViews = Math.max(0, Number(channel.total_views) || 0);
  const avgViews =
    typeof channel.avg_views === 'number' && Number.isFinite(channel.avg_views)
      ? Math.round(channel.avg_views)
      : postCount > 0
        ? Math.round(totalViews / postCount)
        : 0;

  return {
    channelId: channelKey || title,
    channelUsername: channelKey,
    channelName: channelKey || title,
    title,
    avatarUrl:
      channelKey && !isPrivate
        ? `https://i.gogingko.net/api/v1/v/telegram-profile/${channelKey}`
        : undefined,
    postCount,
    totalViews,
    totalForwards: 0,
    totalReplies: Math.max(0, Number(channel.total_reactions) || 0),
    avgViews,
    activityScore: Math.round((Number(channel.impact_score) || 0) * 10) / 10,
    latestPostTime: normalizeRemoteTimestampMs(channel.latest_post_at),
    samplePosts: [],
  };
}

export function transformRemoteHotsToAnalysisResult(
  remote: RemoteHotsResponse,
  dateRange: HotsDateRange
): HotsAnalysisResult {
  const run = remote.run || {};
  const runId = typeof run.run_id === 'number' ? run.run_id : undefined;
  const timescale = remote.timescale || mapDateRangeToRemoteTimescale(dateRange);

  const fallbackBounds = getDateRangeBounds(dateRange);
  const windowStart = normalizeRemoteTimestampMs(run.window_start) || fallbackBounds.start;
  const windowEnd = normalizeRemoteTimestampMs(run.window_end) || fallbackBounds.end;

  const hotTopics = Array.isArray(remote.topics)
    ? remote.topics.map((tp) => transformRemoteTopic(tp, timescale, runId))
    : [];

  const hotPosts = Array.isArray(remote.posts)
    ? remote.posts.map((p, idx) => transformRemotePostItem(p, idx))
    : [];

  const hotChannels = Array.isArray(remote.channels)
    ? remote.channels.map((ch) => transformRemoteChannel(ch))
    : [];

  const totalPosts = Math.max(hotPosts.length, Number(run.total_posts) || 0);
  const cleanPosts =
    typeof run.clean_posts === 'number' && run.clean_posts >= 0 ? run.clean_posts : totalPosts;
  const meaninglessPosts = Math.max(0, totalPosts - cleanPosts);
  const channelsCount = Math.max(hotChannels.length, Number(run.channels_count) || 0);
  const computedAt = normalizeRemoteTimestampMs(run.computed_at) || Date.now();

  const heatmap =
    remote.heatmap &&
    Array.isArray(remote.heatmap.labels) &&
    remote.heatmap.labels.length > 0
      ? {
          unit: String(remote.heatmap.unit || 'hour'),
          labels: remote.heatmap.labels.map(String),
          full_labels: Array.isArray(remote.heatmap.full_labels)
            ? remote.heatmap.full_labels.map(String)
            : remote.heatmap.labels.map(String),
          bucket_starts: Array.isArray(remote.heatmap.bucket_starts)
            ? remote.heatmap.bucket_starts.map((v) => Number(v)).filter((v) => Number.isFinite(v))
            : undefined,
          bucket_step_sec:
            typeof remote.heatmap.bucket_step_sec === 'number' &&
            Number.isFinite(remote.heatmap.bucket_step_sec) &&
            remote.heatmap.bucket_step_sec > 0
              ? remote.heatmap.bucket_step_sec
              : undefined,
          timezone:
            typeof remote.heatmap.timezone === 'string' && remote.heatmap.timezone.trim()
              ? remote.heatmap.timezone.trim()
              : undefined,
        }
      : undefined;

  return {
    dateRange,
    timeWindow: {
      start: windowStart,
      end: windowEnd,
    },
    totalPostsAnalyzed: totalPosts,
    filteredPostsCount: cleanPosts,
    meaninglessPostsCount: meaninglessPosts,
    spamPostsCount: 0,
    substantivePostsCount: cleanPosts,
    totalChannelsScanned: channelsCount,
    activeChannelsCount: channelsCount,
    hotTopics,
    hotPosts,
    hotChannels,
    computedAt,
    isTopicsComputing: false,
    isRemote: true,
    remoteMeta: {
      runId,
      timescale,
      durationMs: typeof run.duration_ms === 'number' ? run.duration_ms : undefined,
      embeddedPosts: typeof run.embedded_posts === 'number' ? run.embedded_posts : undefined,
      cleanPosts,
      heatmap,
    },
  };
}

// ---------------------------------------------------------------------------
// Local Post Cache Enrichment from Remote `.raw_data` Payloads
// (Caches ONLY individual raw Telegram posts into GingkoListenPostsDB —
//  NEVER caches remote computed cluster structures.)
// ---------------------------------------------------------------------------

const MAX_REMOTE_POST_SIGNATURE_CACHE = 12_000;
const cachedRemotePostSignatures = new Map<string, string>();

function buildChannelToListenNodesMap(listenItems?: any[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (!Array.isArray(listenItems) || listenItems.length === 0) return map;

  for (const item of listenItems) {
    if (!item || item.type !== 'channel' || !item.id) continue;
    const normChannel = normalizeChannelId(item.argument || item.name || '');
    if (!normChannel) continue;
    let list = map.get(normChannel);
    if (!list) {
      list = [];
      map.set(normChannel, list);
    }
    if (!list.includes(item.id)) {
      list.push(item.id);
    }
  }
  return map;
}

function buildRawCacheRecordFromRemotePost(
  raw: RemoteHotsPost | RemoteTopicSamplePost
): { key: string; id: string; channel_id: string; timestamp: number; data: Record<string, any> } | null {
  if (!raw || typeof raw !== 'object') return null;

  const rawData = parseRemoteRawData(raw.raw_data);
  if (!rawData) return null;

  const channelRaw = cleanChannelKey(raw.channel_key);
  const channelId = normalizeChannelId(
    channelRaw ||
      (raw.post_key && raw.post_key.includes('.') ? raw.post_key.split('.')[0] : '') ||
      (typeof rawData.url === 'string' ? rawData.url : '')
  );

  const postKey = (
    raw.post_key ||
    (channelRaw && raw.post_id != null ? `${channelRaw}.${raw.post_id}` : '') ||
    (channelId && raw.post_id != null ? `${channelId}.${raw.post_id}` : '')
  ).trim();

  if (!postKey || !channelId) return null;

  const timestamp =
    normalizeRemoteTimestampMs(rawData.date) ||
    normalizeRemoteTimestampMs(raw.published_iso) ||
    normalizeRemoteTimestampMs(raw.published_at);

  if (!timestamp) return null;

  // Preserve the exact raw_data TelegramPost payload, filling core fields only if absent
  const enrichedData: Record<string, any> = {
    ...rawData,
  };
  if (!enrichedData._type) {
    enrichedData._type = 'telegram.TelegramPost';
  }
  if (!enrichedData.url && raw.url) {
    enrichedData.url = raw.url;
  }
  if (!enrichedData.date) {
    enrichedData.date = raw.published_iso || new Date(timestamp).toISOString();
  }
  if (!enrichedData.owner && (raw.owner || raw.channel_name)) {
    enrichedData.owner = raw.owner || raw.channel_name;
  }
  if (enrichedData.views == null && (raw.views_raw || raw.views != null)) {
    enrichedData.views = raw.views_raw || raw.views;
  }

  return {
    key: postKey,
    id: postKey,
    channel_id: channelId,
    timestamp,
    data: enrichedData,
  };
}

function computeRemoteRawPostSignature(
  rec: { key: string; timestamp: number; data: Record<string, any> },
  mappedNodes: string[]
): string {
  const views = String(rec.data?.views ?? '');
  const edited = String(rec.data?.edited ?? '');
  const reactionsLen = Array.isArray(rec.data?.reactions) ? rec.data.reactions.length : 0;
  const contentLen = typeof rec.data?.content === 'string' ? rec.data.content.length : 0;
  const nodesKey = mappedNodes.length > 0 ? mappedNodes.join(',') : '';
  return `${rec.timestamp}|${views}|${edited}|${reactionsLen}|${contentLen}|${nodesKey}`;
}

function rememberRemotePostSignature(key: string, sig: string) {
  if (cachedRemotePostSignatures.size >= MAX_REMOTE_POST_SIGNATURE_CACHE) {
    const oldestKey = cachedRemotePostSignatures.keys().next().value;
    if (oldestKey) cachedRemotePostSignatures.delete(oldestKey);
  }
  cachedRemotePostSignatures.set(key, sig);
}

/**
 * Extracts individual raw Telegram posts (carrying `.raw_data`) from remote `/api/hots/*`
 * or `/api/hots/.../topics/{id}/posts` responses and non-destructively upserts them into
 * the local IndexedDB post cache (`GingkoListenPostsDB`).
 */
export async function cacheRemoteHotsPostsToLocalDB(
  source: RemoteHotsResponse | RemoteHotsTopicPostsResponse | null | undefined,
  listenItems?: any[]
): Promise<UpsertRawPostsResult> {
  const empty: UpsertRawPostsResult = {
    inserted: 0,
    updated: 0,
    skipped: 0,
    affectedChannels: [],
    affectedNodeIds: [],
  };

  if (!source || typeof source !== 'object') return empty;

  const rawItems: Array<RemoteHotsPost | RemoteTopicSamplePost> = [];
  if (Array.isArray(source.posts)) {
    rawItems.push(...source.posts);
  }
  if ('topics' in source && Array.isArray(source.topics)) {
    for (const topic of source.topics) {
      if (!topic) continue;
      if (Array.isArray(topic.sample_posts)) {
        rawItems.push(...topic.sample_posts);
      }
      const topicPosts = (topic as any).posts;
      if (Array.isArray(topicPosts)) {
        rawItems.push(...topicPosts);
      }
    }
  }

  if (rawItems.length === 0) return empty;

  const channelToListenNodeIds = buildChannelToListenNodesMap(listenItems);

  // Deduplicate by post key and skip records already persisted identically during this session
  const pendingByKey = new Map<
    string,
    { record: { key: string; id: string; channel_id: string; timestamp: number; data: Record<string, any> }; sig: string }
  >();

  for (const item of rawItems) {
    const rec = buildRawCacheRecordFromRemotePost(item);
    if (!rec) continue;
    const mappedNodes = channelToListenNodeIds.get(rec.channel_id) || [];
    const sig = computeRemoteRawPostSignature(rec, mappedNodes);
    if (cachedRemotePostSignatures.get(rec.key) === sig) {
      empty.skipped++;
      continue;
    }
    pendingByKey.set(rec.key, { record: rec, sig });
  }

  if (pendingByKey.size === 0) {
    return empty;
  }

  const recordsToWrite = Array.from(pendingByKey.values()).map((entry) => entry.record);
  const result = await upsertRawPostsIndexedDB(recordsToWrite, { channelToListenNodeIds });

  for (const [key, entry] of pendingByKey.entries()) {
    rememberRemotePostSignature(key, entry.sig);
  }

  return {
    inserted: result.inserted,
    updated: result.updated,
    skipped: result.skipped + empty.skipped,
    affectedChannels: result.affectedChannels,
    affectedNodeIds: result.affectedNodeIds,
  };
}

