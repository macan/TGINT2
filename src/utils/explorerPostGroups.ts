import { extractExplorerPostNumericId } from "./explorerFeedGaps";

export type PostGroupSourceKind = "tg" | "tgb" | "mixed";

export interface ExplorerPostGroupInfo {
  /** Unified canonical root post ID (e.g. "500") used for display */
  rootId: string;
  /** Numeric root post ID when parseable */
  rootNumericId: number | null;
  /** Stable key for deterministic group color hashing */
  styleKey: string;
  /** True when this post is the root post of its group */
  isRoot: boolean;
  /** 1-based ascending position within loaded group members */
  positionInGroup: number;
  /** Number of members of this group present in the current post list */
  loadedMemberCount: number;
  /** Telegram 64-bit grouped_id (from tgb) when present */
  groupedId: string | null;
  /** Tool origin(s) detected across this group */
  sourceKind: PostGroupSourceKind;
  /** Post key of the root post if currently loaded in the list */
  rootPostKey: string | null;
}

interface ParsedGroupCandidate {
  index: number;
  post: any;
  postKey: string;
  channelScope: string;
  numericPostId: number | null;
  tgRootNumericId: number | null;
  tgRootRaw: string | null;
  tgNr: number | null;
  hasExplicitTgGroup: boolean;
  tgbGroupedId: string | null;
  timestampMs: number;
}

const INVALID_GROUPED_ID_STRINGS = new Set([
  "",
  "0",
  "null",
  "undefined",
  "none",
  "nan",
  "false",
]);

const MAX_TELEGRAM_ALBUM_SPAN = 10;
const INTERLEAVED_ALBUM_TIMESTAMP_TOLERANCE_MS = 2500;

export function extractPostChannelScope(post: any): string {
  const key = post?.key != null ? String(post.key).trim() : "";
  if (key.includes(".")) {
    const lastDot = key.lastIndexOf(".");
    const prefix = key.slice(0, lastDot).trim().toLowerCase();
    if (prefix) return prefix;
  }
  const channel =
    post?.data?.channel ||
    post?.data?.user ||
    post?.channel ||
    "";
  return typeof channel === "string" ? channel.trim().toLowerCase() : "";
}

function parsePositiveNumericId(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === "bigint") {
    const num = Number(value);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
    // Support formats like "channel.1234" or "https://t.me/channel/1234"
    const tailMatch = trimmed.match(/(?:[./])(\d+)$/);
    if (tailMatch) {
      const parsed = Number(tailMatch[1]);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
  }
  return null;
}

export function normalizeTgbGroupedId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value === 0) return null;
    return String(value);
  }
  if (typeof value === "bigint") {
    if (value === 0n) return null;
    return value.toString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (INVALID_GROUPED_ID_STRINGS.has(trimmed.toLowerCase())) return null;
    return trimmed;
  }
  return null;
}

export function extractTgGroupedMeta(post: any): {
  rootNumericId: number | null;
  rootRaw: string | null;
  nr: number | null;
  isExplicitlyGrouped: boolean;
} {
  const grouped = post?.data?.grouped ?? post?.grouped;
  if (!grouped || typeof grouped !== "object") {
    return {
      rootNumericId: null,
      rootRaw: null,
      nr: null,
      isExplicitlyGrouped: false,
    };
  }

  const rawRoot = grouped.root;
  const rootNumericId = parsePositiveNumericId(rawRoot);
  const rootRaw =
    rootNumericId != null
      ? String(rootNumericId)
      : rawRoot != null && String(rawRoot).trim() && !INVALID_GROUPED_ID_STRINGS.has(String(rawRoot).trim().toLowerCase())
        ? String(rawRoot).trim()
        : null;

  const parsedNr =
    grouped.nr !== undefined && grouped.nr !== null && grouped.nr !== ""
      ? Number(grouped.nr)
      : null;
  const nr = parsedNr != null && Number.isFinite(parsedNr) ? parsedNr : null;

  const postNumId = extractExplorerPostNumericId(post);
  const isExplicitlyGrouped = Boolean(
    rootRaw &&
      ((nr != null && nr > 0) ||
        (nr == null && (rootNumericId == null || postNumId == null || rootNumericId !== postNumId)))
  );

  return {
    rootNumericId,
    rootRaw,
    nr,
    isExplicitlyGrouped,
  };
}

class UnionFind {
  private parent: Int32Array;
  constructor(size: number) {
    this.parent = new Int32Array(size);
    for (let i = 0; i < size; i++) this.parent[i] = i;
  }
  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    let curr = x;
    while (curr !== root) {
      const next = this.parent[curr];
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      this.parent[rb] = ra;
    }
  }
}

/**
 * Builds a unified post-grouping lookup map keyed by `post.key` (and fallback by object reference via WeakMap)
 * across a list of posts that may come from:
 *   1. `tg` scraper (`post.data.grouped` with `.root` and `.nr`)
 *   2. `tgb` scraper (`post.data.grouped_id` shared by all posts in the group; min post ID is root)
 *   3. Interleaved/mixed `tg` and `tgb` scraping within the same media album.
 */
export interface PostGroupLookup {
  byKey: Map<string, ExplorerPostGroupInfo>;
  byPost: WeakMap<object, ExplorerPostGroupInfo>;
  get: (post: any) => ExplorerPostGroupInfo | null;
}

function parsePostTimestampMs(rawDate: unknown): number {
  if (rawDate === null || rawDate === undefined) return NaN;
  if (typeof rawDate === "number") {
    if (!Number.isFinite(rawDate) || rawDate <= 0) return NaN;
    return rawDate < 10_000_000_000 ? rawDate * 1000 : rawDate;
  }
  if (typeof rawDate === "string") {
    const trimmed = rawDate.trim();
    if (!trimmed) return NaN;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return NaN;
      return num < 10_000_000_000 ? num * 1000 : num;
    }
    // If date string lacks an explicit timezone designator (e.g. "2026-12-30 10:00:00"),
    // interpret as UTC so it aligns with Unix timestamps from tgb.
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
    const normalized = hasTz ? trimmed : `${trimmed.replace(" ", "T")}Z`;
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed)) return parsed;
    const fallback = Date.parse(trimmed);
    return Number.isFinite(fallback) ? fallback : NaN;
  }
  return NaN;
}

export function buildPostGroupLookup(posts: any[]): PostGroupLookup {
  const byKey = new Map<string, ExplorerPostGroupInfo>();
  const byPost = new WeakMap<object, ExplorerPostGroupInfo>();

  const lookup: PostGroupLookup = {
    byKey,
    byPost,
    get(post: any): ExplorerPostGroupInfo | null {
      if (!post || typeof post !== "object") return null;
      const fromRef = byPost.get(post);
      if (fromRef) return fromRef;
      const key = post.key != null ? String(post.key) : "";
      if (key && byKey.has(key)) return byKey.get(key) || null;
      return null;
    },
  };

  if (!Array.isArray(posts) || posts.length === 0) {
    return lookup;
  }

  // Parse all posts
  const candidates: ParsedGroupCandidate[] = posts.map((post, index) => {
    const postKey = post?.key != null ? String(post.key) : "";
    const channelScope = extractPostChannelScope(post);
    const numericPostId = extractExplorerPostNumericId(post);
    const tgMeta = extractTgGroupedMeta(post);
    const tgbGroupedId = normalizeTgbGroupedId(
      post?.data?.grouped_id ?? post?.grouped_id
    );
    const rawDate = post?.data?.date ?? post?.date;
    const timestampMs = parsePostTimestampMs(rawDate);

    return {
      index,
      post,
      postKey,
      channelScope,
      numericPostId,
      tgRootNumericId: tgMeta.rootNumericId,
      tgRootRaw: tgMeta.rootRaw,
      tgNr: tgMeta.nr,
      hasExplicitTgGroup: tgMeta.isExplicitlyGrouped,
      tgbGroupedId,
      timestampMs,
    };
  });

  // Track which numeric post IDs are explicitly referenced as a `tg` group root per channel
  const referencedTgRoots = new Map<string, Set<number>>();
  for (const c of candidates) {
    if (c.hasExplicitTgGroup && c.tgRootNumericId != null) {
      let set = referencedTgRoots.get(c.channelScope);
      if (!set) {
        set = new Set<number>();
        referencedTgRoots.set(c.channelScope, set);
      }
      set.add(c.tgRootNumericId);
    }
  }

  // Identify all candidate indices participating in any group:
  // - Explicit `tg` grouped post
  // - Explicit `tgb` grouped_id post
  // - Any post whose numericPostId is explicitly referenced as a `tg` root by another grouped post
  const groupedIndices: number[] = [];
  const isGroupedMember = new Uint8Array(candidates.length);

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const isReferencedRoot =
      c.numericPostId != null &&
      Boolean(referencedTgRoots.get(c.channelScope)?.has(c.numericPostId));

    if (c.hasExplicitTgGroup || c.tgbGroupedId != null || isReferencedRoot) {
      isGroupedMember[i] = 1;
      groupedIndices.push(i);
    }
  }

  if (groupedIndices.length === 0) {
    return lookup;
  }

  const uf = new UnionFind(candidates.length);

  // Group indices by channelScope so cross-channel searches never collide
  const byChannel = new Map<string, number[]>();
  for (const idx of groupedIndices) {
    const scope = candidates[idx].channelScope;
    let list = byChannel.get(scope);
    if (!list) {
      list = [];
      byChannel.set(scope, list);
    }
    list.push(idx);
  }

  for (const [scope, channelGroupedIndices] of byChannel.entries()) {
    // Map numericPostId -> candidate index within this channel (for direct root linking)
    const byNumericId = new Map<number, number>();
    for (const idx of channelGroupedIndices) {
      const numId = candidates[idx].numericPostId;
      if (numId != null && !byNumericId.has(numId)) {
        byNumericId.set(numId, idx);
      }
    }

    // Rule 1: Union all posts sharing the same explicit `tg` root, plus the root post itself if loaded
    const tgRootBuckets = new Map<string, number[]>();
    for (const idx of channelGroupedIndices) {
      const c = candidates[idx];
      if (!c.hasExplicitTgGroup || !c.tgRootRaw) continue;

      let bucket = tgRootBuckets.get(c.tgRootRaw);
      if (!bucket) {
        bucket = [];
        tgRootBuckets.set(c.tgRootRaw, bucket);
      }
      bucket.push(idx);

      if (c.tgRootNumericId != null) {
        const rootIdx = byNumericId.get(c.tgRootNumericId);
        if (rootIdx !== undefined) {
          uf.union(idx, rootIdx);
        }
      }
    }
    for (const bucket of tgRootBuckets.values()) {
      for (let i = 1; i < bucket.length; i++) {
        uf.union(bucket[0], bucket[i]);
      }
    }

    // Rule 2: Union all posts sharing the same `tgb` `.grouped_id`
    const tgbBuckets = new Map<string, number[]>();
    for (const idx of channelGroupedIndices) {
      const c = candidates[idx];
      if (!c.tgbGroupedId) continue;

      let bucket = tgbBuckets.get(c.tgbGroupedId);
      if (!bucket) {
        bucket = [];
        tgbBuckets.set(c.tgbGroupedId, bucket);
      }
      bucket.push(idx);
    }
    for (const bucket of tgbBuckets.values()) {
      for (let i = 1; i < bucket.length; i++) {
        uf.union(bucket[0], bucket[i]);
      }
    }

    // Rule 3: Interval containment bridging for interleaved `tg` and `tgb` posts
    // If a `tg` group spans [tgRootNumericId .. maxTgMemberId], any `tgb` post whose ID falls
    // strictly within that span belongs to the exact same Telegram album (and vice versa).
    const tgSpans: Array<{ repIdx: number; minId: number; maxId: number }> = [];
    for (const bucket of tgRootBuckets.values()) {
      let minId = Infinity;
      let maxId = -Infinity;
      for (const idx of bucket) {
        const c = candidates[idx];
        if (c.tgRootNumericId != null) {
          minId = Math.min(minId, c.tgRootNumericId);
          maxId = Math.max(maxId, c.tgRootNumericId);
        }
        if (c.numericPostId != null) {
          minId = Math.min(minId, c.numericPostId);
          maxId = Math.max(maxId, c.numericPostId);
        }
      }
      if (Number.isFinite(minId) && Number.isFinite(maxId) && maxId >= minId) {
        tgSpans.push({ repIdx: bucket[0], minId, maxId });
      }
    }

    const tgbSpans: Array<{ repIdx: number; minId: number; maxId: number }> = [];
    for (const bucket of tgbBuckets.values()) {
      let minId = Infinity;
      let maxId = -Infinity;
      for (const idx of bucket) {
        const numId = candidates[idx].numericPostId;
        if (numId != null) {
          minId = Math.min(minId, numId);
          maxId = Math.max(maxId, numId);
        }
      }
      if (Number.isFinite(minId) && Number.isFinite(maxId) && maxId >= minId) {
        tgbSpans.push({ repIdx: bucket[0], minId, maxId });
      }
    }

    if (tgSpans.length > 0 && tgbSpans.length > 0) {
      for (const tg of tgSpans) {
        for (const tgb of tgbSpans) {
          // Overlap of [tg.minId, tg.maxId] and [tgb.minId, tgb.maxId]
          if (tg.minId <= tgb.maxId && tgb.minId <= tg.maxId) {
            uf.union(tg.repIdx, tgb.repIdx);
          }
        }
      }
    }

    // Rule 4: Adjacent boundary bridging for prefix-`tg` + suffix-`tgb` (or prefix-`tgb` + suffix-`tg`)
    // Only merges a `tg`-only cluster with an immediately consecutive `tgb`-only cluster when
    // their Telegram timestamps match (same album dispatch) and merged span stays within Telegram's 10-item album cap.
    const buildClusterSummaries = () => {
      const map = new Map<
        number,
        {
          rep: number;
          members: number[];
          minId: number;
          maxId: number;
          minTs: number;
          maxTs: number;
          tgRoots: Set<string>;
          tgbIds: Set<string>;
        }
      >();
      for (const idx of channelGroupedIndices) {
        const rep = uf.find(idx);
        const c = candidates[idx];
        let summary = map.get(rep);
        if (!summary) {
          summary = {
            rep,
            members: [],
            minId: Infinity,
            maxId: -Infinity,
            minTs: Infinity,
            maxTs: -Infinity,
            tgRoots: new Set<string>(),
            tgbIds: new Set<string>(),
          };
          map.set(rep, summary);
        }
        summary.members.push(idx);
        if (c.numericPostId != null) {
          summary.minId = Math.min(summary.minId, c.numericPostId);
          summary.maxId = Math.max(summary.maxId, c.numericPostId);
        }
        if (c.hasExplicitTgGroup && c.tgRootNumericId != null) {
          summary.minId = Math.min(summary.minId, c.tgRootNumericId);
        }
        if (c.hasExplicitTgGroup && c.tgRootRaw) {
          summary.tgRoots.add(c.tgRootRaw);
        }
        if (c.tgbGroupedId) {
          summary.tgbIds.add(c.tgbGroupedId);
        }
        if (Number.isFinite(c.timestampMs)) {
          summary.minTs = Math.min(summary.minTs, c.timestampMs);
          summary.maxTs = Math.max(summary.maxTs, c.timestampMs);
        }
      }
      return Array.from(map.values())
        .filter((s) => Number.isFinite(s.minId) && Number.isFinite(s.maxId))
        .sort((a, b) => a.minId - b.minId);
    };

    // Collect ungrouped post IDs in this channel so Rule 4 never bridges across an ungrouped post
    const ungroupedIdsInChannel: number[] = [];
    for (let i = 0; i < candidates.length; i++) {
      if (
        !isGroupedMember[i] &&
        candidates[i].channelScope === scope &&
        candidates[i].numericPostId != null
      ) {
        ungroupedIdsInChannel.push(candidates[i].numericPostId!);
      }
    }

    const hasUngroupedBetween = (lowExclusive: number, highExclusive: number): boolean => {
      for (let k = 0; k < ungroupedIdsInChannel.length; k++) {
        const id = ungroupedIdsInChannel[k];
        if (id > lowExclusive && id < highExclusive) return true;
      }
      return false;
    };

    const sortedClusters = buildClusterSummaries();
    for (let i = 0; i < sortedClusters.length - 1; i++) {
      const prev = sortedClusters[i];
      const next = sortedClusters[i + 1];

      // Must be consecutive (or separated only by missing/deleted IDs within a small gap, with no ungrouped post between)
      const idDelta = next.minId - prev.maxId;
      if (idDelta < 1 || idDelta > 3) continue;
      if (idDelta > 1 && hasUngroupedBetween(prev.maxId, next.minId)) continue;

      // Never merge two clusters that already have distinct tg roots or distinct tgb grouped_ids
      const prevHasTg = prev.tgRoots.size > 0;
      const prevHasTgb = prev.tgbIds.size > 0;
      const nextHasTg = next.tgRoots.size > 0;
      const nextHasTgb = next.tgbIds.size > 0;

      const isPureTgFollowedByPureTgb = prevHasTg && !prevHasTgb && !nextHasTg && nextHasTgb;
      const isPureTgbFollowedByPureTg = !prevHasTg && prevHasTgb && nextHasTg && !nextHasTgb;
      if (!isPureTgFollowedByPureTgb && !isPureTgbFollowedByPureTg) continue;

      // If next has explicit tg root strictly greater than prev.maxId, it explicitly started a new album
      if (isPureTgbFollowedByPureTg) {
        const nextTgRootNum = parsePositiveNumericId(Array.from(next.tgRoots)[0]);
        if (nextTgRootNum != null && nextTgRootNum > prev.maxId) {
          continue;
        }
      }

      // Must share Telegram album timestamp within tight tolerance
      if (
        !Number.isFinite(prev.maxTs) ||
        !Number.isFinite(next.minTs) ||
        Math.abs(next.minTs - prev.maxTs) > INTERLEAVED_ALBUM_TIMESTAMP_TOLERANCE_MS
      ) {
        continue;
      }

      // Combined album span must stay within Telegram's max album size (10)
      const combinedSpan = Math.max(prev.maxId, next.maxId) - Math.min(prev.minId, next.minId) + 1;
      if (combinedSpan > MAX_TELEGRAM_ALBUM_SPAN) continue;

      uf.union(prev.rep, next.rep);
    }

    // Finalize every unified cluster in this channel
    const finalClusters = new Map<number, number[]>();
    for (const idx of channelGroupedIndices) {
      const rep = uf.find(idx);
      let list = finalClusters.get(rep);
      if (!list) {
        list = [];
        finalClusters.set(rep, list);
      }
      list.push(idx);
    }

    for (const memberIndices of finalClusters.values()) {
      // Sort members ascending by numeric post ID (fallback: reverse feed order so oldest is #1)
      memberIndices.sort((a, b) => {
        const ca = candidates[a];
        const cb = candidates[b];
        if (ca.numericPostId != null && cb.numericPostId != null && ca.numericPostId !== cb.numericPostId) {
          return ca.numericPostId - cb.numericPostId;
        }
        return b - a;
      });

      let minNumericRoot: number | null = null;
      let fallbackRawRoot: string | null = null;
      let hasTg = false;
      let hasTgb = false;
      let groupedId: string | null = null;

      for (const idx of memberIndices) {
        const c = candidates[idx];
        if (c.hasExplicitTgGroup) {
          hasTg = true;
          if (c.tgRootNumericId != null) {
            minNumericRoot =
              minNumericRoot == null
                ? c.tgRootNumericId
                : Math.min(minNumericRoot, c.tgRootNumericId);
          } else if (c.tgRootRaw && !fallbackRawRoot) {
            fallbackRawRoot = c.tgRootRaw;
          }
        }
        if (c.tgbGroupedId) {
          hasTgb = true;
          if (!groupedId) groupedId = c.tgbGroupedId;
        }
        if (c.numericPostId != null) {
          minNumericRoot =
            minNumericRoot == null
              ? c.numericPostId
              : Math.min(minNumericRoot, c.numericPostId);
        }
      }

      const rootId =
        minNumericRoot != null
          ? String(minNumericRoot)
          : fallbackRawRoot || groupedId || candidates[memberIndices[0]].postKey;
      if (!rootId) continue;

      const sourceKind: PostGroupSourceKind =
        hasTg && hasTgb ? "mixed" : hasTgb ? "tgb" : "tg";

      // Find the loaded root post's key (if the root post itself is present in the feed)
      let rootPostKey: string | null = null;
      for (const idx of memberIndices) {
        const c = candidates[idx];
        if (
          (minNumericRoot != null && c.numericPostId === minNumericRoot) ||
          (minNumericRoot == null && idx === memberIndices[0])
        ) {
          rootPostKey = c.postKey || null;
          break;
        }
      }

      const styleKey = scope ? `${scope}:${rootId}` : rootId;
      const loadedMemberCount = memberIndices.length;

      for (let pos = 0; pos < memberIndices.length; pos++) {
        const idx = memberIndices[pos];
        const c = candidates[idx];
        const isRoot =
          minNumericRoot != null
            ? c.numericPostId === minNumericRoot
            : pos === 0;

        const info: ExplorerPostGroupInfo = {
          rootId,
          rootNumericId: minNumericRoot,
          styleKey,
          isRoot,
          positionInGroup: pos + 1,
          loadedMemberCount,
          groupedId,
          sourceKind,
          rootPostKey,
        };

        byPost.set(c.post, info);
        if (c.postKey) {
          byKey.set(c.postKey, info);
        }
      }
    }
  }

  return lookup;
}
