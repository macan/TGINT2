/**
 * Server-Backed Channel Post-ID Rewind Detection Client
 * (`https://tg-hots-mc.gogingko.net/api/v1/rewinds/*`)
 *
 * Uses `POST /api/v1/rewinds/lookup` (returns HTTP 200 for both hits and misses,
 * and matches by either channel username or numeric `live_channel_id` in one RTT)
 * with graceful fallback to `GET /api/v1/rewinds/{channel}` if needed.
 */

export const REWINDS_API_ORIGIN = "https://tg-hots-mc.gogingko.net";

export type ChannelRewindSeverity = "high" | "medium" | "low" | "ok";

export interface ChannelRewindRecord {
  channel: string;
  channel_key_lower: string;
  canonical_username?: string;
  channel_title?: string;
  live_channel_id?: string;
  live_telegram_id?: string;
  live_access_hash?: string;
  mjob_type?: string;
  mjob_score?: number | null;
  saved_max_post_id?: number | null;
  live_max_post_id?: number | null;
  post_id_drop?: number | null;
  probe_mode?: string;
  saved_post_key?: string;
  saved_post_date?: string | null;
  saved_same_id_date?: string | null;
  live_max_post_date?: string | null;
  date_confirmed?: boolean | null;
  is_rewind?: boolean;
  status?: string;
  reason?: string;
  mjobs_updated?: boolean;
  mjobs_new_n?: number | null;
  checked_at?: string;
  checked_at_ts?: number;
  error?: string | null;
  review_state?: "open" | "acknowledged" | "resolved" | "ignored" | string;
  review_note?: string;
  reviewed_at?: number | null;
  in_listen?: boolean;
  folder_path?: string;
  classified_topic?: string;
  classified_read_value?: number | null;
  source_file?: string;
  updated_at?: number;
}

export interface ChannelRewindLookupItem {
  query: string;
  found: boolean;
  matched_by?: string | null;
  record: ChannelRewindRecord | null;
}

export interface ChannelRewindBatchLookupResponse {
  requested: number;
  found: number;
  missing: number;
  missing_channels?: string[];
  query_ms?: number;
  items: ChannelRewindLookupItem[];
}

export interface ChannelRewindSingleResponse {
  found: boolean;
  matched_by?: string | null;
  query: string;
  record: ChannelRewindRecord | null;
}

const REWIND_CACHE_TTL_MS = 5 * 60 * 1000;
const REWIND_CACHE_MAX_ENTRIES = 500;
const DEFAULT_REWIND_TIMEOUT_MS = 7000;

interface RewindCacheEntry {
  record: ChannelRewindRecord | null;
  expiresAt: number;
}

const rewindCache = new Map<string, RewindCacheEntry>();

function cleanCandidate(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  let value = String(raw).trim();
  if (!value) return "";
  value = value
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\/s\//i, "")
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@+/, "");
  const slashIdx = value.indexOf("/");
  if (slashIdx !== -1) value = value.slice(0, slashIdx);
  const queryIdx = value.indexOf("?");
  if (queryIdx !== -1) value = value.slice(0, queryIdx);
  return value.trim();
}

function cacheKey(candidate: string): string {
  return candidate.toLowerCase();
}

function pruneCacheIfNeeded(): void {
  if (rewindCache.size <= REWIND_CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of rewindCache.entries()) {
    if (v.expiresAt <= now) rewindCache.delete(k);
  }
  while (rewindCache.size > REWIND_CACHE_MAX_ENTRIES) {
    const oldest = rewindCache.keys().next().value;
    if (oldest === undefined) break;
    rewindCache.delete(oldest);
  }
}

function createTimedSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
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
 * Build a deduplicated list of lookup identifiers (username, numeric ID, stripped -100 ID)
 * for querying `/api/v1/rewinds/lookup`.
 */
export function buildRewindLookupCandidates(
  targetName: string,
  meta?: Record<string, any> | null
): string[] {
  const rawValues: unknown[] = [
    targetName,
    meta?.username,
    meta?.id,
    meta?.channel_id,
    meta?.chat_id,
  ];
  const result: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (val: string) => {
    const cleaned = cleanCandidate(val);
    if (!cleaned) return;
    const key = cacheKey(cleaned);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  for (const raw of rawValues) {
    const cleaned = cleanCandidate(raw);
    if (!cleaned) continue;
    pushUnique(cleaned);
    if (/^-100\d+$/.test(cleaned)) {
      pushUnique(cleaned.slice(4));
    }
  }

  return result;
}

const SUPPRESSED_REWIND_STATUSES = new Set(["unavailable", "error"]);

/**
 * Determine whether a rewind record should be displayed in the Explorer metadata
 * profile widget.
 * - `UNAVAILABLE` and `ERROR` are always suppressed.
 * - `OK` is displayed only when a known positive max post ID is present.
 */
export function isDisplayableRewindRecord(record: ChannelRewindRecord | null | undefined): boolean {
  if (!record) return false;
  const raw = String(record.status || "").trim().toLowerCase();
  if (SUPPRESSED_REWIND_STATUSES.has(raw)) return false;
  if (raw === "ok") {
    const liveMax = Number(record.live_max_post_id);
    const savedMax = Number(record.saved_max_post_id);
    return (Number.isSafeInteger(liveMax) && liveMax > 0) || (Number.isSafeInteger(savedMax) && savedMax > 0);
  }
  if (!raw && !record.is_rewind) return false;
  return true;
}

/**
 * Check if a rewind record has a usable `live_max_post_id` anchor for `?b=XXXX` rewind mode.
 * Healthy `OK` channels do not expose the rewind mode switch.
 */
export function hasActionableRewindAnchor(record: ChannelRewindRecord | null | undefined): boolean {
  if (!isDisplayableRewindRecord(record) || !record) return false;
  const raw = String(record.status || "").trim().toLowerCase();
  if (raw === "ok") return false;
  const liveMax = Number(record.live_max_post_id);
  return Number.isSafeInteger(liveMax) && liveMax > 0;
}

/**
 * Normalize rewind status string into a known semantic tier and i18n key suffix.
 */
export function classifyRewindStatus(record: ChannelRewindRecord | null | undefined): {
  statusKey: "ok" | "rewind_confirmed" | "rewind_suspected" | "tail_deleted" | "minor_drop" | "other";
  rawStatus: string;
  severity: ChannelRewindSeverity;
} {
  const raw = String(record?.status || "").trim().toLowerCase();
  if (raw === "ok") {
    return { statusKey: "ok", rawStatus: raw, severity: "ok" };
  }
  if (raw === "rewind_confirmed") {
    return { statusKey: "rewind_confirmed", rawStatus: raw, severity: "high" };
  }
  if (raw === "rewind_suspected" || raw === "rewind_suspect") {
    return { statusKey: "rewind_suspected", rawStatus: raw, severity: "medium" };
  }
  if (raw === "tail_deleted" || raw === "tail_delete") {
    return { statusKey: "tail_deleted", rawStatus: raw, severity: "medium" };
  }
  if (raw === "minor_drop") {
    return { statusKey: "minor_drop", rawStatus: raw, severity: "low" };
  }
  if (record?.is_rewind) {
    return { statusKey: "rewind_suspected", rawStatus: raw || "rewind", severity: "medium" };
  }
  return { statusKey: "other", rawStatus: raw || "rewind", severity: "low" };
}

/**
 * Lookup rewind detection record for a single channel target (or multiple candidate identifiers).
 * Uses `POST /api/v1/rewinds/lookup` so non-rewind channels return HTTP 200 without 404 noise.
 */
export async function lookupChannelRewindCandidates(
  candidates: string[],
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<ChannelRewindRecord | null> {
  const cleanedCandidates = candidates.map(cleanCandidate).filter(Boolean);
  if (cleanedCandidates.length === 0) return null;

  const now = Date.now();
  const uncached: string[] = [];

  for (const candidate of cleanedCandidates) {
    const entry = rewindCache.get(cacheKey(candidate));
    if (entry && entry.expiresAt > now) {
      if (entry.record) return entry.record;
    } else {
      uncached.push(candidate);
    }
  }

  if (uncached.length === 0) {
    return null;
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_REWIND_TIMEOUT_MS;
  const { signal, cleanup } = createTimedSignal(options?.signal, timeoutMs);

  try {
    const response = await fetch(`${REWINDS_API_ORIGIN}/api/v1/rewinds/lookup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ channels: uncached }),
      signal,
    });

    if (response.ok) {
      const payload = (await response.json()) as ChannelRewindBatchLookupResponse;
      const items = Array.isArray(payload?.items) ? payload.items : [];
      const expiresAt = Date.now() + REWIND_CACHE_TTL_MS;
      let matchedRecord: ChannelRewindRecord | null = null;
      const seenQueries = new Set<string>();

      for (const item of items) {
        const q = cleanCandidate(item?.query);
        if (!q) continue;
        seenQueries.add(cacheKey(q));
        const rec = item.found && item.record ? item.record : null;
        rewindCache.set(cacheKey(q), { record: rec, expiresAt });
        if (rec && !matchedRecord) {
          matchedRecord = rec;
        }
      }

      for (const candidate of uncached) {
        if (!seenQueries.has(cacheKey(candidate))) {
          rewindCache.set(cacheKey(candidate), { record: null, expiresAt });
        }
      }

      if (matchedRecord) {
        // Also warm cache for canonical keys on the returned record
        for (const alias of [
          matchedRecord.channel,
          matchedRecord.canonical_username,
          matchedRecord.live_channel_id,
        ]) {
          const cleanAlias = cleanCandidate(alias);
          if (cleanAlias) {
            rewindCache.set(cacheKey(cleanAlias), { record: matchedRecord, expiresAt });
          }
        }
      }

      pruneCacheIfNeeded();
      return matchedRecord;
    }

    // Fallback to single GET endpoint if batch endpoint is unavailable (404/405)
    if (response.status === 404 || response.status === 405) {
      for (const candidate of uncached) {
        if (signal.aborted) break;
        const singleRes = await fetch(
          `${REWINDS_API_ORIGIN}/api/v1/rewinds/${encodeURIComponent(candidate)}`,
          {
            headers: { Accept: "application/json" },
            signal,
          }
        );
        const expiresAt = Date.now() + REWIND_CACHE_TTL_MS;
        if (singleRes.status === 404) {
          rewindCache.set(cacheKey(candidate), { record: null, expiresAt });
          continue;
        }
        if (singleRes.ok) {
          const singleData = (await singleRes.json()) as ChannelRewindSingleResponse;
          const rec = singleData?.found && singleData.record ? singleData.record : null;
          rewindCache.set(cacheKey(candidate), { record: rec, expiresAt });
          if (rec) {
            pruneCacheIfNeeded();
            return rec;
          }
        }
      }
      pruneCacheIfNeeded();
    }

    return null;
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw err;
    }
    return null;
  } finally {
    cleanup();
  }
}

export async function lookupChannelRewind(
  channel: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<ChannelRewindRecord | null> {
  return lookupChannelRewindCandidates([channel], options);
}
