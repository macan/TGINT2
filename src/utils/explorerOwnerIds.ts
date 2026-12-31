import { extractExplorerPostNumericId } from "./explorerFeedGaps";

export interface ExplorerOwnerIdEntry {
  oid: string;
  postCount: number;
  minPostId: number | null;
  maxPostId: number | null;
  firstDate: string | null;
  lastDate: string | null;
  latestPostKey: string | null;
  earliestPostKey: string | null;
}

export interface ExplorerOwnerTransition {
  fromOid: string;
  toOid: string;
  fromPostId: number | null;
  toPostId: number | null;
  toPostKey: string | null;
  toDate: string | null;
}

export interface ExplorerOwnerSummary {
  owners: ExplorerOwnerIdEntry[];
  totalPostsWithOid: number;
  hasOwnerChange: boolean;
  transitions: ExplorerOwnerTransition[];
  latestOid: string | null;
}

interface IndexedOwnerPost {
  oid: string;
  numericPostId: number | null;
  dateStr: string | null;
  timestamp: number;
  postKey: string | null;
  feedIndex: number;
}

const INVALID_OID_STRINGS = new Set(["", "0", "null", "undefined", "none", "nan"]);

/**
 * Extracts and normalizes the owner ID (`.oid`) from a post record.
 * Supports both `post.data.oid` and top-level `post.oid`, numeric or string values.
 */
export function extractExplorerPostOwnerId(post: any): string | null {
  if (!post || typeof post !== "object") return null;

  const raw =
    post.data && typeof post.data === "object" && post.data.oid !== undefined
      ? post.data.oid
      : post.oid;

  if (raw === null || raw === undefined) return null;

  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw === 0) return null;
    return String(raw);
  }

  if (typeof raw === "bigint") {
    if (raw === 0n) return null;
    return raw.toString();
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (INVALID_OID_STRINGS.has(trimmed.toLowerCase())) return null;
    return trimmed;
  }

  return null;
}

/**
 * Gathers, deduplicates, and chronologically analyzes `.oid` values across Explorer feed posts.
 * Detects potential channel ownership changes whenever more than one distinct `.oid` is present.
 */
export function analyzeExplorerOwnerIds(posts: any[]): ExplorerOwnerSummary {
  if (!Array.isArray(posts) || posts.length === 0) {
    return {
      owners: [],
      totalPostsWithOid: 0,
      hasOwnerChange: false,
      transitions: [],
      latestOid: null,
    };
  }

  const indexed: IndexedOwnerPost[] = [];

  for (let i = 0; i < posts.length; i++) {
    const post = posts[i];
    const oid = extractExplorerPostOwnerId(post);
    if (!oid) continue;

    const numericPostId = extractExplorerPostNumericId(post);
    const rawDate = post?.data?.date ?? post?.date;
    const dateStr = typeof rawDate === "string" && rawDate.trim() ? rawDate.trim() : null;
    const parsedTs = dateStr ? Date.parse(dateStr) : NaN;
    const postKey = post?.key != null && String(post.key).trim() !== "" ? String(post.key) : null;

    indexed.push({
      oid,
      numericPostId,
      dateStr,
      timestamp: Number.isFinite(parsedTs) ? parsedTs : NaN,
      postKey,
      feedIndex: i,
    });
  }

  if (indexed.length === 0) {
    return {
      owners: [],
      totalPostsWithOid: 0,
      hasOwnerChange: false,
      transitions: [],
      latestOid: null,
    };
  }

  // Sort chronologically (oldest -> newest) to detect owner handoffs accurately.
  const ascending = [...indexed].sort((a, b) => {
    if (a.numericPostId != null && b.numericPostId != null && a.numericPostId !== b.numericPostId) {
      return a.numericPostId - b.numericPostId;
    }
    if (Number.isFinite(a.timestamp) && Number.isFinite(b.timestamp) && a.timestamp !== b.timestamp) {
      return a.timestamp - b.timestamp;
    }
    // Feed is newest-first by default, so larger feedIndex means older post.
    return b.feedIndex - a.feedIndex;
  });

  const transitions: ExplorerOwnerTransition[] = [];
  for (let i = 1; i < ascending.length; i++) {
    const prev = ascending[i - 1];
    const curr = ascending[i];
    if (curr.oid !== prev.oid) {
      transitions.push({
        fromOid: prev.oid,
        toOid: curr.oid,
        fromPostId: prev.numericPostId,
        toPostId: curr.numericPostId,
        toPostKey: curr.postKey,
        toDate: curr.dateStr,
      });
    }
  }

  const entryMap = new Map<
    string,
    ExplorerOwnerIdEntry & { _lastTs: number; _firstTs: number; _latestOrder: number }
  >();

  for (let orderIdx = 0; orderIdx < ascending.length; orderIdx++) {
    const item = ascending[orderIdx];
    const existing = entryMap.get(item.oid);

    if (!existing) {
      entryMap.set(item.oid, {
        oid: item.oid,
        postCount: 1,
        minPostId: item.numericPostId,
        maxPostId: item.numericPostId,
        firstDate: item.dateStr,
        lastDate: item.dateStr,
        latestPostKey: item.postKey,
        earliestPostKey: item.postKey,
        _firstTs: item.timestamp,
        _lastTs: item.timestamp,
        _latestOrder: orderIdx,
      });
      continue;
    }

    existing.postCount += 1;
    existing._latestOrder = orderIdx;

    if (item.numericPostId != null) {
      if (existing.minPostId == null || item.numericPostId < existing.minPostId) {
        existing.minPostId = item.numericPostId;
        if (item.postKey) existing.earliestPostKey = item.postKey;
      }
      if (existing.maxPostId == null || item.numericPostId >= existing.maxPostId) {
        existing.maxPostId = item.numericPostId;
        if (item.postKey) existing.latestPostKey = item.postKey;
      }
    } else if (item.postKey) {
      existing.latestPostKey = item.postKey;
    }

    if (item.dateStr) {
      if (
        !existing.firstDate ||
        (Number.isFinite(item.timestamp) &&
          (!Number.isFinite(existing._firstTs) || item.timestamp < existing._firstTs))
      ) {
        existing.firstDate = item.dateStr;
        existing._firstTs = item.timestamp;
      }
      if (
        !existing.lastDate ||
        (Number.isFinite(item.timestamp) &&
          (!Number.isFinite(existing._lastTs) || item.timestamp >= existing._lastTs))
      ) {
        existing.lastDate = item.dateStr;
        existing._lastTs = item.timestamp;
      }
    }
  }

  // Sort deduplicated owners by recency (latest active owner first).
  const owners = Array.from(entryMap.values())
    .sort((a, b) => {
      if (a.maxPostId != null && b.maxPostId != null && a.maxPostId !== b.maxPostId) {
        return b.maxPostId - a.maxPostId;
      }
      if (Number.isFinite(a._lastTs) && Number.isFinite(b._lastTs) && a._lastTs !== b._lastTs) {
        return b._lastTs - a._lastTs;
      }
      if (a._latestOrder !== b._latestOrder) {
        return b._latestOrder - a._latestOrder;
      }
      if (a.postCount !== b.postCount) {
        return b.postCount - a.postCount;
      }
      return a.oid.localeCompare(b.oid);
    })
    .map(({ _lastTs: _lt, _firstTs: _ft, _latestOrder: _lo, ...entry }) => entry);

  return {
    owners,
    totalPostsWithOid: indexed.length,
    hasOwnerChange: owners.length > 1,
    transitions,
    latestOid: owners.length > 0 ? owners[0].oid : null,
  };
}
