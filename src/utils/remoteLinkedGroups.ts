/**
 * Server-Backed Linked Chat Group Lookup & Reverse Lookup Client
 * (`https://tg-hots-mc.gogingko.net/api/v1/linked-groups/*`)
 *
 * Uses `GET /api/v1/linked-groups/resolve/{target}` for bi-directional auto-resolution:
 *  - Forward lookup: Broadcast Channel -> Linked Discussion Group (`as_channel`)
 *  - Reverse lookup: Discussion Group (public @username or private -100/numeric ID) -> Parent Channel(s) (`as_group_channels`)
 *
 * Also merges API results cleanly with local scraped channel metadata (`metadata.linked_channel`,
 * `metadata.linked_chat_id`, etc.) with deduplication and zero duplicate UI entries.
 */

export const LINKED_GROUPS_API_ORIGIN = "https://tg-hots-mc.gogingko.net";

export interface LinkedGroupRecord {
  channel_key: string;
  channel_key_lower: string;
  channel_id?: string;
  channel_telegram_id?: string;
  channel_title?: string;
  channel_exists?: boolean;
  channel_url?: string;
  explore_url?: string;
  has_linked_group?: boolean;
  has_username?: boolean;
  group_username?: string;
  group_username_lower?: string;
  group_url?: string;
  group_title?: string;
  group_chat_id?: string;
  group_telegram_id?: string;
  group_explore_url?: string;
  probed_post_id?: number | null;
  probed_comment_id?: number | null;
  probe_url?: string;
  group_scraped_status?: string;
  group_scraped_target?: string;
  group_scraped_http_status?: number;
  group_scraped_checked_at?: number | null;
  error?: string;
  in_listen?: boolean;
  listen_name?: string;
  listen_folder_path?: string;
  topic?: string;
  target_country?: string;
  read_value_score?: number | null;
  updated_at?: number;
}

export interface LinkedGroupResolveResponse {
  found: boolean;
  query: string;
  role: "channel" | "group" | "both";
  channel_matched_by?: "channel_key" | "channel_id" | null;
  group_matched_by?: "group_username" | "group_chat_id" | null;
  as_channel?: LinkedGroupRecord | null;
  as_group_channels?: LinkedGroupRecord[];
}

export type LinkedRelationSource = "api" | "metadata";

export interface LinkedGroupForwardView {
  target: string;
  displayTitle: string;
  handleLabel: string;
  isPublic: boolean;
  telegramUrl: string | null;
  scrapedStatus: "scraped" | "not_found" | "error" | "";
  groupChatId: string;
  groupTelegramId: string;
  probeUrl: string | null;
  sources: LinkedRelationSource[];
}

export interface LinkedParentChannelView {
  target: string;
  displayTitle: string;
  handleLabel: string;
  isPublic: boolean;
  telegramUrl: string | null;
  inListen: boolean;
  topic: string;
  sources: LinkedRelationSource[];
}

export interface MergedExplorerLinkedRelations {
  linkedGroup: LinkedGroupForwardView | null;
  parentChannels: LinkedParentChannelView[];
  hasAny: boolean;
}

const RESOLVE_CACHE_TTL_MS = 5 * 60 * 1000;
const RESOLVE_CACHE_MAX_ENTRIES = 400;
const DEFAULT_RESOLVE_TIMEOUT_MS = 7000;

interface ResolveCacheEntry {
  data: LinkedGroupResolveResponse | null;
  expiresAt: number;
}

const resolveCache = new Map<string, ResolveCacheEntry>();

function cleanTarget(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^@+/, "");
}

function isNumericChatKey(value: string): boolean {
  return /^-?\d+$/.test(value);
}

/**
 * Normalize an identifier for equality comparison:
 * strips leading `@`, strips `-100` supergroup/channel prefix for numeric IDs, and lowercases.
 */
export function normalizeComparableChatKey(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  const cleaned = cleanTarget(String(raw));
  if (!cleaned) return "";
  if (cleaned.startsWith("-100") && /^\d+$/.test(cleaned.slice(4))) {
    return cleaned.slice(4);
  }
  return cleaned.toLowerCase();
}

function formatTelegramNumericId(raw: string): string {
  const cleaned = cleanTarget(raw);
  if (!cleaned) return "";
  if (cleaned.startsWith("-100")) return cleaned;
  if (/^\d+$/.test(cleaned)) return `-100${cleaned}`;
  return cleaned;
}

function getCachedResolve(cacheKey: string): ResolveCacheEntry | undefined {
  const entry = resolveCache.get(cacheKey);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    resolveCache.delete(cacheKey);
    return undefined;
  }
  return entry;
}

function setCachedResolve(cacheKey: string, data: LinkedGroupResolveResponse | null): void {
  if (resolveCache.size >= RESOLVE_CACHE_MAX_ENTRIES) {
    const firstKey = resolveCache.keys().next().value;
    if (firstKey !== undefined) {
      resolveCache.delete(firstKey);
    }
  }
  resolveCache.set(cacheKey, {
    data,
    expiresAt: Date.now() + RESOLVE_CACHE_TTL_MS,
  });
}

function buildLinkedSignal(
  externalSignal?: AbortSignal,
  timeoutMs = DEFAULT_RESOLVE_TIMEOUT_MS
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
 * Call `GET /api/v1/linked-groups/resolve/{target}`.
 * Returns `LinkedGroupResolveResponse` on 200, `null` on 404 or non-fatal network failure.
 * Rethrows `AbortError` if the caller's signal was explicitly aborted.
 */
export async function resolveLinkedGroup(
  target: string,
  options?: { signal?: AbortSignal; timeoutMs?: number; skipCache?: boolean }
): Promise<LinkedGroupResolveResponse | null> {
  const cleaned = cleanTarget(target);
  if (!cleaned) return null;

  const cacheKey = normalizeComparableChatKey(cleaned);
  if (!options?.skipCache) {
    const cached = getCachedResolve(cacheKey);
    if (cached !== undefined) {
      return cached.data;
    }
  }

  const { signal, cleanup } = buildLinkedSignal(
    options?.signal,
    options?.timeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS
  );

  try {
    const url = `${LINKED_GROUPS_API_ORIGIN}/api/v1/linked-groups/resolve/${encodeURIComponent(cleaned)}`;
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });

    if (res.status === 404) {
      setCachedResolve(cacheKey, null);
      return null;
    }

    if (!res.ok) {
      return null;
    }

    const payload = (await res.json()) as LinkedGroupResolveResponse;
    if (!payload || payload.found === false) {
      setCachedResolve(cacheKey, null);
      return null;
    }

    setCachedResolve(cacheKey, payload);
    return payload;
  } catch (err: any) {
    if (options?.signal?.aborted) {
      throw err;
    }
    return null;
  } finally {
    cleanup();
  }
}

/**
 * Build prioritized, deduplicated lookup candidates from Explorer's active channel name
 * and scraped metadata (`username`, `name`, `id`).
 */
export function buildLinkedGroupCandidates(
  currentChannelName: string,
  metadata?: Record<string, any> | null
): string[] {
  const rawList: string[] = [];
  if (currentChannelName) rawList.push(currentChannelName);

  if (metadata && typeof metadata === "object") {
    if (typeof metadata.username === "string" && metadata.username.trim()) {
      rawList.push(metadata.username);
    }
    if (typeof metadata.name === "string" && metadata.name.trim()) {
      rawList.push(metadata.name);
    }
    if (
      metadata.id !== null &&
      metadata.id !== undefined &&
      String(metadata.id).trim() !== "" &&
      String(metadata.id).trim() !== "0"
    ) {
      rawList.push(String(metadata.id));
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawList) {
    const cleaned = cleanTarget(item);
    if (!cleaned) continue;
    const comparable = normalizeComparableChatKey(cleaned);
    if (!comparable || seen.has(comparable)) continue;
    seen.add(comparable);
    result.push(cleaned);
  }
  return result;
}

/**
 * Resolve linked group relations across prioritized candidates, returning the first match.
 */
export async function resolveLinkedGroupCandidates(
  candidates: string[],
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<LinkedGroupResolveResponse | null> {
  for (const candidate of candidates) {
    if (options?.signal?.aborted) return null;
    const resolved = await resolveLinkedGroup(candidate, options);
    if (resolved) return resolved;
  }
  return null;
}

interface RawMetadataLink {
  target: string;
  displayLabel: string;
  title?: string;
}

function parseRawLinkField(raw: any): RawMetadataLink | null {
  if (raw === null || raw === undefined || raw === false || raw === 0) {
    return null;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw === 0) return null;
    const str = String(raw);
    return { target: str, displayLabel: str };
  }
  if (typeof raw === "string") {
    const trimmed = cleanTarget(raw);
    if (
      !trimmed ||
      trimmed === "0" ||
      trimmed.toLowerCase() === "null" ||
      trimmed.toLowerCase() === "none"
    ) {
      return null;
    }
    return { target: trimmed, displayLabel: trimmed };
  }
  if (typeof raw === "object") {
    const candidate = raw.username ?? raw.id ?? raw.channel ?? raw.name;
    if (candidate === null || candidate === undefined || candidate === "" || candidate === 0) {
      return null;
    }
    const target = cleanTarget(String(candidate));
    if (!target || target === "0") return null;
    const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : undefined;
    const displayLabel = String(raw.title || raw.username || target).trim();
    return { target, displayLabel, title };
  }
  return null;
}

/**
 * Extract legacy metadata `linked_channel` (parent broadcast channel when viewing a linked chat group).
 */
export function extractMetadataLinkedParent(
  currentChannelName: string,
  metadata: Record<string, any> | null | undefined,
  isPrivateTarget: boolean
): RawMetadataLink | null {
  if (!metadata || typeof metadata !== "object") return null;
  const parsed = parseRawLinkField(metadata.linked_channel);
  if (!parsed) return null;

  // Preserve original guard for private channels, while also accepting valid non-self linked_channel on groups
  const metaType = String(metadata._type || "").toLowerCase();
  const isGroupMeta = metaType.includes("group");
  if (!isPrivateTarget && !isGroupMeta && !metadata.linked_channel) {
    return null;
  }

  // Avoid self-referential loops
  const selfKey = normalizeComparableChatKey(currentChannelName);
  const metaUsernameKey = normalizeComparableChatKey(metadata.username);
  const targetKey = normalizeComparableChatKey(parsed.target);
  if (targetKey && (targetKey === selfKey || (metaUsernameKey && targetKey === metaUsernameKey))) {
    return null;
  }

  return parsed;
}

/**
 * Extract optional metadata forward linked discussion group fields if present (`linked_chat_id`, `linked_chat`, `linked_group`).
 */
function extractMetadataLinkedGroup(
  currentChannelName: string,
  metadata: Record<string, any> | null | undefined
): RawMetadataLink | null {
  if (!metadata || typeof metadata !== "object") return null;
  const raw = metadata.linked_chat ?? metadata.linked_group ?? metadata.linked_chat_id;
  const parsed = parseRawLinkField(raw);
  if (!parsed) return null;

  const selfKey = normalizeComparableChatKey(currentChannelName);
  const metaIdKey = normalizeComparableChatKey(metadata.id);
  const targetKey = normalizeComparableChatKey(parsed.target);
  if (targetKey && (targetKey === selfKey || (metaIdKey && targetKey === metaIdKey))) {
    return null;
  }

  return parsed;
}

function buildForwardViewFromRecord(
  record: LinkedGroupRecord,
  sources: LinkedRelationSource[]
): LinkedGroupForwardView | null {
  if (!record.has_linked_group) return null;

  const groupUsername = cleanTarget(record.group_username || "");
  const isPublic = Boolean(record.has_username && groupUsername);
  const groupChatId = cleanTarget(record.group_chat_id || "");
  const groupTelegramId =
    cleanTarget(record.group_telegram_id || "") ||
    (groupChatId ? formatTelegramNumericId(groupChatId) : "");
  const scrapedTarget = cleanTarget(record.group_scraped_target || "");

  const target = scrapedTarget || groupUsername || groupTelegramId || groupChatId;
  if (!target) return null;

  const handleLabel = isPublic
    ? `@${groupUsername}`
    : groupTelegramId || groupChatId || target;
  const displayTitle = (record.group_title || "").trim() || handleLabel;

  let telegramUrl: string | null = null;
  if (record.group_url && /^https?:\/\//i.test(record.group_url)) {
    telegramUrl = record.group_url;
  } else if (isPublic && groupUsername) {
    telegramUrl = `https://t.me/${groupUsername}`;
  }

  const rawStatus = String(record.group_scraped_status || "").toLowerCase();
  const scrapedStatus: LinkedGroupForwardView["scrapedStatus"] =
    rawStatus === "scraped" || rawStatus === "not_found" || rawStatus === "error"
      ? rawStatus
      : "";

  const probeUrl =
    record.probe_url && /^https?:\/\//i.test(record.probe_url) ? record.probe_url : null;

  return {
    target,
    displayTitle,
    handleLabel,
    isPublic,
    telegramUrl,
    scrapedStatus,
    groupChatId,
    groupTelegramId,
    probeUrl,
    sources,
  };
}

function buildParentViewFromRecord(
  record: LinkedGroupRecord,
  sources: LinkedRelationSource[]
): LinkedParentChannelView | null {
  const channelKey = cleanTarget(record.channel_key || "");
  const channelTelegramId =
    cleanTarget(record.channel_telegram_id || "") ||
    (record.channel_id ? formatTelegramNumericId(record.channel_id) : "");
  const target = channelKey || channelTelegramId || cleanTarget(record.channel_id || "");
  if (!target) return null;

  const isPublic = Boolean(channelKey && !isNumericChatKey(channelKey) && !channelKey.startsWith("+"));
  const handleLabel = isPublic ? `@${channelKey}` : channelTelegramId || target;
  const displayTitle = (record.channel_title || record.listen_name || "").trim() || handleLabel;

  let telegramUrl: string | null = null;
  if (isPublic && channelKey) {
    telegramUrl = `https://t.me/${channelKey}`;
  } else if (record.channel_url && /^https?:\/\//i.test(record.channel_url)) {
    telegramUrl = record.channel_url;
  }

  return {
    target,
    displayTitle,
    handleLabel,
    isPublic,
    telegramUrl,
    inListen: Boolean(record.in_listen),
    topic: (record.topic || "").trim(),
    sources,
  };
}

/**
 * Merge live `/api/v1/linked-groups/resolve/{target}` results with local scraped channel metadata.
 * Deduplicates forward and reverse links so both sources unify seamlessly into one clean widget.
 */
export function mergeExplorerLinkedRelations(
  currentChannelName: string,
  metadata: Record<string, any> | null | undefined,
  apiResolve: LinkedGroupResolveResponse | null | undefined,
  isPrivateTarget: boolean
): MergedExplorerLinkedRelations {
  const selfKeys = new Set<string>(
    [
      normalizeComparableChatKey(currentChannelName),
      normalizeComparableChatKey(metadata?.username),
      normalizeComparableChatKey(metadata?.id),
    ].filter(Boolean)
  );

  // 1. Forward link: current broadcast channel -> linked discussion group
  let linkedGroup: LinkedGroupForwardView | null = null;
  const metaForward = extractMetadataLinkedGroup(currentChannelName, metadata);

  if (apiResolve?.as_channel && apiResolve.as_channel.has_linked_group) {
    const sources: LinkedRelationSource[] = ["api"];
    if (metaForward) {
      const metaKey = normalizeComparableChatKey(metaForward.target);
      const apiKeys = new Set(
        [
          normalizeComparableChatKey(apiResolve.as_channel.group_username),
          normalizeComparableChatKey(apiResolve.as_channel.group_chat_id),
          normalizeComparableChatKey(apiResolve.as_channel.group_telegram_id),
          normalizeComparableChatKey(apiResolve.as_channel.group_scraped_target),
        ].filter(Boolean)
      );
      if (metaKey && apiKeys.has(metaKey)) {
        sources.push("metadata");
      }
    }
    const candidateView = buildForwardViewFromRecord(apiResolve.as_channel, sources);
    if (candidateView && !selfKeys.has(normalizeComparableChatKey(candidateView.target))) {
      linkedGroup = candidateView;
    }
  } else if (metaForward) {
    const isPublic = !isNumericChatKey(metaForward.target) && !metaForward.target.startsWith("+");
    const target = isPublic ? metaForward.target : formatTelegramNumericId(metaForward.target);
    const handleLabel = isPublic ? `@${metaForward.target}` : target;
    linkedGroup = {
      target,
      displayTitle: metaForward.title || (metaForward.displayLabel !== metaForward.target ? metaForward.displayLabel : handleLabel),
      handleLabel,
      isPublic,
      telegramUrl: isPublic ? `https://t.me/${metaForward.target}` : null,
      scrapedStatus: "",
      groupChatId: isPublic ? "" : normalizeComparableChatKey(metaForward.target),
      groupTelegramId: isPublic ? "" : target,
      probeUrl: null,
      sources: ["metadata"],
    };
  }

  // 2. Reverse link(s): current discussion group -> parent broadcast channel(s)
  const parentChannels: LinkedParentChannelView[] = [];
  const parentKeysSeen = new Set<string>();
  const metaParent = extractMetadataLinkedParent(currentChannelName, metadata, isPrivateTarget);
  const metaParentKey = metaParent ? normalizeComparableChatKey(metaParent.target) : "";
  let metaParentMerged = false;

  if (apiResolve?.as_group_channels && apiResolve.as_group_channels.length > 0) {
    for (const rec of apiResolve.as_group_channels) {
      const recKeys = [
        normalizeComparableChatKey(rec.channel_key),
        normalizeComparableChatKey(rec.channel_id),
        normalizeComparableChatKey(rec.channel_telegram_id),
      ].filter(Boolean);

      if (recKeys.length === 0) continue;
      if (recKeys.some((k) => selfKeys.has(k))) continue;
      if (recKeys.some((k) => parentKeysSeen.has(k))) continue;

      const matchesMeta = Boolean(metaParentKey && recKeys.includes(metaParentKey));
      if (matchesMeta) {
        metaParentMerged = true;
      }

      const view = buildParentViewFromRecord(rec, matchesMeta ? ["api", "metadata"] : ["api"]);
      if (view) {
        parentChannels.push(view);
        recKeys.forEach((k) => parentKeysSeen.add(k));
      }
    }
  }

  // Include metadata.linked_channel if it was not already merged with an API reverse record
  if (metaParent && !metaParentMerged) {
    const isPublic = !isNumericChatKey(metaParent.target) && !metaParent.target.startsWith("+");
    const handleLabel = isPublic ? `@${metaParent.target}` : metaParent.target;
    const displayTitle =
      metaParent.title ||
      (metaParent.displayLabel && metaParent.displayLabel !== metaParent.target
        ? metaParent.displayLabel
        : handleLabel);

    parentChannels.push({
      target: metaParent.target,
      displayTitle,
      handleLabel,
      isPublic,
      telegramUrl: isPublic ? `https://t.me/${metaParent.target}` : null,
      inListen: false,
      topic: "",
      sources: ["metadata"],
    });
  }

  return {
    linkedGroup,
    parentChannels,
    hasAny: Boolean(linkedGroup || parentChannels.length > 0),
  };
}
