/**
 * Singleton Reactive Composable for the Trending Topic Spike Notification System
 *
 * Manages:
 *  - Persistent alert settings, watched keyword rules, alert history, and cooldowns
 *  - Quiet initial baseline seeding (no retroactive alert flood on page load)
 *  - Automatic evaluation on Hots cluster updates & Listen IndexedDB sync events
 *  - Manual "Scan Now" evaluation
 *  - In-app floating toast queue (max 2 visible, hover-to-pause auto-dismiss)
 *  - Background-only Web Notifications API delivery (only when tab is hidden)
 *  - Deep-link inspection requests back to Listen -> Hots or Keyword Inspect Modal
 */

import { ref, computed } from "vue";
import type { HotTopicCluster } from "../utils/hotsEngine";
import { getAllCachedPostsIndexedDB } from "../utils/indexedDbPosts";
import {
  DEFAULT_SPIKE_MONITOR_CONFIG,
  getSensitivityPresetValues,
  evaluateClusterSpikes,
  evaluateKeywordSpikes,
  evaluateLightweightBurstSpikes,
  parseKeywordTermsInput,
  previewKeywordMatches,
  type SpikeMonitorConfig,
  type SpikeSensitivityPreset,
  type WatchedKeywordRule,
  type TrendingSpikeAlert,
  type SpikeCooldownEntry,
  type KeywordPreviewStats,
} from "../utils/trendingSpikeEngine";

const CONFIG_STORAGE_KEY = "gingko_trending_alerts_config_v1";
const RULES_STORAGE_KEY = "gingko_trending_alerts_rules_v1";
const HISTORY_STORAGE_KEY = "gingko_trending_alerts_history_v1";
const COOLDOWNS_STORAGE_KEY = "gingko_trending_alerts_cooldowns_v1";

const MAX_ALERT_HISTORY = 100;
const MAX_VISIBLE_TOASTS = 2;
const TOAST_AUTO_DISMISS_MS = 8000;

function safeLoadJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeSaveJson(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[TrendingAlerts] Failed to persist ${key}:`, err);
  }
}

function getBrowserNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  return Notification.permission;
}

// ---------------------------------------------------------------------------
// Module-level Singleton State
// ---------------------------------------------------------------------------

const initialConfig: SpikeMonitorConfig = {
  ...DEFAULT_SPIKE_MONITOR_CONFIG,
  ...safeLoadJson<Partial<SpikeMonitorConfig>>(CONFIG_STORAGE_KEY, {}),
};

const config = ref<SpikeMonitorConfig>(initialConfig);
const rules = ref<WatchedKeywordRule[]>(
  safeLoadJson<WatchedKeywordRule[]>(RULES_STORAGE_KEY, [])
);
const alerts = ref<TrendingSpikeAlert[]>(
  safeLoadJson<TrendingSpikeAlert[]>(HISTORY_STORAGE_KEY, []).slice(0, MAX_ALERT_HISTORY)
);
const cooldowns = ref<Record<string, SpikeCooldownEntry>>(
  safeLoadJson<Record<string, SpikeCooldownEntry>>(COOLDOWNS_STORAGE_KEY, {})
);

const visibleToasts = ref<TrendingSpikeAlert[]>([]);
const isDrawerOpen = ref(false);
const drawerActiveTab = ref<"alerts" | "rules">("alerts");
const isScanning = ref(false);
const lastScanAt = ref<number | null>(null);
const lastScanMessage = ref<string>("");
const desktopPermission = ref<NotificationPermission | "unsupported">(
  getBrowserNotificationPermission()
);

export interface AlertInspectRequest {
  alert: TrendingSpikeAlert;
  nonce: number;
}

const pendingInspectRequest = ref<AlertInspectRequest | null>(null);

let hasSeededInitialBaseline = false;
let lastKnownHotsClusters: HotTopicCluster[] = [];
let lastHotsClusterEvaluatedAt = 0;
let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

// ---------------------------------------------------------------------------
// Persistence Helpers
// ---------------------------------------------------------------------------

function persistConfig() {
  safeSaveJson(CONFIG_STORAGE_KEY, config.value);
}

function persistRules() {
  safeSaveJson(RULES_STORAGE_KEY, rules.value);
}

function persistAlerts() {
  safeSaveJson(HISTORY_STORAGE_KEY, alerts.value.slice(0, MAX_ALERT_HISTORY));
}

function persistCooldowns() {
  // Prune cooldowns older than 24 hours to keep localStorage tiny
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const pruned: Record<string, SpikeCooldownEntry> = {};
  for (const [fp, entry] of Object.entries(cooldowns.value)) {
    if (entry.lastTriggeredAt >= cutoff) {
      pruned[fp] = entry;
    }
  }
  cooldowns.value = pruned;
  safeSaveJson(COOLDOWNS_STORAGE_KEY, pruned);
}

// ---------------------------------------------------------------------------
// Toast Queue & Desktop Notification Delivery
// ---------------------------------------------------------------------------

function scheduleToastDismiss(alertId: string) {
  const existing = toastTimers.get(alertId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    dismissToast(alertId);
  }, TOAST_AUTO_DISMISS_MS);
  toastTimers.set(alertId, timer);
}

function enqueueToast(alert: TrendingSpikeAlert) {
  if (!config.value.enableInAppToasts) return;
  const withoutDup = visibleToasts.value.filter((t) => t.id !== alert.id && t.fingerprint !== alert.fingerprint);
  const next = [alert, ...withoutDup].slice(0, MAX_VISIBLE_TOASTS);
  visibleToasts.value = next;
  scheduleToastDismiss(alert.id);
}

function dismissToast(alertId: string) {
  const existing = toastTimers.get(alertId);
  if (existing) {
    clearTimeout(existing);
    toastTimers.delete(alertId);
  }
  visibleToasts.value = visibleToasts.value.filter((t) => t.id !== alertId);
}

function pauseToastTimer(alertId: string) {
  const existing = toastTimers.get(alertId);
  if (existing) {
    clearTimeout(existing);
    toastTimers.delete(alertId);
  }
}

function resumeToastTimer(alertId: string) {
  if (visibleToasts.value.some((t) => t.id === alertId)) {
    scheduleToastDismiss(alertId);
  }
}

function dispatchBackgroundDesktopNotification(alert: TrendingSpikeAlert) {
  if (!config.value.enableDesktopNotifications) return;
  if (typeof window === "undefined" || typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  // Strictly background-only so we never double-interrupt active users
  if (typeof document !== "undefined" && document.visibilityState !== "hidden") return;

  try {
    const prefix = alert.escalated
      ? "Spike Escalated"
      : alert.severity === "surge"
        ? "Major Topic Surge"
        : alert.kind === "keyword"
          ? "Watched Keyword Spike"
          : "Trending Topic Spike";
    const body = `${alert.title}\n${alert.spikeRatio}× baseline · ${alert.recentPosts} posts across ${alert.distinctChannels} channels`;
    const notification = new Notification(prefix, {
      body,
      tag: alert.fingerprint,
      silent: true,
    });
    notification.onclick = () => {
      try {
        window.focus();
      } catch {}
      notification.close();
      inspectAlert(alert);
    };
  } catch (err) {
    console.warn("[TrendingAlerts] Desktop notification failed:", err);
  }
}

// ---------------------------------------------------------------------------
// Candidate Filtering with Cooldown + Escalation Guard
// ---------------------------------------------------------------------------

function ingestSpikeCandidates(
  candidates: TrendingSpikeAlert[],
  options: { silentSeed?: boolean; bypassCooldown?: boolean } = {}
): TrendingSpikeAlert[] {
  const { silentSeed = false, bypassCooldown = false } = options;
  if (!candidates || candidates.length === 0) return [];

  const now = Date.now();
  const cooldownMs = Math.max(5, config.value.cooldownMinutes) * 60 * 1000;
  const accepted: TrendingSpikeAlert[] = [];

  for (const cand of candidates) {
    const prev = cooldowns.value[cand.fingerprint];

    if (silentSeed) {
      cooldowns.value[cand.fingerprint] = {
        lastTriggeredAt: now,
        lastRecentPosts: cand.recentPosts,
        alertId: prev?.alertId || cand.id,
      };
      continue;
    }

    let isEscalated = false;
    if (prev && !bypassCooldown) {
      const withinCooldown = now - prev.lastTriggeredAt < cooldownMs;
      if (withinCooldown) {
        // Re-alert during cooldown ONLY if post frequency doubled again (+100%)
        const doubled = cand.recentPosts >= Math.max(prev.lastRecentPosts * 2, prev.lastRecentPosts + 4);
        if (!doubled) {
          continue;
        }
        isEscalated = true;
      }
    }

    const finalAlert: TrendingSpikeAlert = {
      ...cand,
      escalated: isEscalated,
      triggeredAt: now,
      read: false,
    };

    cooldowns.value[finalAlert.fingerprint] = {
      lastTriggeredAt: now,
      lastRecentPosts: finalAlert.recentPosts,
      alertId: finalAlert.id,
    };

    accepted.push(finalAlert);
  }

  if (silentSeed) {
    persistCooldowns();
    return [];
  }

  if (accepted.length > 0) {
    // Merge new alerts to top of history (dedupe escalated update or prepend)
    alerts.value = [...accepted, ...alerts.value].slice(0, MAX_ALERT_HISTORY);
    persistAlerts();
    persistCooldowns();

    // Deliver toast / background desktop notification for top spikes (cap burst at 2)
    for (const alert of accepted.slice(0, MAX_VISIBLE_TOASTS)) {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        dispatchBackgroundDesktopNotification(alert);
      } else {
        enqueueToast(alert);
      }
    }
  }

  return accepted;
}

// ---------------------------------------------------------------------------
// Public Evaluation Entrypoints
// ---------------------------------------------------------------------------

async function loadRecent25hPosts(): Promise<Array<{ nodeId: string; posts: any[] }>> {
  const now = Date.now();
  const maxWindowMs = Math.max(config.value.activeWindowMinutes, 180) * 60 * 1000;
  const dateRangeStart = now - 24 * 60 * 60 * 1000 - maxWindowMs;
  try {
    return await getAllCachedPostsIndexedDB({
      dateRangeStart,
      dateRangeEnd: now + 5 * 60 * 1000,
    });
  } catch (err) {
    console.warn("[TrendingAlerts] Failed to read recent IndexedDB posts:", err);
    return [];
  }
}

/**
 * Silently seeds baselines from already-cached posts on initial mount so the user
 * isn't flooded with retroactive notifications for older spikes.
 */
async function seedInitialBaseline(): Promise<void> {
  if (hasSeededInitialBaseline) return;
  hasSeededInitialBaseline = true;
  if (!config.value.enabled) return;

  try {
    const buckets = await loadRecent25hPosts();
    if (buckets.length === 0) return;
    const now = Date.now();
    const kwCandidates = evaluateKeywordSpikes(buckets, rules.value, config.value, now);
    const burstCandidates = evaluateLightweightBurstSpikes(buckets, config.value, now);
    ingestSpikeCandidates([...kwCandidates, ...burstCandidates], { silentSeed: true });
  } catch (err) {
    console.warn("[TrendingAlerts] Initial baseline seed failed:", err);
  }
}

/**
 * Called by HotsDashboard whenever topic clustering finishes.
 */
function evaluateFromHotsClusters(
  clusters: HotTopicCluster[],
  dateRange?: string
): TrendingSpikeAlert[] {
  lastKnownHotsClusters = Array.isArray(clusters) ? clusters : [];
  lastHotsClusterEvaluatedAt = Date.now();

  if (!config.value.enabled || !config.value.monitorAutoClusters) return [];
  // Only run real-time spike detection on live ranges that include "now"
  if (dateRange === "yesterday") return [];

  const candidates = evaluateClusterSpikes(lastKnownHotsClusters, config.value, Date.now());
  lastScanAt.value = Date.now();

  if (!hasSeededInitialBaseline) {
    hasSeededInitialBaseline = true;
    ingestSpikeCandidates(candidates, { silentSeed: true });
    return [];
  }

  return ingestSpikeCandidates(candidates);
}

/**
 * Triggered when Listen background polling writes fresh posts to IndexedDB.
 * Debounced by 3 seconds to coalesce multi-channel sync bursts.
 */
function schedulePostSyncEvaluation(): void {
  if (!config.value.enabled) return;
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    void evaluateFromPostSync();
  }, 3000);
}

async function evaluateFromPostSync(): Promise<TrendingSpikeAlert[]> {
  if (!config.value.enabled) return [];
  if (!hasSeededInitialBaseline) {
    await seedInitialBaseline();
    return [];
  }

  const buckets = await loadRecent25hPosts();
  if (buckets.length === 0) return [];

  const now = Date.now();
  const candidates: TrendingSpikeAlert[] = [];

  if (config.value.monitorWatchedKeywords && rules.value.length > 0) {
    candidates.push(...evaluateKeywordSpikes(buckets, rules.value, config.value, now));
  }

  // If Hots clusters haven't evaluated in the last 90s (e.g. user is on Explorer/Types tab),
  // run the lightweight cross-channel burst detector so auto-detected spikes still alert.
  const hotsIsStale = now - lastHotsClusterEvaluatedAt > 90 * 1000;
  if (config.value.monitorAutoClusters && hotsIsStale) {
    candidates.push(...evaluateLightweightBurstSpikes(buckets, config.value, now));
  }

  lastScanAt.value = now;
  return ingestSpikeCandidates(candidates);
}

/**
 * Explicit user-triggered "Scan Now" from the Alert Center Drawer.
 * Evaluates both latest Hots clusters (or lightweight bursts) and all watched keywords.
 */
async function runManualScan(): Promise<{ found: number; totalCheckedPosts: number }> {
  isScanning.value = true;
  lastScanMessage.value = "";
  try {
    const now = Date.now();
    const buckets = await loadRecent25hPosts();
    const totalCheckedPosts = buckets.reduce((acc, b) => acc + (b.posts?.length || 0), 0);
    const candidates: TrendingSpikeAlert[] = [];

    if (config.value.monitorAutoClusters) {
      if (lastKnownHotsClusters.length > 0) {
        candidates.push(...evaluateClusterSpikes(lastKnownHotsClusters, config.value, now));
      } else if (buckets.length > 0) {
        candidates.push(...evaluateLightweightBurstSpikes(buckets, config.value, now));
      }
    }

    if (config.value.monitorWatchedKeywords && rules.value.length > 0 && buckets.length > 0) {
      candidates.push(...evaluateKeywordSpikes(buckets, rules.value, config.value, now));
    }

    hasSeededInitialBaseline = true;
    const accepted = ingestSpikeCandidates(candidates, { bypassCooldown: true });
    lastScanAt.value = now;
    return { found: accepted.length, totalCheckedPosts };
  } finally {
    isScanning.value = false;
  }
}

async function computeRulePreviews(
  targetRules?: WatchedKeywordRule[]
): Promise<Record<string, KeywordPreviewStats>> {
  const list = targetRules ?? rules.value;
  if (list.length === 0) return {};
  const buckets = await loadRecent25hPosts();
  const now = Date.now();
  const result: Record<string, KeywordPreviewStats> = {};
  for (const r of list) {
    result[r.id] = previewKeywordMatches(buckets, r.terms, config.value.activeWindowMinutes, now);
  }
  return result;
}

async function computeDraftTermsPreview(termsRaw: string): Promise<KeywordPreviewStats> {
  const terms = parseKeywordTermsInput(termsRaw);
  if (terms.length === 0) {
    return { last24hCount: 0, activeWindowCount: 0, distinctChannels: 0 };
  }
  const buckets = await loadRecent25hPosts();
  return previewKeywordMatches(buckets, terms, config.value.activeWindowMinutes, Date.now());
}

// ---------------------------------------------------------------------------
// Config, Rules & Alert History Mutations
// ---------------------------------------------------------------------------

function updateConfig(patch: Partial<SpikeMonitorConfig>) {
  config.value = { ...config.value, ...patch };
  persistConfig();
}

function applySensitivityPreset(preset: SpikeSensitivityPreset) {
  if (preset === "custom") {
    updateConfig({ sensitivityPreset: "custom" });
    return;
  }
  const presetVals = getSensitivityPresetValues(preset);
  updateConfig({
    sensitivityPreset: preset,
    ...presetVals,
  });
}

function addRule(input: {
  label: string;
  termsInput: string;
  requireMultiChannel?: boolean;
  customMultiplier?: number | null;
}): WatchedKeywordRule | null {
  const terms = parseKeywordTermsInput(input.termsInput);
  const label = input.label.trim() || terms[0] || "";
  if (!label || terms.length === 0) return null;

  const newRule: WatchedKeywordRule = {
    id: `kw_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    label,
    terms,
    enabled: true,
    requireMultiChannel: input.requireMultiChannel !== false,
    customMultiplier: input.customMultiplier ?? null,
    createdAt: Date.now(),
  };

  rules.value = [newRule, ...rules.value];
  persistRules();
  return newRule;
}

function updateRule(
  id: string,
  patch: Partial<Omit<WatchedKeywordRule, "id" | "createdAt">> & { termsInput?: string }
) {
  rules.value = rules.value.map((r) => {
    if (r.id !== id) return r;
    const nextTerms =
      patch.termsInput !== undefined ? parseKeywordTermsInput(patch.termsInput) : patch.terms ?? r.terms;
    return {
      ...r,
      label: patch.label !== undefined ? patch.label.trim() || nextTerms[0] || r.label : r.label,
      terms: nextTerms.length > 0 ? nextTerms : r.terms,
      enabled: patch.enabled !== undefined ? patch.enabled : r.enabled,
      requireMultiChannel:
        patch.requireMultiChannel !== undefined ? patch.requireMultiChannel : r.requireMultiChannel,
      customMultiplier:
        patch.customMultiplier !== undefined ? patch.customMultiplier : r.customMultiplier,
    };
  });
  persistRules();
}

function toggleRule(id: string) {
  rules.value = rules.value.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
  persistRules();
}

function deleteRule(id: string) {
  rules.value = rules.value.filter((r) => r.id !== id);
  delete cooldowns.value[`keyword:${id}`];
  persistRules();
  persistCooldowns();
}

function markAlertRead(id: string) {
  let changed = false;
  alerts.value = alerts.value.map((a) => {
    if (a.id === id && !a.read) {
      changed = true;
      return { ...a, read: true };
    }
    return a;
  });
  if (changed) persistAlerts();
}

function markAllRead() {
  if (!alerts.value.some((a) => !a.read)) return;
  alerts.value = alerts.value.map((a) => (a.read ? a : { ...a, read: true }));
  persistAlerts();
}

function deleteAlert(id: string) {
  alerts.value = alerts.value.filter((a) => a.id !== id);
  dismissToast(id);
  persistAlerts();
}

function clearAllAlerts() {
  alerts.value = [];
  visibleToasts.value = [];
  toastTimers.forEach((timer) => clearTimeout(timer));
  toastTimers.clear();
  persistAlerts();
}

function openDrawer(tab?: "alerts" | "rules") {
  if (tab) drawerActiveTab.value = tab;
  desktopPermission.value = getBrowserNotificationPermission();
  isDrawerOpen.value = true;
}

function closeDrawer() {
  isDrawerOpen.value = false;
}

function toggleDrawer(tab?: "alerts" | "rules") {
  if (isDrawerOpen.value) {
    closeDrawer();
  } else {
    openDrawer(tab);
  }
}

function inspectAlert(alert: TrendingSpikeAlert) {
  markAlertRead(alert.id);
  dismissToast(alert.id);
  closeDrawer();
  pendingInspectRequest.value = {
    alert,
    nonce: Date.now(),
  };
}

function clearPendingInspectRequest() {
  pendingInspectRequest.value = null;
}

async function setDesktopNotificationsEnabled(enable: boolean): Promise<boolean> {
  desktopPermission.value = getBrowserNotificationPermission();
  if (!enable) {
    updateConfig({ enableDesktopNotifications: false });
    return false;
  }

  if (typeof window === "undefined" || typeof Notification === "undefined") {
    desktopPermission.value = "unsupported";
    updateConfig({ enableDesktopNotifications: false });
    return false;
  }

  if (Notification.permission === "granted") {
    desktopPermission.value = "granted";
    updateConfig({ enableDesktopNotifications: true });
    return true;
  }

  if (Notification.permission === "denied") {
    desktopPermission.value = "denied";
    updateConfig({ enableDesktopNotifications: false });
    return false;
  }

  try {
    const perm = await Notification.requestPermission();
    desktopPermission.value = perm;
    const granted = perm === "granted";
    updateConfig({ enableDesktopNotifications: granted });
    return granted;
  } catch {
    desktopPermission.value = getBrowserNotificationPermission();
    updateConfig({ enableDesktopNotifications: false });
    return false;
  }
}

function sendTestDesktopNotification(title: string, body: string): boolean {
  if (typeof window === "undefined" || typeof Notification === "undefined") return false;
  if (Notification.permission !== "granted") return false;
  try {
    new Notification(title, { body, silent: true });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Computed Selectors
// ---------------------------------------------------------------------------

const unreadCount = computed(() => alerts.value.reduce((n, a) => n + (a.read ? 0 : 1), 0));
const enabledRulesCount = computed(() => rules.value.filter((r) => r.enabled).length);

export function useTrendingAlerts() {
  return {
    // State
    config,
    rules,
    alerts,
    visibleToasts,
    isDrawerOpen,
    drawerActiveTab,
    isScanning,
    lastScanAt,
    lastScanMessage,
    desktopPermission,
    pendingInspectRequest,

    // Computed
    unreadCount,
    enabledRulesCount,

    // Drawer & Navigation
    openDrawer,
    closeDrawer,
    toggleDrawer,
    inspectAlert,
    clearPendingInspectRequest,

    // Evaluation
    seedInitialBaseline,
    evaluateFromHotsClusters,
    schedulePostSyncEvaluation,
    evaluateFromPostSync,
    runManualScan,
    computeRulePreviews,
    computeDraftTermsPreview,

    // Mutations
    updateConfig,
    applySensitivityPreset,
    addRule,
    updateRule,
    toggleRule,
    deleteRule,
    markAlertRead,
    markAllRead,
    deleteAlert,
    clearAllAlerts,
    dismissToast,
    pauseToastTimer,
    resumeToastTimer,
    setDesktopNotificationsEnabled,
    sendTestDesktopNotification,
  };
}
