<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import {
  Bell,
  BellOff,
  X,
  Flame,
  TrendingUp,
  Tag,
  RefreshCw,
  CheckCheck,
  Trash2,
  Plus,
  Pencil,
  Check,
  ArrowUpRight,
  SlidersHorizontal,
  Monitor,
  AlertCircle,
} from "lucide-vue-next";
import { useI18n } from "../../i18n";
import { useTrendingAlerts } from "../../composables/useTrendingAlerts";
import type {
  SpikeSensitivityPreset,
  SpikeWindowMinutes,
  TrendingSpikeAlert,
  WatchedKeywordRule,
  KeywordPreviewStats,
} from "../../utils/trendingSpikeEngine";

const { t } = useI18n();
const {
  config,
  rules,
  alerts,
  isDrawerOpen,
  drawerActiveTab,
  isScanning,
  lastScanAt,
  desktopPermission,
  unreadCount,
  enabledRulesCount,
  closeDrawer,
  inspectAlert,
  runManualScan,
  computeRulePreviews,
  computeDraftTermsPreview,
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
  setDesktopNotificationsEnabled,
  sendTestDesktopNotification,
} = useTrendingAlerts();

const activeAlertFilter = ref<"all" | "unread" | "cluster" | "keyword">("all");
const scanNotice = ref<string>("");
const testNotice = ref<string>("");

// Draft Watched Keyword Form State
const draftLabel = ref("");
const draftTerms = ref("");
const draftRequireMultiChannel = ref(true);
const draftPreview = ref<KeywordPreviewStats | null>(null);
const draftPreviewLoading = ref(false);
let draftPreviewTimer: ReturnType<typeof setTimeout> | null = null;

// Per-rule 24h match preview map
const rulePreviews = ref<Record<string, KeywordPreviewStats>>({});

// Inline Edit State for Existing Rules
const editingRuleId = ref<string | null>(null);
const editLabel = ref("");
const editTerms = ref("");
const editRequireMultiChannel = ref(true);

const filteredAlerts = computed<TrendingSpikeAlert[]>(() => {
  switch (activeAlertFilter.value) {
    case "unread":
      return alerts.value.filter((a) => !a.read);
    case "cluster":
      return alerts.value.filter((a) => a.kind === "cluster");
    case "keyword":
      return alerts.value.filter((a) => a.kind === "keyword");
    default:
      return alerts.value;
  }
});

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t("trendingAlerts.justNow") || "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return `${Math.floor(diffHr / 24)}d`;
}

function formatWindowLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

function baselineBarWidth(alert: TrendingSpikeAlert): number {
  const maxVal = Math.max(alert.recentPosts, alert.baselineRate, 1);
  return Math.max(8, Math.min(100, Math.round((alert.baselineRate / maxVal) * 100)));
}

async function handleManualScan() {
  scanNotice.value = "";
  const res = await runManualScan();
  if (res.found > 0) {
    scanNotice.value =
      t("trendingAlerts.scanFoundCount", { count: res.found }) ||
      `Detected ${res.found} trending ${res.found === 1 ? "spike" : "spikes"}.`;
  } else if (res.totalCheckedPosts === 0) {
    scanNotice.value =
      t("trendingAlerts.scanNoPosts") ||
      "No cached Listen posts in the last 24h yet. Sync channels in Listen first.";
  } else {
    scanNotice.value =
      t("trendingAlerts.scanNoneFound") || "No new spikes above your threshold right now.";
  }
}

async function refreshRulePreviews() {
  if (!isDrawerOpen.value || drawerActiveTab.value !== "rules") return;
  if (rules.value.length === 0) {
    rulePreviews.value = {};
    return;
  }
  rulePreviews.value = await computeRulePreviews();
}

function handleAddRule() {
  const created = addRule({
    label: draftLabel.value,
    termsInput: draftTerms.value,
    requireMultiChannel: draftRequireMultiChannel.value,
  });
  if (!created) return;
  draftLabel.value = "";
  draftTerms.value = "";
  draftRequireMultiChannel.value = true;
  draftPreview.value = null;
  void refreshRulePreviews();
}

function startEditRule(rule: WatchedKeywordRule) {
  editingRuleId.value = rule.id;
  editLabel.value = rule.label;
  editTerms.value = rule.terms.join(", ");
  editRequireMultiChannel.value = rule.requireMultiChannel;
}

function cancelEditRule() {
  editingRuleId.value = null;
}

function saveEditRule(id: string) {
  updateRule(id, {
    label: editLabel.value,
    termsInput: editTerms.value,
    requireMultiChannel: editRequireMultiChannel.value,
  });
  editingRuleId.value = null;
  void refreshRulePreviews();
}

async function handleToggleDesktopNotifications() {
  testNotice.value = "";
  await setDesktopNotificationsEnabled(!config.value.enableDesktopNotifications);
}

function handleSendTestNotification() {
  const ok = sendTestDesktopNotification(
    t("trendingAlerts.testNotificationTitle") || "Trending Topic Spike Alert",
    t("trendingAlerts.testNotificationBody") ||
      "Background desktop notifications are active and working."
  );
  testNotice.value = ok
    ? t("trendingAlerts.testSent") || "Test notification dispatched."
    : t("trendingAlerts.testFailed") || "Unable to send desktop notification.";
}

function handleWindowSelect(minutes: SpikeWindowMinutes) {
  updateConfig({
    sensitivityPreset: "custom",
    activeWindowMinutes: minutes,
  });
  void refreshRulePreviews();
}

function handlePresetSelect(preset: SpikeSensitivityPreset) {
  applySensitivityPreset(preset);
  void refreshRulePreviews();
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Escape" && isDrawerOpen.value) {
    closeDrawer();
  }
}

watch(
  [isDrawerOpen, drawerActiveTab],
  ([open, tab]) => {
    if (open) {
      scanNotice.value = "";
      testNotice.value = "";
      if (tab === "rules") {
        void refreshRulePreviews();
      }
    }
  }
);

watch(draftTerms, (val) => {
  if (draftPreviewTimer) clearTimeout(draftPreviewTimer);
  if (!val.trim()) {
    draftPreview.value = null;
    draftPreviewLoading.value = false;
    return;
  }
  draftPreviewLoading.value = true;
  draftPreviewTimer = setTimeout(async () => {
    draftPreview.value = await computeDraftTermsPreview(val);
    draftPreviewLoading.value = false;
  }, 260);
});

onMounted(() => {
  window.addEventListener("keydown", handleKeydown);
});

onUnmounted(() => {
  window.removeEventListener("keydown", handleKeydown);
  if (draftPreviewTimer) clearTimeout(draftPreviewTimer);
});
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition-opacity duration-200 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition-opacity duration-150 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="isDrawerOpen"
        class="fixed inset-0 z-[120] bg-black/40 backdrop-blur-[2px]"
        @click="closeDrawer"
        aria-hidden="true"
      />
    </Transition>

    <Transition
      enter-active-class="transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
      enter-from-class="translate-x-full"
      enter-to-class="translate-x-0"
      leave-active-class="transition-transform duration-150 ease-in"
      leave-from-class="translate-x-0"
      leave-to-class="translate-x-full"
    >
      <aside
        v-if="isDrawerOpen"
        role="dialog"
        aria-modal="true"
        :aria-label="t('trendingAlerts.drawerTitle') || 'Trending Topic Alerts'"
        class="fixed inset-y-0 right-0 z-[125] w-full max-w-lg bg-white dark:bg-gray-900 border-l border-gray-200 dark:border-gray-800 shadow-2xl flex flex-col overflow-hidden"
      >
        <!-- Drawer Header -->
        <div class="px-5 py-4 border-b border-gray-200 dark:border-gray-800 space-y-3 shrink-0">
          <div class="flex items-center justify-between gap-3">
            <div class="flex items-center gap-2.5 min-w-0">
              <Bell
                v-if="config.enabled"
                class="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0"
              />
              <BellOff
                v-else
                class="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0"
              />
              <h2 class="text-base font-bold text-gray-900 dark:text-gray-50 tracking-tight truncate">
                {{ t('trendingAlerts.drawerTitle') || 'Trending Topic Alerts' }}
              </h2>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <!-- Master Monitoring Switch -->
              <button
                type="button"
                role="switch"
                :aria-checked="config.enabled"
                @click="updateConfig({ enabled: !config.enabled })"
                class="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                :class="
                  config.enabled
                    ? 'bg-teal-50 dark:bg-teal-950/50 border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300'
                    : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400'
                "
              >
                <span>{{ config.enabled ? (t('trendingAlerts.monitoringOn') || 'Active') : (t('trendingAlerts.monitoringOff') || 'Paused') }}</span>
                <span
                  class="relative inline-flex h-4 w-7 items-center rounded-full transition-colors"
                  :class="config.enabled ? 'bg-teal-600 dark:bg-teal-500' : 'bg-gray-300 dark:bg-gray-600'"
                >
                  <span
                    class="inline-block h-3 w-3 transform rounded-full bg-white transition-transform"
                    :class="config.enabled ? 'translate-x-3.5' : 'translate-x-0.5'"
                  />
                </span>
              </button>

              <button
                type="button"
                @click="closeDrawer"
                class="p-2 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer"
                :aria-label="t('common.close') || 'Close'"
              >
                <X class="w-4 h-4" />
              </button>
            </div>
          </div>

          <!-- Two-Tab Segmented Switcher -->
          <div class="grid grid-cols-2 gap-1 p-1 rounded-xl bg-gray-100 dark:bg-gray-800/90 border border-gray-200/70 dark:border-gray-700/70">
            <button
              type="button"
              @click="drawerActiveTab = 'alerts'"
              class="flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              :class="
                drawerActiveTab === 'alerts'
                  ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-2xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              "
            >
              <span>{{ t('trendingAlerts.tabAlerts') || 'Alerts' }}</span>
              <span
                v-if="unreadCount > 0"
                class="font-mono tabular-nums text-[11px] font-bold text-amber-600 dark:text-amber-400"
              >
                ({{ unreadCount }})
              </span>
            </button>
            <button
              type="button"
              @click="drawerActiveTab = 'rules'"
              class="flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              :class="
                drawerActiveTab === 'rules'
                  ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-2xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              "
            >
              <SlidersHorizontal class="w-3.5 h-3.5 shrink-0" />
              <span>{{ t('trendingAlerts.tabRules') || 'Watchlist & Rules' }}</span>
              <span
                v-if="enabledRulesCount > 0"
                class="font-mono tabular-nums text-[11px] text-teal-600 dark:text-teal-400"
              >
                ({{ enabledRulesCount }})
              </span>
            </button>
          </div>
        </div>

        <!-- TAB 1: ALERTS FEED -->
        <div v-if="drawerActiveTab === 'alerts'" class="flex-1 flex flex-col min-h-0">
          <!-- Feed Toolbar -->
          <div class="px-5 py-3 border-b border-gray-200 dark:border-gray-800 flex flex-wrap items-center justify-between gap-2 bg-gray-50/70 dark:bg-gray-900/50 shrink-0">
            <div class="flex items-center gap-1 p-0.5 rounded-lg bg-gray-200/70 dark:bg-gray-800 text-[11px]">
              <button
                v-for="tab in ([
                  { key: 'all', label: t('trendingAlerts.filterAll') || 'All' },
                  { key: 'unread', label: t('trendingAlerts.filterUnread') || 'Unread' },
                  { key: 'cluster', label: t('trendingAlerts.filterClusters') || 'Clusters' },
                  { key: 'keyword', label: t('trendingAlerts.filterKeywords') || 'Keywords' },
                ] as const)"
                :key="tab.key"
                type="button"
                @click="activeAlertFilter = tab.key"
                class="px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap"
                :class="
                  activeAlertFilter === tab.key
                    ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-2xs'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                "
              >
                {{ tab.label }}
              </button>
            </div>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                @click="handleManualScan"
                :disabled="isScanning"
                class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-xs font-semibold text-gray-700 dark:text-gray-200 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isScanning }" />
                <span>{{ isScanning ? (t('trendingAlerts.scanning') || 'Scanning...') : (t('trendingAlerts.scanNow') || 'Scan Now') }}</span>
              </button>

              <button
                v-if="unreadCount > 0"
                type="button"
                @click="markAllRead"
                class="p-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 transition-colors cursor-pointer"
                :title="t('trendingAlerts.markAllRead') || 'Mark all as read'"
              >
                <CheckCheck class="w-3.5 h-3.5" />
              </button>

              <button
                v-if="alerts.length > 0"
                type="button"
                @click="clearAllAlerts"
                class="p-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-gray-500 hover:text-rose-600 dark:text-gray-400 dark:hover:text-rose-400 transition-colors cursor-pointer"
                :title="t('trendingAlerts.clearHistory') || 'Clear alert history'"
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <!-- Scan Feedback Line -->
          <div
            v-if="scanNotice"
            class="px-5 py-2 border-b border-gray-200 dark:border-gray-800 bg-teal-50/70 dark:bg-teal-950/30 text-xs text-teal-800 dark:text-teal-200 flex items-center justify-between gap-2 shrink-0"
          >
            <span>{{ scanNotice }}</span>
            <button
              type="button"
              @click="scanNotice = ''"
              class="text-teal-600 dark:text-teal-400 hover:opacity-75 cursor-pointer"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <!-- Scrollable Alerts List -->
          <div class="flex-1 overflow-y-auto divide-y divide-gray-200/80 dark:divide-gray-800">
            <!-- Empty State -->
            <div
              v-if="filteredAlerts.length === 0"
              class="px-6 py-14 text-center space-y-4"
            >
              <div class="w-11 h-11 mx-auto rounded-xl bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 flex items-center justify-center text-gray-400 dark:text-gray-500">
                <Bell class="w-5 h-5" />
              </div>
              <div class="space-y-1 max-w-xs mx-auto">
                <h3 class="text-sm font-semibold text-gray-900 dark:text-gray-100">
                  {{
                    alerts.length === 0
                      ? (t('trendingAlerts.emptyTitle') || 'No topic spikes detected yet')
                      : (t('trendingAlerts.emptyFilteredTitle') || 'No alerts match this filter')
                  }}
                </h3>
                <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                  {{
                    alerts.length === 0
                      ? (t('trendingAlerts.emptyDesc') ||
                        'Monitoring runs automatically as Listen syncs channels. Alerts fire when a cluster or watched keyword exceeds 2× its 24h baseline across multiple channels.')
                      : (t('trendingAlerts.emptyFilteredDesc') ||
                        'Switch back to All to view your alert history.')
                  }}
                </p>
              </div>
              <div class="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  @click="handleManualScan"
                  :disabled="isScanning"
                  class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isScanning }" />
                  <span>{{ t('trendingAlerts.scanNow') || 'Scan Now' }}</span>
                </button>
                <button
                  type="button"
                  @click="drawerActiveTab = 'rules'"
                  class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Plus class="w-3.5 h-3.5" />
                  <span>{{ t('trendingAlerts.addKeywordCta') || 'Add Watched Keyword' }}</span>
                </button>
              </div>
            </div>

            <!-- Alert Rows -->
            <article
              v-for="alert in filteredAlerts"
              :key="alert.id"
              @click="inspectAlert(alert)"
              class="px-5 py-4 transition-colors cursor-pointer group"
              :class="
                !alert.read
                  ? 'bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/70 dark:hover:bg-amber-950/25'
                  : 'bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-800/50'
              "
            >
              <!-- Top Line: Severity + Trigger Type + Relative Time -->
              <div class="flex items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-1.5 min-w-0 font-mono tabular-nums">
                  <Flame
                    v-if="alert.severity === 'surge' || alert.escalated"
                    class="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0"
                  />
                  <TrendingUp
                    v-else
                    class="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0"
                  />
                  <span
                    class="font-bold"
                    :class="
                      alert.severity === 'surge' || alert.escalated
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-amber-700 dark:text-amber-400'
                    "
                  >
                    {{
                      alert.escalated
                        ? (t('trendingAlerts.escalatedLabel') || 'Escalated')
                        : alert.severity === 'surge'
                          ? (t('trendingAlerts.surgeLabel') || 'Surge')
                          : (t('trendingAlerts.spikeLabel') || 'Spike')
                    }}
                    {{ alert.spikeRatio }}×
                  </span>
                  <span aria-hidden="true" class="text-gray-300 dark:text-gray-700">·</span>
                  <span class="font-sans text-gray-500 dark:text-gray-400 truncate">
                    {{
                      alert.kind === 'keyword'
                        ? (t('trendingAlerts.kindKeyword') || 'Watched Keyword')
                        : (t('trendingAlerts.kindCluster') || 'Hot Cluster')
                    }}
                  </span>
                  <span v-if="!alert.read" aria-hidden="true" class="text-gray-300 dark:text-gray-700">·</span>
                  <span v-if="!alert.read" class="font-sans font-semibold text-teal-700 dark:text-teal-400">
                    {{ t('trendingAlerts.unreadLabel') || 'New' }}
                  </span>
                </div>

                <div class="flex items-center gap-1.5 shrink-0">
                  <span class="text-[11px] font-mono tabular-nums text-gray-400 dark:text-gray-500">
                    {{ formatRelativeTime(alert.triggeredAt) }}
                  </span>
                  <button
                    v-if="!alert.read"
                    type="button"
                    @click.stop="markAlertRead(alert.id)"
                    class="p-1 rounded text-gray-400 hover:text-teal-600 dark:hover:text-teal-400 transition-colors cursor-pointer"
                    :title="t('trendingAlerts.markRead') || 'Mark as read'"
                  >
                    <Check class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    @click.stop="deleteAlert(alert.id)"
                    class="p-1 rounded text-gray-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                    :title="t('common.delete') || 'Delete'"
                  >
                    <X class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <!-- Subject Title -->
              <h3
                class="mt-1.5 text-sm leading-snug line-clamp-2"
                :class="!alert.read ? 'font-bold text-gray-950 dark:text-white' : 'font-semibold text-gray-800 dark:text-gray-200'"
              >
                {{ alert.title }}
              </h3>

              <!-- Unboxed Quantitative Metadata -->
              <div class="mt-2 flex items-center flex-wrap gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-gray-600 dark:text-gray-400">
                <span class="font-semibold text-gray-900 dark:text-gray-200">
                  {{ alert.recentPosts }} {{ t('trendingAlerts.postsInWindow', { window: formatWindowLabel(alert.activeWindowMinutes) }) || `posts / ${formatWindowLabel(alert.activeWindowMinutes)}` }}
                </span>
                <span aria-hidden="true" class="text-gray-300 dark:text-gray-700">·</span>
                <span>
                  {{ t('trendingAlerts.baselineAvg', { rate: alert.baselineRate }) || `${alert.baselineRate} baseline` }}
                </span>
                <span aria-hidden="true" class="text-gray-300 dark:text-gray-700">·</span>
                <span>
                  {{ alert.distinctChannels }} {{ alert.distinctChannels === 1 ? (t('trendingAlerts.channelSingular') || 'channel') : (t('trendingAlerts.channelPlural') || 'channels') }}
                </span>
              </div>

              <!-- Proportional Baseline vs Current Velocity Micro-Bar -->
              <div class="mt-2 space-y-1">
                <div class="h-1.5 w-full rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden relative">
                  <div
                    class="h-full rounded-full"
                    :class="alert.severity === 'surge' || alert.escalated ? 'bg-rose-500 dark:bg-rose-400' : 'bg-amber-500 dark:bg-amber-400'"
                    style="width: 100%"
                  />
                  <div
                    class="absolute inset-y-0 left-0 bg-gray-400/80 dark:bg-gray-500/80 border-r border-white dark:border-gray-900"
                    :style="{ width: `${baselineBarWidth(alert)}%` }"
                    :title="`Baseline: ${alert.baselineRate} vs Current: ${alert.recentPosts}`"
                  />
                </div>
              </div>

              <!-- Participating Channels + Inspect Action -->
              <div class="mt-2.5 flex items-center justify-between gap-3">
                <div class="text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate">
                  {{ alert.channelNames.slice(0, 3).join(' · ') }}
                  <span v-if="alert.distinctChannels > 3"> +{{ alert.distinctChannels - 3 }}</span>
                </div>
                <span class="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 dark:text-teal-400 group-hover:underline shrink-0 whitespace-nowrap">
                  <span>{{ t('trendingAlerts.inspect') || 'Inspect' }}</span>
                  <ArrowUpRight class="w-3.5 h-3.5" />
                </span>
              </div>
            </article>
          </div>

          <!-- Quiet Footer Timestamp -->
          <div
            v-if="lastScanAt"
            class="px-5 py-2.5 border-t border-gray-200 dark:border-gray-800 text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400 flex items-center justify-between shrink-0"
          >
            <span>{{ t('trendingAlerts.lastChecked') || 'Last evaluated' }}: {{ new Date(lastScanAt).toLocaleTimeString() }}</span>
            <span>{{ config.spikeMultiplier }}× · {{ formatWindowLabel(config.activeWindowMinutes) }} · ≥{{ config.minDistinctChannels }} ch</span>
          </div>
        </div>

        <!-- TAB 2: WATCHLIST & RULES -->
        <div v-else class="flex-1 overflow-y-auto divide-y divide-gray-200 dark:divide-gray-800">
          <!-- Section 1: Monitored Sources & Sensitivity -->
          <section class="p-5 space-y-4">
            <div class="space-y-1">
              <h3 class="text-sm font-bold text-gray-900 dark:text-gray-100">
                {{ t('trendingAlerts.detectionSettings') || 'Detection Sensitivity & Scope' }}
              </h3>
              <p class="text-xs text-gray-500 dark:text-gray-400">
                {{ t('trendingAlerts.detectionSettingsDesc') || 'Compare short-window posting frequency against each subject’s rolling 24-hour baseline.' }}
              </p>
            </div>

            <!-- Trigger Scope Toggles -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label class="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-800/40 cursor-pointer">
                <span class="text-xs font-semibold text-gray-800 dark:text-gray-200">
                  {{ t('trendingAlerts.monitorClusters') || 'Auto-detected hot clusters' }}
                </span>
                <input
                  type="checkbox"
                  :checked="config.monitorAutoClusters"
                  @change="updateConfig({ monitorAutoClusters: ($event.target as HTMLInputElement).checked })"
                  class="h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                />
              </label>

              <label class="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-800/40 cursor-pointer">
                <span class="text-xs font-semibold text-gray-800 dark:text-gray-200">
                  {{ t('trendingAlerts.monitorKeywords') || 'Watched keywords' }}
                </span>
                <input
                  type="checkbox"
                  :checked="config.monitorWatchedKeywords"
                  @change="updateConfig({ monitorWatchedKeywords: ($event.target as HTMLInputElement).checked })"
                  class="h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                />
              </label>
            </div>

            <!-- Sensitivity Presets -->
            <div class="space-y-2">
              <div class="text-xs font-semibold text-gray-700 dark:text-gray-300">
                {{ t('trendingAlerts.sensitivityLabel') || 'Spike Sensitivity' }}
              </div>
              <div class="grid grid-cols-4 gap-1 p-1 rounded-xl bg-gray-100 dark:bg-gray-800 border border-gray-200/70 dark:border-gray-700/70 text-xs">
                <button
                  v-for="preset in ([
                    { key: 'sensitive', label: t('trendingAlerts.presetSensitive') || 'Sensitive', hint: '1.5×' },
                    { key: 'smart', label: t('trendingAlerts.presetSmart') || 'Smart', hint: '2.0×' },
                    { key: 'strict', label: t('trendingAlerts.presetStrict') || 'Strict', hint: '3.0×' },
                    { key: 'custom', label: t('trendingAlerts.presetCustom') || 'Custom', hint: '' },
                  ] as const)"
                  :key="preset.key"
                  type="button"
                  @click="handlePresetSelect(preset.key)"
                  class="px-2 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer text-center whitespace-nowrap"
                  :class="
                    config.sensitivityPreset === preset.key
                      ? 'bg-white dark:bg-gray-900 text-teal-700 dark:text-teal-300 shadow-2xs'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  "
                >
                  {{ preset.label }}
                  <span v-if="preset.hint" class="font-mono text-[10px] opacity-75 ml-0.5">{{ preset.hint }}</span>
                </button>
              </div>
            </div>

            <!-- Fine-Tuned Parameters (always visible when Custom, summarized otherwise) -->
            <div
              v-if="config.sensitivityPreset === 'custom'"
              class="grid grid-cols-2 gap-3 pt-1"
            >
              <label class="space-y-1">
                <span class="block text-[11px] font-semibold text-gray-600 dark:text-gray-400">
                  {{ t('trendingAlerts.activeWindow') || 'Active Window' }}
                </span>
                <div class="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-gray-100 dark:bg-gray-800 text-[11px] font-mono">
                  <button
                    v-for="win in ([30, 60, 180] as SpikeWindowMinutes[])"
                    :key="win"
                    type="button"
                    @click="handleWindowSelect(win)"
                    class="py-1 rounded-md font-semibold cursor-pointer transition-colors"
                    :class="
                      config.activeWindowMinutes === win
                        ? 'bg-white dark:bg-gray-900 text-teal-700 dark:text-teal-300 shadow-2xs'
                        : 'text-gray-500 dark:text-gray-400'
                    "
                  >
                    {{ formatWindowLabel(win) }}
                  </button>
                </div>
              </label>

              <label class="space-y-1">
                <span class="block text-[11px] font-semibold text-gray-600 dark:text-gray-400">
                  {{ t('trendingAlerts.multiplierLabel') || 'Spike Multiplier' }}
                </span>
                <input
                  type="number"
                  step="0.1"
                  min="1.2"
                  max="10"
                  :value="config.spikeMultiplier"
                  @change="updateConfig({ sensitivityPreset: 'custom', spikeMultiplier: Math.max(1.2, Number(($event.target as HTMLInputElement).value) || 2.0) })"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-mono tabular-nums text-gray-900 dark:text-gray-100"
                />
              </label>

              <label class="space-y-1">
                <span class="block text-[11px] font-semibold text-gray-600 dark:text-gray-400">
                  {{ t('trendingAlerts.minPostsLabel') || 'Min Posts in Window' }}
                </span>
                <input
                  type="number"
                  min="2"
                  max="50"
                  :value="config.minRecentPosts"
                  @change="updateConfig({ sensitivityPreset: 'custom', minRecentPosts: Math.max(2, Math.round(Number(($event.target as HTMLInputElement).value) || 4)) })"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-mono tabular-nums text-gray-900 dark:text-gray-100"
                />
              </label>

              <label class="space-y-1">
                <span class="block text-[11px] font-semibold text-gray-600 dark:text-gray-400">
                  {{ t('trendingAlerts.minChannelsLabel') || 'Min Distinct Channels' }}
                </span>
                <input
                  type="number"
                  min="1"
                  max="20"
                  :value="config.minDistinctChannels"
                  @change="updateConfig({ sensitivityPreset: 'custom', minDistinctChannels: Math.max(1, Math.round(Number(($event.target as HTMLInputElement).value) || 2)) })"
                  class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-mono tabular-nums text-gray-900 dark:text-gray-100"
                />
              </label>
            </div>

            <div
              v-else
              class="text-xs font-mono tabular-nums text-gray-500 dark:text-gray-400 flex items-center flex-wrap gap-x-2 gap-y-1"
            >
              <span>≥ {{ config.spikeMultiplier }}× baseline</span>
              <span aria-hidden="true">·</span>
              <span>{{ formatWindowLabel(config.activeWindowMinutes) }} window</span>
              <span aria-hidden="true">·</span>
              <span>≥ {{ config.minRecentPosts }} posts</span>
              <span aria-hidden="true">·</span>
              <span>≥ {{ config.minDistinctChannels }} channels</span>
            </div>

            <!-- Cooldown Selector -->
            <div class="flex items-center justify-between gap-3 pt-1">
              <span class="text-xs font-semibold text-gray-700 dark:text-gray-300">
                {{ t('trendingAlerts.cooldownLabel') || 'Alert Cooldown (same topic)' }}
              </span>
              <div class="flex items-center gap-1 p-0.5 rounded-lg bg-gray-100 dark:bg-gray-800 text-[11px] font-mono">
                <button
                  v-for="cd in [15, 30, 60, 180]"
                  :key="cd"
                  type="button"
                  @click="updateConfig({ cooldownMinutes: cd })"
                  class="px-2 py-1 rounded-md font-semibold cursor-pointer transition-colors"
                  :class="
                    config.cooldownMinutes === cd
                      ? 'bg-white dark:bg-gray-900 text-teal-700 dark:text-teal-300 shadow-2xs'
                      : 'text-gray-500 dark:text-gray-400'
                  "
                >
                  {{ formatWindowLabel(cd) }}
                </button>
              </div>
            </div>
          </section>

          <!-- Section 2: Delivery Channels -->
          <section class="p-5 space-y-3">
            <h3 class="text-sm font-bold text-gray-900 dark:text-gray-100">
              {{ t('trendingAlerts.deliveryTitle') || 'Notification Delivery' }}
            </h3>

            <label class="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <div>
                <div class="text-xs font-semibold text-gray-800 dark:text-gray-200">
                  {{ t('trendingAlerts.enableToasts') || 'In-app floating spike toasts' }}
                </div>
                <div class="text-[11px] text-gray-500 dark:text-gray-400">
                  {{ t('trendingAlerts.enableToastsDesc') || 'Show a concise toast when a spike occurs while viewing the app.' }}
                </div>
              </div>
              <input
                type="checkbox"
                :checked="config.enableInAppToasts"
                @change="updateConfig({ enableInAppToasts: ($event.target as HTMLInputElement).checked })"
                class="h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500 cursor-pointer shrink-0"
              />
            </label>

            <div class="space-y-2 pt-1">
              <div class="flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="text-xs font-semibold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                    <Monitor class="w-3.5 h-3.5 text-gray-500 shrink-0" />
                    <span>{{ t('trendingAlerts.enableDesktop') || 'Background desktop notifications' }}</span>
                  </div>
                  <div class="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                    {{ t('trendingAlerts.enableDesktopDesc') || 'Only fires native browser notifications while this tab is in the background.' }}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="config.enableDesktopNotifications"
                  :disabled="desktopPermission === 'unsupported'"
                  @click="handleToggleDesktopNotifications"
                  class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-40"
                  :class="config.enableDesktopNotifications ? 'bg-teal-600 dark:bg-teal-500' : 'bg-gray-300 dark:bg-gray-600'"
                >
                  <span
                    class="pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform"
                    :class="config.enableDesktopNotifications ? 'translate-x-4' : 'translate-x-0'"
                  />
                </button>
              </div>

              <div class="flex items-center justify-between gap-2 text-[11px]">
                <span class="text-gray-500 dark:text-gray-400">
                  {{ t('trendingAlerts.permissionStatus') || 'Browser permission' }}:
                  <strong class="font-semibold text-gray-700 dark:text-gray-200">
                    {{ desktopPermission }}
                  </strong>
                </span>

                <button
                  v-if="desktopPermission === 'granted' && config.enableDesktopNotifications"
                  type="button"
                  @click="handleSendTestNotification"
                  class="px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-[11px] font-semibold text-teal-700 dark:text-teal-300 transition-colors cursor-pointer"
                >
                  {{ t('trendingAlerts.sendTest') || 'Send Test' }}
                </button>
              </div>

              <div
                v-if="desktopPermission === 'denied'"
                class="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-800 dark:text-amber-200"
              >
                <AlertCircle class="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  {{ t('trendingAlerts.permissionDeniedHint') || 'Notifications are blocked by your browser site settings. Re-enable notifications for this site to receive background alerts.' }}
                </span>
              </div>

              <div v-if="testNotice" class="text-[11px] text-teal-700 dark:text-teal-300">
                {{ testNotice }}
              </div>
            </div>
          </section>

          <!-- Section 3: Watched Keywords Watchlist -->
          <section class="p-5 space-y-4">
            <div class="space-y-1">
              <h3 class="text-sm font-bold text-gray-900 dark:text-gray-100">
                {{ t('trendingAlerts.watchlistTitle') || 'Watched Keywords & Subjects' }}
              </h3>
              <p class="text-xs text-gray-500 dark:text-gray-400">
                {{ t('trendingAlerts.watchlistDesc') || 'Track specific topics or entities with comma-separated aliases (supports English, Chinese, Cyrillic, and hashtags).' }}
              </p>
            </div>

            <!-- Add New Rule Form -->
            <form @submit.prevent="handleAddRule" class="space-y-2.5 p-3.5 rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-800">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  v-model="draftLabel"
                  type="text"
                  :placeholder="t('trendingAlerts.ruleLabelPlaceholder') || 'Subject name (e.g. Semiconductor Export)'"
                  class="px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
                <input
                  v-model="draftTerms"
                  type="text"
                  required
                  :placeholder="t('trendingAlerts.ruleTermsPlaceholder') || 'Match terms: TSMC, chip ban, 芯片'"
                  class="px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
              </div>

              <div class="flex items-center justify-between gap-2 flex-wrap">
                <label class="inline-flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    v-model="draftRequireMultiChannel"
                    class="h-3.5 w-3.5 rounded border-gray-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                  />
                  <span>{{ t('trendingAlerts.requireMultiChannel') || 'Require multi-channel confirmation' }}</span>
                </label>

                <button
                  type="submit"
                  :disabled="!draftTerms.trim()"
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                >
                  <Plus class="w-3.5 h-3.5" />
                  <span>{{ t('trendingAlerts.addRuleBtn') || 'Add Subject' }}</span>
                </button>
              </div>

              <!-- Live Match Preview -->
              <div
                v-if="draftTerms.trim()"
                class="pt-1.5 border-t border-gray-200/70 dark:border-gray-700/70 text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400"
              >
                <span v-if="draftPreviewLoading">{{ t('trendingAlerts.checkingPreview') || 'Checking 24h cache...' }}</span>
                <span v-else-if="draftPreview">
                  {{ t('trendingAlerts.previewStats', {
                    day: draftPreview.last24hCount,
                    recent: draftPreview.activeWindowCount,
                    window: formatWindowLabel(config.activeWindowMinutes),
                    channels: draftPreview.distinctChannels
                  }) || `24h cache: ${draftPreview.last24hCount} matches · ${draftPreview.activeWindowCount} in last ${formatWindowLabel(config.activeWindowMinutes)} · ${draftPreview.distinctChannels} channels` }}
                </span>
              </div>
            </form>

            <!-- Saved Rules List -->
            <div v-if="rules.length === 0" class="py-6 text-center text-xs text-gray-500 dark:text-gray-400">
              {{ t('trendingAlerts.noRulesYet') || 'No watched keywords added yet. Auto-detected hot clusters are still monitored.' }}
            </div>

            <div v-else class="divide-y divide-gray-200/80 dark:divide-gray-800 border-t border-gray-200/80 dark:border-gray-800">
              <div
                v-for="rule in rules"
                :key="rule.id"
                class="py-3 space-y-2"
              >
                <!-- Edit Mode -->
                <div v-if="editingRuleId === rule.id" class="space-y-2">
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      v-model="editLabel"
                      type="text"
                      class="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100"
                    />
                    <input
                      v-model="editTerms"
                      type="text"
                      class="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100"
                    />
                  </div>
                  <div class="flex items-center justify-between gap-2">
                    <label class="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 cursor-pointer">
                      <input type="checkbox" v-model="editRequireMultiChannel" class="h-3.5 w-3.5 rounded border-gray-300 text-teal-600" />
                      <span>{{ t('trendingAlerts.requireMultiChannel') || 'Require multi-channel' }}</span>
                    </label>
                    <div class="flex items-center gap-1.5">
                      <button
                        type="button"
                        @click="cancelEditRule"
                        class="px-2.5 py-1 rounded-lg text-xs font-semibold text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer"
                      >
                        {{ t('common.cancel') || 'Cancel' }}
                      </button>
                      <button
                        type="button"
                        @click="saveEditRule(rule.id)"
                        class="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        {{ t('common.save') || 'Save' }}
                      </button>
                    </div>
                  </div>
                </div>

                <!-- Read Mode -->
                <div v-else class="flex items-start justify-between gap-3">
                  <div class="min-w-0 space-y-1">
                    <div class="flex items-center gap-2">
                      <Tag class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                      <span
                        class="text-xs font-bold truncate"
                        :class="rule.enabled ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400 dark:text-gray-500 line-through'"
                      >
                        {{ rule.label }}
                      </span>
                    </div>
                    <div class="text-xs text-gray-600 dark:text-gray-400 break-words">
                      {{ rule.terms.join(' · ') }}
                    </div>
                    <div class="text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400 flex items-center flex-wrap gap-x-2">
                      <span>{{ rule.requireMultiChannel ? `≥${config.minDistinctChannels} ch` : '≥1 ch' }}</span>
                      <template v-if="rulePreviews[rule.id]">
                        <span aria-hidden="true">·</span>
                        <span>{{ rulePreviews[rule.id].last24hCount }} / 24h</span>
                        <span aria-hidden="true">·</span>
                        <span>{{ rulePreviews[rule.id].activeWindowCount }} / {{ formatWindowLabel(config.activeWindowMinutes) }}</span>
                      </template>
                    </div>
                  </div>

                  <div class="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      role="switch"
                      :aria-checked="rule.enabled"
                      @click="toggleRule(rule.id)"
                      class="relative inline-flex h-4 w-7 mr-1 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors"
                      :class="rule.enabled ? 'bg-teal-600 dark:bg-teal-500' : 'bg-gray-300 dark:bg-gray-600'"
                      :title="rule.enabled ? 'Pause rule' : 'Enable rule'"
                    >
                      <span
                        class="pointer-events-none inline-block h-3 w-3 transform rounded-full bg-white transition-transform"
                        :class="rule.enabled ? 'translate-x-3' : 'translate-x-0'"
                      />
                    </button>
                    <button
                      type="button"
                      @click="startEditRule(rule)"
                      class="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer"
                      :title="t('common.edit') || 'Edit'"
                    >
                      <Pencil class="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      @click="deleteRule(rule.id)"
                      class="p-1.5 rounded-lg text-gray-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                      :title="t('common.delete') || 'Delete'"
                    >
                      <Trash2 class="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>
