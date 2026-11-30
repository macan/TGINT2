/**
 * Statistical Trending Topic Spike Detection Engine
 *
 * Monitors channel activity patterns across both:
 *  1. Auto-detected Hots topic clusters (HotTopicCluster[])
 *  2. User-defined watched keywords / subjects
 *  3. Lightweight cross-channel burst detection when Hots is not active
 *
 * Compares post frequency in the active recent window (30m / 60m / 180m)
 * against each subject's rolling 24-hour baseline rate, requiring a minimum
 * activity floor and multi-channel confirmation to eliminate single-channel spam.
 */

import type { HotTopicCluster, HotPostItem } from "./hotsEngine";
import { extractPostTrendTimestamp } from "./postTrendData";

export type SpikeSensitivityPreset = "sensitive" | "smart" | "strict" | "custom";
export type SpikeWindowMinutes = 30 | 60 | 180;
export type SpikeAlertKind = "cluster" | "keyword";
export type SpikeSeverity = "spike" | "surge";

export interface WatchedKeywordRule {
  id: string;
  label: string;
  terms: string[];
  enabled: boolean;
  requireMultiChannel: boolean;
  customMultiplier?: number | null;
  createdAt: number;
}

export interface SpikeMonitorConfig {
  enabled: boolean;
  monitorAutoClusters: boolean;
  monitorWatchedKeywords: boolean;
  sensitivityPreset: SpikeSensitivityPreset;
  activeWindowMinutes: SpikeWindowMinutes;
  spikeMultiplier: number;
  minRecentPosts: number;
  minDistinctChannels: number;
  cooldownMinutes: number;
  enableInAppToasts: boolean;
  enableDesktopNotifications: boolean;
}

export interface SpikeSamplePost {
  key: string;
  channelName: string;
  channelUsername?: string;
  snippet: string;
  timestamp: number;
  views?: number;
  url?: string;
}

export interface TrendingSpikeAlert {
  id: string;
  kind: SpikeAlertKind;
  fingerprint: string;
  title: string;
  severity: SpikeSeverity;
  escalated: boolean;
  triggeredAt: number;
  read: boolean;
  recentPosts: number;
  baselineRate: number;
  spikeRatio: number;
  distinctChannels: number;
  channelNames: string[];
  activeWindowMinutes: number;
  samplePosts: SpikeSamplePost[];
  clusterId?: string;
  keywordRuleId?: string;
  keywordTerms?: string[];
  matchedPostKeys?: string[];
}

export interface SpikeCooldownEntry {
  lastTriggeredAt: number;
  lastRecentPosts: number;
  alertId: string;
}

export interface KeywordPreviewStats {
  last24hCount: number;
  activeWindowCount: number;
  distinctChannels: number;
}

export const DEFAULT_SPIKE_MONITOR_CONFIG: SpikeMonitorConfig = {
  enabled: true,
  monitorAutoClusters: true,
  monitorWatchedKeywords: true,
  sensitivityPreset: "smart",
  activeWindowMinutes: 60,
  spikeMultiplier: 2.0,
  minRecentPosts: 4,
  minDistinctChannels: 2,
  cooldownMinutes: 60,
  enableInAppToasts: true,
  enableDesktopNotifications: false,
};

export function getSensitivityPresetValues(
  preset: Exclude<SpikeSensitivityPreset, "custom">
): Pick<SpikeMonitorConfig, "spikeMultiplier" | "minRecentPosts" | "minDistinctChannels" | "activeWindowMinutes"> {
  switch (preset) {
    case "sensitive":
      return {
        spikeMultiplier: 1.5,
        minRecentPosts: 3,
        minDistinctChannels: 2,
        activeWindowMinutes: 60,
      };
    case "strict":
      return {
        spikeMultiplier: 3.0,
        minRecentPosts: 6,
        minDistinctChannels: 3,
        activeWindowMinutes: 60,
      };
    case "smart":
    default:
      return {
        spikeMultiplier: 2.0,
        minRecentPosts: 4,
        minDistinctChannels: 2,
        activeWindowMinutes: 60,
      };
  }
}

export function extractRawPostText(post: any): string {
  if (!post || typeof post !== "object") return "";
  const candidates = [
    post.text,
    post.content,
    post.rawcontent,
    post.data?.message,
    post.data?.text,
    post.title,
    post.snippet,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim().length > 0) {
      return c.trim();
    }
  }
  return "";
}

export function extractRawPostStableKey(post: any, fallbackNodeId?: string): string {
  if (!post || typeof post !== "object") return "";
  if (post.key != null && String(post.key).trim() !== "") return String(post.key);
  const ch = String(
    post.channelId ?? post.channel_id ?? post.channelUsername ?? fallbackNodeId ?? ""
  ).trim();
  const id = post.id ?? post.data?.id ?? "";
  if (ch && id !== "") return `${ch}:${id}`;
  return String(id || "");
}

export function extractRawPostChannelInfo(
  post: any,
  fallbackNodeId?: string
): { key: string; display: string; username?: string } {
  const rawUsername = String(
    post?.channelUsername ||
      post?.data?.channel_username ||
      post?.channel_id ||
      post?.channelId ||
      ""
  )
    .replace(/^@/, "")
    .trim();

  const rawName = String(
    post?.channelName ||
      post?.author ||
      post?.data?.owner ||
      rawUsername ||
      fallbackNodeId ||
      "Unknown"
  ).trim();

  const key = (rawUsername || rawName || fallbackNodeId || "unknown").toLowerCase();
  const display = rawUsername ? `@${rawUsername}` : rawName;
  return {
    key,
    display,
    username: rawUsername || undefined,
  };
}

export function normalizePostTimestampMs(post: any): number {
  const ts = extractPostTrendTimestamp(post);
  if (Number.isFinite(ts) && ts > 0) return ts;
  if (typeof post?.timestamp === "number" && post.timestamp > 0) {
    return post.timestamp < 1e12 ? post.timestamp * 1000 : post.timestamp;
  }
  return 0;
}

export function buildClusterFingerprint(title: string, keywords?: string[]): string {
  const base = (keywords && keywords.length > 0 ? keywords.slice(0, 4).join(" ") : title || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
  return `cluster:${base || "untitled"}`;
}

function makeSnippet(text: string, maxLen = 130): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function buildSamplePostsFromHotPosts(posts: HotPostItem[]): SpikeSamplePost[] {
  return [...posts]
    .sort((a, b) => normalizePostTimestampMs(b) - normalizePostTimestampMs(a))
    .slice(0, 4)
    .map((p) => ({
      key: extractRawPostStableKey(p),
      channelName: p.channelUsername ? `@${p.channelUsername.replace(/^@/, "")}` : p.channelName || p.channelId,
      channelUsername: p.channelUsername?.replace(/^@/, "") || p.channelId,
      snippet: makeSnippet(extractRawPostText(p)),
      timestamp: normalizePostTimestampMs(p),
      views: typeof p.views === "number" ? p.views : undefined,
      url: p.url,
    }));
}

function buildSamplePostsFromRaw(posts: Array<{ post: any; nodeId?: string; ts: number }>): SpikeSamplePost[] {
  return [...posts]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 4)
    .map(({ post, nodeId, ts }) => {
      const ch = extractRawPostChannelInfo(post, nodeId);
      return {
        key: extractRawPostStableKey(post, nodeId),
        channelName: ch.display,
        channelUsername: ch.username,
        snippet: makeSnippet(extractRawPostText(post)),
        timestamp: ts,
        views: typeof post.views === "number" ? post.views : typeof post.data?.views === "number" ? post.data.views : undefined,
        url: post.url || post.data?.url,
      };
    });
}

/**
 * Evaluates auto-detected Hots clusters for statistically significant post-frequency spikes.
 */
export function evaluateClusterSpikes(
  clusters: HotTopicCluster[],
  config: SpikeMonitorConfig,
  now: number = Date.now()
): TrendingSpikeAlert[] {
  if (!config.enabled || !config.monitorAutoClusters || !Array.isArray(clusters) || clusters.length === 0) {
    return [];
  }

  const windowMs = config.activeWindowMinutes * 60 * 1000;
  const baselineWindowMs = 24 * 60 * 60 * 1000;
  const activeStart = now - windowMs;
  const baselineStart = activeStart - baselineWindowMs;
  const slotsInBaseline = baselineWindowMs / windowMs;

  // Compute network-wide average recent cluster rate so brand-new breaking stories
  // are benchmarked against normal network activity instead of arbitrary noise.
  let totalPriorAcrossClusters = 0;
  let clustersWithPrior = 0;
  for (const cluster of clusters) {
    let prior = 0;
    for (const post of cluster.posts || []) {
      const ts = normalizePostTimestampMs(post);
      if (ts >= baselineStart && ts < activeStart) prior++;
    }
    if (prior > 0) {
      totalPriorAcrossClusters += prior / slotsInBaseline;
      clustersWithPrior++;
    }
  }
  const networkBaselineFloor =
    clustersWithPrior > 0
      ? Math.max(1.0, Math.min(2.5, totalPriorAcrossClusters / clustersWithPrior))
      : 1.0;

  const alerts: TrendingSpikeAlert[] = [];

  for (const cluster of clusters) {
    const posts = cluster.posts || [];
    if (posts.length < config.minRecentPosts) continue;

    const recentPostsList: HotPostItem[] = [];
    let priorCount = 0;
    const recentChannelMap = new Map<string, string>();

    for (const post of posts) {
      const ts = normalizePostTimestampMs(post);
      if (ts <= 0) continue;
      if (ts >= activeStart && ts <= now + 5 * 60 * 1000) {
        recentPostsList.push(post);
        const ch = extractRawPostChannelInfo(post);
        if (!recentChannelMap.has(ch.key)) {
          recentChannelMap.set(ch.key, ch.display);
        }
      } else if (ts >= baselineStart && ts < activeStart) {
        priorCount++;
      }
    }

    const recentCount = recentPostsList.length;
    const distinctChannels = recentChannelMap.size;

    if (recentCount < config.minRecentPosts) continue;
    if (distinctChannels < config.minDistinctChannels) continue;

    const rawBaselineRate = priorCount / slotsInBaseline;
    // Use Laplace-smoothed baseline: if brand-new (priorCount === 0), anchor against networkBaselineFloor
    const effectiveBaseline =
      priorCount > 0 ? Math.max(1.0, rawBaselineRate) : networkBaselineFloor;

    const spikeRatio = recentCount / effectiveBaseline;
    if (spikeRatio < config.spikeMultiplier) continue;

    const roundedRatio = Math.round(spikeRatio * 10) / 10;
    const roundedBaseline = Math.round(effectiveBaseline * 10) / 10;
    const fingerprint = buildClusterFingerprint(cluster.title, cluster.keywords);
    const severity: SpikeSeverity = roundedRatio >= 4.0 ? "surge" : "spike";

    alerts.push({
      id: `spike_${now}_${Math.random().toString(36).slice(2, 8)}`,
      kind: "cluster",
      fingerprint,
      title: cluster.title || cluster.keywords?.slice(0, 3).join(" · ") || "Trending Topic",
      severity,
      escalated: false,
      triggeredAt: now,
      read: false,
      recentPosts: recentCount,
      baselineRate: roundedBaseline,
      spikeRatio: roundedRatio,
      distinctChannels,
      channelNames: Array.from(recentChannelMap.values()).slice(0, 6),
      activeWindowMinutes: config.activeWindowMinutes,
      samplePosts: buildSamplePostsFromHotPosts(recentPostsList),
      clusterId: cluster.id,
      matchedPostKeys: recentPostsList.map((p) => extractRawPostStableKey(p)).filter(Boolean),
    });
  }

  return alerts.sort((a, b) => b.spikeRatio - a.spikeRatio || b.recentPosts - a.recentPosts);
}

/**
 * Parses comma/newline/semicolon-separated keyword terms cleanly.
 */
export function parseKeywordTermsInput(raw: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of raw.split(/[,;\n，；]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      terms.push(clean);
    }
  }
  return terms;
}

function matchesAnyTerm(lowerText: string, lowerTerms: string[]): boolean {
  if (!lowerText || lowerTerms.length === 0) return false;
  for (let i = 0; i < lowerTerms.length; i++) {
    if (lowerText.includes(lowerTerms[i])) return true;
  }
  return false;
}

/**
 * Evaluates user-defined watched keyword rules across raw cached IndexedDB posts.
 */
export function evaluateKeywordSpikes(
  channelBuckets: Array<{ nodeId: string; posts: any[] }>,
  rules: WatchedKeywordRule[],
  config: SpikeMonitorConfig,
  now: number = Date.now()
): TrendingSpikeAlert[] {
  if (!config.enabled || !config.monitorWatchedKeywords || !Array.isArray(rules) || rules.length === 0) {
    return [];
  }

  const activeRules = rules.filter((r) => r.enabled && Array.isArray(r.terms) && r.terms.length > 0);
  if (activeRules.length === 0) return [];

  const windowMs = config.activeWindowMinutes * 60 * 1000;
  const baselineWindowMs = 24 * 60 * 60 * 1000;
  const activeStart = now - windowMs;
  const baselineStart = activeStart - baselineWindowMs;
  const slotsInBaseline = baselineWindowMs / windowMs;

  // Deduplicate posts across listen items by stable key
  const dedupedPosts: Array<{ post: any; nodeId: string; ts: number; lowerText: string; key: string }> = [];
  const seenKeys = new Set<string>();

  for (const bucket of channelBuckets) {
    const nodeId = bucket.nodeId;
    for (const post of bucket.posts || []) {
      const ts = normalizePostTimestampMs(post);
      if (ts < baselineStart || ts > now + 5 * 60 * 1000) continue;
      const key = extractRawPostStableKey(post, nodeId);
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);
      const text = extractRawPostText(post);
      if (!text) continue;
      dedupedPosts.push({
        post,
        nodeId,
        ts,
        lowerText: text.toLowerCase(),
        key,
      });
    }
  }

  const alerts: TrendingSpikeAlert[] = [];

  for (const rule of activeRules) {
    const lowerTerms = rule.terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (lowerTerms.length === 0) continue;

    const recentMatches: Array<{ post: any; nodeId: string; ts: number; key: string }> = [];
    let priorCount = 0;
    const recentChannelMap = new Map<string, string>();

    for (let i = 0; i < dedupedPosts.length; i++) {
      const entry = dedupedPosts[i];
      if (!matchesAnyTerm(entry.lowerText, lowerTerms)) continue;

      if (entry.ts >= activeStart) {
        recentMatches.push(entry);
        const ch = extractRawPostChannelInfo(entry.post, entry.nodeId);
        if (!recentChannelMap.has(ch.key)) {
          recentChannelMap.set(ch.key, ch.display);
        }
      } else {
        priorCount++;
      }
    }

    const recentCount = recentMatches.length;
    const distinctChannels = recentChannelMap.size;
    const requiredChannels = rule.requireMultiChannel ? config.minDistinctChannels : 1;
    const multiplier =
      typeof rule.customMultiplier === "number" && rule.customMultiplier >= 1.1
        ? rule.customMultiplier
        : config.spikeMultiplier;

    if (recentCount < config.minRecentPosts) continue;
    if (distinctChannels < requiredChannels) continue;

    const rawBaselineRate = priorCount / slotsInBaseline;
    const effectiveBaseline = Math.max(1.0, rawBaselineRate);
    const spikeRatio = recentCount / effectiveBaseline;

    if (spikeRatio < multiplier) continue;

    const roundedRatio = Math.round(spikeRatio * 10) / 10;
    const roundedBaseline = Math.round(effectiveBaseline * 10) / 10;
    const severity: SpikeSeverity = roundedRatio >= 4.0 ? "surge" : "spike";

    alerts.push({
      id: `spike_${now}_${Math.random().toString(36).slice(2, 8)}`,
      kind: "keyword",
      fingerprint: `keyword:${rule.id}`,
      title: rule.label || rule.terms[0],
      severity,
      escalated: false,
      triggeredAt: now,
      read: false,
      recentPosts: recentCount,
      baselineRate: roundedBaseline,
      spikeRatio: roundedRatio,
      distinctChannels,
      channelNames: Array.from(recentChannelMap.values()).slice(0, 6),
      activeWindowMinutes: config.activeWindowMinutes,
      samplePosts: buildSamplePostsFromRaw(recentMatches),
      keywordRuleId: rule.id,
      keywordTerms: [...rule.terms],
      matchedPostKeys: recentMatches.map((m) => m.key).filter(Boolean),
    });
  }

  return alerts.sort((a, b) => b.spikeRatio - a.spikeRatio || b.recentPosts - a.recentPosts);
}

const BURST_STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "were", "they", "will",
  "been", "more", "about", "into", "over", "after", "before", "their", "there", "which",
  "would", "could", "should", "what", "when", "where", "who", "how", "news", "update",
  "today", "breaking", "report", "reports", "says", "said", "just", "now", "here", "link",
  "https", "http", "telegram", "channel", "post", "video", "photo", "watch", "read",
  "via", "also", "than", "then", "only", "some", "many", "most", "very", "much", "such",
  "это", "как", "что", "для", "при", "или", "его", "она", "они", "все", "так", "уже",
  "еще", "ещё", "было", "были", "будет", "после", "через", "также", "более", "только",
  "我们", "他们", "这个", "那个", "已经", "正在", "可以", "因为", "所以", "但是", "如果",
  "今天", "昨日", "消息", "新闻", "报道", "表示", "认为", "目前", "相关", "发布", "视频",
  "图片", "转发", "评论", "关注", "频道", "最新", "刚刚", "突发"
]);

function extractSalientBurstTokens(text: string): string[] {
  const cleaned = text.replace(/https?:\/\/\S+/gi, " ").replace(/@[a-zA-Z0-9_]+/g, " ");
  const tokens = new Set<string>();

  // Hashtags (high signal)
  const hashtags = cleaned.match(/#[\p{L}\p{N}_]{2,32}/gu);
  if (hashtags) {
    for (const h of hashtags) {
      const norm = h.slice(1).toLowerCase();
      if (!BURST_STOPWORDS.has(norm)) tokens.add(norm);
    }
  }

  // Capitalized proper nouns / acronyms (Latin / Cyrillic)
  const entities = cleaned.match(/\b(?:[A-Z]{2,8}|[A-Z][a-z]{3,20}(?:\s+[A-Z][a-z]{3,20})?)\b/g);
  if (entities) {
    for (const e of entities) {
      const norm = e.trim().toLowerCase();
      if (norm.length >= 3 && !BURST_STOPWORDS.has(norm)) tokens.add(norm);
    }
  }

  // CJK 2-4 character phrases (high-frequency subject terms)
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]{2,8}/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length <= 4) {
        if (!BURST_STOPWORDS.has(run)) tokens.add(run);
      } else {
        // Take leading 2-char and 3-char chunks without exploding token count
        const c2 = run.slice(0, 2);
        const c3 = run.slice(0, 3);
        if (!BURST_STOPWORDS.has(c2)) tokens.add(c2);
        if (!BURST_STOPWORDS.has(c3)) tokens.add(c3);
      }
    }
  }

  return Array.from(tokens).slice(0, 14);
}

/**
 * Lightweight emerging-subject burst detector that runs during background Listen syncs
 * when the Hots tab isn't open, catching sudden multi-channel topic surges without
 * requiring a full neural clustering pass.
 */
export function evaluateLightweightBurstSpikes(
  channelBuckets: Array<{ nodeId: string; posts: any[] }>,
  config: SpikeMonitorConfig,
  now: number = Date.now()
): TrendingSpikeAlert[] {
  if (!config.enabled || !config.monitorAutoClusters) return [];

  const windowMs = config.activeWindowMinutes * 60 * 1000;
  const baselineWindowMs = 24 * 60 * 60 * 1000;
  const activeStart = now - windowMs;
  const baselineStart = activeStart - baselineWindowMs;
  const slotsInBaseline = baselineWindowMs / windowMs;

  const seenKeys = new Set<string>();
  const tokenStats = new Map<
    string,
    {
      display: string;
      recent: Array<{ post: any; nodeId: string; ts: number; key: string }>;
      priorCount: number;
      recentChannels: Map<string, string>;
    }
  >();

  for (const bucket of channelBuckets) {
    for (const post of bucket.posts || []) {
      const ts = normalizePostTimestampMs(post);
      if (ts < baselineStart || ts > now + 5 * 60 * 1000) continue;
      const key = extractRawPostStableKey(post, bucket.nodeId);
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);

      const text = extractRawPostText(post);
      if (text.length < 18) continue;

      const tokens = extractSalientBurstTokens(text);
      if (tokens.length === 0) continue;

      const isRecent = ts >= activeStart;
      const ch = isRecent ? extractRawPostChannelInfo(post, bucket.nodeId) : null;

      for (const tok of tokens) {
        let entry = tokenStats.get(tok);
        if (!entry) {
          entry = {
            display: tok,
            recent: [],
            priorCount: 0,
            recentChannels: new Map(),
          };
          tokenStats.set(tok, entry);
        }
        if (isRecent) {
          entry.recent.push({ post, nodeId: bucket.nodeId, ts, key });
          if (ch && !entry.recentChannels.has(ch.key)) {
            entry.recentChannels.set(ch.key, ch.display);
          }
        } else {
          entry.priorCount++;
        }
      }
    }
  }

  // Require stricter multi-channel floor (+1 channel or >=3 when strict) for unclustered bursts
  const requiredChannels = Math.max(2, config.minDistinctChannels);
  const requiredPosts = Math.max(config.minRecentPosts, 4);
  const candidates: TrendingSpikeAlert[] = [];

  for (const [tok, stat] of tokenStats.entries()) {
    if (stat.recent.length < requiredPosts) continue;
    if (stat.recentChannels.size < requiredChannels) continue;

    const rawBaseline = stat.priorCount / slotsInBaseline;
    const effectiveBaseline = Math.max(1.2, rawBaseline);
    const spikeRatio = stat.recent.length / effectiveBaseline;
    if (spikeRatio < Math.max(config.spikeMultiplier, 2.0)) continue;

    const roundedRatio = Math.round(spikeRatio * 10) / 10;
    const roundedBaseline = Math.round(effectiveBaseline * 10) / 10;
    const firstSnippet = makeSnippet(extractRawPostText(stat.recent[0].post), 76);

    candidates.push({
      id: `spike_${now}_${Math.random().toString(36).slice(2, 8)}`,
      kind: "cluster",
      fingerprint: buildClusterFingerprint(tok, [tok]),
      title: `${tok.toUpperCase() === tok ? tok : tok} — ${firstSnippet}`,
      severity: roundedRatio >= 4.0 ? "surge" : "spike",
      escalated: false,
      triggeredAt: now,
      read: false,
      recentPosts: stat.recent.length,
      baselineRate: roundedBaseline,
      spikeRatio: roundedRatio,
      distinctChannels: stat.recentChannels.size,
      channelNames: Array.from(stat.recentChannels.values()).slice(0, 6),
      activeWindowMinutes: config.activeWindowMinutes,
      samplePosts: buildSamplePostsFromRaw(stat.recent),
      keywordTerms: [tok],
      matchedPostKeys: stat.recent.map((m) => m.key).filter(Boolean),
    });
  }

  // Deduplicate bursts that share >= 60% of the same recent posts
  candidates.sort((a, b) => b.spikeRatio - a.spikeRatio || b.recentPosts - a.recentPosts);
  const finalAlerts: TrendingSpikeAlert[] = [];
  for (const cand of candidates) {
    const candKeys = new Set(cand.matchedPostKeys || []);
    const overlapsExisting = finalAlerts.some((existing) => {
      const exKeys = existing.matchedPostKeys || [];
      let overlap = 0;
      for (const k of exKeys) {
        if (candKeys.has(k)) overlap++;
      }
      return candKeys.size > 0 && overlap / Math.min(candKeys.size, exKeys.length || 1) >= 0.55;
    });
    if (!overlapsExisting) {
      finalAlerts.push(cand);
      if (finalAlerts.length >= 3) break;
    }
  }

  return finalAlerts;
}

/**
 * Computes live match preview stats for a keyword rule against cached IndexedDB posts.
 */
export function previewKeywordMatches(
  channelBuckets: Array<{ nodeId: string; posts: any[] }>,
  terms: string[],
  activeWindowMinutes: number,
  now: number = Date.now()
): KeywordPreviewStats {
  const lowerTerms = terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (lowerTerms.length === 0) {
    return { last24hCount: 0, activeWindowCount: 0, distinctChannels: 0 };
  }

  const activeStart = now - activeWindowMinutes * 60 * 1000;
  const dayStart = now - 24 * 60 * 60 * 1000;
  const seenKeys = new Set<string>();
  const channels = new Set<string>();
  let last24hCount = 0;
  let activeWindowCount = 0;

  for (const bucket of channelBuckets) {
    for (const post of bucket.posts || []) {
      const ts = normalizePostTimestampMs(post);
      if (ts < dayStart || ts > now + 5 * 60 * 1000) continue;
      const key = extractRawPostStableKey(post, bucket.nodeId);
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);

      const lowerText = extractRawPostText(post).toLowerCase();
      if (!matchesAnyTerm(lowerText, lowerTerms)) continue;

      last24hCount++;
      const ch = extractRawPostChannelInfo(post, bucket.nodeId);
      channels.add(ch.key);
      if (ts >= activeStart) {
        activeWindowCount++;
      }
    }
  }

  return {
    last24hCount,
    activeWindowCount,
    distinctChannels: channels.size,
  };
}
