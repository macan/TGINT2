import { format, startOfHour, addHours, subHours } from 'date-fns';
import {
  type HotPostItem,
  type HotTopicCluster,
  type HotsDateRange,
  type HotsRemoteHeatmapMeta,
  getDateRangeBounds,
} from './hotsEngine';
import { extractPostTrendTimestamp } from './postTrendData';

export type HeatmapMetric = 'posts' | 'views' | 'channels';
export type HeatmapWindowMode = 'range' | '24h';

export interface HeatmapTimeBucket {
  index: number;
  startTs: number;
  endTs: number;
  label: string;
  shortLabel: string;
  dayGroup: string;
  fullLabel: string;
  isCurrent: boolean;
}

export interface HeatmapDayGroup {
  label: string;
  span: number;
  startIndex: number;
}

export interface HeatmapCellSamplePost {
  id: string | number;
  channelName: string;
  snippet: string;
  views: number;
  dateStr: string;
  timeLabel?: string;
  reactionsCount?: number;
  url?: string;
}

export interface HeatmapCell {
  bucketIndex: number;
  postCount: number;
  views: number;
  forwards: number;
  replies: number;
  channelCount: number;
  channels: string[];
  metricValue: number;
  normalized: number; // 0..1
  level: 0 | 1 | 2 | 3 | 4;
  samplePosts: HeatmapCellSamplePost[];
  matchedPostsCount?: number;
  isIncomplete?: boolean;
}

export interface HeatmapClusterRow {
  topicId: string;
  rank: number;
  title: string;
  titleZh?: string;
  category?: string;
  topic: HotTopicCluster;
  cells: HeatmapCell[];
  totalPosts: number;
  totalViews: number;
  totalChannels: number;
  peakBucketIndex: number;
  peakValue: number;
  activeBucketsCount: number;
}

export interface HeatmapColumnSummary {
  bucketIndex: number;
  totalPosts: number;
  totalViews: number;
  activeClustersCount: number;
  normalizedHeight: number; // 0..1
}

export interface ClusterHeatmapPeakInfo {
  clusterTitle: string;
  timeLabel: string;
  value: number;
  postCount: number;
  views: number;
  channelCount: number;
}

export interface ClusterHeatmapMatrix {
  buckets: HeatmapTimeBucket[];
  dayGroups: HeatmapDayGroup[];
  rows: HeatmapClusterRow[];
  columnSummaries: HeatmapColumnSummary[];
  maxCellValue: number;
  globalMaxPosts: number;
  totalActiveCells: number;
  totalPostsPlotted: number;
  totalClustersAvailable: number;
  peakCell: ClusterHeatmapPeakInfo | null;
  windowLabel: string;
  bucketUnitLabel: string;
  metric: HeatmapMetric;
  windowMode: HeatmapWindowMode;
}

export interface BuildClusterHeatmapOptions {
  metric?: HeatmapMetric;
  windowMode?: HeatmapWindowMode;
  maxClusters?: number;
  now?: Date;
  remoteHeatmap?: HotsRemoteHeatmapMeta | null;
  extraTopicPosts?: Record<string, HotPostItem[]>;
  extraBucketPosts?: Record<string, HotPostItem[]>;
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;

function isCjkDominant(text: string): boolean {
  const cjkCount = (text.match(CJK_CHAR_RE) || []).length;
  return cjkCount >= Math.max(4, text.length * 0.25);
}

function trimSummaryCleanly(text: string, maxChars: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;

  const slice = cleaned.slice(0, maxChars + 1);
  const cjk = isCjkDominant(slice);
  const minCut = Math.floor(maxChars * 0.55);

  if (cjk) {
    // Prefer natural CJK sentence/clause delimiters
    const punctIdx = Math.max(
      slice.lastIndexOf('。'),
      slice.lastIndexOf('！'),
      slice.lastIndexOf('？'),
      slice.lastIndexOf('；'),
      slice.lastIndexOf('，'),
      slice.lastIndexOf('、'),
      slice.lastIndexOf('：')
    );
    if (punctIdx >= minCut) {
      return `${slice.slice(0, punctIdx).replace(/[，、：；\s]+$/, '')}…`;
    }
    return `${slice.slice(0, maxChars).replace(/[，、：；\s]+$/, '')}…`;
  }

  const boundaryIdx = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('; '),
    slice.lastIndexOf(', '),
    slice.lastIndexOf(' — '),
    slice.lastIndexOf(' ')
  );
  if (boundaryIdx >= minCut) {
    return `${slice.slice(0, boundaryIdx).replace(/[,;:\-\s]+$/, '')}…`;
  }
  return `${slice.slice(0, maxChars).trim()}…`;
}

function isBoilerplateLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 4) return true;
  if (/^(?:via|source|来源|出处|转自|投稿|订阅|关注|频道|加入|join|subscribe|follow|channel|link|read more|更多|详情|点击查看)\s*[:：]?\s*(?:@[\w_]+|https?:\/\/\S+)?$/i.test(trimmed)) {
    return true;
  }
  if (/^(?:@[A-Za-z0-9_]{3,}\s*)+$/.test(trimmed)) return true;
  if (/^(?:#[\p{L}\p{N}_]+\s*)+$/u.test(trimmed)) return true;
  if (/^[-_=*~·•—–|\\/]+$/.test(trimmed)) return true;
  if (/^(?:https?:\/\/|t\.me\/|www\.)\S+$/i.test(trimmed)) return true;
  return false;
}

function cleanLineForSummary(rawLine: string): string {
  return rawLine
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|t\.me\/)[^)]+\)/gi, '$1')
    .replace(/(?:https?:\/\/|www\.|t\.me\/)\S+/gi, ' ')
    .replace(/(?:^|\s)#[A-Za-z0-9_\u3040-\u9fff\u0400-\u04ff]+/g, ' ')
    .replace(/(?:^|\s)@[A-Za-z0-9_]{3,}\b/g, ' ')
    .replace(/[*_`~>]+/g, ' ')
    .replace(/^[\s\-•▪▫▸►▶🔴🟠🟡🟢🔵⚫️⚪️🚨⚡️⚡🔥📌📍📢🔔💥⭐️✨📰🗞️‼️❗️⁉️👉👇]+/u, '')
    .replace(
      /^(?:【\s*(?:快讯|突发|消息|速报|焦点|热点|电报|实时|简讯|重磅|独家)\s*】|\[\s*(?:breaking|update|just in|alert|news|flash|live)\s*\]|(?:breaking|just in|update|urgent)\s*[:：\-—]+)\s*/i,
      ''
    )
    .replace(/\s*(?:via|来源|转自|订阅|关注频道)\s*[:：]?.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitIntoSentences(line: string): string[] {
  const parts = line
    .split(/(?<=[。！？!?；;])\s*|(?<=\.)\s+(?=[A-ZА-ЯЁ\u4e00-\u9fff0-9"“'‘(\[])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  return parts.length > 0 ? parts : [line];
}

/**
 * Summarizes raw Telegram post/preview text into a crisp 1-sentence summary,
 * stripping emoji spam, hashtags, handles, URLs, and promo signatures.
 */
export function summarizeTextForHeatmap(rawText: string, serverSummary?: string): string {
  const explicitSummary = typeof serverSummary === 'string' ? serverSummary.trim() : '';
  if (explicitSummary) {
    const maxLen = isCjkDominant(explicitSummary) ? 74 : 132;
    return trimSummaryCleanly(explicitSummary, maxLen);
  }

  const trimmed = (rawText || '').trim();
  if (!trimmed) return '';

  const candidates: string[] = [];
  const lines = trimmed
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter((l) => !isBoilerplateLine(l));

  for (const line of lines.slice(0, 6)) {
    const cleaned = cleanLineForSummary(line);
    if (!cleaned || isBoilerplateLine(cleaned)) continue;
    for (const sentence of splitIntoSentences(cleaned)) {
      if (sentence.length >= 6 && !isBoilerplateLine(sentence)) {
        candidates.push(sentence);
      }
    }
    if (candidates.length >= 4) break;
  }

  let summary = '';
  if (candidates.length > 0) {
    const first = candidates[0];
    const firstIsCjk = isCjkDominant(first);
    const shortLeadThreshold = firstIsCjk ? 22 : 48;

    if (candidates.length >= 2 && first.length < shortLeadThreshold) {
      const second = candidates[1];
      const sep = firstIsCjk ? '：' : ' — ';
      summary = `${first.replace(/[：:。.!！?？\-\s]+$/, '')}${sep}${second}`;
    } else {
      summary = first;
    }
  } else {
    summary = cleanLineForSummary(trimmed);
  }

  const maxLen = isCjkDominant(summary) ? 72 : 128;
  return trimSummaryCleanly(summary, maxLen);
}

/**
 * Generates a concise, human-scannable 1-sentence extractive summary for a post
 * rather than displaying raw Telegram message content.
 * Prefers a server-provided `post.summary` whenever available.
 */
export function summarizePostForHeatmap(post: HotPostItem): string {
  const fromText = summarizeTextForHeatmap(post.text || post.cleanSnippet || '', post.summary);
  if (fromText) return fromText;

  let fallback = '';
  if (post.linkPreview?.title?.trim()) {
    fallback = cleanLineForSummary(post.linkPreview.title);
  } else if (post.linkPreview?.description?.trim()) {
    fallback = cleanLineForSummary(post.linkPreview.description);
  } else if (post.hasMedia) {
    fallback =
      post.mediaType === 'video'
        ? '[Video post]'
        : post.mediaType === 'photo'
          ? '[Photo post]'
          : post.mediaType === 'document'
            ? '[Document post]'
            : '[Media post]';
  }

  const maxLen = isCjkDominant(fallback) ? 72 : 128;
  return trimSummaryCleanly(fallback, maxLen);
}

function formatPostSlotTime(tsMs: number, timeZone?: string): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '';
  try {
    if (timeZone) {
      return new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone,
      }).format(new Date(tsMs));
    }
  } catch {
    // Fallback to local time if timezone string is unsupported
  }
  return format(new Date(tsMs), 'HH:mm');
}

function normalizeRemoteBucketStartMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > 1e12 ? value : value * 1000;
}

function parseRemoteFullLabelBoundsMs(
  fullLabel: string,
  unit: string,
  tzOffset = '+08:00'
): { startTs: number; endTs: number } | null {
  const hourRange = fullLabel.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):(\d{2})\s*[–-]\s*(\d{1,2}):(\d{2})/);
  if (hourRange) {
    const [, dateStr, sh, sm, eh] = hourRange;
    const startMs = Date.parse(`${dateStr}T${sh.padStart(2, '0')}:${sm}:00${tzOffset}`);
    if (Number.isFinite(startMs)) {
      const spanHours = Math.max(1, Number(eh) - Number(sh) + 1);
      return { startTs: startMs, endTs: startMs + spanHours * 3600_000 };
    }
  }
  const dayMatch = fullLabel.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dayMatch) {
    const startMs = Date.parse(`${dayMatch[1]}T00:00:00${tzOffset}`);
    if (Number.isFinite(startMs)) {
      const stepMs = unit === 'hour' ? 3600_000 : unit === '3h' ? 10_800_000 : 86_400_000;
      return { startTs: startMs, endTs: startMs + stepMs };
    }
  }
  return null;
}

function buildDayGroups(buckets: HeatmapTimeBucket[]): HeatmapDayGroup[] {
  if (buckets.length === 0) return [];
  const groups: HeatmapDayGroup[] = [];
  for (const b of buckets) {
    const last = groups[groups.length - 1];
    if (last && last.label === b.dayGroup) {
      last.span++;
    } else {
      groups.push({ label: b.dayGroup, span: 1, startIndex: b.index });
    }
  }
  return groups;
}

function resolveTimeBuckets(
  topics: HotTopicCluster[],
  dateRange: HotsDateRange,
  windowMode: HeatmapWindowMode,
  nowDate: Date
): {
  buckets: HeatmapTimeBucket[];
  startTime: number;
  endTime: number;
  bucketDurationMs: number;
  windowLabel: string;
  bucketUnitLabel: string;
} {
  const nowMs = nowDate.getTime();
  const currentHourStart = startOfHour(nowDate).getTime();

  // Rolling 24-hour density view (last 24 hourly slots ending with current hour)
  if (windowMode === '24h') {
    const startTime = subHours(startOfHour(nowDate), 23).getTime();
    const bucketDurationMs = 3600000;
    const endTime = startTime + 24 * bucketDurationMs;
    const buckets: HeatmapTimeBucket[] = [];

    for (let i = 0; i < 24; i++) {
      const bStart = startTime + i * bucketDurationMs;
      const bEnd = bStart + bucketDurationMs;
      const bDate = new Date(bStart);
      const bEndDate = new Date(bEnd);
      buckets.push({
        index: i,
        startTs: bStart,
        endTs: bEnd,
        label: format(bDate, 'HH:00'),
        shortLabel: i % 3 === 0 || i === 23 ? format(bDate, 'HH') : '',
        dayGroup: format(bDate, 'MMM d'),
        fullLabel: `${format(bDate, 'MMM d')} · ${format(bDate, 'HH:00')} – ${format(bEndDate, 'HH:00')}`,
        isCurrent: bStart === currentHourStart,
      });
    }

    return {
      buckets,
      startTime,
      endTime,
      bucketDurationMs,
      windowLabel: 'Last 24 Hours (Hourly)',
      bucketUnitLabel: 'hr',
    };
  }

  const bounds = getDateRangeBounds(dateRange, nowDate);

  // Today / Yesterday: 24 hourly buckets (00:00 – 23:00)
  if (dateRange === 'today' || dateRange === 'yesterday') {
    const startTime = bounds.start;
    const bucketDurationMs = 3600000;
    const endTime = startTime + 24 * bucketDurationMs;
    const buckets: HeatmapTimeBucket[] = [];

    for (let i = 0; i < 24; i++) {
      const bStart = startTime + i * bucketDurationMs;
      const bEnd = bStart + bucketDurationMs;
      const bDate = new Date(bStart);
      const bEndDate = addHours(bDate, 1);
      buckets.push({
        index: i,
        startTs: bStart,
        endTs: bEnd,
        label: format(bDate, 'HH:00'),
        shortLabel: i % 3 === 0 || i === 23 ? format(bDate, 'HH') : '',
        dayGroup: format(bDate, 'EEE, MMM d'),
        fullLabel: `${format(bDate, 'MMM d, yyyy')} · ${format(bDate, 'HH:00')} – ${format(bEndDate, 'HH:00')}`,
        isCurrent: dateRange === 'today' && bStart === currentHourStart,
      });
    }

    return {
      buckets,
      startTime,
      endTime,
      bucketDurationMs,
      windowLabel: dateRange === 'today' ? 'Today (Hourly)' : 'Yesterday (Hourly)',
      bucketUnitLabel: 'hr',
    };
  }

  // Last 3 Days: 24 x 3-hour buckets across the 3 calendar days
  if (dateRange === '3days') {
    const startTime = bounds.start;
    const bucketDurationMs = 3 * 3600000;
    const bucketCount = 24;
    const endTime = startTime + bucketCount * bucketDurationMs;
    const buckets: HeatmapTimeBucket[] = [];

    for (let i = 0; i < bucketCount; i++) {
      const bStart = startTime + i * bucketDurationMs;
      const bEnd = bStart + bucketDurationMs;
      const bDate = new Date(bStart);
      const bEndDate = new Date(bEnd);
      const hour = bDate.getHours();
      buckets.push({
        index: i,
        startTs: bStart,
        endTs: bEnd,
        label: format(bDate, 'MMM d HH:00'),
        shortLabel: hour === 0 || hour === 12 ? format(bDate, 'HH') : '',
        dayGroup: format(bDate, 'EEE MMM d'),
        fullLabel: `${format(bDate, 'EEE, MMM d')} · ${format(bDate, 'HH:00')} – ${format(bEndDate, 'HH:00')}`,
        isCurrent: nowMs >= bStart && nowMs < bEnd,
      });
    }

    return {
      buckets,
      startTime,
      endTime,
      bucketDurationMs,
      windowLabel: 'Last 3 Days (3-hr blocks)',
      bucketUnitLabel: '3 hrs',
    };
  }

  // Last Week: 28 x 6-hour buckets across 7 days (4 blocks/day: 00, 06, 12, 18)
  if (dateRange === 'week') {
    const startTime = bounds.start;
    const bucketDurationMs = 6 * 3600000;
    const bucketCount = 28;
    const endTime = startTime + bucketCount * bucketDurationMs;
    const buckets: HeatmapTimeBucket[] = [];

    for (let i = 0; i < bucketCount; i++) {
      const bStart = startTime + i * bucketDurationMs;
      const bEnd = bStart + bucketDurationMs;
      const bDate = new Date(bStart);
      const bEndDate = new Date(bEnd);
      const hour = bDate.getHours();
      buckets.push({
        index: i,
        startTs: bStart,
        endTs: bEnd,
        label: `${format(bDate, 'EEE')} ${format(bDate, 'HH:00')}`,
        shortLabel: hour === 0 ? '00' : hour === 12 ? '12' : '',
        dayGroup: format(bDate, 'EEE MMM d'),
        fullLabel: `${format(bDate, 'EEE, MMM d')} · ${format(bDate, 'HH:00')} – ${format(bEndDate, 'HH:00')}`,
        isCurrent: nowMs >= bStart && nowMs < bEnd,
      });
    }

    return {
      buckets,
      startTime,
      endTime,
      bucketDurationMs,
      windowLabel: 'Last 7 Days (6-hr blocks)',
      bucketUnitLabel: '6 hrs',
    };
  }

  // All Time: dynamic 24 evenly-spaced buckets fitted to actual topic post span
  let minTs = Infinity;
  let maxTs = 0;
  for (const tp of topics) {
    for (const p of tp.posts || []) {
      const ts = extractPostTrendTimestamp(p);
      if (ts > 0) {
        if (ts < minTs) minTs = ts;
        if (ts > maxTs) maxTs = ts;
      }
    }
  }

  if (!Number.isFinite(minTs) || maxTs <= 0) {
    // Fallback to rolling 24h when no timestamps exist
    return resolveTimeBuckets(topics, 'today', '24h', nowDate);
  }

  const rawSpan = Math.max(3600000, maxTs - minTs);
  const bucketCount = 24;
  const startTime = startOfHour(new Date(minTs)).getTime();
  const bucketDurationMs = Math.max(
    3600000,
    Math.ceil((Math.max(maxTs + 60000, startTime + rawSpan) - startTime) / bucketCount)
  );
  const endTime = startTime + bucketCount * bucketDurationMs;
  const isSubDaySpan = rawSpan <= 36 * 3600000;
  const isMultiMonthSpan = rawSpan > 90 * 24 * 3600000;

  const buckets: HeatmapTimeBucket[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const bStart = startTime + i * bucketDurationMs;
    const bEnd = bStart + bucketDurationMs;
    const bDate = new Date(bStart);
    const bEndDate = new Date(bEnd - 1);

    const label = isSubDaySpan
      ? format(bDate, 'HH:00')
      : isMultiMonthSpan
        ? format(bDate, 'MMM yy')
        : format(bDate, 'MMM d');
    const shortLabel =
      i % 4 === 0 || i === bucketCount - 1
        ? isSubDaySpan
          ? format(bDate, 'HH:00')
          : format(bDate, 'MMM d')
        : '';

    buckets.push({
      index: i,
      startTs: bStart,
      endTs: bEnd,
      label,
      shortLabel,
      dayGroup: isSubDaySpan
        ? format(bDate, 'MMM d')
        : isMultiMonthSpan
          ? format(bDate, 'yyyy')
          : format(bDate, 'MMM yyyy'),
      fullLabel: isSubDaySpan
        ? `${format(bDate, 'MMM d')} · ${format(bDate, 'HH:00')} – ${format(new Date(bEnd), 'HH:00')}`
        : `${format(bDate, 'MMM d, yyyy')} – ${format(bEndDate, 'MMM d, yyyy')}`,
      isCurrent: nowMs >= bStart && nowMs < bEnd,
    });
  }

  const hoursPerBucket = bucketDurationMs / 3600000;
  const bucketUnitLabel =
    hoursPerBucket < 24
      ? `${Math.round(hoursPerBucket)}h`
      : `${Math.max(1, Math.round(hoursPerBucket / 24))}d`;

  return {
    buckets,
    startTime,
    endTime,
    bucketDurationMs,
    windowLabel: `All Time (${bucketUnitLabel} slots)`,
    bucketUnitLabel,
  };
}

function quantizeThermalLevel(value: number, maxValue: number): {
  normalized: number;
  level: 0 | 1 | 2 | 3 | 4;
} {
  if (value <= 0 || maxValue <= 0) {
    return { normalized: 0, level: 0 };
  }
  // Perceptual square-root scaling prevents a single extreme spike from washing out moderate bursts
  const normalized = Math.min(1, Math.sqrt(value / maxValue));
  if (normalized <= 0.28) return { normalized, level: 1 };
  if (normalized <= 0.54) return { normalized, level: 2 };
  if (normalized <= 0.78) return { normalized, level: 3 };
  return { normalized, level: 4 };
}

function isRemoteHeatmapBucketCurrent(
  bucketLabel: string,
  fullLabel: string,
  unit: string,
  dateRange: HotsDateRange,
  nowDate: Date
): boolean {
  // Yesterday is strictly in the past
  if (dateRange === 'yesterday') return false;

  const localYear = nowDate.getFullYear();
  const localMonth = nowDate.getMonth() + 1;
  const localDay = nowDate.getDate();
  const localHour = nowDate.getHours();
  const localDateKey = `${localYear}-${String(localMonth).padStart(2, '0')}-${String(localDay).padStart(2, '0')}`;
  const normUnit = unit.toLowerCase();

  // Hourly slots (e.g., Today: labels "00".."23", full_labels "2026-12-04 00:00–00:59")
  if (normUnit === 'hour' || normUnit === '1h' || normUnit === 'hr') {
    const hourRangeMatch = fullLabel.match(/(\d{1,2}):\d{2}\s*[–-]\s*(\d{1,2}):\d{2}/);
    if (hourRangeMatch) {
      const startH = Number(hourRangeMatch[1]);
      const endH = Number(hourRangeMatch[2]);
      if (Number.isFinite(startH) && Number.isFinite(endH)) {
        return localHour >= startH && localHour <= endH;
      }
    }
    const labelHourMatch = bucketLabel.trim().match(/^(\d{1,2})(?:h|:00)?$/i);
    if (labelHourMatch) {
      return Number(labelHourMatch[1]) === localHour;
    }
    return false;
  }

  // Multi-hour blocks (e.g., 3d: full_labels "2026-12-03 15:00–17:59")
  const multiHourMatch = fullLabel.match(
    /(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):\d{2}\s*[–-]\s*(\d{1,2}):\d{2}/
  );
  if (multiHourMatch) {
    const [, dateStr, startHStr, endHStr] = multiHourMatch;
    const startH = Number(startHStr);
    const endH = Number(endHStr);
    return dateStr === localDateKey && localHour >= startH && localHour <= endH;
  }

  // Daily slots (e.g., 7d / 30d: full_labels "2026-12-03")
  const dayMatch = fullLabel.match(/^(\d{4}-\d{2}-\d{2})/);
  if (dayMatch) {
    return dayMatch[1] === localDateKey;
  }

  return false;
}

function buildRemoteClusterHeatmapData(
  topics: HotTopicCluster[],
  dateRange: HotsDateRange,
  remoteHeatmap: HotsRemoteHeatmapMeta,
  metric: HeatmapMetric,
  maxClusters: number,
  nowDate: Date,
  extraTopicPosts?: Record<string, HotPostItem[]>,
  extraBucketPosts?: Record<string, HotPostItem[]>
): ClusterHeatmapMatrix {
  const labels = Array.isArray(remoteHeatmap.labels) ? remoteHeatmap.labels : [];
  const fullLabels = Array.isArray(remoteHeatmap.full_labels) ? remoteHeatmap.full_labels : labels;
  const bucketCount = labels.length;
  const unit = String(remoteHeatmap.unit || 'hour');
  const timeZone = remoteHeatmap.timezone || 'Asia/Shanghai';

  const rawBucketStarts = Array.isArray(remoteHeatmap.bucket_starts)
    ? remoteHeatmap.bucket_starts
    : [];
  const hasExactStarts = rawBucketStarts.length === bucketCount;

  const inferredStepSec =
    typeof remoteHeatmap.bucket_step_sec === 'number' && remoteHeatmap.bucket_step_sec > 0
      ? remoteHeatmap.bucket_step_sec
      : hasExactStarts && bucketCount >= 2 && rawBucketStarts[1] > rawBucketStarts[0]
        ? rawBucketStarts[1] - rawBucketStarts[0]
        : unit === 'day'
          ? 86400
          : unit === '3h'
            ? 10800
            : 3600;
  const stepMs = inferredStepSec > 1e6 ? inferredStepSec : inferredStepSec * 1000;

  const labelStep = bucketCount > 24 ? Math.ceil(bucketCount / 10) : bucketCount > 14 ? 3 : 1;
  const buckets: HeatmapTimeBucket[] = labels.map((lbl, i) => {
    const full = fullLabels[i] || lbl;
    const shortLabel = i % labelStep === 0 || i === bucketCount - 1 ? lbl : '';
    const dayGroup = full.includes(' ') ? full.split(' ')[0] : '';

    let startTs = i;
    let endTs = i + 1;
    if (hasExactStarts) {
      const sMs = normalizeRemoteBucketStartMs(rawBucketStarts[i]);
      if (sMs > 0) {
        startTs = sMs;
        endTs =
          i + 1 < bucketCount
            ? Math.max(sMs + 1000, normalizeRemoteBucketStartMs(rawBucketStarts[i + 1]))
            : sMs + stepMs;
      }
    } else {
      const parsed = parseRemoteFullLabelBoundsMs(full, unit);
      if (parsed) {
        startTs = parsed.startTs;
        endTs = parsed.endTs;
      }
    }

    const nowMs = nowDate.getTime();
    const isCurrent =
      startTs > 1e11 && endTs > startTs
        ? nowMs >= startTs && nowMs < endTs
        : isRemoteHeatmapBucketCurrent(lbl, full, unit, dateRange, nowDate);

    return {
      index: i,
      startTs,
      endTs,
      label: lbl,
      shortLabel,
      dayGroup,
      fullLabel: full,
      isCurrent,
    };
  });

  const hasValidBucketTimestamps =
    buckets.length > 0 && buckets[0].startTs > 1e11 && buckets[0].endTs > buckets[0].startTs;
  const firstBucketStart = hasValidBucketTimestamps ? buckets[0].startTs : 0;
  const lastBucketEnd = hasValidBucketTimestamps ? buckets[buckets.length - 1].endTs : 0;

  const dayGroups = buckets.some((b) => b.dayGroup) ? buildDayGroups(buckets) : [];
  const selectedTopics = topics.slice(0, maxClusters);

  let maxCellValue = 0;
  let globalMaxPosts = 0;

  const rawRows = selectedTopics.map((topic, idx) => {
    const postsArr = topic.remoteActivity?.posts || [];
    const viewsArr = topic.remoteActivity?.views || [];
    const channelsArr = topic.remoteActivity?.channels || [];

    const cellsRaw = Array.from({ length: bucketCount }, (_, bIdx) => {
      const postCount = Math.max(0, Number(postsArr[bIdx]) || 0);
      const views = Math.max(0, Number(viewsArr[bIdx]) || 0);
      const channelCount = Math.max(0, Number(channelsArr[bIdx]) || 0);
      if (postCount > globalMaxPosts) globalMaxPosts = postCount;
      const metricValue =
        metric === 'views' ? views : metric === 'channels' ? channelCount : postCount;
      if (metricValue > maxCellValue) maxCellValue = metricValue;
      return { postCount, views, channelCount, metricValue };
    });

    const sumPosts = cellsRaw.reduce((s, c) => s + c.postCount, 0);
    const sumViews = cellsRaw.reduce((s, c) => s + c.views, 0);

    return {
      topic,
      rank: idx + 1,
      cellsRaw,
      totalPosts: sumPosts || topic.postCount,
      totalViews: sumViews || topic.totalViews,
      totalChannels: topic.channels.length,
    };
  });

  const colAcc = Array.from({ length: bucketCount }, () => ({
    totalPosts: 0,
    totalViews: 0,
    activeClustersCount: 0,
  }));

  let totalActiveCells = 0;
  let totalPostsPlotted = 0;
  let peakCell: ClusterHeatmapPeakInfo | null = null;
  let peakVal = 0;

  const rows: HeatmapClusterRow[] = rawRows.map((rr) => {
    let peakBucketIndex = 0;
    let rowPeakVal = 0;
    let activeBucketsCount = 0;

    const topPostsMatrix = rr.topic.remoteActivity?.topPosts;
    const hasServerTopPosts = Array.isArray(topPostsMatrix) && topPostsMatrix.length > 0;

    // Fallback pool (only needed if a bucket lacks server-precomputed activity.top_posts)
    const fetchedForTopic = extraTopicPosts?.[rr.topic.id];
    const sourcePosts: HotPostItem[] =
      Array.isArray(fetchedForTopic) && fetchedForTopic.length > 0
        ? fetchedForTopic
        : rr.topic.posts || [];

    const postsByBucket: Array<Array<{ post: HotPostItem; ts: number }>> = Array.from(
      { length: bucketCount },
      () => []
    );

    if (hasValidBucketTimestamps && sourcePosts.length > 0) {
      const seenKeys = new Set<string>();
      for (const post of sourcePosts) {
        const dedupKey = String(post.key || `${post.channelId}:${post.id}`);
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        const ts = extractPostTrendTimestamp(post);
        if (!ts || ts < firstBucketStart || ts >= lastBucketEnd) continue;

        let bIdx = Math.floor((ts - firstBucketStart) / stepMs);
        if (bIdx < 0) bIdx = 0;
        if (bIdx >= bucketCount) bIdx = bucketCount - 1;

        if (ts < buckets[bIdx].startTs) {
          while (bIdx > 0 && ts < buckets[bIdx].startTs) bIdx--;
        } else if (ts >= buckets[bIdx].endTs) {
          while (bIdx < bucketCount - 1 && ts >= buckets[bIdx].endTs) bIdx++;
        }

        const bucket = buckets[bIdx];
        if (ts >= bucket.startTs && ts < bucket.endTs) {
          postsByBucket[bIdx].push({ post, ts });
        }
      }
    }

    const cells: HeatmapCell[] = rr.cellsRaw.map((acc, bIdx) => {
      const { normalized, level } = quantizeThermalLevel(acc.metricValue, maxCellValue);

      if (acc.postCount > 0) {
        activeBucketsCount++;
        totalActiveCells++;
        totalPostsPlotted += acc.postCount;
        colAcc[bIdx].totalPosts += acc.postCount;
        colAcc[bIdx].totalViews += acc.views;
        colAcc[bIdx].activeClustersCount++;
      }

      if (acc.metricValue > rowPeakVal) {
        rowPeakVal = acc.metricValue;
        peakBucketIndex = bIdx;
      }

      if (acc.metricValue > peakVal) {
        peakVal = acc.metricValue;
        peakCell = {
          clusterTitle: rr.topic.title,
          timeLabel: buckets[bIdx]?.label || '',
          value: acc.metricValue,
          postCount: acc.postCount,
          views: acc.views,
          channelCount: acc.channelCount,
        };
      }

      let samplePosts: HeatmapCellSamplePost[] = [];
      let matchedPostsCount = 0;

      // Priority 1: Server-precomputed per-bucket activity.top_posts (zero-latency!)
      const precomputedTop = hasServerTopPosts ? topPostsMatrix![bIdx] : undefined;
      if (Array.isArray(precomputedTop) && precomputedTop.length > 0) {
        const sortedPrecomputed = [...precomputedTop].sort(
          (a, b) => (b.views || 0) - (a.views || 0) || (b.publishedAt || 0) - (a.publishedAt || 0)
        );
        samplePosts = sortedPrecomputed.slice(0, 3).map((tp) => ({
          id: tp.postKey,
          channelName: tp.channelName || tp.channelKey || 'Channel',
          snippet: summarizeTextForHeatmap(tp.preview, tp.summary) || tp.preview,
          views: tp.views || 0,
          dateStr: tp.publishedAt ? format(new Date(tp.publishedAt), 'MMM d, HH:mm') : '',
          timeLabel: formatPostSlotTime(tp.publishedAt, timeZone),
          reactionsCount: tp.reactionsCount || 0,
          url: tp.url,
        }));
        matchedPostsCount = precomputedTop.length;
      }

      // Priority 2: Lightweight bucket-scoped fallback fetch or matched cluster posts
      const needed = Math.min(3, acc.postCount);
      if (acc.postCount > 0 && samplePosts.length < needed) {
        const bucketKey = `${rr.topic.id}:${bIdx}`;
        const bucketFetched = extraBucketPosts?.[bucketKey];
        const fallbackList: Array<{ post: HotPostItem; ts: number }> =
          Array.isArray(bucketFetched) && bucketFetched.length > 0
            ? bucketFetched.map((post) => ({ post, ts: extractPostTrendTimestamp(post) || post.date || 0 }))
            : postsByBucket[bIdx];

        if (fallbackList.length > 0) {
          const sortedFallback = [...fallbackList].sort(
            (a, b) => (b.post.views || 0) - (a.post.views || 0) || b.ts - a.ts
          );
          const existingIds = new Set(samplePosts.map((s) => String(s.id)));
          for (const { post, ts } of sortedFallback) {
            if (samplePosts.length >= 3) break;
            const pid = String(post.key || post.id);
            if (existingIds.has(pid)) continue;
            existingIds.add(pid);
            samplePosts.push({
              id: pid,
              channelName: post.channelTitle || post.channelName || 'Channel',
              snippet: summarizePostForHeatmap(post),
              views: Number(post.views) || 0,
              dateStr: post.dateStr || '',
              timeLabel: formatPostSlotTime(ts, timeZone),
              reactionsCount: Number(post.replies) || 0,
              url: post.url,
            });
          }
          matchedPostsCount = Math.max(matchedPostsCount, samplePosts.length);
        }
      }

      const isIncomplete = acc.postCount > 0 && samplePosts.length < needed;

      return {
        bucketIndex: bIdx,
        postCount: acc.postCount,
        views: acc.views,
        forwards: 0,
        replies: 0,
        channelCount: acc.channelCount,
        channels: [],
        metricValue: acc.metricValue,
        normalized,
        level,
        samplePosts,
        matchedPostsCount,
        isIncomplete,
      };
    });

    return {
      topicId: rr.topic.id,
      rank: rr.rank,
      title: rr.topic.title,
      titleZh: rr.topic.titleZh,
      category: rr.topic.category,
      topic: rr.topic,
      cells,
      totalPosts: rr.totalPosts,
      totalViews: rr.totalViews,
      totalChannels: rr.totalChannels,
      peakBucketIndex,
      peakValue: rowPeakVal,
      activeBucketsCount,
    };
  });

  const maxColValue = Math.max(
    1,
    ...colAcc.map((c) => (metric === 'views' ? c.totalViews : c.totalPosts))
  );

  const columnSummaries: HeatmapColumnSummary[] = colAcc.map((c, idx) => {
    const val = metric === 'views' ? c.totalViews : c.totalPosts;
    return {
      bucketIndex: idx,
      totalPosts: c.totalPosts,
      totalViews: c.totalViews,
      activeClustersCount: c.activeClustersCount,
      normalizedHeight: val > 0 ? Math.max(0.14, Math.sqrt(val / maxColValue)) : 0,
    };
  });

  const rangeTitle =
    dateRange === 'today'
      ? 'Today'
      : dateRange === 'yesterday'
        ? 'Yesterday'
        : dateRange === '3days'
          ? 'Last 3 Days'
          : dateRange === 'week'
            ? 'Last 7 Days'
            : 'Last 30 Days';

  return {
    buckets,
    dayGroups,
    rows,
    columnSummaries,
    maxCellValue,
    globalMaxPosts,
    totalActiveCells,
    totalPostsPlotted,
    totalClustersAvailable: topics.length,
    peakCell,
    windowLabel: `${rangeTitle} (${unit === 'day' ? 'Daily' : 'Hourly'} · Remote)`,
    bucketUnitLabel: unit === 'day' ? 'day' : 'hr',
    metric,
    windowMode: 'range',
  };
}

export function buildClusterHeatmapData(
  topics: HotTopicCluster[],
  dateRange: HotsDateRange,
  options: BuildClusterHeatmapOptions = {}
): ClusterHeatmapMatrix {
  const metric: HeatmapMetric = options.metric || 'posts';
  const windowMode: HeatmapWindowMode = options.windowMode || 'range';
  const maxClusters = Math.max(1, Math.min(30, options.maxClusters ?? 12));
  const nowDate = options.now || new Date();

  const safeTopics = Array.isArray(topics) ? topics : [];

  if (
    options.remoteHeatmap &&
    Array.isArray(options.remoteHeatmap.labels) &&
    options.remoteHeatmap.labels.length > 0 &&
    safeTopics.some((tp) => tp.remoteActivity && Array.isArray(tp.remoteActivity.posts))
  ) {
    return buildRemoteClusterHeatmapData(
      safeTopics,
      dateRange,
      options.remoteHeatmap,
      metric,
      maxClusters,
      nowDate,
      options.extraTopicPosts,
      options.extraBucketPosts
    );
  }
  const {
    buckets,
    startTime,
    endTime,
    bucketDurationMs,
    windowLabel,
    bucketUnitLabel,
  } = resolveTimeBuckets(safeTopics, dateRange, windowMode, nowDate);

  const dayGroups = buildDayGroups(buckets);
  const bucketCount = buckets.length;

  // Build raw per-cluster matrix over top N clusters (pre-ranked by hotScore).
  // In rolling 24h mode over wider datasets (3days/week/all), scan past inactive clusters so up to maxClusters active rows are shown.
  interface RawCellAcc {
    postCount: number;
    views: number;
    forwards: number;
    replies: number;
    channelsSet: Set<string>;
    samplePosts: HeatmapCellSamplePost[];
  }

  const rawRows: Array<{
    topic: HotTopicCluster;
    rank: number;
    cellAccs: RawCellAcc[];
    totalPosts: number;
    totalViews: number;
    channelsSet: Set<string>;
  }> = [];

  let maxCellValue = 0;
  let globalMaxPosts = 0;

  for (let rIdx = 0; rIdx < safeTopics.length; rIdx++) {
    if (rawRows.length >= maxClusters) break;
    const topic = safeTopics[rIdx];
    const cellAccs: RawCellAcc[] = Array.from({ length: bucketCount }, () => ({
      postCount: 0,
      views: 0,
      forwards: 0,
      replies: 0,
      channelsSet: new Set<string>(),
      samplePosts: [],
    }));

    let rowTotalPosts = 0;
    let rowTotalViews = 0;
    const rowChannelsSet = new Set<string>();

    for (const post of topic.posts || []) {
      const ts = extractPostTrendTimestamp(post);
      if (!ts) continue;
      if (ts < startTime - 60000 || ts > endTime + 60000) continue;

      const rawIdx = Math.floor((ts - startTime) / bucketDurationMs);
      const bIdx = Math.max(0, Math.min(bucketCount - 1, rawIdx));
      const acc = cellAccs[bIdx];

      const views = Number(post.views) || 0;
      const forwards = Number(post.forwards) || 0;
      const replies = Number(post.replies) || 0;
      const chName = post.channelTitle || post.channelName || post.channelUsername || 'Unknown';

      acc.postCount++;
      acc.views += views;
      acc.forwards += forwards;
      acc.replies += replies;
      acc.channelsSet.add(chName);

      acc.samplePosts.push({
        id: post.key || post.id,
        channelName: chName,
        snippet: summarizePostForHeatmap(post),
        views,
        dateStr: post.dateStr || format(new Date(ts), 'MMM d, HH:mm'),
        timeLabel: format(new Date(ts), 'HH:mm'),
      });

      rowTotalPosts++;
      rowTotalViews += views;
      rowChannelsSet.add(chName);
    }

    // In rolling 24h mode over a wider dataset (e.g. week/all), skip clusters with 0 posts in the 24h window
    if (windowMode === '24h' && rowTotalPosts === 0) {
      continue;
    }

    for (let b = 0; b < bucketCount; b++) {
      const acc = cellAccs[b];
      if (acc.postCount > globalMaxPosts) {
        globalMaxPosts = acc.postCount;
      }
      const val =
        metric === 'views'
          ? acc.views
          : metric === 'channels'
            ? acc.channelsSet.size
            : acc.postCount;
      if (val > maxCellValue) {
        maxCellValue = val;
      }
    }

    rawRows.push({
      topic,
      rank: rIdx + 1,
      cellAccs,
      totalPosts: rowTotalPosts,
      totalViews: rowTotalViews,
      channelsSet: rowChannelsSet,
    });
  }

  // Finalize normalized cells, column summaries, and peak burst telemetry
  const colAcc = Array.from({ length: bucketCount }, () => ({
    totalPosts: 0,
    totalViews: 0,
    activeClustersCount: 0,
  }));

  let totalActiveCells = 0;
  let totalPostsPlotted = 0;
  let peakCell: ClusterHeatmapPeakInfo | null = null;
  let peakVal = 0;

  const rows: HeatmapClusterRow[] = rawRows.map((rr) => {
    let peakBucketIndex = 0;
    let rowPeakVal = 0;
    let activeBucketsCount = 0;

    const cells: HeatmapCell[] = rr.cellAccs.map((acc, bIdx) => {
      const channelCount = acc.channelsSet.size;
      const metricValue =
        metric === 'views'
          ? acc.views
          : metric === 'channels'
            ? channelCount
            : acc.postCount;

      const { normalized, level } = quantizeThermalLevel(metricValue, maxCellValue);

      if (acc.postCount > 0) {
        activeBucketsCount++;
        totalActiveCells++;
        totalPostsPlotted += acc.postCount;
        colAcc[bIdx].totalPosts += acc.postCount;
        colAcc[bIdx].totalViews += acc.views;
        colAcc[bIdx].activeClustersCount++;
      }

      if (metricValue > rowPeakVal) {
        rowPeakVal = metricValue;
        peakBucketIndex = bIdx;
      }

      if (metricValue > peakVal) {
        peakVal = metricValue;
        peakCell = {
          clusterTitle: rr.topic.title,
          timeLabel: buckets[bIdx]?.label || '',
          value: metricValue,
          postCount: acc.postCount,
          views: acc.views,
          channelCount,
        };
      }

      const sortedSamples = [...acc.samplePosts]
        .sort((a, b) => b.views - a.views)
        .slice(0, 3);

      return {
        bucketIndex: bIdx,
        postCount: acc.postCount,
        views: acc.views,
        forwards: acc.forwards,
        replies: acc.replies,
        channelCount,
        channels: Array.from(acc.channelsSet),
        metricValue,
        normalized,
        level,
        samplePosts: sortedSamples,
        matchedPostsCount: acc.postCount,
        isIncomplete: false,
      };
    });

    return {
      topicId: rr.topic.id,
      rank: rr.rank,
      title: rr.topic.title,
      titleZh: rr.topic.titleZh,
      category: rr.topic.category,
      topic: rr.topic,
      cells,
      totalPosts: rr.totalPosts,
      totalViews: rr.totalViews,
      totalChannels: rr.channelsSet.size,
      peakBucketIndex,
      peakValue: rowPeakVal,
      activeBucketsCount,
    };
  });

  const maxColValue = Math.max(
    1,
    ...colAcc.map((c) => (metric === 'views' ? c.totalViews : c.totalPosts))
  );

  const columnSummaries: HeatmapColumnSummary[] = colAcc.map((c, idx) => {
    const val = metric === 'views' ? c.totalViews : c.totalPosts;
    return {
      bucketIndex: idx,
      totalPosts: c.totalPosts,
      totalViews: c.totalViews,
      activeClustersCount: c.activeClustersCount,
      normalizedHeight: val > 0 ? Math.max(0.14, Math.sqrt(val / maxColValue)) : 0,
    };
  });

  return {
    buckets,
    dayGroups,
    rows,
    columnSummaries,
    maxCellValue,
    globalMaxPosts,
    totalActiveCells,
    totalPostsPlotted,
    totalClustersAvailable: safeTopics.length,
    peakCell,
    windowLabel,
    bucketUnitLabel,
    metric,
    windowMode,
  };
}
