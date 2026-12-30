/**
 * Pure helpers for detecting and filling post ID gaps in the Explorer feed
 * when `/api/v1/last/{channel}` polls newer posts that do not reach the
 * existing feed's maximum post ID.
 */

export interface ExplorerFeedGap {
  id: string;
  channel: string;
  upperPostKey: string;
  upperPostId: number;
  lowerPostId: number;
  gapCount: number;
  loading: boolean;
  error: string;
}

export const extractExplorerPostNumericId = (post: any): number => {
  const raw = String(post?.key || post?.id || "").trim();
  if (!raw) return -1;
  const idPart = raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw;
  const parsed = parseInt(idPart, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : -1;
};

export const buildExplorerGapLoadUrl = (
  channel: string,
  gap: Pick<ExplorerFeedGap, "upperPostId" | "gapCount">
): string => {
  const bParam = gap.upperPostId + 1;
  const nParam = Math.max(1, gap.gapCount);
  return `https://i.gogingko.net/api/v1/last/${encodeURIComponent(channel)}?b=${bParam}&n=${nParam}`;
};

/**
 * Given existing Explorer `posts` and newly polled `verifiedPolledPosts` (already
 * verified to belong to `channel`), returns:
 *   - `postsToInsert`: new posts strictly newer than the existing feed's max ID (sorted desc)
 *   - `gap`: an `ExplorerFeedGap` if the min ID of the newly fetched posts leaves one or more
 *            missing post IDs strictly between `maxOldId` and `newMinId`, else `null`.
 */
export const detectPolledPostsGap = (
  existingPosts: any[],
  verifiedPolledPosts: any[],
  channel: string
): { postsToInsert: any[]; gap: ExplorerFeedGap | null } => {
  if (!Array.isArray(verifiedPolledPosts) || verifiedPolledPosts.length === 0) {
    return { postsToInsert: [], gap: null };
  }

  let maxOldId = -1;
  const existingKeys = new Set<string>();
  for (const p of existingPosts) {
    const k = String(p?.key || p?.id || "");
    if (k) existingKeys.add(k);
    const id = extractExplorerPostNumericId(p);
    if (id > maxOldId) maxOldId = id;
  }

  const sortedPolled = [...verifiedPolledPosts].sort(
    (a, b) => extractExplorerPostNumericId(b) - extractExplorerPostNumericId(a)
  );

  const postsToInsert = sortedPolled.filter((p) => {
    const id = extractExplorerPostNumericId(p);
    if (id <= maxOldId) return false;
    const k = String(p?.key || p?.id || "");
    if (k && existingKeys.has(k)) return false;
    return true;
  });

  if (postsToInsert.length === 0 || maxOldId <= 0) {
    return { postsToInsert, gap: null };
  }

  // Find the minimum valid post ID across the newly fetched batch
  let minFetchedId = Infinity;
  for (const p of sortedPolled) {
    const id = extractExplorerPostNumericId(p);
    if (id > 0 && id < minFetchedId) {
      minFetchedId = id;
    }
  }

  // If the fetched batch did not reach maxOldId + 1, there is a gap between maxOldId and minFetchedId
  if (!Number.isFinite(minFetchedId) || minFetchedId <= maxOldId + 1) {
    return { postsToInsert, gap: null };
  }

  const minInsertedPost = postsToInsert[postsToInsert.length - 1];
  const upperPostId = extractExplorerPostNumericId(minInsertedPost);
  const gapCount = upperPostId - maxOldId - 1;
  if (gapCount <= 0) {
    return { postsToInsert, gap: null };
  }

  const upperPostKey = String(
    minInsertedPost?.key || minInsertedPost?.id || `${channel}.${upperPostId}`
  );

  return {
    postsToInsert,
    gap: {
      id: `${channel}:${maxOldId}:${upperPostId}`,
      channel,
      upperPostKey,
      upperPostId,
      lowerPostId: maxOldId,
      gapCount,
      loading: false,
      error: "",
    },
  };
};

/**
 * Merges posts fetched for a clicked gap into `existingPosts` (descending by numeric post ID)
 * and computes whether a smaller remaining gap still exists below the newly loaded chunk.
 */
export const mergeGapFetchedPosts = (
  existingPosts: any[],
  verifiedFetchedPosts: any[],
  gap: ExplorerFeedGap
): {
  nextPosts: any[];
  insertedCount: number;
  remainingGap: ExplorerFeedGap | null;
} => {
  const existingKeys = new Set<string>();
  const existingIds = new Set<number>();
  for (const p of existingPosts) {
    const k = String(p?.key || p?.id || "");
    if (k) existingKeys.add(k);
    const id = extractExplorerPostNumericId(p);
    if (id > 0) existingIds.add(id);
  }

  const sortedFetched = [...verifiedFetchedPosts].sort(
    (a, b) => extractExplorerPostNumericId(b) - extractExplorerPostNumericId(a)
  );

  let minReturnedId = Infinity;
  const freshInGap: any[] = [];
  const seenFreshIds = new Set<number>();

  for (const p of sortedFetched) {
    const id = extractExplorerPostNumericId(p);
    if (id > 0 && id < minReturnedId) {
      minReturnedId = id;
    }
    if (id <= gap.lowerPostId || id >= gap.upperPostId) continue;
    const k = String(p?.key || p?.id || "");
    if ((k && existingKeys.has(k)) || existingIds.has(id) || seenFreshIds.has(id)) {
      continue;
    }
    seenFreshIds.add(id);
    freshInGap.push({ ...p, isNewEmphasized: true });
  }

  if (freshInGap.length === 0) {
    return {
      nextPosts: existingPosts,
      insertedCount: 0,
      remainingGap: null,
    };
  }

  const nextPosts = [...existingPosts, ...freshInGap].sort(
    (a, b) => extractExplorerPostNumericId(b) - extractExplorerPostNumericId(a)
  );

  // If the returned batch reached lowerPostId + 1 (or lower), the gap is fully closed
  if (!Number.isFinite(minReturnedId) || minReturnedId <= gap.lowerPostId + 1) {
    return {
      nextPosts,
      insertedCount: freshInGap.length,
      remainingGap: null,
    };
  }

  // Otherwise shrink the gap strictly below the lowest newly loaded post
  const lowestFreshPost = freshInGap[freshInGap.length - 1];
  const lowestFreshId = extractExplorerPostNumericId(lowestFreshPost);
  const nextUpperId = Math.min(minReturnedId, lowestFreshId);
  const remainingCount = nextUpperId - gap.lowerPostId - 1;

  if (remainingCount <= 0 || nextUpperId >= gap.upperPostId) {
    return {
      nextPosts,
      insertedCount: freshInGap.length,
      remainingGap: null,
    };
  }

  const anchorPost =
    freshInGap.find((p) => extractExplorerPostNumericId(p) === nextUpperId) ||
    lowestFreshPost;

  return {
    nextPosts,
    insertedCount: freshInGap.length,
    remainingGap: {
      ...gap,
      id: `${gap.channel}:${gap.lowerPostId}:${nextUpperId}`,
      upperPostKey: String(
        anchorPost?.key || anchorPost?.id || `${gap.channel}.${nextUpperId}`
      ),
      upperPostId: nextUpperId,
      gapCount: remainingCount,
      loading: false,
      error: "",
    },
  };
};
