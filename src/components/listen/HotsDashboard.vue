<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from "vue";
import { useI18n, t } from "../../i18n";
import { probeApiBackend } from "../../utils/apiCapabilities";
import {
  Flame,
  TrendingUp,
  Eye,
  Radio,
  RefreshCw,
  Sparkles,
  ExternalLink,
  MessageSquare,
  Share2,
  Calendar,
  Layers,
  Search,
  X,
  Key,
  CheckCircle2,
  AlertCircle,
  Clock,
  Filter,
  ArrowRight,
  ArrowDown,
  ArrowUp,
  ImageIcon,
  Video,
  Globe,
  User,
  Building2,
  BarChart2,
  Scale,
  Hash,
  Cpu,
  Database,
  Download,
  Trash2,
  Zap,
  Smile,
  Meh,
  Frown,
  ShieldCheck,
  ShieldAlert,
  ShieldOff,
  Bell,
  Languages,
  Cloud,
  RotateCcw
} from "lucide-vue-next";
import {
  HotsDateRange,
  HotsClusterMode,
  HotsLanguageScope,
  HotsDashboardTab,
  HotPostItem,
  HotTopicCluster,
  HotChannelItem,
  HotsEngineProgress,
  HotsAnalysisResult,
  TopicSentimentLabel,
  getDateRangeBounds,
  getLocalCalendarDayKey,
  isRelativeCalendarDateRange,
  formatHotsDateRangeSummary,
  isNonChineseTitle,
  translateTopicTitlesOnDemand
} from "../../utils/hotsEngine";
import {
  type RemoteChannelSort,
  type RemoteFolderEntry,
  type RemoteHotsResponse,
  type RemoteHotsTopicPostsResponse,
  type RemoteTopicPostsSort,
  cacheRemoteHotsPostsToLocalDB,
  fetchRemoteHots,
  fetchRemoteHotsStatus,
  fetchRemoteTopicPosts,
  mapDateRangeToRemoteTimescale,
  seedRemoteTopicPostsCache,
  transformRemoteHotsToAnalysisResult,
  transformRemoteTopicPostsToHotPosts,
  triggerRemoteHotsRecompute
} from "../../utils/remoteHotsClient";
import {
  computeListenHotsInBackground,
  getCachedHotsAnalysis,
  clearHotsAnalysisCache,
  pruneStaleDayHotsCache,
  warmupHotsEmbedModel,
  abortHotsEmbedWorker,
  getHotsEmbedCacheStatus,
  clearHotsEmbedAndVectorCache,
  type HotsEmbedExecutorPreference,
  type HotsNeuralCacheStatus
} from "../../utils/hotsWorkerClient";
import { HOTS_EMBED_MODEL_ID } from "../../utils/hotsVectorStore";
import {
  type HotsSpamFilterMode,
  type HotsSpamSensitivity,
  getSavedSpamFilterMode,
  saveSpamFilterMode,
  getSavedSpamSensitivity,
  saveSpamSensitivity
} from "../../utils/hotsSpamFilter";
import { getAllCachedPostsIndexedDB } from "../../utils/indexedDbPosts";
import { extractPostTrendTimestamp } from "../../utils/postTrendData";
import type { ClusterTopicTrendPoint } from "../../utils/clusterTopicTrendData";
import PostItemView from "./PostItemView.vue";
import VirtualPostList from "./VirtualPostList.vue";
import ChannelViewCard from "./ChannelViewCard.vue";
import PostVolumeTrendCard from "./PostVolumeTrendCard.vue";
import ClusterActivityHeatmapCard from "./ClusterActivityHeatmapCard.vue";
import ClusterTopicTrendCard from "./ClusterTopicTrendCard.vue";
import HotsSpamFilterModal from "./HotsSpamFilterModal.vue";
import { useTrendingAlerts } from "../../composables/useTrendingAlerts";

export interface ListenDbSyncPayload {
  timestamp: number;
  nodeId: string;
  count: number;
  minPostTimestamp: number;
  maxPostTimestamp: number;
}

const props = defineProps<{
  isDark?: boolean;
  lastDbUpdate?: number;
  lastDbSyncEvent?: ListenDbSyncPayload;
  listenItems?: any[];
  channelMetadataCache?: Record<string, any>;
  inspectClusterRequest?: { clusterId?: string; title?: string; nonce: number } | null;
}>();

const emit = defineEmits<{
  (e: "select-channel", channelUsername: string, channelId?: string): void;
  (e: "open-post", payload: { channelId: string; postId: string | number; postUrl?: string }): void;
  (e: "add-to-workspace", post: any): void;
  (e: "share-post", post: any): void;
  (e: "open-lightbox", url: string): void;
  (e: "inspect-cluster-miss", request: { clusterId?: string; title?: string; nonce: number }): void;
}>();

const { t } = useI18n();
const {
  unreadCount: trendingUnreadCount,
  enabledRulesCount: trendingRulesCount,
  openDrawer: openTrendingDrawer,
  evaluateFromHotsClusters,
} = useTrendingAlerts();

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const DATE_RANGE_STORAGE_KEY = "listen_hots_date_range";
const DATE_RANGE_DAY_STORAGE_KEY = "listen_hots_date_range_day";
const TAB_SCOPE_STORAGE_KEY = "listen_hots_tab_scope";
const LEGACY_LANGUAGE_SCOPE_STORAGE_KEY = "listen_hots_language_scope";

function resolveInitialTabScope(): HotsDashboardTab {
  try {
    localStorage.removeItem(LEGACY_LANGUAGE_SCOPE_STORAGE_KEY);
  } catch {
    // ignore storage cleanup errors
  }
  const saved = localStorage.getItem(TAB_SCOPE_STORAGE_KEY);
  if (saved === "global" || saved === "zh" || saved === "remote") return saved;
  return "remote";
}

const selectedTabScope = ref<HotsDashboardTab>(resolveInitialTabScope());
const isRemoteTab = computed(() => selectedTabScope.value === "remote");
const selectedLanguageScope = computed<HotsLanguageScope>(() =>
  selectedTabScope.value === "zh" ? "zh" : "global"
);

// Remote Hots ephemeral runtime state (NEVER cached into IndexedDB or localStorage)
const REMOTE_AUTO_REFRESH_MS = 60_000;
const remoteError = ref<string>("");
const isRemoteBackgroundRefreshing = ref(false);
const remoteFolders = ref<RemoteFolderEntry[]>([]);
const remoteFoldersLoaded = ref(false);
const remoteFolderFilter = ref<string>("");
const remoteTopicTypeFilter = ref<string>("");
const remoteSentimentFilter = ref<string>("");
const remoteChannelSort = ref<RemoteChannelSort>("impact");
const remoteSearchQuery = ref<string>("");
const isRemoteRecomputing = ref(false);
const remoteRecomputeNotice = ref<string>("");
const isLoadingRemoteTopicPosts = ref(false);
const remoteTopicPostsError = ref<string>("");
const remoteSeenTopicTypes = ref<string[]>([]);
let remoteAutoRefreshInterval: ReturnType<typeof setInterval> | null = null;
let lastRemoteFetchCompletedAt = 0;

const DEFAULT_REMOTE_TOPIC_TYPES = [
  "political",
  "conflict",
  "economy",
  "tech",
  "general_news",
  "society",
  "diplomacy",
  "crypto",
  "science",
  "energy",
  "security"
];

const remoteTopicTypeOptions = computed<string[]>(() => {
  const set = new Set<string>(DEFAULT_REMOTE_TOPIC_TYPES);
  for (const tType of remoteSeenTopicTypes.value) {
    if (tType) set.add(tType);
  }
  return Array.from(set);
});

const hasActiveRemoteFilters = computed<boolean>(() =>
  Boolean(
    remoteFolderFilter.value ||
      remoteTopicTypeFilter.value ||
      remoteSentimentFilter.value ||
      remoteSearchQuery.value.trim() ||
      remoteChannelSort.value !== "impact"
  )
);

let remoteAbortController: AbortController | null = null;
let remoteTopicPostsAbortController: AbortController | null = null;
let remoteSearchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let remoteRecomputeNoticeTimer: ReturnType<typeof setTimeout> | null = null;

function formatTopicTypeOptionLabel(raw: string): string {
  return raw
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const activeCalendarDayKey = ref<string>(getLocalCalendarDayKey());
const dayRolloverNotice = ref<string>("");
let dayRolloverNoticeTimer: ReturnType<typeof setTimeout> | null = null;
let midnightTimer: ReturnType<typeof setTimeout> | null = null;
let dayCheckInterval: ReturnType<typeof setInterval> | null = null;
let initialDateRolloverReset = false;

function showDayRolloverNotice(dateLabel: string) {
  if (dayRolloverNoticeTimer) {
    clearTimeout(dayRolloverNoticeTimer);
    dayRolloverNoticeTimer = null;
  }
  dayRolloverNotice.value =
    t("listen.hots.dateRolloverNotice", { date: dateLabel }) ||
    `Date updated to ${dateLabel} — filter reset to Today and hot topics recalculated.`;
  dayRolloverNoticeTimer = setTimeout(() => {
    dayRolloverNotice.value = "";
    dayRolloverNoticeTimer = null;
  }, 10000);
}

function dismissDayRolloverNotice() {
  if (dayRolloverNoticeTimer) {
    clearTimeout(dayRolloverNoticeTimer);
    dayRolloverNoticeTimer = null;
  }
  dayRolloverNotice.value = "";
}

function resolveInitialDateRange(): HotsDateRange {
  const savedRange = (localStorage.getItem(DATE_RANGE_STORAGE_KEY) as HotsDateRange) || "today";
  const savedDay = localStorage.getItem(DATE_RANGE_DAY_STORAGE_KEY);
  const todayKey = activeCalendarDayKey.value;

  if (savedDay && savedDay !== todayKey && isRelativeCalendarDateRange(savedRange)) {
    initialDateRolloverReset = true;
    localStorage.setItem(DATE_RANGE_STORAGE_KEY, "today");
    localStorage.setItem(DATE_RANGE_DAY_STORAGE_KEY, todayKey);
    pruneStaleDayHotsCache(todayKey);
    return "today";
  }

  localStorage.setItem(DATE_RANGE_DAY_STORAGE_KEY, todayKey);
  return savedRange;
}

const selectedDateRange = ref<HotsDateRange>(resolveInitialDateRange());

const activeDateRangeSummary = computed<string>(() => {
  void activeCalendarDayKey.value;
  if (isRemoteTab.value && selectedDateRange.value === "all") {
    return t("listen.hots.last30Days") || "Last 30 Days";
  }
  return formatHotsDateRangeSummary(selectedDateRange.value);
});

const dateRangeTooltips = computed<Record<'today' | 'yesterday' | '3days' | 'week', string>>(() => {
  void activeCalendarDayKey.value;
  const now = new Date();
  return {
    today: `${t("listen.hots.today") || "Today"} · ${formatHotsDateRangeSummary("today", now)}`,
    yesterday: `${t("listen.hots.yesterday") || "Yesterday"} · ${formatHotsDateRangeSummary("yesterday", now)}`,
    "3days": `${t("listen.hots.last3Days") || "Last 3 Days"} · ${formatHotsDateRangeSummary("3days", now)}`,
    week: `${t("listen.hots.lastWeek") || "Last Week"} · ${formatHotsDateRangeSummary("week", now)}`
  };
});

const isComputing = ref(false);
const isTopicsComputing = ref(false);
const computeProgress = ref<HotsEngineProgress>({
  step: "done",
  percent: 100,
  message: ""
});

const analysisResult = ref<HotsAnalysisResult | null>(null);

const effectiveChartDateRange = computed<HotsDateRange>(() => {
  return analysisResult.value?.dateRange || selectedDateRange.value;
});

// Cluster Mode, Gemini Token & Local Neural Cache State
function resolveInitialClusterMode(): HotsClusterMode {
  const saved = localStorage.getItem("listen_hots_cluster_mode");
  if (saved === "rule" || saved === "neural" || saved === "ai") return saved;
  if (localStorage.getItem("listen_hots_ai_mode") === "true") return "ai";
  return "neural";
}

const geminiApiKey = ref<string>(localStorage.getItem("gemini_api_key") || "");
const serverHasGemini = ref(false);
const selectedClusterMode = ref<HotsClusterMode>(resolveInitialClusterMode());
const executorPreference = ref<HotsEmbedExecutorPreference>(
  (localStorage.getItem("listen_hots_embed_executor") as HotsEmbedExecutorPreference) || "auto"
);
const isApiKeyModalOpen = ref(false);
const apiKeyInput = ref(geminiApiKey.value);
const apiKeyFeedback = ref("");

const isEmbedCacheModalOpen = ref(false);
const neuralCacheStatus = ref<HotsNeuralCacheStatus | null>(null);
const needsNeuralModelDownload = ref<{
  approxBytes: number;
  partialBytes: number;
  totalBytes: number;
} | null>(null);
const isWarmingUpModel = ref(false);
const isClearingEmbedCache = ref(false);
const embedActionFeedback = ref("");

// Pre-Clustering Spam Filter State
const spamFilterMode = ref<HotsSpamFilterMode>(getSavedSpamFilterMode());
const spamSensitivity = ref<HotsSpamSensitivity>(getSavedSpamSensitivity());
const isSpamModalOpen = ref(false);

const spamFilterShortLabel = computed(() => {
  switch (spamFilterMode.value) {
    case "local":
      return t("listen.hots.spamModeLocalShort") || "Local AI";
    case "hybrid":
      return t("listen.hots.spamModeHybridShort") || "Hybrid";
    case "systemone":
      return t("listen.hots.spamModeSystemOneShort") || "SystemOne";
    case "off":
      return t("listen.hots.spamModeOff") || "Off";
  }
});

function handleSpamFilterModeChange(nextMode: HotsSpamFilterMode) {
  clearPendingRecalculation();
  spamFilterMode.value = nextMode;
  saveSpamFilterMode(nextMode);
  clearHotsAnalysisCache();
  runAnalysis(true);
}

function handleSpamSensitivityChange(nextSensitivity: HotsSpamSensitivity) {
  clearPendingRecalculation();
  spamSensitivity.value = nextSensitivity;
  saveSpamSensitivity(nextSensitivity);
  clearHotsAnalysisCache();
  runAnalysis(true);
}

function handleSpamRecompute() {
  clearPendingRecalculation();
  clearHotsAnalysisCache();
  runAnalysis(true);
}

const effectiveClusterMode = computed<HotsClusterMode>(() => {
  if (selectedClusterMode.value === "ai" && !serverHasGemini.value && !geminiApiKey.value) {
    return "rule";
  }
  return selectedClusterMode.value;
});

const refreshNeuralCacheStatus = async () => {
  try {
    neuralCacheStatus.value = await getHotsEmbedCacheStatus();
  } catch {
    // ignore storage probe failures
  }
};

const checkServerGeminiStatus = async () => {
  const cap = await probeApiBackend();
  serverHasGemini.value = cap.serverHasGeminiKey;
  if (
    cap.serverHasGeminiKey &&
    !localStorage.getItem("listen_hots_cluster_mode") &&
    !localStorage.getItem("listen_hots_ai_mode")
  ) {
    selectedClusterMode.value = "ai";
  }
};

// Full List Modal / Drill-Down State
const isDrillDownOpen = ref(false);
const drillDownTab = ref<"topics" | "posts" | "channels">("topics");
const drillDownSearch = ref("");
const selectedDomainFilter = ref<string>("");
const selectedSentimentFilter = ref<"" | TopicSentimentLabel>("");
const postSortOrder = ref<"views" | "score" | "date">("views");
const inspectedTopic = ref<HotTopicCluster | null>(null);
const inspectedPost = ref<HotPostItem | null>(null);
const topicPostsSortOrder = ref<"views" | "desc" | "asc">("desc");
const selectedTrendBucket = ref<{
  timestamp: number;
  endTimestamp: number;
  label: string;
  postKeys: Set<string>;
} | null>(null);
const trendJumpNotice = ref<{ point: ClusterTopicTrendPoint } | null>(null);
let trendJumpNoticeTimer: ReturnType<typeof setTimeout> | null = null;
const topicVirtualListRef = ref<InstanceType<typeof VirtualPostList> | null>(null);
const nonVirtualTopicPostRefs = new Map<string, HTMLElement>();

function getTopicPostStableKey(post: HotPostItem): string {
  if (post?.key != null && String(post.key).trim() !== "") return String(post.key);
  if (post?.channelId != null && post?.id != null) {
    return `${String(post.channelId)}:${String(post.id)}`;
  }
  return String(post?.id ?? "");
}

function setNonVirtualTopicPostRef(el: unknown, key: string) {
  if (el instanceof HTMLElement) {
    nonVirtualTopicPostRefs.set(key, el);
  } else {
    nonVirtualTopicPostRefs.delete(key);
  }
}

const sortedInspectedTopicPosts = computed<HotPostItem[]>(() => {
  const posts = inspectedTopic.value?.posts || [];
  if (posts.length <= 1) return posts;
  if (topicPostsSortOrder.value === "views") {
    return [...posts].sort((a, b) => {
      const viewsDiff = (b.views || 0) - (a.views || 0);
      if (viewsDiff !== 0) return viewsDiff;
      return extractPostTrendTimestamp(b) - extractPostTrendTimestamp(a);
    });
  }
  const dir = topicPostsSortOrder.value === "asc" ? 1 : -1;
  return [...posts].sort((a, b) => {
    const tsA = extractPostTrendTimestamp(a);
    const tsB = extractPostTrendTimestamp(b);
    if (tsA !== tsB) return (tsA - tsB) * dir;
    return (b.views || 0) - (a.views || 0);
  });
});

function scrollToTopicPostIndex(targetIndex: number) {
  const posts = sortedInspectedTopicPosts.value;
  if (targetIndex < 0 || targetIndex >= posts.length) return;

  if (posts.length > 5) {
    nextTick(() => {
      topicVirtualListRef.value?.scrollToIndex(targetIndex, "smooth");
    });
    return;
  }

  const targetKey = getTopicPostStableKey(posts[targetIndex]);
  nextTick(() => {
    const container = drillDownScrollRef.value;
    const el = nonVirtualTopicPostRefs.get(targetKey);
    if (container && el) {
      const delta = el.getBoundingClientRect().top - container.getBoundingClientRect().top - 16;
      container.scrollTo({
        top: Math.max(0, container.scrollTop + delta),
        behavior: "smooth"
      });
    } else if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
}

function dismissTrendJumpNotice() {
  if (trendJumpNoticeTimer) {
    clearTimeout(trendJumpNoticeTimer);
    trendJumpNoticeTimer = null;
  }
  trendJumpNotice.value = null;
}

function setTopicPostsSortOrder(order: "views" | "desc" | "asc") {
  topicPostsSortOrder.value = order;
  dismissTrendJumpNotice();
  if (order === "views") {
    selectedTrendBucket.value = null;
  }
  if (inspectedTopic.value?.isRemote && inspectedTopic.value.remoteClusterId != null) {
    void loadRemoteTopicPosts(inspectedTopic.value);
  }
}

function switchToTimeSortAndJump() {
  const pendingPoint = trendJumpNotice.value?.point || null;
  setTopicPostsSortOrder("desc");
  if (pendingPoint) {
    nextTick(() => {
      handleClusterTrendBarClick(pendingPoint);
    });
  }
}

function handleClusterTrendBarClick(point: ClusterTopicTrendPoint) {
  if (!point || point.posts <= 0) return;

  if (topicPostsSortOrder.value === "views") {
    selectedTrendBucket.value = null;
    if (trendJumpNoticeTimer) {
      clearTimeout(trendJumpNoticeTimer);
      trendJumpNoticeTimer = null;
    }
    trendJumpNotice.value = { point };
    trendJumpNoticeTimer = setTimeout(() => {
      trendJumpNotice.value = null;
      trendJumpNoticeTimer = null;
    }, 6500);
    return;
  }

  dismissTrendJumpNotice();
  const posts = sortedInspectedTopicPosts.value;
  if (posts.length === 0) return;

  const keySet = new Set<string>(point.postKeys || []);
  let targetIdx = posts.findIndex((p) => keySet.has(getTopicPostStableKey(p)));

  // Fallback by timestamp range if keySet did not directly match
  if (targetIdx < 0) {
    targetIdx = posts.findIndex((p) => {
      const ts = extractPostTrendTimestamp(p);
      return ts >= point.timestamp && ts < point.endTimestamp;
    });
    if (targetIdx >= 0) {
      for (const p of posts) {
        const ts = extractPostTrendTimestamp(p);
        if (ts >= point.timestamp && ts < point.endTimestamp) {
          keySet.add(getTopicPostStableKey(p));
        }
      }
    }
  }

  if (targetIdx < 0) return;

  selectedTrendBucket.value = {
    timestamp: point.timestamp,
    endTimestamp: point.endTimestamp,
    label: point.fullDateLabel || point.timeLabel,
    postKeys: keySet
  };

  scrollToTopicPostIndex(targetIdx);
}

function jumpToSelectedTrendBucket() {
  if (!selectedTrendBucket.value || topicPostsSortOrder.value === "views") return;
  const keySet = selectedTrendBucket.value.postKeys;
  const idx = sortedInspectedTopicPosts.value.findIndex((p) =>
    keySet.has(getTopicPostStableKey(p))
  );
  if (idx >= 0) {
    scrollToTopicPostIndex(idx);
  }
}

function clearSelectedTrendBucket() {
  selectedTrendBucket.value = null;
}

watch(
  () => inspectedTopic.value?.id,
  () => {
    selectedTrendBucket.value = null;
    dismissTrendJumpNotice();
  }
);

// Incremental computing debounce & pending state
let debounceTimer: any = null;
let maxWaitTimer: any = null;
let countdownInterval: any = null;
let pendingSyncAfterCompute = false;
const isRecalculationPending = ref(false);
const pendingCountdownSeconds = ref(0);
const pendingBatchesCount = ref(0);
const DEBOUNCE_DELAY_MS = 10000; // 10 seconds trailing debounce (triggered a little later when receiving new posts)
const MAX_WAIT_MS = 25000; // 25 seconds maximum wait boundary for continuous streams

// ---------------------------------------------------------------------------
// Computed properties
// ---------------------------------------------------------------------------

const availableDomains = computed(() => {
  if (!analysisResult.value) return [];
  const set = new Set<string>();
  for (const post of analysisResult.value.hotPosts) {
    if (post.linkPreview?.domain) {
      set.add(post.linkPreview.domain);
    }
  }
  return Array.from(set).sort();
});

const filteredDrillDownTopics = computed(() => {
  if (!analysisResult.value) return [];
  let list = analysisResult.value.hotTopics;
  const q = drillDownSearch.value.trim().toLowerCase();
  if (q) {
    list = list.filter(top =>
      top.title.toLowerCase().includes(q) ||
      top.summary.toLowerCase().includes(q) ||
      top.keywords.some(k => k.toLowerCase().includes(q)) ||
      top.channels.some(c => c.toLowerCase().includes(q))
    );
  }
  if (selectedDomainFilter.value) {
    list = list.filter(top => top.domains.includes(selectedDomainFilter.value));
  }
  if (selectedSentimentFilter.value) {
    list = list.filter(top => (top.sentiment || "neutral") === selectedSentimentFilter.value);
  }
  return list;
});

const filteredDrillDownPosts = computed(() => {
  if (!analysisResult.value) return [];
  let list = [...analysisResult.value.hotPosts];
  const q = drillDownSearch.value.trim().toLowerCase();
  if (q) {
    list = list.filter(p =>
      p.text.toLowerCase().includes(q) ||
      p.channelName.toLowerCase().includes(q) ||
      (p.linkPreview?.title && p.linkPreview.title.toLowerCase().includes(q)) ||
      (p.linkPreview?.domain && p.linkPreview.domain.toLowerCase().includes(q))
    );
  }
  if (selectedDomainFilter.value) {
    list = list.filter(p => p.linkPreview?.domain === selectedDomainFilter.value);
  }
  if (postSortOrder.value === "score") {
    list.sort((a, b) => b.qualityScore - a.qualityScore);
  } else if (postSortOrder.value === "date") {
    list.sort((a, b) => b.date - a.date);
  } else {
    list.sort((a, b) => b.views - a.views);
  }
  return list;
});

const filteredDrillDownChannels = computed(() => {
  if (!analysisResult.value) return [];
  let list = analysisResult.value.hotChannels;
  const q = drillDownSearch.value.trim().toLowerCase();
  if (q) {
    list = list.filter(ch =>
      ch.channelName.toLowerCase().includes(q) ||
      ch.title.toLowerCase().includes(q)
    );
  }
  return list;
});

// ---------------------------------------------------------------------------
// Computing Engine Execution
// ---------------------------------------------------------------------------

let activeAnalysisRunId = 0;
let activeAnalysisRunKey = "";

function abortRemoteRequests() {
  if (remoteAbortController) {
    remoteAbortController.abort();
    remoteAbortController = null;
  }
  if (remoteTopicPostsAbortController) {
    remoteTopicPostsAbortController.abort();
    remoteTopicPostsAbortController = null;
  }
}

async function ensureRemoteFoldersLoaded() {
  if (remoteFoldersLoaded.value) return;
  try {
    const status = await fetchRemoteHotsStatus();
    if (Array.isArray(status?.folders)) {
      remoteFolders.value = status.folders
        .filter((f) => f && typeof f.name === "string" && f.name.trim())
        .sort((a, b) => (b.count || 0) - (a.count || 0));
      remoteFoldersLoaded.value = true;
    }
  } catch {
    // Non-fatal: folders dropdown simply remains "All Folders"
  }
}

function stopRemoteAutoRefreshTimer() {
  if (remoteAutoRefreshInterval) {
    clearInterval(remoteAutoRefreshInterval);
    remoteAutoRefreshInterval = null;
  }
}

function startRemoteAutoRefreshTimer() {
  stopRemoteAutoRefreshTimer();
  if (!isRemoteTab.value) return;
  remoteAutoRefreshInterval = setInterval(() => {
    if (!isRemoteTab.value) {
      stopRemoteAutoRefreshTimer();
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
    void runRemoteAnalysis({ silent: true });
  }, REMOTE_AUTO_REFRESH_MS);
}

async function runRemoteAnalysis(options: { silent?: boolean } = {}) {
  const silent = Boolean(options.silent);

  if (silent) {
    if (!isRemoteTab.value || isComputing.value || isRemoteBackgroundRefreshing.value) {
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
  } else {
    if (remoteAbortController) {
      remoteAbortController.abort();
      remoteAbortController = null;
    }
  }

  const runId = ++activeAnalysisRunId;
  activeAnalysisRunKey = `remote:${selectedDateRange.value}`;
  const controller = new AbortController();
  remoteAbortController = controller;

  const targetRange = selectedDateRange.value;
  const timescale = mapDateRangeToRemoteTimescale(targetRange);

  if (silent) {
    isRemoteBackgroundRefreshing.value = true;
  } else {
    remoteError.value = "";
    needsNeuralModelDownload.value = null;
    isComputing.value = true;
    isTopicsComputing.value = true;
    computeProgress.value = {
      step: "scanning",
      percent: 35,
      message: t("listen.hots.remoteLoading") || "Fetching live clusters from remote computing center..."
    };

    if (!analysisResult.value?.isRemote || analysisResult.value.dateRange !== targetRange) {
      analysisResult.value = null;
    }
    startRemoteAutoRefreshTimer();
  }

  void ensureRemoteFoldersLoaded();

  try {
    const remoteRes = await fetchRemoteHots(
      timescale,
      {
        folder: remoteFolderFilter.value || undefined,
        topicType: remoteTopicTypeFilter.value || undefined,
        sentiment: remoteSentimentFilter.value || undefined,
        q: remoteSearchQuery.value.trim() || undefined,
        channelSort: remoteChannelSort.value
      },
      controller.signal
    );

    if (runId !== activeAnalysisRunId || !isRemoteTab.value) return;

    // Collect dynamically discovered topic types for filter dropdown
    if (Array.isArray(remoteRes.topics)) {
      const discovered = new Set(remoteSeenTopicTypes.value);
      for (const tp of remoteRes.topics) {
        const rawType = tp.topic_type || tp.analysis?.topic;
        if (rawType && typeof rawType === "string" && rawType.trim()) {
          discovered.add(rawType.trim().toLowerCase());
        }
      }
      remoteSeenTopicTypes.value = Array.from(discovered);
    }

    const transformed = transformRemoteHotsToAnalysisResult(remoteRes, targetRange);
    analysisResult.value = transformed;
    remoteError.value = "";
    lastRemoteFetchCompletedAt = Date.now();

    // Keep an open remote topic detail modal synchronized without discarding already-loaded full posts
    if (inspectedTopic.value?.isRemote && inspectedTopic.value.remoteClusterId != null) {
      const matched = transformed.hotTopics.find(
        (tp) => tp.remoteClusterId === inspectedTopic.value?.remoteClusterId
      );
      if (matched) {
        inspectedTopic.value = {
          ...matched,
          posts: inspectedTopic.value.remotePostsLoaded
            ? inspectedTopic.value.posts
            : matched.posts,
          remotePostsLoaded: inspectedTopic.value.remotePostsLoaded || matched.remotePostsLoaded,
        };
      }
    }

    if (!silent) {
      computeProgress.value = { step: "done", percent: 100, message: "" };
    }

    // Background-cache individual raw Telegram posts (`.raw_data`) into local IndexedDB without blocking render
    scheduleCacheRemoteRawPosts(remoteRes);
  } catch (err: any) {
    if (runId !== activeAnalysisRunId || err?.name === "AbortError") return;
    if (silent && analysisResult.value?.isRemote) {
      console.warn("Background remote hots refresh failed; keeping current view:", err);
      return;
    }
    console.error("Failed to fetch remote hots analysis:", err);
    remoteError.value =
      err?.message ||
      t("listen.hots.remoteFetchError") ||
      "Unable to load clusters from the remote computing service.";
    analysisResult.value = null;
  } finally {
    if (remoteAbortController === controller) {
      remoteAbortController = null;
    }
    if (silent) {
      isRemoteBackgroundRefreshing.value = false;
    }
    if (runId === activeAnalysisRunId) {
      if (!silent) {
        isComputing.value = false;
        isTopicsComputing.value = false;
      }
      activeAnalysisRunKey = "";
    }
  }
}

function scheduleCacheRemoteRawPosts(
  source: RemoteHotsResponse | RemoteHotsTopicPostsResponse | null | undefined
) {
  if (!source) return;
  const run = () => {
    void cacheRemoteHotsPostsToLocalDB(source, props.listenItems)
      .then((res) => {
        if (res.inserted > 0 || res.updated > 0) {
          // Ensure Local(Global) and Local(Chinese) reflect newly cached raw posts on next visit
          clearHotsAnalysisCache();
        }
      })
      .catch((err) => {
        console.warn("Background local post cache enrichment failed:", err);
      });
  };
  if (typeof window !== "undefined" && typeof (window as any).requestIdleCallback === "function") {
    (window as any).requestIdleCallback(run, { timeout: 1500 });
  } else {
    setTimeout(run, 0);
  }
}

async function loadRemoteTopicPosts(topic: HotTopicCluster) {
  if (!topic?.isRemote || topic.remoteClusterId == null) return;
  if (remoteTopicPostsAbortController) {
    remoteTopicPostsAbortController.abort();
    remoteTopicPostsAbortController = null;
  }

  const controller = new AbortController();
  remoteTopicPostsAbortController = controller;
  const targetTopicId = topic.id;
  const timescale = (topic.remoteTimescale ||
    mapDateRangeToRemoteTimescale(selectedDateRange.value)) as
    | "today"
    | "yesterday"
    | "3d"
    | "7d"
    | "30d";
  const apiSort: RemoteTopicPostsSort =
    topicPostsSortOrder.value === "views"
      ? "views"
      : topicPostsSortOrder.value === "asc"
        ? "time_asc"
        : "time_desc";

  isLoadingRemoteTopicPosts.value = true;
  remoteTopicPostsError.value = "";

  try {
    const res = await fetchRemoteTopicPosts(timescale, topic.remoteClusterId, {
      runId: topic.remoteRunId,
      sort: apiSort,
      signal: controller.signal
    });

    if (controller.signal.aborted || inspectedTopic.value?.id !== targetTopicId) return;

    const fullPosts = transformRemoteTopicPostsToHotPosts(res);
    if (fullPosts.length > 0) {
      seedRemoteTopicPostsCache(timescale, topic.remoteClusterId, fullPosts, {
        runId: topic.remoteRunId,
        returnedCount:
          typeof res.returned_count === "number" ? res.returned_count : fullPosts.length,
        expectedCount: Math.max(topic.postCount, fullPosts.length)
      });
    }
    if (fullPosts.length > 0 && inspectedTopic.value?.id === targetTopicId) {
      inspectedTopic.value = {
        ...inspectedTopic.value,
        posts: fullPosts,
        postCount: Math.max(inspectedTopic.value.postCount, fullPosts.length),
        remotePostsLoaded: true
      };
    }

    // Background-cache the cluster's full raw posts (`.raw_data`) into local IndexedDB
    scheduleCacheRemoteRawPosts(res);
  } catch (err: any) {
    if (err?.name === "AbortError" || inspectedTopic.value?.id !== targetTopicId) return;
    console.warn("Failed to load full remote topic posts:", err);
    remoteTopicPostsError.value =
      err?.message ||
      t("listen.hots.remoteTopicPostsError") ||
      "Showing sample posts only — failed to load full cluster posts.";
  } finally {
    if (remoteTopicPostsAbortController === controller) {
      remoteTopicPostsAbortController = null;
    }
    if (inspectedTopic.value?.id === targetTopicId) {
      isLoadingRemoteTopicPosts.value = false;
    }
  }
}

function handleRemoteFilterChange() {
  if (!isRemoteTab.value) return;
  inspectedTopic.value = null;
  inspectedPost.value = null;
  void runRemoteAnalysis();
}

function handleRemoteSearchInput() {
  if (!isRemoteTab.value) return;
  if (remoteSearchDebounceTimer) {
    clearTimeout(remoteSearchDebounceTimer);
  }
  remoteSearchDebounceTimer = setTimeout(() => {
    remoteSearchDebounceTimer = null;
    if (isRemoteTab.value) {
      void runRemoteAnalysis();
    }
  }, 350);
}

function resetRemoteFilters() {
  remoteFolderFilter.value = "";
  remoteTopicTypeFilter.value = "";
  remoteSentimentFilter.value = "";
  remoteChannelSort.value = "impact";
  remoteSearchQuery.value = "";
  if (remoteSearchDebounceTimer) {
    clearTimeout(remoteSearchDebounceTimer);
    remoteSearchDebounceTimer = null;
  }
  if (isRemoteTab.value) {
    void runRemoteAnalysis();
  }
}

async function handleTriggerRemoteRecompute() {
  if (isRemoteRecomputing.value || !isRemoteTab.value) return;
  isRemoteRecomputing.value = true;
  remoteRecomputeNotice.value = "";
  if (remoteRecomputeNoticeTimer) {
    clearTimeout(remoteRecomputeNoticeTimer);
    remoteRecomputeNoticeTimer = null;
  }

  try {
    const timescale = mapDateRangeToRemoteTimescale(selectedDateRange.value);
    await triggerRemoteHotsRecompute(timescale);
    remoteRecomputeNotice.value =
      t("listen.hots.remoteRecomputeQueued") ||
      "Remote recomputation triggered — refreshing latest results...";
    remoteRecomputeNoticeTimer = setTimeout(() => {
      remoteRecomputeNotice.value = "";
      remoteRecomputeNoticeTimer = null;
    }, 6000);
    setTimeout(() => {
      if (isRemoteTab.value) {
        void runRemoteAnalysis();
      }
    }, 1500);
  } catch (err: any) {
    remoteRecomputeNotice.value =
      err?.message ||
      t("listen.hots.remoteRecomputeFailed") ||
      "Failed to trigger remote recomputation.";
    remoteRecomputeNoticeTimer = setTimeout(() => {
      remoteRecomputeNotice.value = "";
      remoteRecomputeNoticeTimer = null;
    }, 6000);
  } finally {
    isRemoteRecomputing.value = false;
  }
}

async function runAnalysis(force: boolean = false, allowModelDownload: boolean = false) {
  if (isRemoteTab.value) {
    await runRemoteAnalysis();
    return;
  }

  abortRemoteRequests();
  remoteError.value = "";

  const targetRange = selectedDateRange.value;
  const activeLangScope = selectedLanguageScope.value;
  const activeMode = effectiveClusterMode.value;
  const activeSpamMode = spamFilterMode.value;
  const activeSpamSens = spamSensitivity.value;
  const runKey = `${targetRange}:${activeLangScope}:${activeMode}:${activeSpamMode}:${activeSpamSens}`;

  if (isComputing.value && !force && activeAnalysisRunKey === runKey) return;

  const runId = ++activeAnalysisRunId;
  activeAnalysisRunKey = runKey;

  const currentDayKey = getLocalCalendarDayKey();
  if (currentDayKey !== activeCalendarDayKey.value) {
    activeCalendarDayKey.value = currentDayKey;
    pruneStaleDayHotsCache(currentDayKey);
  }

  const cached = getCachedHotsAnalysis(
    targetRange,
    activeMode,
    activeSpamMode,
    activeSpamSens,
    activeLangScope
  );
  const existingIsSameWindow = Boolean(
    analysisResult.value &&
    !analysisResult.value.isRemote &&
    analysisResult.value.dateRange === targetRange &&
    (analysisResult.value.languageScope || "global") === activeLangScope &&
    (!isRelativeCalendarDateRange(targetRange) ||
      !analysisResult.value.computedAt ||
      getLocalCalendarDayKey(new Date(analysisResult.value.computedAt)) === currentDayKey)
  );
  const existingMatchesMode = Boolean(
    existingIsSameWindow &&
    analysisResult.value?.clusterModeUsed === activeMode &&
    (analysisResult.value?.spamFilterModeUsed ?? "local") === activeSpamMode
  );

  if (cached && !force) {
    analysisResult.value = cached;
    if (cached.hotTopics?.length && activeLangScope === "global") {
      evaluateFromHotsClusters(cached.hotTopics, cached.dateRange);
    }
  } else if (existingMatchesMode) {
    // Keep existing results for the same mode & date window on screen while refreshing progressively
  } else if (existingIsSameWindow && analysisResult.value) {
    // Keep Hot Posts / Hot Channels visible on mode switch, but clear mismatched-mode topics
    // so stale Rule topics never appear while Neural embeddings compute.
    analysisResult.value = {
      ...analysisResult.value,
      hotTopics: [],
      clusterModeUsed: undefined,
      isTopicsComputing: true
    };
  } else {
    analysisResult.value = null;
  }

  needsNeuralModelDownload.value = null;
  isComputing.value = true;
  isTopicsComputing.value = true;
  computeProgress.value = {
    step: "scanning",
    percent: 5,
    message: "Scanning IndexedDB posts cache in background..."
  };

  try {
    const bounds = getDateRangeBounds(targetRange);
    const cachedChannels = await getAllCachedPostsIndexedDB({
      dateRangeStart: bounds.start,
      dateRangeEnd: bounds.end,
      lightweightProjection: true
    });
    if (runId !== activeAnalysisRunId) return;

    if (cachedChannels.length === 0) {
      analysisResult.value = {
        dateRange: targetRange,
        languageScope: activeLangScope,
        timeWindow: { start: bounds.start, end: bounds.end },
        totalPostsAnalyzed: 0,
        filteredPostsCount: 0,
        meaninglessPostsCount: 0,
        spamPostsCount: 0,
        filteredSpamPosts: [],
        spamFilterModeUsed: activeSpamMode,
        substantivePostsCount: 0,
        totalChannelsScanned: 0,
        activeChannelsCount: 0,
        hotTopics: [],
        hotPosts: [],
        hotChannels: [],
        computedAt: Date.now(),
        clusterModeUsed: activeMode,
        isTopicsComputing: false
      };
      isTopicsComputing.value = false;
      return;
    }

    const syncInspectedTopic = (topics: HotTopicCluster[]) => {
      if (!inspectedTopic.value || topics.length === 0) return;
      const prevKeys = new Set(inspectedTopic.value.posts.map(p => p.key));
      const prevRepKey = inspectedTopic.value.representativePost?.key || inspectedTopic.value.posts[0]?.key;

      let bestMatch: HotTopicCluster | undefined;
      let bestOverlap = 0;
      let bestHasRep = false;

      for (const tp of topics) {
        let overlap = 0;
        let hasRep = false;
        for (const p of tp.posts) {
          if (prevKeys.has(p.key)) overlap++;
          if (prevRepKey && p.key === prevRepKey) hasRep = true;
        }
        if (
          overlap > bestOverlap ||
          (overlap > 0 && overlap === bestOverlap && hasRep && !bestHasRep)
        ) {
          bestOverlap = overlap;
          bestHasRep = hasRep;
          bestMatch = tp;
        }
      }

      if (bestMatch) {
        inspectedTopic.value = bestMatch;
        if (isNonChineseTitle(bestMatch.title) && (!bestMatch.titleZh || bestMatch.titleZh === bestMatch.title)) {
          void translateTopicTitlesOnDemand([bestMatch]);
        }
      }
    };

    const res = await computeListenHotsInBackground({
      cachedChannels,
      dateRange: targetRange,
      languageScope: activeLangScope,
      geminiApiKey: geminiApiKey.value,
      useAiMode: activeMode === "ai",
      clusterMode: activeMode,
      allowModelDownload,
      executorPreference: executorPreference.value,
      spamFilterMode: activeSpamMode,
      spamSensitivity: activeSpamSens,
      listenItems: props.listenItems,
      channelMetadataCache: props.channelMetadataCache,
      onProgress: p => {
        if (runId !== activeAnalysisRunId) return;
        computeProgress.value = p;
        if (
          p.step === "spam_filtering" ||
          p.step === "clustering" ||
          p.step === "ai_clustering" ||
          p.step === "embedding_download" ||
          p.step === "embedding"
        ) {
          isTopicsComputing.value = true;
        }
      },
      onNeedsModelDownload: info => {
        if (runId !== activeAnalysisRunId) return;
        needsNeuralModelDownload.value = info;
      },
      onPartialResult: partial => {
        if (runId !== activeAnalysisRunId) return;

        // Progressive UI: Show Hot Posts & Hot Channels immediately; in Neural mode only accept
        // progressive Neural topic batches (never overwrite with Rule-clustered topics).
        const keepComputingTopics = activeMode === "neural" || activeMode === "ai";
        const hasIncomingTopics = Array.isArray(partial.hotTopics) && partial.hotTopics.length > 0;
        const allowIncomingTopics =
          hasIncomingTopics &&
          (activeMode !== "neural" || partial.clusterModeUsed === "neural");

        const existingCanKeepTopics = Boolean(
          analysisResult.value &&
          analysisResult.value.dateRange === targetRange &&
          (analysisResult.value.languageScope || "global") === activeLangScope &&
          analysisResult.value.clusterModeUsed === activeMode
        );
        const nextTopics = allowIncomingTopics
          ? partial.hotTopics!
          : existingCanKeepTopics
            ? analysisResult.value!.hotTopics
            : [];
        const nextClusterModeUsed = allowIncomingTopics
          ? (partial.clusterModeUsed || activeMode)
          : existingCanKeepTopics
            ? analysisResult.value!.clusterModeUsed
            : undefined;

        if (!analysisResult.value) {
          analysisResult.value = {
            dateRange: targetRange,
            languageScope: activeLangScope,
            timeWindow: { start: bounds.start, end: bounds.end },
            totalPostsAnalyzed: partial.totalPostsAnalyzed,
            filteredPostsCount: partial.filteredPostsCount,
            meaninglessPostsCount: partial.meaninglessPostsCount || 0,
            spamPostsCount: partial.spamPostsCount || 0,
            filteredSpamPosts: partial.filteredSpamPosts || [],
            spamFilterModeUsed: activeSpamMode,
            substantivePostsCount: partial.substantivePostsCount || 0,
            totalChannelsScanned: partial.totalChannelsScanned,
            activeChannelsCount: partial.activeChannelsCount,
            hotTopics: nextTopics,
            hotPosts: partial.hotPosts,
            hotChannels: partial.hotChannels,
            computedAt: Date.now(),
            clusterModeUsed: nextClusterModeUsed,
            isTopicsComputing: keepComputingTopics
          };
        } else {
          analysisResult.value = {
            ...analysisResult.value,
            dateRange: targetRange,
            languageScope: activeLangScope,
            timeWindow: { start: bounds.start, end: bounds.end },
            totalPostsAnalyzed: partial.totalPostsAnalyzed,
            filteredPostsCount: partial.filteredPostsCount,
            meaninglessPostsCount: partial.meaninglessPostsCount ?? analysisResult.value.meaninglessPostsCount ?? 0,
            spamPostsCount: partial.spamPostsCount ?? analysisResult.value.spamPostsCount ?? 0,
            filteredSpamPosts: partial.filteredSpamPosts ?? analysisResult.value.filteredSpamPosts ?? [],
            spamFilterModeUsed: activeSpamMode,
            substantivePostsCount: partial.substantivePostsCount ?? analysisResult.value.substantivePostsCount ?? 0,
            totalChannelsScanned: partial.totalChannelsScanned,
            activeChannelsCount: partial.activeChannelsCount,
            hotTopics: nextTopics,
            hotPosts: partial.hotPosts,
            hotChannels: partial.hotChannels,
            clusterModeUsed: nextClusterModeUsed,
            isTopicsComputing: keepComputingTopics
          };
        }

        if (allowIncomingTopics) {
          syncInspectedTopic(nextTopics);
        }
      }
    });

    if (runId !== activeAnalysisRunId) return;

    analysisResult.value = res;
    syncInspectedTopic(res.hotTopics);
    if (res.hotTopics?.length && activeLangScope === "global") {
      evaluateFromHotsClusters(res.hotTopics, res.dateRange);
    }

    if (res.clusterModeUsed === "neural") {
      refreshNeuralCacheStatus();
    }
  } catch (err) {
    if (runId !== activeAnalysisRunId || (err as { name?: string })?.name === "AbortError") {
      return;
    }
    console.error("Failed to run listen hots analysis in background:", err);
  } finally {
    if (runId === activeAnalysisRunId) {
      isComputing.value = false;
      isTopicsComputing.value = false;
      activeAnalysisRunKey = "";
      if (pendingSyncAfterCompute) {
        pendingSyncAfterCompute = false;
        scheduleDeferredRecalculation();
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Channel Metadata Cache Helper
// ---------------------------------------------------------------------------
const localChannelMetaMap = ref<Record<string, any>>({});
const fetchingChannelsSet = new Set<string>();

function getChannelMeta(username: string): any {
  if (!username) return undefined;
  const clean = username.replace(/^@/, "");
  if (props.channelMetadataCache?.[clean]) {
    return props.channelMetadataCache[clean];
  }
  if (localChannelMetaMap.value[clean]) {
    return localChannelMetaMap.value[clean];
  }

  fetchChannelMetadataAsync(clean);
  return undefined;
}

async function fetchChannelMetadataAsync(cleanUsername: string) {
  if (!cleanUsername || fetchingChannelsSet.has(cleanUsername)) return;
  fetchingChannelsSet.add(cleanUsername);

  try {
    let metaRes = await fetch(`https://i.gogingko.net/api/v1/v/telegram-channel/${cleanUsername}`);
    if (metaRes.status === 404 && cleanUsername.startsWith("-100")) {
      metaRes = await fetch(`https://i.gogingko.net/api/v1/v/telegram-channel/${cleanUsername.slice(4)}`);
    }
    if (metaRes.ok) {
      const data = await metaRes.json();
      localChannelMetaMap.value[cleanUsername] = data;
      if (props.channelMetadataCache) {
        props.channelMetadataCache[cleanUsername] = data;
      }
    }
  } catch (err) {
    console.warn("Channel meta fetch failed for", cleanUsername, err);
  } finally {
    fetchingChannelsSet.delete(cleanUsername);
  }
}

function handleDateRangeChange(range: HotsDateRange) {
  clearPendingRecalculation();
  dismissDayRolloverNotice();
  const currentDayKey = getLocalCalendarDayKey();
  const dayChanged = currentDayKey !== activeCalendarDayKey.value;
  if (dayChanged) {
    activeCalendarDayKey.value = currentDayKey;
    clearHotsAnalysisCache();
    scheduleNextMidnightCheck();
  }
  selectedDateRange.value = range;
  localStorage.setItem(DATE_RANGE_STORAGE_KEY, range);
  localStorage.setItem(DATE_RANGE_DAY_STORAGE_KEY, currentDayKey);
  runAnalysis(dayChanged);
}

function handleTabScopeChange(scope: HotsDashboardTab) {
  if (selectedTabScope.value === scope) return;
  clearPendingRecalculation();
  abortRemoteRequests();
  remoteError.value = "";
  remoteTopicPostsError.value = "";
  isLoadingRemoteTopicPosts.value = false;
  if (scope === "remote") {
    // Cancel any active local neural worker when switching to Remote
    abortHotsEmbedWorker();
  } else {
    stopRemoteAutoRefreshTimer();
  }
  selectedTabScope.value = scope;
  localStorage.setItem(TAB_SCOPE_STORAGE_KEY, scope);
  inspectedTopic.value = null;
  inspectedPost.value = null;
  needsNeuralModelDownload.value = null;
  if (scope === "remote") {
    startRemoteAutoRefreshTimer();
  }
  runAnalysis();
}

function selectClusterMode(mode: HotsClusterMode) {
  if (mode === "ai" && !serverHasGemini.value && !geminiApiKey.value) {
    apiKeyInput.value = "";
    isApiKeyModalOpen.value = true;
    return;
  }
  if (selectedClusterMode.value === mode) return;
  clearPendingRecalculation();
  selectedClusterMode.value = mode;
  localStorage.setItem("listen_hots_cluster_mode", mode);
  localStorage.setItem("listen_hots_ai_mode", mode === "ai" ? "true" : "false");
  needsNeuralModelDownload.value = null;
  runAnalysis();
}

function downloadAndRefineNeural() {
  needsNeuralModelDownload.value = null;
  runAnalysis(true, true);
}

function abortNeuralTask() {
  activeAnalysisRunId++;
  activeAnalysisRunKey = "";
  abortHotsEmbedWorker();
  isWarmingUpModel.value = false;
  isTopicsComputing.value = false;
  isComputing.value = false;
}

async function openEmbedCacheModal() {
  embedActionFeedback.value = "";
  isEmbedCacheModalOpen.value = true;
  await refreshNeuralCacheStatus();
}

function handleExecutorChange(pref: HotsEmbedExecutorPreference) {
  executorPreference.value = pref;
  localStorage.setItem("listen_hots_embed_executor", pref);
}

async function handleWarmupEmbedModel() {
  if (isWarmingUpModel.value) return;
  isWarmingUpModel.value = true;
  embedActionFeedback.value = "";
  try {
    const res = await warmupHotsEmbedModel(executorPreference.value, p => {
      computeProgress.value = p;
    });
    await refreshNeuralCacheStatus();
    needsNeuralModelDownload.value = null;
    embedActionFeedback.value = `Model ready via ${res.provider.toUpperCase()}.`;
    if (selectedClusterMode.value === "neural") {
      runAnalysis(true, true);
    }
  } catch (err: any) {
    embedActionFeedback.value = err?.message || "Model download failed.";
  } finally {
    isWarmingUpModel.value = false;
  }
}

async function handleClearEmbedCache() {
  if (isClearingEmbedCache.value) return;
  isClearingEmbedCache.value = true;
  embedActionFeedback.value = "";
  try {
    await clearHotsEmbedAndVectorCache();
    await refreshNeuralCacheStatus();
    needsNeuralModelDownload.value = null;
    embedActionFeedback.value = t("listen.hots.embedCacheCleared") || "Local model & vector caches cleared.";
    if (selectedClusterMode.value === "neural") {
      runAnalysis(true, false);
    }
  } catch (err: any) {
    embedActionFeedback.value = err?.message || "Failed clearing cache.";
  } finally {
    isClearingEmbedCache.value = false;
  }
}

function saveApiKey() {
  const trimmed = apiKeyInput.value.trim();
  if (!trimmed) {
    geminiApiKey.value = "";
    localStorage.removeItem("gemini_api_key");
    selectedClusterMode.value = "neural";
    localStorage.setItem("listen_hots_cluster_mode", "neural");
    localStorage.setItem("listen_hots_ai_mode", "false");
    apiKeyFeedback.value = "Gemini key removed. Reverting to local neural clustering.";
    setTimeout(() => {
      isApiKeyModalOpen.value = false;
      apiKeyFeedback.value = "";
      runAnalysis();
    }, 800);
    return;
  }

  geminiApiKey.value = trimmed;
  localStorage.setItem("gemini_api_key", trimmed);
  selectedClusterMode.value = "ai";
  localStorage.setItem("listen_hots_cluster_mode", "ai");
  localStorage.setItem("listen_hots_ai_mode", "true");
  apiKeyFeedback.value = "Key saved! AI-powered clustering enabled with Gemini 3.1 Flash Lite.";
  setTimeout(() => {
    isApiKeyModalOpen.value = false;
    apiKeyFeedback.value = "";
    runAnalysis();
  }, 900);
}

// ---------------------------------------------------------------------------
// Modal & Inspection Handlers
// ---------------------------------------------------------------------------

function openDrillDown(tab: "topics" | "posts" | "channels") {
  drillDownTab.value = tab;
  drillDownSearch.value = "";
  selectedDomainFilter.value = "";
  selectedSentimentFilter.value = "";
  isDrillDownOpen.value = true;
}

function selectInspectedTopic(topic: HotTopicCluster) {
  inspectedTopic.value = topic;
  selectedTrendBucket.value = null;
  dismissTrendJumpNotice();
  remoteTopicPostsError.value = "";
  isLoadingRemoteTopicPosts.value = false;
  nonVirtualTopicPostRefs.clear();
  nextTick(() => {
    if (drillDownScrollRef.value) {
      drillDownScrollRef.value.scrollTop = 0;
    }
  });
  if (topic.isRemote && topic.remoteClusterId != null) {
    void loadRemoteTopicPosts(topic);
    return;
  }
  if (isNonChineseTitle(topic.title) && (!topic.titleZh || topic.titleZh === topic.title)) {
    void translateTopicTitlesOnDemand([topic]);
  }
}

function inspectTopic(topic: HotTopicCluster) {
  selectInspectedTopic(topic);
  openDrillDown("topics");
}

let lastHandledInspectClusterNonce = 0;

function tryHandleInspectClusterRequest() {
  const req = props.inspectClusterRequest;
  if (!req || req.nonce === lastHandledInspectClusterNonce) return;
  if (!analysisResult.value || isTopicsComputing.value) return;

  const topics = analysisResult.value.hotTopics || [];
  const normReqTitle = (req.title || "").trim().toLowerCase();
  const matched =
    (req.clusterId ? topics.find((tp) => tp.id === req.clusterId) : undefined) ||
    (normReqTitle
      ? topics.find(
          (tp) =>
            (tp.title || "").trim().toLowerCase() === normReqTitle ||
            (tp.titleZh || "").trim().toLowerCase() === normReqTitle
        )
      : undefined);

  lastHandledInspectClusterNonce = req.nonce;
  if (matched) {
    inspectTopic(matched);
  } else {
    emit("inspect-cluster-miss", req);
  }
}

watch(
  [() => props.inspectClusterRequest?.nonce, () => analysisResult.value, () => isTopicsComputing.value],
  () => {
    tryHandleInspectClusterRequest();
  },
  { immediate: true }
);

function inspectPost(post: HotPostItem) {
  inspectedPost.value = post;
}

function handleChannelClick(channelUsername: string, channelId?: string) {
  if (!channelUsername && !channelId) return;
  emit("select-channel", channelUsername || channelId || "", channelId);
  isDrillDownOpen.value = false;
  inspectedPost.value = null;
}

function handlePostJump(post: HotPostItem) {
  emit("open-post", {
    channelId: post.channelId,
    postId: post.id,
    postUrl: post.url
  });
  isDrillDownOpen.value = false;
  inspectedPost.value = null;
}

// ---------------------------------------------------------------------------
// Helpers: Formatting
// ---------------------------------------------------------------------------

function formatNumber(num: number): string {
  if (num >= 1_000_000) {
    return (num / 1_000_000).toFixed(1) + "M";
  }
  if (num >= 10_000) {
    return (num / 1_000).toFixed(1) + "K";
  }
  return num.toLocaleString();
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
}

function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return "";
  const diff = Date.now() - timestamp;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function getTagBadgeClass(type: string): string {
  switch (type) {
    case 'person':
      return 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200/60 dark:border-blue-800/60';
    case 'entity':
      return 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-purple-200/60 dark:border-purple-800/60';
    case 'fact':
      return 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200/60 dark:border-emerald-800/60';
    case 'option':
      return 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200/60 dark:border-amber-800/60';
    case 'keyword':
    default:
      return 'bg-gray-100 dark:bg-gray-700/60 text-gray-700 dark:text-gray-300 border-gray-200/60 dark:border-gray-600/60';
  }
}

function getSentimentBadgeClass(sentiment?: TopicSentimentLabel): string {
  switch (sentiment) {
    case 'positive':
      return 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/60';
    case 'negative':
      return 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200/80 dark:border-rose-800/60';
    case 'neutral':
    default:
      return 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-slate-200/80 dark:border-slate-700/70';
  }
}

function getSentimentLabel(sentiment?: TopicSentimentLabel): string {
  switch (sentiment) {
    case 'positive':
      return t('listen.hots.sentimentPositive') || 'Positive';
    case 'negative':
      return t('listen.hots.sentimentNegative') || 'Negative';
    case 'neutral':
    default:
      return t('listen.hots.sentimentNeutral') || 'Neutral';
  }
}

function getSentimentTooltip(topic: HotTopicCluster): string {
  const label = getSentimentLabel(topic.sentiment);
  const score = typeof topic.sentimentScore === 'number'
    ? ` (${topic.sentimentScore > 0 ? '+' : ''}${topic.sentimentScore.toFixed(2)})`
    : '';
  const b = topic.sentimentBreakdown;
  if (b) {
    return `${t('listen.hots.sentimentLabel') || 'Sentiment'}: ${label}${score} · ${b.positive} ${t('listen.hots.sentimentPositive') || 'Positive'}, ${b.neutral} ${t('listen.hots.sentimentNeutral') || 'Neutral'}, ${b.negative} ${t('listen.hots.sentimentNegative') || 'Negative'}`;
  }
  return `${t('listen.hots.sentimentLabel') || 'Sentiment'}: ${label}${score}`;
}

// ---------------------------------------------------------------------------
// Lifecycle & Reactive Watchers (Incremental Computing & Smart Date Filtering)
// ---------------------------------------------------------------------------

function doesSyncEventMatchDateRange(event: ListenDbSyncPayload | undefined, range: HotsDateRange): boolean {
  if (!event) return true; // Fallback to safe trigger if event details omitted
  if (range === 'all') return true;
  if (event.count === 0) return false;

  // If min and max post timestamp are both 0 (no timestamps found), allow to be safe
  if (event.minPostTimestamp === 0 && event.maxPostTimestamp === 0) return true;

  const bounds = getDateRangeBounds(range);
  // Perform check on the received posts' date to filter out unmatched posts with respect to current date range selector
  if (event.maxPostTimestamp < bounds.start || event.minPostTimestamp > bounds.end) {
    return false;
  }
  return true;
}

function clearPendingRecalculation() {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (maxWaitTimer) {
    clearTimeout(maxWaitTimer);
    maxWaitTimer = null;
  }
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
  pendingSyncAfterCompute = false;
  isRecalculationPending.value = false;
  pendingCountdownSeconds.value = 0;
  pendingBatchesCount.value = 0;
}

function scheduleNextMidnightCheck() {
  if (midnightTimer) {
    clearTimeout(midnightTimer);
    midnightTimer = null;
  }
  const now = new Date();
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    1,
    0
  ).getTime();
  const delayMs = Math.max(1000, Math.min(nextMidnight - now.getTime(), 24 * 60 * 60 * 1000));
  midnightTimer = setTimeout(() => {
    midnightTimer = null;
    checkAndHandleCalendarDayChange();
    scheduleNextMidnightCheck();
  }, delayMs);
}

/**
 * Detects whether wall-clock local calendar date has moved forward since the page was opened
 * or since the current relative date-range analysis was computed.
 * When detected, resets relative filters (Today / Yesterday / Last 3 Days / Last Week) back to
 * Today, clears stale day caches, and forces a fresh hot-topic recalculation.
 */
function checkAndHandleCalendarDayChange(): boolean {
  const currentDayKey = getLocalCalendarDayKey();
  const resultComputedDayKey =
    analysisResult.value?.computedAt
      ? getLocalCalendarDayKey(new Date(analysisResult.value.computedAt))
      : null;

  const isStaleRelativeResult =
    isRelativeCalendarDateRange(selectedDateRange.value) &&
    resultComputedDayKey !== null &&
    resultComputedDayKey !== currentDayKey;

  if (currentDayKey === activeCalendarDayKey.value && !isStaleRelativeResult) {
    return false;
  }

  activeCalendarDayKey.value = currentDayKey;
  clearHotsAnalysisCache();
  clearPendingRecalculation();
  scheduleNextMidnightCheck();

  if (isRelativeCalendarDateRange(selectedDateRange.value)) {
    selectedDateRange.value = "today";
    localStorage.setItem(DATE_RANGE_STORAGE_KEY, "today");
    localStorage.setItem(DATE_RANGE_DAY_STORAGE_KEY, currentDayKey);
    inspectedTopic.value = null;
    inspectedPost.value = null;
    analysisResult.value = null;
    showDayRolloverNotice(formatHotsDateRangeSummary("today"));
    runAnalysis(true);
    return true;
  }

  localStorage.setItem(DATE_RANGE_DAY_STORAGE_KEY, currentDayKey);
  return false;
}

function handleWindowResumeOrFocus() {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return;
  }
  if (checkAndHandleCalendarDayChange()) {
    return;
  }
  if (isRemoteTab.value && Date.now() - lastRemoteFetchCompletedAt >= REMOTE_AUTO_REFRESH_MS) {
    void runRemoteAnalysis({ silent: true });
  }
}

function triggerImmediateRecalculation() {
  clearPendingRecalculation();
  if (checkAndHandleCalendarDayChange()) {
    return;
  }
  runAnalysis(true);
}

function scheduleDeferredRecalculation() {
  isRecalculationPending.value = true;
  pendingBatchesCount.value++;

  // Never preempt/abort an active clustering loop for passive background sync batches.
  // Queue a single coalesced follow-up pass to run cleanly after the current loop completes.
  if (isComputing.value) {
    pendingSyncAfterCompute = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (maxWaitTimer) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
    return;
  }

  pendingCountdownSeconds.value = Math.round(DEBOUNCE_DELAY_MS / 1000);

  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  // Trailing debounce timer (triggered a little later when receiving new posts)
  debounceTimer = setTimeout(() => {
    executePendingRecalculation();
  }, DEBOUNCE_DELAY_MS);

  // Leading max-wait boundary timer
  if (!maxWaitTimer) {
    maxWaitTimer = setTimeout(() => {
      executePendingRecalculation();
    }, MAX_WAIT_MS);
  }

  // Countdown timer interval for live UI feedback
  if (!countdownInterval) {
    countdownInterval = setInterval(() => {
      if (pendingCountdownSeconds.value > 1) {
        pendingCountdownSeconds.value--;
      }
    }, 1000);
  }
}

function executePendingRecalculation() {
  if (isComputing.value) {
    pendingSyncAfterCompute = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (maxWaitTimer) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
    return;
  }
  clearPendingRecalculation();
  if (checkAndHandleCalendarDayChange()) {
    return;
  }
  clearHotsAnalysisCache();
  runAnalysis(true);
}

// Watch for background database updates from listen sync with date range filtering & extended debounce
watch(
  () => props.lastDbSyncEvent,
  (syncEvent) => {
    if (!syncEvent || isRemoteTab.value) return;

    // Detect day rollover before checking date bounds so incoming posts for the new day aren't discarded
    if (checkAndHandleCalendarDayChange()) {
      return;
    }

    // Perform check on the received posts' date to filter out unmatched posts with respect to current date range
    if (!doesSyncEventMatchDateRange(syncEvent, selectedDateRange.value)) {
      // Discard event: new posts do not fall within the active date range
      return;
    }

    // Trigger calculation later when receiving new fetched posts
    scheduleDeferredRecalculation();
  }
);

// Fallback watch for direct timestamp updates if lastDbSyncEvent wasn't provided
watch(
  () => props.lastDbUpdate,
  (newVal) => {
    if (!newVal || props.lastDbSyncEvent || isRemoteTab.value) return;
    if (checkAndHandleCalendarDayChange()) {
      return;
    }
    scheduleDeferredRecalculation();
  }
);

onMounted(() => {
  checkServerGeminiStatus();
  refreshNeuralCacheStatus();
  scheduleNextMidnightCheck();

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleWindowResumeOrFocus);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("focus", handleWindowResumeOrFocus);
    window.addEventListener("pageshow", handleWindowResumeOrFocus);
  }
  // 60s wall-clock heartbeat catches OS sleep/wake and throttled timers across days
  dayCheckInterval = setInterval(() => {
    checkAndHandleCalendarDayChange();
  }, 60_000);

  if (isRemoteTab.value) {
    startRemoteAutoRefreshTimer();
  }

  if (initialDateRolloverReset) {
    showDayRolloverNotice(formatHotsDateRangeSummary("today"));
  }

  // Instant restore from day-validated in-memory cache if available (0ms render time; never for Remote tab)
  const cached =
    initialDateRolloverReset || isRemoteTab.value
      ? undefined
      : getCachedHotsAnalysis(
          selectedDateRange.value,
          effectiveClusterMode.value,
          spamFilterMode.value,
          spamSensitivity.value,
          selectedLanguageScope.value
        );
  if (cached) {
    analysisResult.value = cached;
    if (cached.hotTopics?.length && selectedLanguageScope.value === "global") {
      evaluateFromHotsClusters(cached.hotTopics, cached.dateRange);
    }
  }

  const shouldForceInitial = initialDateRolloverReset;
  initialDateRolloverReset = false;

  // Defer background computing slightly so main UI paint completes without any frame drops
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      setTimeout(() => {
        runAnalysis(shouldForceInitial);
      }, 50);
    });
  } else {
    setTimeout(() => {
      runAnalysis(shouldForceInitial);
    }, 50);
  }
});

// Lazy on-the-fly title translation for tail topics scrolled into view in Drill-Down Modal
const drillDownScrollRef = ref<HTMLElement | null>(null);
let topicTranslateObserver: IntersectionObserver | null = null;
let lazyTranslateTimer: ReturnType<typeof setTimeout> | null = null;
const pendingLazyTopicsMap = new Map<string, HotTopicCluster>();
let isFlushingLazyTranslations = false;

async function flushLazyTitleTranslations() {
  if (isFlushingLazyTranslations || pendingLazyTopicsMap.size === 0) return;
  isFlushingLazyTranslations = true;
  try {
    while (pendingLazyTopicsMap.size > 0) {
      const batch = Array.from(pendingLazyTopicsMap.values()).slice(0, 10);
      for (const item of batch) {
        pendingLazyTopicsMap.delete(item.id);
      }
      await translateTopicTitlesOnDemand(batch);
    }
  } finally {
    isFlushingLazyTranslations = false;
  }
}

function enqueueLazyTopicTranslation(topic: HotTopicCluster) {
  if (!isNonChineseTitle(topic.title)) return;
  if (topic.titleZh && topic.titleZh !== topic.title) return;
  const dedupeKey = `${topic.id}::${topic.title}`;
  if (pendingLazyTopicsMap.has(dedupeKey)) return;
  pendingLazyTopicsMap.set(dedupeKey, topic);

  if (lazyTranslateTimer) clearTimeout(lazyTranslateTimer);
  lazyTranslateTimer = setTimeout(() => {
    lazyTranslateTimer = null;
    void flushLazyTitleTranslations();
  }, 150);
}

function cleanupTopicTranslateObserver() {
  if (topicTranslateObserver) {
    topicTranslateObserver.disconnect();
    topicTranslateObserver = null;
  }
}

function setupDrillDownTopicObserver() {
  cleanupTopicTranslateObserver();
  if (
    !isDrillDownOpen.value ||
    drillDownTab.value !== "topics" ||
    inspectedTopic.value ||
    !drillDownScrollRef.value ||
    typeof IntersectionObserver === "undefined"
  ) {
    return;
  }

  const topicsById = new Map<string, HotTopicCluster>();
  for (const tp of filteredDrillDownTopics.value) {
    topicsById.set(tp.id, tp);
  }

  topicTranslateObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target as HTMLElement;
        const topicId = el.dataset.topicId;
        topicTranslateObserver?.unobserve(el);
        if (!topicId) continue;
        const topic = topicsById.get(topicId);
        if (topic) {
          enqueueLazyTopicTranslation(topic);
        }
      }
    },
    {
      root: drillDownScrollRef.value,
      rootMargin: "180px 0px",
      threshold: 0.01
    }
  );

  const cards = drillDownScrollRef.value.querySelectorAll<HTMLElement>("[data-topic-id]");
  cards.forEach((card) => topicTranslateObserver?.observe(card));
}

watch(
  [isDrillDownOpen, drillDownTab, () => inspectedTopic.value, () => filteredDrillDownTopics.value],
  async () => {
    if (!isDrillDownOpen.value) {
      cleanupTopicTranslateObserver();
      return;
    }
    await nextTick();
    setupDrillDownTopicObserver();
  }
);

onUnmounted(() => {
  clearPendingRecalculation();
  stopRemoteAutoRefreshTimer();
  abortRemoteRequests();
  cleanupTopicTranslateObserver();
  dismissDayRolloverNotice();
  dismissTrendJumpNotice();
  if (remoteSearchDebounceTimer) {
    clearTimeout(remoteSearchDebounceTimer);
    remoteSearchDebounceTimer = null;
  }
  if (remoteRecomputeNoticeTimer) {
    clearTimeout(remoteRecomputeNoticeTimer);
    remoteRecomputeNoticeTimer = null;
  }
  if (midnightTimer) {
    clearTimeout(midnightTimer);
    midnightTimer = null;
  }
  if (dayCheckInterval) {
    clearInterval(dayCheckInterval);
    dayCheckInterval = null;
  }
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleWindowResumeOrFocus);
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("focus", handleWindowResumeOrFocus);
    window.removeEventListener("pageshow", handleWindowResumeOrFocus);
  }
  if (lazyTranslateTimer) {
    clearTimeout(lazyTranslateTimer);
    lazyTranslateTimer = null;
  }
});
</script>

<template>
  <div class="space-y-6 w-full max-w-full">
    <!-- Top Executive Control Strip -->
    <div class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200/80 dark:border-gray-700/80 shadow-sm p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
      <!-- Left: Header info & Date Ranges -->
      <div class="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4 flex-wrap min-w-0">
        <div class="flex items-center gap-2.5">
          <div class="h-9 w-9 rounded-2xl bg-gradient-to-tr from-amber-500/20 to-orange-500/20 border border-amber-300/60 dark:border-amber-700/60 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
            <Flame class="h-5 w-5" />
          </div>
          <div>
            <h3 class="text-base sm:text-lg font-black text-gray-900 dark:text-white tracking-tight">
              {{ t('listen.hots.title') || 'Hot Intelligence & Trends' }}
            </h3>
            <div class="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 flex-wrap">
              <span v-if="analysisResult && analysisResult.isRemote" class="flex items-center gap-1.5 font-mono tabular-nums flex-wrap">
                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 font-bold border border-sky-200/70 dark:border-sky-800/70">
                  <Cloud class="h-3 w-3 shrink-0" />
                  {{ formatNumber(analysisResult.filteredPostsCount) }} {{ t('listen.hots.remoteCleanPosts') || 'clean posts' }}
                </span>
                <span class="text-gray-400 dark:text-gray-500">/</span>
                <span class="text-gray-600 dark:text-gray-300 font-medium">
                  {{ formatNumber(analysisResult.totalPostsAnalyzed) }} {{ t('listen.hots.remoteTotalPosts') || 'total' }}
                </span>
                <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
                <span>{{ formatNumber(analysisResult.activeChannelsCount) }} {{ t('listen.hots.channelsInvolved') || 'channels' }}</span>
                <template v-if="analysisResult.computedAt">
                  <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
                  <span>{{ formatRelativeTime(analysisResult.computedAt) }}</span>
                </template>
              </span>
              <span v-else-if="analysisResult" class="flex items-center gap-1.5 font-mono tabular-nums flex-wrap">
                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-teal-50 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300 font-bold border border-teal-200/70 dark:border-teal-800/70">
                  {{ formatNumber(analysisResult.filteredPostsCount) }} in range
                </span>
                <span
                  v-if="analysisResult.meaninglessPostsCount != null"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 font-medium border border-amber-200/60 dark:border-amber-800/60"
                  :title="'Filtered out media-only or short text posts'"
                >
                  <span class="inline-block w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                  {{ formatNumber(analysisResult.meaninglessPostsCount) }} meaningless filtered
                </span>
                <button
                  v-if="spamFilterMode !== 'off' && (analysisResult.spamPostsCount || 0) > 0"
                  type="button"
                  @click="isSpamModalOpen = true"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 font-medium border border-rose-200/70 dark:border-rose-800/60 transition-colors cursor-pointer"
                  :title="t('listen.hots.spamFilteredBadgeTooltip') || 'Inspect or restore posts filtered as spam before clustering'"
                >
                  <ShieldAlert class="h-3 w-3 shrink-0" />
                  <span>{{ formatNumber(analysisResult.spamPostsCount || 0) }} {{ t('listen.hots.spamFilteredSuffix') || 'spam filtered' }}</span>
                </button>
                <span class="text-gray-400 dark:text-gray-500">/</span>
                <span class="text-gray-600 dark:text-gray-300 font-medium">
                  {{ formatNumber(analysisResult.totalPostsAnalyzed) }} total cached
                </span>
                <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
                <span>{{ analysisResult.activeChannelsCount }} channels</span>
              </span>
              <span v-else>
                {{
                  isRemoteTab
                    ? (t('listen.hots.remoteSubtitle') || 'Live topic clusters computed by the remote service')
                    : (t('listen.hots.subtitle') || 'Aggregating local posts from IndexedDB')
                }}
              </span>
            </div>
          </div>
        </div>

        <!-- 4+ Date Range Buttons Segmented Control -->
        <div class="flex items-center gap-2 flex-wrap max-w-full">
          <div class="flex items-center gap-1 bg-gray-100/90 dark:bg-gray-900/70 p-1 rounded-2xl border border-gray-200/60 dark:border-gray-700/60 overflow-x-auto max-w-full">
            <button
              type="button"
              @click="handleDateRangeChange('today')"
              :title="dateRangeTooltips.today"
              class="px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedDateRange === 'today'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              ]"
            >
              {{ t('listen.hots.today') || 'Today' }}
            </button>
            <button
              type="button"
              @click="handleDateRangeChange('yesterday')"
              :title="dateRangeTooltips.yesterday"
              class="px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedDateRange === 'yesterday'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              ]"
            >
              {{ t('listen.hots.yesterday') || 'Yesterday' }}
            </button>
            <button
              type="button"
              @click="handleDateRangeChange('3days')"
              :title="dateRangeTooltips['3days']"
              class="px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedDateRange === '3days'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              ]"
            >
              {{ t('listen.hots.last3Days') || 'Last 3 Days' }}
            </button>
            <button
              type="button"
              @click="handleDateRangeChange('week')"
              :title="dateRangeTooltips.week"
              class="px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedDateRange === 'week'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              ]"
            >
              {{ t('listen.hots.lastWeek') || 'Last Week' }}
            </button>
            <button
              type="button"
              @click="handleDateRangeChange('all')"
              class="px-2.5 py-1.5 rounded-xl text-xs font-medium transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedDateRange === 'all'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs'
                  : 'text-gray-400 hover:text-gray-700 dark:text-gray-500 dark:hover:text-gray-300'
              ]"
            >
              {{
                isRemoteTab
                  ? (t('listen.hots.last30Days') || '30 Days')
                  : (t('listen.hots.allTime') || 'All Time')
              }}
            </button>
          </div>
          <span
            v-if="activeDateRangeSummary"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-mono font-semibold bg-gray-100/90 dark:bg-gray-900/70 text-gray-600 dark:text-gray-300 border border-gray-200/70 dark:border-gray-700/60 tabular-nums whitespace-nowrap"
          >
            <Calendar class="h-3 w-3 text-teal-600 dark:text-teal-400 shrink-0" />
            <span>{{ activeDateRangeSummary }}</span>
          </span>
        </div>
      </div>

      <!-- Right: Local Clustering Controls OR Remote Service Controls & Refresh Button -->
      <div class="flex items-center gap-2 self-end sm:self-auto shrink-0 flex-wrap">
        <!-- Local-Only Controls (Global / Chinese tabs) -->
        <template v-if="!isRemoteTab">
          <!-- 3-Mode Clustering Segmented Control -->
          <div
            class="flex items-center gap-0.5 bg-gray-100/90 dark:bg-gray-900/70 p-1 rounded-2xl border border-gray-200/70 dark:border-gray-700/70"
            role="group"
          >
            <button
              type="button"
              @click="selectClusterMode('rule')"
              class="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedClusterMode === 'rule'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              ]"
              :title="t('listen.hots.modeRuleTooltip') || 'Instant multilingual TF-IDF + SimHash statistical clustering'"
            >
              <Zap class="h-3 w-3" />
              <span>{{ t('listen.hots.modeRule') || 'Fast Rule' }}</span>
            </button>

            <button
              type="button"
              @click="selectClusterMode('neural')"
              class="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedClusterMode === 'neural'
                  ? 'bg-white dark:bg-gray-800 text-cyan-600 dark:text-cyan-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              ]"
              :title="t('listen.hots.modeNeuralTooltip') || 'Instant preview refined locally with MiniLM multilingual ONNX sentence embeddings'"
            >
              <Cpu class="h-3 w-3" />
              <span>{{ t('listen.hots.modeNeural') || 'Neural Local' }}</span>
            </button>

            <button
              type="button"
              @click="selectClusterMode('ai')"
              class="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
              :class="[
                selectedClusterMode === 'ai' && (serverHasGemini || geminiApiKey)
                  ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              ]"
              :title="serverHasGemini || geminiApiKey ? t('listen.hots.aiClusteringActive') : t('listen.hots.aiClusteringTooltip')"
            >
              <Sparkles class="h-3 w-3" />
              <span>{{ t('listen.hots.modeAi') || 'Gemini AI' }}</span>
            </button>

            <button
              type="button"
              @click.stop="isApiKeyModalOpen = true"
              class="ml-0.5 px-1.5 py-1 rounded-xl text-[11px] font-semibold text-gray-500 hover:text-indigo-600 dark:text-gray-400 dark:hover:text-indigo-400 cursor-pointer whitespace-nowrap shrink-0"
              :title="t('listen.hots.geminiTokenModalTitle') || 'Configure Gemini Key'"
            >
              <Key class="h-3 w-3" />
            </button>
          </div>

          <!-- Spam Filter Settings & Inspector Trigger -->
          <button
            type="button"
            @click="isSpamModalOpen = true"
            class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl text-xs font-bold bg-white hover:bg-gray-50 dark:bg-gray-800 dark:hover:bg-gray-700/70 text-gray-700 dark:text-gray-200 border border-gray-200/80 dark:border-gray-700/80 transition-all cursor-pointer select-none shadow-2xs whitespace-nowrap shrink-0"
            :title="t('listen.hots.spamModalTitle') || 'Pre-Clustering Spam Filter'"
          >
            <ShieldOff v-if="spamFilterMode === 'off'" class="h-3.5 w-3.5 text-gray-400 dark:text-gray-500 shrink-0" />
            <ShieldAlert
              v-else-if="(analysisResult?.spamPostsCount || 0) > 0"
              class="h-3.5 w-3.5 text-rose-500 dark:text-rose-400 shrink-0"
            />
            <ShieldCheck v-else class="h-3.5 w-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
            <span class="hidden xl:inline">{{ t('listen.hots.spamFilterBtn') || 'Spam Filter' }}:</span>
            <span class="text-[11px] font-semibold text-gray-600 dark:text-gray-300">{{ spamFilterShortLabel }}</span>
            <span
              v-if="spamFilterMode !== 'off' && (analysisResult?.spamPostsCount || 0) > 0"
              class="px-1.5 py-0.25 rounded-md text-[10px] font-mono font-bold tabular-nums bg-rose-50 dark:bg-rose-950/70 text-rose-600 dark:text-rose-300 border border-rose-200/70 dark:border-rose-800/60"
            >
              {{ formatNumber(analysisResult?.spamPostsCount || 0) }}
            </span>
          </button>

          <!-- Trending Spike Alerts Shortcut -->
          <button
            type="button"
            @click="openTrendingDrawer('alerts')"
            class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl text-xs font-bold bg-white hover:bg-gray-50 dark:bg-gray-800 dark:hover:bg-gray-700/70 text-gray-700 dark:text-gray-200 border border-gray-200/80 dark:border-gray-700/80 transition-all cursor-pointer select-none shadow-2xs whitespace-nowrap shrink-0"
            :class="
              trendingUnreadCount > 0
                ? 'border-amber-300/90 dark:border-amber-700/80 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                : ''
            "
            :title="t('trendingAlerts.drawerTitle') || 'Trending Alerts'"
          >
            <Bell
              class="h-3.5 w-3.5 shrink-0"
              :class="trendingUnreadCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-gray-400'"
            />
            <span class="hidden xl:inline">{{ t('trendingAlerts.hotsShortcut') || 'Alerts' }}</span>
            <span
              v-if="trendingUnreadCount > 0"
              class="px-1.5 py-0.25 rounded-md text-[10px] font-mono font-bold tabular-nums bg-amber-600 text-white"
            >
              {{ trendingUnreadCount > 99 ? '99+' : trendingUnreadCount }}
            </span>
            <span
              v-else-if="trendingRulesCount > 0"
              class="text-[10px] font-mono font-semibold tabular-nums text-gray-400 dark:text-gray-500"
            >
              {{ trendingRulesCount }}
            </span>
          </button>

          <!-- Local Embedding Cache Modal Trigger -->
          <button
            type="button"
            @click="openEmbedCacheModal"
            class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl text-xs font-bold bg-white hover:bg-gray-50 dark:bg-gray-800 dark:hover:bg-gray-700/70 text-gray-700 dark:text-gray-200 border border-gray-200/80 dark:border-gray-700/80 transition-all cursor-pointer select-none shadow-2xs whitespace-nowrap shrink-0"
            :title="t('listen.hots.embedCacheTitle') || 'Local Embedding Model & Vector Cache'"
          >
            <Database
              class="h-3.5 w-3.5"
              :class="neuralCacheStatus?.isCached ? 'text-cyan-600 dark:text-cyan-400' : 'text-gray-400 dark:text-gray-500'"
            />
            <span class="hidden xl:inline">{{ t('listen.hots.embedCacheBtn') || 'Model Cache' }}</span>
          </button>

          <!-- Pending Recalculation Notification Chip & Instant Update Trigger -->
          <div
            v-if="isRecalculationPending && !isComputing"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200/80 dark:border-amber-800/80 text-amber-800 dark:text-amber-200 text-xs font-semibold shadow-2xs"
          >
            <span class="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
            <span class="whitespace-nowrap">
              New posts synced · Updating in {{ pendingCountdownSeconds }}s
            </span>
            <button
              type="button"
              @click="triggerImmediateRecalculation"
              class="ml-1 px-2 py-0.5 rounded-xl bg-amber-200/80 hover:bg-amber-300 dark:bg-amber-900/80 dark:hover:bg-amber-800 text-amber-900 dark:text-amber-100 text-[11px] font-bold cursor-pointer transition-colors whitespace-nowrap active:scale-95 shrink-0"
              title="Update hot topics immediately"
            >
              Update now
            </button>
          </div>
        </template>

        <!-- Remote-Only Controls -->
        <template v-else>
          <button
            type="button"
            @click="handleTriggerRemoteRecompute"
            :disabled="isRemoteRecomputing"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl text-xs font-bold bg-white hover:bg-sky-50 dark:bg-gray-800 dark:hover:bg-gray-700 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/60 transition-all cursor-pointer select-none shadow-2xs active:scale-95 disabled:opacity-50 whitespace-nowrap shrink-0"
            :title="t('listen.hots.remoteRecomputeTooltip') || 'Trigger remote server recomputation for this timescale'"
          >
            <Zap class="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" :class="{ 'animate-pulse': isRemoteRecomputing }" />
            <span>{{ t('listen.hots.remoteRecomputeBtn') || 'Recompute Remote' }}</span>
          </button>
        </template>

        <!-- Refresh / Recompute Button -->
        <button
          type="button"
          @click="triggerImmediateRecalculation"
          :disabled="isComputing"
          class="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl text-xs font-bold bg-white hover:bg-teal-50 dark:bg-gray-800 dark:hover:bg-gray-700 text-teal-700 dark:text-teal-300 border border-teal-200/80 dark:border-teal-800/60 transition-all cursor-pointer select-none shadow-2xs active:scale-95 disabled:opacity-50 whitespace-nowrap shrink-0"
          :title="isRemoteTab ? (t('listen.hots.remoteRefresh') || 'Refresh') : (t('listen.hots.refresh') || 'Re-calculate')"
        >
          <RefreshCw
            class="h-3.5 w-3.5 text-teal-600 dark:text-teal-400"
            :class="{ 'animate-spin': isComputing || (isRemoteTab && isRemoteBackgroundRefreshing) }"
          />
          <span class="hidden sm:inline">
            {{ isRemoteTab ? (t('listen.hots.remoteRefresh') || 'Refresh') : (t('listen.hots.refresh') || 'Re-calculate') }}
          </span>
        </button>
      </div>
    </div>

    <!-- Scope Tab Bar (Remote vs Global vs Chinese) -->
    <div class="w-full border-b border-gray-200/80 dark:border-gray-700/80 flex items-center justify-between gap-4 flex-wrap">
      <div
        role="tablist"
        :aria-label="t('listen.hots.scopeTabsAria') || 'Content scope'"
        class="flex items-center gap-1 -mb-px overflow-x-auto"
      >
        <button
          type="button"
          role="tab"
          :aria-selected="selectedTabScope === 'remote'"
          @click="handleTabScopeChange('remote')"
          class="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          :class="[
            selectedTabScope === 'remote'
              ? 'border-sky-600 dark:border-sky-400 text-sky-700 dark:text-sky-300'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:border-gray-300 dark:hover:border-gray-600'
          ]"
        >
          <Cloud class="h-4 w-4 shrink-0" />
          <span>{{ t('listen.hots.scopeRemote') || 'Remote' }}</span>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="selectedTabScope === 'global'"
          @click="handleTabScopeChange('global')"
          class="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          :class="[
            selectedTabScope === 'global'
              ? 'border-teal-600 dark:border-teal-400 text-teal-700 dark:text-teal-300'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:border-gray-300 dark:hover:border-gray-600'
          ]"
        >
          <Globe class="h-4 w-4 shrink-0" />
          <span>{{ t('listen.hots.scopeGlobal') || 'Local(Global)' }}</span>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="selectedTabScope === 'zh'"
          @click="handleTabScopeChange('zh')"
          class="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          :class="[
            selectedTabScope === 'zh'
              ? 'border-teal-600 dark:border-teal-400 text-teal-700 dark:text-teal-300'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:border-gray-300 dark:hover:border-gray-600'
          ]"
        >
          <Languages class="h-4 w-4 shrink-0" />
          <span>{{ t('listen.hots.scopeChinese') || 'Local(Chinese)' }}</span>
        </button>
      </div>

      <div class="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 pb-2 sm:pb-0">
        <span>
          {{
            selectedTabScope === 'remote'
              ? (t('listen.hots.scopeRemoteHint') || 'Live remote computing center · Not cached locally')
              : selectedTabScope === 'zh'
                ? (t('listen.hots.scopeChineseHint') || 'Chinese content posts only')
                : (t('listen.hots.scopeGlobalHint') || 'All languages combined')
          }}
        </span>
        <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
        <span class="font-mono tabular-nums text-gray-600 dark:text-gray-300">{{ activeDateRangeSummary }}</span>
      </div>
    </div>

    <!-- Remote Tab Filter Bar (Folder, Topic Type, Sentiment, Channel Sort, Keyword Search) -->
    <div
      v-if="isRemoteTab"
      class="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200/80 dark:border-gray-700/80 px-4 py-3 flex flex-wrap items-center gap-2.5"
    >
      <div class="relative flex-1 min-w-[200px] max-w-sm">
        <Search class="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
        <input
          v-model="remoteSearchQuery"
          @input="handleRemoteSearchInput"
          type="text"
          :placeholder="t('listen.hots.remoteSearchPlaceholder') || 'Filter remote topics, posts, channels...'"
          class="w-full pl-8 pr-7 py-1.5 bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-xs text-gray-900 dark:text-white placeholder-gray-400 focus:outline-hidden focus:ring-2 focus:ring-sky-500/40"
        />
        <button
          v-if="remoteSearchQuery"
          type="button"
          @click="remoteSearchQuery = ''; handleRemoteFilterChange();"
          class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-0.5 cursor-pointer"
          :aria-label="t('common.close') || 'Clear'"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>

      <select
        v-model="remoteFolderFilter"
        @change="handleRemoteFilterChange"
        class="px-2.5 py-1.5 bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-medium text-gray-700 dark:text-gray-200 focus:outline-hidden focus:ring-2 focus:ring-sky-500/40 cursor-pointer"
        :aria-label="t('listen.hots.remoteAllFolders') || 'All Folders'"
      >
        <option value="">{{ t('listen.hots.remoteAllFolders') || 'All Folders' }}</option>
        <option v-for="f in remoteFolders" :key="f.name" :value="f.name">
          {{ f.name }} ({{ f.count }})
        </option>
      </select>

      <select
        v-model="remoteTopicTypeFilter"
        @change="handleRemoteFilterChange"
        class="px-2.5 py-1.5 bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-medium text-gray-700 dark:text-gray-200 focus:outline-hidden focus:ring-2 focus:ring-sky-500/40 cursor-pointer"
        :aria-label="t('listen.hots.remoteAllTopicTypes') || 'All Topic Types'"
      >
        <option value="">{{ t('listen.hots.remoteAllTopicTypes') || 'All Topic Types' }}</option>
        <option v-for="tt in remoteTopicTypeOptions" :key="tt" :value="tt">
          {{ formatTopicTypeOptionLabel(tt) }}
        </option>
      </select>

      <select
        v-model="remoteSentimentFilter"
        @change="handleRemoteFilterChange"
        class="px-2.5 py-1.5 bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-medium text-gray-700 dark:text-gray-200 focus:outline-hidden focus:ring-2 focus:ring-sky-500/40 cursor-pointer"
        :aria-label="t('listen.hots.allSentiments') || 'All Sentiments'"
      >
        <option value="">{{ t('listen.hots.allSentiments') || 'All Sentiments' }}</option>
        <option value="positive">{{ t('listen.hots.sentimentPositive') || 'Positive' }}</option>
        <option value="neutral">{{ t('listen.hots.sentimentNeutral') || 'Neutral' }}</option>
        <option value="negative">{{ t('listen.hots.sentimentNegative') || 'Negative' }}</option>
      </select>

      <select
        v-model="remoteChannelSort"
        @change="handleRemoteFilterChange"
        class="px-2.5 py-1.5 bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-medium text-gray-700 dark:text-gray-200 focus:outline-hidden focus:ring-2 focus:ring-sky-500/40 cursor-pointer"
        :aria-label="t('listen.hots.remoteChannelSortLabel') || 'Channel Sort'"
      >
        <option value="impact">{{ t('listen.hots.remoteSortImpact') || 'Channels: Impact' }}</option>
        <option value="total_views">{{ t('listen.hots.remoteSortTotalViews') || 'Channels: Total Views' }}</option>
        <option value="avg_views">{{ t('listen.hots.remoteSortAvgViews') || 'Channels: Avg Views' }}</option>
        <option value="post_count">{{ t('listen.hots.remoteSortPostCount') || 'Channels: Post Count' }}</option>
      </select>

      <button
        v-if="hasActiveRemoteFilters"
        type="button"
        @click="resetRemoteFilters"
        class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white bg-gray-100 hover:bg-gray-200/80 dark:bg-gray-700/70 dark:hover:bg-gray-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <RotateCcw class="h-3 w-3 shrink-0" />
        <span>{{ t('listen.hots.remoteResetFilters') || 'Reset' }}</span>
      </button>
    </div>

    <!-- Remote Recompute Notice -->
    <div
      v-if="isRemoteTab && remoteRecomputeNotice"
      role="status"
      aria-live="polite"
      class="w-full bg-sky-50/90 dark:bg-sky-950/40 border border-sky-200/80 dark:border-sky-800/60 rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-semibold text-sky-900 dark:text-sky-200"
    >
      <div class="flex items-center gap-2 min-w-0">
        <Cloud class="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
        <span class="truncate">{{ remoteRecomputeNotice }}</span>
      </div>
      <button
        type="button"
        @click="remoteRecomputeNotice = ''"
        class="p-0.5 rounded-lg text-sky-600 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors cursor-pointer shrink-0"
        :aria-label="t('common.close') || 'Close'"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <!-- Automatic Wall-Clock Date Rollover Notice -->
    <div
      v-if="dayRolloverNotice"
      role="status"
      aria-live="polite"
      class="w-full bg-teal-50/90 dark:bg-teal-950/40 border border-teal-200/80 dark:border-teal-800/60 rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-semibold text-teal-900 dark:text-teal-200"
    >
      <div class="flex items-center gap-2 min-w-0">
        <Calendar class="h-3.5 w-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
        <span class="truncate">{{ dayRolloverNotice }}</span>
      </div>
      <button
        type="button"
        @click="dismissDayRolloverNotice"
        class="p-0.5 rounded-lg text-teal-600 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/60 transition-colors cursor-pointer shrink-0"
        :aria-label="t('common.close') || 'Close'"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <!-- Progressive Computing Progress Bar (Initial Cold Load Only) -->
    <div v-if="isComputing && !analysisResult" class="w-full bg-teal-50 dark:bg-teal-950/40 border border-teal-200/70 dark:border-teal-800/60 rounded-2xl p-3 flex items-center justify-between gap-3">
      <div class="flex items-center gap-2 text-xs font-bold text-teal-900 dark:text-teal-200 truncate">
        <RefreshCw class="h-3.5 w-3.5 animate-spin text-teal-600 dark:text-teal-400 shrink-0" />
        <span class="truncate">{{ computeProgress.message }}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="text-xs font-mono font-bold text-teal-700 dark:text-teal-300 tabular-nums">
          {{ computeProgress.percent }}%
        </span>
        <button
          v-if="computeProgress.step === 'embedding_download' || computeProgress.step === 'embedding'"
          type="button"
          @click="abortNeuralTask"
          class="px-2 py-0.5 rounded-lg text-[11px] font-bold bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 border border-teal-200 dark:border-teal-700 hover:bg-gray-50 cursor-pointer whitespace-nowrap"
        >
          {{ t('listen.hots.abortDownload') || 'Abort' }}
        </button>
      </div>
    </div>

    <!-- Remote Service Error State -->
    <div
      v-if="isRemoteTab && !isComputing && remoteError"
      class="bg-white dark:bg-gray-800 rounded-3xl border border-rose-200/80 dark:border-rose-800/70 p-10 text-center flex flex-col items-center justify-center max-w-xl mx-auto space-y-3"
    >
      <div class="h-12 w-12 rounded-2xl bg-rose-50 dark:bg-rose-950/60 flex items-center justify-center text-rose-500 dark:text-rose-400">
        <AlertCircle class="h-6 w-6" />
      </div>
      <h4 class="text-base font-bold text-gray-900 dark:text-white">
        {{ t('listen.hots.remoteErrorTitle') || 'Unable to Reach Remote Hots Service' }}
      </h4>
      <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed max-w-md">
        {{ remoteError }}
      </p>
      <button
        type="button"
        @click="runRemoteAnalysis()"
        class="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white transition-colors cursor-pointer whitespace-nowrap"
      >
        <RefreshCw class="h-3.5 w-3.5" />
        <span>{{ t('listen.hots.remoteRetry') || 'Retry' }}</span>
      </button>
    </div>

    <!-- Empty State -->
    <div
      v-else-if="!isComputing && analysisResult && analysisResult.hotPosts.length === 0 && analysisResult.hotTopics.length === 0 && analysisResult.hotChannels.length === 0"
      class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200/80 dark:border-gray-700/80 p-12 text-center flex flex-col items-center justify-center max-w-xl mx-auto space-y-3"
    >
      <div class="h-12 w-12 rounded-2xl bg-gray-100 dark:bg-gray-700/50 flex items-center justify-center text-gray-400 dark:text-gray-500">
        <Cloud v-if="isRemoteTab" class="h-6 w-6" />
        <Languages v-else-if="selectedTabScope === 'zh'" class="h-6 w-6" />
        <Clock v-else class="h-6 w-6" />
      </div>
      <h4 class="text-base font-bold text-gray-900 dark:text-white">
        {{
          isRemoteTab
            ? (t('listen.hots.remoteNoResults') || 'No remote clusters matched this view.')
            : selectedTabScope === 'zh'
              ? (t('listen.hots.noChinesePostsFound') || 'No Chinese posts found in this date range.')
              : (t('listen.hots.noPostsFound') || 'No cached posts found in this date range.')
        }}
      </h4>
      <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed max-w-md">
        {{
          isRemoteTab
            ? (t('listen.hots.remoteNoResultsHint') || 'Try clearing your remote filters or selecting another timescale.')
            : selectedTabScope === 'zh'
              ? (t('listen.hots.noChinesePostsHint') || 'Switch to the Local(Global) tab to explore posts across all languages, or choose a wider date range.')
              : (t('listen.hots.noPostsHint') || 'Enable background sync or click Sync All in the top bar to fetch recent posts into your local cache.')
        }}
      </p>
      <button
        v-if="isRemoteTab && hasActiveRemoteFilters"
        type="button"
        @click="resetRemoteFilters"
        class="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white transition-colors cursor-pointer whitespace-nowrap"
      >
        <RotateCcw class="h-3.5 w-3.5" />
        <span>{{ t('listen.hots.remoteResetFilters') || 'Reset Filters' }}</span>
      </button>
      <button
        v-else-if="selectedTabScope === 'zh'"
        type="button"
        @click="handleTabScopeChange('global')"
        class="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white transition-colors cursor-pointer whitespace-nowrap"
      >
        <Globe class="h-3.5 w-3.5" />
        <span>{{ t('listen.hots.switchToGlobal') || 'Switch to Local(Global)' }}</span>
      </button>
    </div>

    <!-- Trend Line Chart: Volume of Posts Over Time (Recharts) -->
    <PostVolumeTrendCard
      v-if="analysisResult && analysisResult.hotPosts.length > 0"
      :posts="analysisResult.hotPosts"
      :date-range="effectiveChartDateRange"
      :day-key="activeCalendarDayKey"
      :is-dark="isDark"
      :is-computing="isComputing"
      :is-remote="isRemoteTab"
    />

    <!-- Cluster Activity Density Heat Map (Last 24h & Active Date Range) -->
    <ClusterActivityHeatmapCard
      v-if="analysisResult && (analysisResult.hotPosts.length > 0 || analysisResult.hotTopics.length > 0)"
      :topics="analysisResult.hotTopics"
      :date-range="effectiveChartDateRange"
      :day-key="activeCalendarDayKey"
      :is-dark="isDark"
      :is-computing="isTopicsComputing"
      :is-remote="isRemoteTab"
      :remote-heatmap="analysisResult.remoteMeta?.heatmap || null"
      @inspect-topic="inspectTopic"
    />

    <!-- Main 3-Column Bento Grid: Hot Topics, Hot Posts, Hot Channels -->
    <div
      v-if="analysisResult && (analysisResult.hotPosts.length > 0 || analysisResult.hotTopics.length > 0 || analysisResult.hotChannels.length > 0)"
      class="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start w-full"
    >
      <!-- =================================================================== -->
      <!-- COLUMN 1: HOT TOPICS                                               -->
      <!-- =================================================================== -->
      <div class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200/80 dark:border-gray-700/80 shadow-sm overflow-hidden flex flex-col">
        <!-- Section Header -->
        <div class="p-4 sm:p-5 border-b border-gray-100 dark:border-gray-700/80 bg-gray-50/50 dark:bg-gray-800/40 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="h-8 w-8 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border border-amber-200/60 dark:border-amber-800/60 flex items-center justify-center shrink-0">
              <Flame class="h-4 w-4" />
            </div>
            <div class="min-w-0">
              <h4 class="text-sm font-black text-gray-900 dark:text-white truncate">
                {{ t('listen.hots.hotTopics') || 'Hot Topics' }}
              </h4>
              <p class="text-[11px] text-gray-400 dark:text-gray-500 font-mono tabular-nums truncate">
                <span v-if="isTopicsComputing" class="text-cyan-600 dark:text-cyan-400 font-medium inline-flex items-center gap-1">
                  <RefreshCw class="h-2.5 w-2.5 animate-spin" />
                  <template v-if="computeProgress.step === 'embedding' && computeProgress.embedTotal">
                    {{ analysisResult.hotTopics.length > 0 ? `${analysisResult.hotTopics.length} topics · ` : '' }}{{ computeProgress.embedDone || 0 }}/{{ computeProgress.embedTotal }} embedded
                  </template>
                  <template v-else>
                    Clustering in background...
                  </template>
                </span>
                <span v-else>
                  {{ analysisResult.hotTopics.length }} topics · {{ formatNumber(analysisResult.substantivePostsCount || (analysisResult.filteredPostsCount - (analysisResult.meaninglessPostsCount || 0))) }} posts
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            @click="openDrillDown('topics')"
            class="text-xs font-bold text-teal-600 dark:text-teal-400 hover:text-teal-700 dark:hover:text-teal-300 flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>{{ t('listen.hots.viewAllTopics') || 'View All' }}</span>
            <ArrowRight class="h-3 w-3" />
          </button>
        </div>

        <!-- Topics Cards List (Top 10) -->
        <div class="p-4 space-y-3 divide-y divide-gray-100 dark:divide-gray-700/50">
          <!-- Progressive Neural Embedding Progress Banner (visible during both cold and progressive runs) -->
          <div
            v-if="isTopicsComputing"
            class="mb-2 p-2.5 rounded-xl bg-cyan-50/80 dark:bg-cyan-950/40 border border-cyan-200/70 dark:border-cyan-800/60 text-[11px] text-cyan-900 dark:text-cyan-200 space-y-1.5"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="inline-flex items-center gap-1.5 font-semibold truncate">
                <RefreshCw class="h-3 w-3 animate-spin text-cyan-600 dark:text-cyan-400 shrink-0" />
                <span class="truncate">{{ computeProgress.message || (t('listen.hots.neuralRefining') || 'Computing neural embeddings...') }}</span>
              </span>
              <div class="flex items-center gap-2 shrink-0">
                <span
                  v-if="computeProgress.step === 'embedding_download' && computeProgress.totalBytes"
                  class="font-mono text-[10px] text-cyan-700 dark:text-cyan-300 tabular-nums"
                >
                  {{ formatBytes(computeProgress.loadedBytes) }} / {{ formatBytes(computeProgress.totalBytes) }}
                </span>
                <span
                  v-else-if="computeProgress.step === 'embedding' && computeProgress.embedTotal"
                  class="font-mono text-[10px] text-cyan-700 dark:text-cyan-300 tabular-nums"
                >
                  {{ computeProgress.embedDone || 0 }} / {{ computeProgress.embedTotal }}
                </span>
                <span class="font-mono font-bold tabular-nums">{{ computeProgress.percent }}%</span>
                <button
                  v-if="computeProgress.step === 'embedding_download' || computeProgress.step === 'embedding'"
                  type="button"
                  @click.stop="abortNeuralTask"
                  class="px-1.5 py-0.5 rounded-md bg-white dark:bg-gray-800 border border-cyan-300/70 dark:border-cyan-700/70 text-[10px] font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-50 cursor-pointer whitespace-nowrap"
                >
                  {{ t('listen.hots.abortDownload') || 'Abort' }}
                </button>
              </div>
            </div>
            <div class="h-1 w-full rounded-full bg-cyan-200/60 dark:bg-cyan-900/60 overflow-hidden">
              <div
                class="h-full bg-cyan-600 dark:bg-cyan-400 transition-all duration-200"
                :style="{ width: `${Math.min(100, Math.max(4, computeProgress.percent))}%` }"
              ></div>
            </div>
          </div>

          <!-- Non-blocking 1-click Neural Model Download Prompt (keeps Stage-1 preview interactive) -->
          <div
            v-else-if="!isTopicsComputing && selectedClusterMode === 'neural' && needsNeuralModelDownload"
            class="mb-2 p-3 rounded-2xl bg-cyan-50/80 dark:bg-cyan-950/35 border border-cyan-200/80 dark:border-cyan-800/60 flex flex-col gap-2"
          >
            <div class="flex items-start gap-2">
              <Cpu class="h-4 w-4 text-cyan-600 dark:text-cyan-400 shrink-0 mt-0.5" />
              <div class="min-w-0 flex-1">
                <p class="text-xs font-bold text-gray-900 dark:text-white">
                  {{ t('listen.hots.neuralDownloadPromptTitle') || 'Stage-1 preview ready · Refine locally with MiniLM embeddings' }}
                </p>
                <p class="text-[11px] text-gray-600 dark:text-gray-300 mt-0.5 leading-snug">
                  {{ t('listen.hots.neuralDownloadPromptDesc') || 'One-time ~113 MB multilingual ONNX download cached offline in your browser for ZH/EN/RU/JA clustering.' }}
                </p>
              </div>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                @click="downloadAndRefineNeural"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-cyan-600 hover:bg-cyan-700 text-white cursor-pointer transition-colors whitespace-nowrap shrink-0"
              >
                <Download class="h-3.5 w-3.5" />
                <span>
                  {{
                    needsNeuralModelDownload.partialBytes > 0
                      ? (t('listen.hots.resumeDownloadRefine') || `Resume (${formatBytes(needsNeuralModelDownload.partialBytes)} saved) & Refine`)
                      : (t('listen.hots.downloadAndRefine') || 'Download & Refine')
                  }}
                </span>
              </button>
              <button
                type="button"
                @click="selectClusterMode('rule')"
                class="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer whitespace-nowrap shrink-0"
              >
                {{ t('listen.hots.stayFastRule') || 'Use Fast Rule' }}
              </button>
            </div>
          </div>

          <!-- Non-blocking Skeleton Loader when topics are computing for the first time -->
          <div
            v-if="isTopicsComputing && analysisResult.hotTopics.length === 0"
            class="space-y-3 py-1"
          >
            <div v-for="i in 3" :key="i" class="animate-pulse space-y-2 p-2.5 -mx-1 rounded-2xl bg-gray-50/70 dark:bg-gray-750/30">
              <div class="flex items-center gap-2">
                <div class="h-3 w-6 bg-amber-200/70 dark:bg-amber-800/50 rounded-md"></div>
                <div class="h-3 w-12 bg-gray-200 dark:bg-gray-700 rounded-md"></div>
                <div class="h-3 w-16 bg-gray-200 dark:bg-gray-700 rounded-md"></div>
              </div>
              <div class="h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-5/6"></div>
              <div class="h-3 bg-gray-100 dark:bg-gray-750 rounded-md w-full"></div>
              <div class="h-2.5 bg-gray-100 dark:bg-gray-750 rounded-md w-1/3"></div>
            </div>
          </div>

          <div
            v-else-if="!isTopicsComputing && analysisResult.hotTopics.length === 0"
            class="py-8 px-3 text-center"
          >
            <p class="text-xs text-gray-500 dark:text-gray-400">
              {{ t('listen.hots.noSubstantiveTopics') || 'No substantive topics found in this range. Short messages and media-only posts are filtered out.' }}
            </p>
          </div>

          <div
            v-for="(topic, idx) in analysisResult.hotTopics.slice(0, 10)"
            :key="topic.id"
            @click="inspectTopic(topic)"
            class="pt-3 first:pt-0 group cursor-pointer hover:bg-gray-50/80 dark:hover:bg-gray-700/30 p-2.5 -mx-1 rounded-2xl transition-all"
          >
            <!-- Topic Title Header with Rank, Badges & Headline -->
            <div class="flex items-start gap-2.5 mb-1.5 min-w-0">
              <span class="text-xs font-black text-amber-600 dark:text-amber-400 font-mono tabular-nums shrink-0 mt-0.5">
                #{{ idx + 1 }}
              </span>

              <div class="min-w-0 flex-1">
                <!-- Badges Row directly in Topic Title Header -->
                <div class="flex items-center flex-wrap gap-1.5 mb-1">
                  <!-- Mode Badge -->
                  <span
                    v-if="topic.clusterSource === 'remote' || topic.isRemote"
                    class="inline-flex items-center gap-1 text-[10px] font-bold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 px-1.5 py-0.5 rounded-md border border-sky-200/60 dark:border-sky-800/50 shrink-0"
                  >
                    <Cloud class="h-2.5 w-2.5" />
                    {{ t('listen.hots.badgeRemote') || 'Remote' }}
                  </span>
                  <span
                    v-else-if="topic.isAiGenerated || topic.clusterSource === 'ai'"
                    class="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 rounded-md border border-indigo-200/60 dark:border-indigo-800/50 shrink-0"
                  >
                    <Sparkles class="h-2.5 w-2.5" />
                    AI
                  </span>
                  <span
                    v-else-if="topic.clusterSource === 'neural'"
                    class="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-700 dark:text-cyan-300 bg-cyan-50 dark:bg-cyan-950/60 px-1.5 py-0.5 rounded-md border border-cyan-200/60 dark:border-cyan-800/50 shrink-0"
                  >
                    <Cpu class="h-2.5 w-2.5" />
                    {{ t('listen.hots.badgeNeural') || 'Neural' }}
                  </span>
                  <span
                    v-else
                    class="inline-flex items-center gap-1 text-[10px] font-bold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/60 px-1.5 py-0.5 rounded-md border border-teal-200/60 dark:border-teal-800/50 shrink-0"
                  >
                    {{ t('listen.hots.badgeRule') || 'Rule' }}
                  </span>

                  <!-- Category Badge -->
                  <span
                    v-if="topic.category"
                    class="text-[10px] font-bold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700/60 px-1.5 py-0.5 rounded-md border border-gray-200/60 dark:border-gray-600/60 shrink-0"
                  >
                    {{ topic.category }}
                  </span>

                  <!-- Sentiment Indicator -->
                  <span
                    class="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md border shrink-0"
                    :class="getSentimentBadgeClass(topic.sentiment)"
                    :title="getSentimentTooltip(topic)"
                  >
                    <Smile v-if="topic.sentiment === 'positive'" class="h-2.5 w-2.5 shrink-0" />
                    <Frown v-else-if="topic.sentiment === 'negative'" class="h-2.5 w-2.5 shrink-0" />
                    <Meh v-else class="h-2.5 w-2.5 shrink-0" />
                    <span>{{ getSentimentLabel(topic.sentiment) }}</span>
                  </span>

                  <!-- Topic Tag Badges (Person, Entity, Fact, Option, Keyword) -->
                  <span
                    v-for="(tag, tIdx) in (topic.tags || []).slice(0, 3)"
                    :key="tIdx"
                    class="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border shrink-0 transition-all"
                    :class="getTagBadgeClass(tag.type)"
                    :title="`${tag.type}: ${tag.label}`"
                  >
                    <User v-if="tag.type === 'person'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                    <Building2 v-else-if="tag.type === 'entity'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                    <BarChart2 v-else-if="tag.type === 'fact'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                    <Scale v-else-if="tag.type === 'option'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                    <Hash v-else class="h-2.5 w-2.5 opacity-80 shrink-0" />
                    <span class="truncate max-w-[120px]">{{ tag.label }}</span>
                  </span>
                </div>

                <!-- Headline Title -->
                <h5 class="text-xs sm:text-sm font-bold text-gray-900 dark:text-white leading-snug group-hover:text-teal-600 dark:group-hover:text-teal-400 transition-colors line-clamp-2">
                  {{ topic.title }}
                </h5>

                <!-- Chinese Translation Subtitle (When original is not in Chinese) -->
                <div
                  v-if="topic.titleZh && topic.titleZh !== topic.title"
                  class="flex items-start gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 mt-1 mb-0.5"
                >
                  <span class="text-[9px] uppercase font-bold tracking-wider px-1 py-0.5 rounded bg-teal-100/80 dark:bg-teal-900/60 text-teal-800 dark:text-teal-200 shrink-0">
                    中译
                  </span>
                  <span class="line-clamp-1 leading-snug">
                    {{ topic.titleZh }}
                  </span>
                </div>
              </div>
            </div>

            <!-- Summary snippet -->
            <p v-if="topic.summary" class="text-xs text-gray-500 dark:text-gray-400 line-clamp-2 mb-1.5 leading-relaxed">
              {{ topic.summary }}
            </p>
            <p
              v-if="topic.briefingZh && topic.briefingZh !== topic.summary"
              class="text-xs text-teal-700/90 dark:text-teal-300/90 line-clamp-2 mb-2 leading-relaxed"
            >
              {{ topic.briefingZh }}
            </p>

            <!-- Zero-Pill Unboxed Metadata Line -->
            <div class="flex items-center gap-2 text-[11px] text-gray-400 dark:text-gray-500 flex-wrap font-mono tabular-nums">
              <span class="font-bold text-gray-700 dark:text-gray-300">{{ topic.postCount }} {{ topic.postCount === 1 ? 'post' : 'posts' }}</span>
              <span aria-hidden="true">·</span>
              <span>{{ formatNumber(topic.totalViews) }} views</span>
              <span aria-hidden="true">·</span>
              <span>{{ topic.channels.length }} {{ topic.channels.length === 1 ? 'channel' : 'channels' }}</span>
              <template v-if="topic.remoteFolderDist && topic.remoteFolderDist.length > 0">
                <span aria-hidden="true">·</span>
                <span class="text-sky-600 dark:text-sky-400 truncate max-w-[120px]">
                  {{ topic.remoteFolderDist[0].folder }}
                </span>
              </template>
              <template v-else-if="topic.domains.length > 0">
                <span aria-hidden="true">·</span>
                <span class="text-teal-600 dark:text-teal-400 truncate max-w-[120px]">
                  {{ topic.domains[0] }}
                </span>
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- =================================================================== -->
      <!-- COLUMN 2: HOT POSTS (Sorted by Views DSC)                          -->
      <!-- =================================================================== -->
      <div class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200/80 dark:border-gray-700/80 shadow-sm overflow-hidden flex flex-col">
        <!-- Section Header -->
        <div class="p-4 sm:p-5 border-b border-gray-100 dark:border-gray-700/80 bg-gray-50/50 dark:bg-gray-800/40 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="h-8 w-8 rounded-xl bg-teal-50 dark:bg-teal-950/50 text-teal-600 dark:text-teal-400 border border-teal-200/60 dark:border-teal-800/60 flex items-center justify-center shrink-0">
              <Eye class="h-4 w-4" />
            </div>
            <div class="min-w-0">
              <h4 class="text-sm font-black text-gray-900 dark:text-white truncate">
                {{ t('listen.hots.hotPosts') || 'Hot Posts' }}
              </h4>
              <p class="text-[11px] text-gray-400 dark:text-gray-500 font-mono tabular-nums truncate">
                {{ formatNumber(analysisResult.filteredPostsCount) }} filtered posts · Views (DSC)
              </p>
            </div>
          </div>
          <button
            type="button"
            @click="openDrillDown('posts')"
            class="text-xs font-bold text-teal-600 dark:text-teal-400 hover:text-teal-700 dark:hover:text-teal-300 flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>{{ t('listen.hots.viewAllPosts') || 'View All' }}</span>
            <ArrowRight class="h-3 w-3" />
          </button>
        </div>

        <!-- Posts Cards List (Top 5) -->
        <div class="p-4 space-y-3">
          <PostItemView
            v-for="(post, idx) in analysisResult.hotPosts.slice(0, 5)"
            :key="post.key || post.id"
            :post="post"
            :compact="true"
            :rank="idx + 1"
            :is-dark="isDark"
            @open-lightbox="url => emit('open-lightbox', url)"
            @add-to-workspace="p => emit('add-to-workspace', p)"
            @share-post="p => emit('share-post', p)"
            @jump-to-channel="(u, k) => handleChannelClick(u || post.channelUsername || post.channelId || post.channelName)"
            @click-post="p => inspectPost(p)"
          />
        </div>
      </div>

      <!-- =================================================================== -->
      <!-- COLUMN 3: HOT CHANNELS (Ranked by Activity Score DSC)              -->
      <!-- =================================================================== -->
      <div class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200/80 dark:border-gray-700/80 shadow-sm overflow-hidden flex flex-col">
        <!-- Section Header -->
        <div class="p-4 sm:p-5 border-b border-gray-100 dark:border-gray-700/80 bg-gray-50/50 dark:bg-gray-800/40 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="h-8 w-8 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border border-emerald-200/60 dark:border-emerald-800/60 flex items-center justify-center shrink-0">
              <Radio class="h-4 w-4" />
            </div>
            <div class="min-w-0">
              <h4 class="text-sm font-black text-gray-900 dark:text-white truncate">
                {{ t('listen.hots.hotChannels') || 'Hot Channels' }}
              </h4>
              <p class="text-[11px] text-gray-400 dark:text-gray-500 font-mono tabular-nums truncate">
                Ranked by activity & reach
              </p>
            </div>
          </div>
          <button
            type="button"
            @click="openDrillDown('channels')"
            class="text-xs font-bold text-teal-600 dark:text-teal-400 hover:text-teal-700 dark:hover:text-teal-300 flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>{{ t('listen.hots.viewAllChannels') || 'View All' }}</span>
            <ArrowRight class="h-3 w-3" />
          </button>
        </div>

        <!-- Channels Cards List (Top 10) -->
        <div class="p-4 space-y-3">
          <ChannelViewCard
            v-for="(channel, idx) in analysisResult.hotChannels.slice(0, 10)"
            :key="channel.channelId"
            :channel="channel"
            :metadata="getChannelMeta(channel.channelUsername || channel.channelName)"
            :compact="true"
            :rank="idx + 1"
            :is-dark="isDark"
            @select-channel="handleChannelClick"
          />
        </div>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- DRILL-DOWN FULL LIST MODAL / DRAWER                                   -->
    <!-- ===================================================================== -->
    <div
      v-if="isDrillDownOpen"
      class="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 lg:p-5 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
      @click.self="isDrillDownOpen = false"
    >
      <div
        class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200 dark:border-gray-700 shadow-2xl w-[96vw] max-w-[1640px] max-h-[95vh] flex flex-col overflow-hidden"
      >
        <!-- Modal Top Bar -->
        <div class="p-4 sm:p-5 border-b border-gray-100 dark:border-gray-700/80 flex items-center justify-between gap-3 shrink-0">
          <div class="flex items-center gap-3">
            <!-- Tabs -->
            <div class="flex items-center gap-1 bg-gray-100/90 dark:bg-gray-900/70 p-1 rounded-2xl border border-gray-200/60 dark:border-gray-700/60">
              <button
                type="button"
                @click="drillDownTab = 'topics'"
                class="px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer"
                :class="drillDownTab === 'topics' ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs' : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'"
              >
                Hot Topics ({{ analysisResult?.hotTopics.length || 0 }})
              </button>
              <button
                type="button"
                @click="drillDownTab = 'posts'"
                class="px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer"
                :class="drillDownTab === 'posts' ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs' : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'"
              >
                Hot Posts ({{ analysisResult?.filteredPostsCount || 0 }})
              </button>
              <button
                type="button"
                @click="drillDownTab = 'channels'"
                class="px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer"
                :class="drillDownTab === 'channels' ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-xs' : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'"
              >
                Hot Channels ({{ analysisResult?.hotChannels.length || 0 }})
              </button>
            </div>
          </div>

          <button
            type="button"
            @click="isDrillDownOpen = false; inspectedTopic = null;"
            class="h-8 w-8 rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-500 dark:text-gray-300 flex items-center justify-center cursor-pointer transition-colors"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <!-- Filter Bar inside Modal -->
        <div class="px-4 sm:px-5 py-3 border-b border-gray-100 dark:border-gray-700/60 bg-gray-50/50 dark:bg-gray-800/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div class="relative flex-1 max-w-md">
            <Search class="h-4 w-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <input
              v-model="drillDownSearch"
              type="text"
              :placeholder="t('listen.hots.searchPlaceholder') || 'Search topics, posts, or channels...'"
              class="w-full pl-9 pr-8 py-2 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs text-gray-900 dark:text-white placeholder-gray-400 focus:outline-hidden focus:ring-2 focus:ring-teal-500/50"
            />
            <button
              v-if="drillDownSearch"
              @click="drillDownSearch = ''"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5 cursor-pointer"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>

          <div class="flex items-center gap-2 flex-wrap">
            <!-- Sentiment filter (topics tab) -->
            <select
              v-if="drillDownTab === 'topics' && !inspectedTopic"
              v-model="selectedSentimentFilter"
              class="px-2.5 py-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs text-gray-700 dark:text-gray-300 focus:outline-hidden"
            >
              <option value="">{{ t('listen.hots.allSentiments') || 'All Sentiments' }}</option>
              <option value="positive">{{ t('listen.hots.sentimentPositive') || 'Positive' }}</option>
              <option value="neutral">{{ t('listen.hots.sentimentNeutral') || 'Neutral' }}</option>
              <option value="negative">{{ t('listen.hots.sentimentNegative') || 'Negative' }}</option>
            </select>

            <!-- Domain filter (if any) -->
            <select
              v-if="availableDomains.length > 0"
              v-model="selectedDomainFilter"
              class="px-2.5 py-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs text-gray-700 dark:text-gray-300 focus:outline-hidden"
            >
              <option value="">{{ t('listen.hots.allDomains') || 'All Domains' }}</option>
              <option v-for="d in availableDomains" :key="d" :value="d">{{ d }}</option>
            </select>

            <!-- Sort order for posts -->
            <select
              v-if="drillDownTab === 'posts'"
              v-model="postSortOrder"
              class="px-2.5 py-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs text-gray-700 dark:text-gray-300 focus:outline-hidden"
            >
              <option value="views">{{ t('listen.hots.sortByViews') || 'Sort: Views (DSC)' }}</option>
              <option value="score">{{ t('listen.hots.sortByScore') || 'Sort: Quality Score' }}</option>
              <option value="date">{{ t('listen.hots.sortByDate') || 'Sort: Newest First' }}</option>
            </select>
          </div>
        </div>

        <!-- Modal Content Scroll Area -->
        <div ref="drillDownScrollRef" class="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          <!-- TOPICS TAB -->
          <template v-if="drillDownTab === 'topics'">
            <!-- If inspecting single topic cluster posts -->
            <div v-if="inspectedTopic" class="space-y-4">
              <div class="rounded-2xl bg-teal-50/45 dark:bg-teal-950/25 border border-teal-200/70 dark:border-teal-800/50 overflow-hidden">
                <div class="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div class="min-w-0 flex-1">
                    <button
                      @click="inspectedTopic = null"
                      class="text-xs font-bold text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1 cursor-pointer mb-2"
                    >
                      ← Back to All Topics
                    </button>

                    <!-- Badges in Inspected Topic Title Header -->
                    <div class="flex items-center flex-wrap gap-1.5 mb-2">
                      <span
                        v-if="inspectedTopic.clusterSource === 'remote' || inspectedTopic.isRemote"
                        class="inline-flex items-center gap-1 text-[10px] font-bold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 px-2 py-0.5 rounded-md border border-sky-200/60 dark:border-sky-800/50 shrink-0"
                      >
                        <Cloud class="h-2.5 w-2.5" />
                        {{ t('listen.hots.badgeRemote') || 'Remote' }}
                      </span>
                      <span
                        v-else-if="inspectedTopic.isAiGenerated || inspectedTopic.clusterSource === 'ai'"
                        class="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-md border border-indigo-200/60 dark:border-indigo-800/50 shrink-0"
                      >
                        <Sparkles class="h-2.5 w-2.5" />
                        AI
                      </span>
                      <span
                        v-else-if="inspectedTopic.clusterSource === 'neural'"
                        class="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-700 dark:text-cyan-300 bg-cyan-50 dark:bg-cyan-950/60 px-2 py-0.5 rounded-md border border-cyan-200/60 dark:border-cyan-800/50 shrink-0"
                      >
                        <Cpu class="h-2.5 w-2.5" />
                        {{ t('listen.hots.badgeNeural') || 'Neural' }}
                      </span>
                      <span
                        v-else
                        class="inline-flex items-center gap-1 text-[10px] font-bold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/60 px-2 py-0.5 rounded-md border border-teal-200/60 dark:border-teal-800/50 shrink-0"
                      >
                        {{ t('listen.hots.badgeRule') || 'Rule' }}
                      </span>

                      <span
                        v-if="inspectedTopic.category"
                        class="text-[10px] font-bold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700/60 px-2 py-0.5 rounded-md border border-gray-200/60 dark:border-gray-600/60 shrink-0"
                      >
                        {{ inspectedTopic.category }}
                      </span>

                      <span
                        class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border shrink-0"
                        :class="getSentimentBadgeClass(inspectedTopic.sentiment)"
                        :title="getSentimentTooltip(inspectedTopic)"
                      >
                        <Smile v-if="inspectedTopic.sentiment === 'positive'" class="h-3 w-3 shrink-0" />
                        <Frown v-else-if="inspectedTopic.sentiment === 'negative'" class="h-3 w-3 shrink-0" />
                        <Meh v-else class="h-3 w-3 shrink-0" />
                        <span>{{ getSentimentLabel(inspectedTopic.sentiment) }}</span>
                        <span
                          v-if="inspectedTopic.sentimentBreakdown && inspectedTopic.postCount > 1"
                          class="ml-1 pl-1 border-l border-current/25 font-mono text-[9px] opacity-80 tabular-nums"
                        >
                          +{{ inspectedTopic.sentimentBreakdown.positive }} / ={{ inspectedTopic.sentimentBreakdown.neutral }} / -{{ inspectedTopic.sentimentBreakdown.negative }}
                        </span>
                      </span>

                      <span
                        v-for="(tag, tIdx) in (inspectedTopic.tags || [])"
                        :key="tIdx"
                        class="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-lg border transition-all shrink-0"
                        :class="getTagBadgeClass(tag.type)"
                      >
                        <User v-if="tag.type === 'person'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                        <Building2 v-else-if="tag.type === 'entity'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                        <BarChart2 v-else-if="tag.type === 'fact'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                        <Scale v-else-if="tag.type === 'option'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                        <Hash v-else class="h-2.5 w-2.5 opacity-80 shrink-0" />
                        <span>{{ tag.label }}</span>
                      </span>
                    </div>

                    <h4 class="text-base sm:text-lg font-black text-gray-900 dark:text-white leading-tight">
                      {{ inspectedTopic.title }}
                    </h4>
                    <div
                      v-if="inspectedTopic.titleZh && inspectedTopic.titleZh !== inspectedTopic.title"
                      class="flex items-start gap-1.5 text-xs sm:text-sm font-semibold text-teal-700 dark:text-teal-300 mt-1 mb-1"
                    >
                      <span class="text-[9px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-teal-100/80 dark:bg-teal-900/60 text-teal-800 dark:text-teal-200 shrink-0">
                        中译
                      </span>
                      <span class="leading-snug">
                        {{ inspectedTopic.titleZh }}
                      </span>
                    </div>
                    <p class="text-xs text-gray-600 dark:text-gray-300 mt-1 leading-relaxed">
                      {{ inspectedTopic.summary }}
                    </p>
                    <p
                      v-if="inspectedTopic.briefingZh && inspectedTopic.briefingZh !== inspectedTopic.summary"
                      class="text-xs text-teal-700 dark:text-teal-300 mt-1.5 leading-relaxed"
                    >
                      {{ inspectedTopic.briefingZh }}
                    </p>
                  </div>
                  <div class="text-left lg:text-right shrink-0 font-mono text-xs text-gray-500 dark:text-gray-400 tabular-nums lg:pt-6">
                    <span class="font-bold text-gray-900 dark:text-white">{{ inspectedTopic.postCount }} {{ inspectedTopic.postCount === 1 ? 'post' : 'posts' }}</span>
                    <span aria-hidden="true" class="mx-1.5 text-gray-300 dark:text-gray-600">·</span>
                    <span class="font-semibold text-amber-700 dark:text-amber-300">{{ formatNumber(inspectedTopic.totalViews) }} views</span>
                    <template v-if="inspectedTopic.channels && inspectedTopic.channels.length > 0">
                      <span aria-hidden="true" class="mx-1.5 text-gray-300 dark:text-gray-600">·</span>
                      <span>{{ inspectedTopic.channels.length }} {{ inspectedTopic.channels.length === 1 ? 'channel' : 'channels' }}</span>
                    </template>
                  </div>
                </div>

                <!-- Dual-Series Timeline Chart: Posts Trend & Views Trend inside Cluster Metadata -->
                <ClusterTopicTrendCard
                  :topic="inspectedTopic"
                  :date-range="effectiveChartDateRange"
                  :is-dark="isDark"
                  :selected-bucket-timestamp="topicPostsSortOrder !== 'views' ? (selectedTrendBucket?.timestamp ?? null) : null"
                  :can-jump-on-click="topicPostsSortOrder !== 'views'"
                  @select-bucket="handleClusterTrendBarClick"
                />
              </div>

              <!-- Notice when user clicks a chart bar while sorted by Views DESC -->
              <div
                v-if="trendJumpNotice"
                class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-amber-50/95 dark:bg-amber-950/50 border border-amber-200/90 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-100"
                role="status"
              >
                <div class="flex items-center gap-2 min-w-0">
                  <AlertCircle class="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span class="font-medium leading-snug">
                    {{
                      t('listen.hots.clusterTrendJumpRequiresTimeSort') ||
                      'Chart jump is only available when sorted by time. Switch sort mode to Newest or Oldest.'
                    }}
                  </span>
                </div>
                <div class="flex items-center gap-1.5 shrink-0 ml-auto">
                  <button
                    type="button"
                    @click="switchToTimeSortAndJump"
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Clock class="h-3 w-3 shrink-0" />
                    <span>{{ t('listen.hots.clusterTrendSwitchToTimeSort') || 'Switch to Newest' }}</span>
                  </button>
                  <button
                    type="button"
                    @click="dismissTrendJumpNotice"
                    class="p-1 rounded-lg hover:bg-amber-200/60 dark:hover:bg-amber-800/60 text-amber-700 dark:text-amber-300 transition-colors cursor-pointer"
                    aria-label="Dismiss notice"
                  >
                    <X class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <!-- Remote Topic Full Posts Loading / Fallback Notice -->
              <div
                v-if="inspectedTopic.isRemote && isLoadingRemoteTopicPosts"
                class="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-sky-50/80 dark:bg-sky-950/40 border border-sky-200/70 dark:border-sky-800/60 text-xs font-semibold text-sky-800 dark:text-sky-200"
              >
                <RefreshCw class="h-3.5 w-3.5 animate-spin text-sky-600 dark:text-sky-400 shrink-0" />
                <span>{{ t('listen.hots.remoteLoadingTopicPosts') || 'Loading all cluster posts from remote service...' }}</span>
              </div>
              <div
                v-else-if="inspectedTopic.isRemote && remoteTopicPostsError"
                class="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/60 text-xs font-medium text-amber-800 dark:text-amber-200"
              >
                <AlertCircle class="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>{{ remoteTopicPostsError }}</span>
              </div>

              <!-- Cluster Posts Sort & Timeline Jump Bar -->
              <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
                <div class="flex items-center gap-2 flex-wrap min-w-0">
                  <span class="text-xs font-bold text-gray-700 dark:text-gray-300 font-mono tabular-nums">
                    {{ sortedInspectedTopicPosts.length }}
                    {{ sortedInspectedTopicPosts.length === 1 ? 'post' : 'posts' }}
                  </span>

                  <div
                    v-if="selectedTrendBucket && topicPostsSortOrder !== 'views'"
                    class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200/80 dark:border-teal-800/70 text-[11px] font-semibold text-teal-800 dark:text-teal-200"
                  >
                    <button
                      type="button"
                      @click="jumpToSelectedTrendBucket"
                      class="inline-flex items-center gap-1.5 cursor-pointer hover:underline"
                      :title="t('listen.hots.clusterTrendClickToJump') || 'Jump to matching posts'"
                    >
                      <Clock class="h-3 w-3 text-teal-600 dark:text-teal-400 shrink-0" />
                      <span class="font-mono tabular-nums">{{ selectedTrendBucket.label }}</span>
                      <span class="text-teal-600/90 dark:text-teal-300/90 font-mono tabular-nums">
                        ({{ selectedTrendBucket.postKeys.size }})
                      </span>
                    </button>
                    <button
                      type="button"
                      @click="clearSelectedTrendBucket"
                      class="ml-0.5 p-0.5 rounded-md hover:bg-teal-200/60 dark:hover:bg-teal-800/60 text-teal-600 dark:text-teal-300 transition-colors cursor-pointer"
                      :title="t('listen.hots.topicClearSlotHighlight') || 'Clear time slot highlight'"
                    >
                      <X class="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <!-- Views DESC / Datetime DESC / Datetime ASC Segmented Toggle -->
                <div
                  class="flex items-center gap-0.5 bg-gray-100/90 dark:bg-gray-900/70 p-0.5 rounded-xl border border-gray-200/70 dark:border-gray-700/70 text-[11px] self-start sm:self-auto shrink-0 flex-wrap"
                  role="group"
                  aria-label="Sort topic posts"
                >
                  <button
                    type="button"
                    @click="setTopicPostsSortOrder('views')"
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors whitespace-nowrap"
                    :class="[
                      topicPostsSortOrder === 'views'
                        ? 'bg-white dark:bg-gray-800 text-amber-700 dark:text-amber-300 shadow-2xs'
                        : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
                    ]"
                  >
                    <Eye class="h-3 w-3 shrink-0" />
                    <span>{{ t('listen.hots.topicSortViews') || 'Most Viewed' }}</span>
                  </button>
                  <button
                    type="button"
                    @click="setTopicPostsSortOrder('desc')"
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors whitespace-nowrap"
                    :class="[
                      topicPostsSortOrder === 'desc'
                        ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-300 shadow-2xs'
                        : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
                    ]"
                  >
                    <ArrowDown class="h-3 w-3 shrink-0" />
                    <span>{{ t('listen.hots.topicSortNewest') || 'Newest First' }}</span>
                  </button>
                  <button
                    type="button"
                    @click="setTopicPostsSortOrder('asc')"
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors whitespace-nowrap"
                    :class="[
                      topicPostsSortOrder === 'asc'
                        ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-300 shadow-2xs'
                        : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
                    ]"
                  >
                    <ArrowUp class="h-3 w-3 shrink-0" />
                    <span>{{ t('listen.hots.topicSortOldest') || 'Oldest First' }}</span>
                  </button>
                </div>
              </div>

              <!-- Cluster Member Posts (Uses Virtualized List for performance) -->
              <div>
                <VirtualPostList
                  v-if="sortedInspectedTopicPosts.length > 5"
                  ref="topicVirtualListRef"
                  :key="inspectedTopic.id"
                  :posts="sortedInspectedTopicPosts"
                  :is-dark="isDark"
                  :scroll-container="drillDownScrollRef"
                  :highlighted-post-keys="selectedTrendBucket?.postKeys || null"
                  @open-lightbox="url => emit('open-lightbox', url)"
                  @add-to-workspace="p => emit('add-to-workspace', p)"
                  @share-post="p => emit('share-post', p)"
                  @jump-to-channel="(u, k) => handleChannelClick(u || '')"
                  @click-post="p => inspectPost(p)"
                />
                <div v-else class="space-y-4">
                  <div
                    v-for="post in sortedInspectedTopicPosts"
                    :key="post.key || post.id"
                    :ref="(el) => setNonVirtualTopicPostRef(el, getTopicPostStableKey(post))"
                    class="rounded-2xl transition-all duration-300"
                    :class="
                      selectedTrendBucket?.postKeys.has(getTopicPostStableKey(post))
                        ? 'ring-2 ring-teal-500/80 dark:ring-teal-400/80 shadow-md shadow-teal-500/15'
                        : ''
                    "
                  >
                    <PostItemView
                      :post="post"
                      :compact="false"
                      :is-dark="isDark"
                      @open-lightbox="url => emit('open-lightbox', url)"
                      @add-to-workspace="p => emit('add-to-workspace', p)"
                      @share-post="p => emit('share-post', p)"
                      @jump-to-channel="(u, k) => handleChannelClick(u || post.channelUsername || post.channelId || post.channelName)"
                      @click-post="p => inspectPost(p)"
                    />
                  </div>
                </div>
              </div>
            </div>

            <!-- List of All Topics -->
            <div v-else class="space-y-3">
              <div
                v-if="filteredDrillDownTopics.length === 0"
                class="py-12 px-4 text-center"
              >
                <p class="text-xs text-gray-500 dark:text-gray-400">
                  {{ t('listen.hots.noSubstantiveTopics') || 'No substantive topics found in this range. Short messages and media-only posts are filtered out.' }}
                </p>
              </div>

              <div
                v-for="(topic, idx) in filteredDrillDownTopics"
                :key="topic.id"
                :data-topic-id="topic.id"
                @click="selectInspectedTopic(topic)"
                class="p-4 rounded-2xl border border-gray-200/80 dark:border-gray-700/80 bg-white dark:bg-gray-800 hover:border-teal-500/50 hover:bg-gray-50/50 dark:hover:bg-gray-750/50 transition-all cursor-pointer group"
              >
                <div class="flex items-start justify-between gap-3 mb-2">
                  <div class="flex items-start gap-2.5 min-w-0 flex-1">
                    <span class="text-xs font-black text-amber-600 dark:text-amber-400 font-mono tabular-nums shrink-0 mt-0.5">
                      #{{ idx + 1 }}
                    </span>
                    <div class="min-w-0 flex-1">
                      <!-- Badges in Modal Topic Title Header -->
                      <div class="flex items-center flex-wrap gap-1.5 mb-1.5">
                        <span
                          v-if="topic.clusterSource === 'remote' || topic.isRemote"
                          class="inline-flex items-center gap-1 text-[10px] font-bold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 px-1.5 py-0.5 rounded-md border border-sky-200/60 dark:border-sky-800/50 shrink-0"
                        >
                          <Cloud class="h-2.5 w-2.5" />
                          {{ t('listen.hots.badgeRemote') || 'Remote' }}
                        </span>
                        <span
                          v-else-if="topic.isAiGenerated || topic.clusterSource === 'ai'"
                          class="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 rounded-md border border-indigo-200/60 dark:border-indigo-800/50 shrink-0"
                        >
                          <Sparkles class="h-2.5 w-2.5" />
                          AI
                        </span>
                        <span
                          v-else-if="topic.clusterSource === 'neural'"
                          class="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-700 dark:text-cyan-300 bg-cyan-50 dark:bg-cyan-950/60 px-1.5 py-0.5 rounded-md border border-cyan-200/60 dark:border-cyan-800/50 shrink-0"
                        >
                          <Cpu class="h-2.5 w-2.5" />
                          {{ t('listen.hots.badgeNeural') || 'Neural' }}
                        </span>
                        <span
                          v-else
                          class="inline-flex items-center gap-1 text-[10px] font-bold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/60 px-1.5 py-0.5 rounded-md border border-teal-200/60 dark:border-teal-800/50 shrink-0"
                        >
                          {{ t('listen.hots.badgeRule') || 'Rule' }}
                        </span>

                        <span
                          v-if="topic.category"
                          class="text-[10px] font-bold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700/60 px-1.5 py-0.5 rounded-md border border-gray-200/60 dark:border-gray-600/60 shrink-0"
                        >
                          {{ topic.category }}
                        </span>

                        <span
                          class="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md border shrink-0"
                          :class="getSentimentBadgeClass(topic.sentiment)"
                          :title="getSentimentTooltip(topic)"
                        >
                          <Smile v-if="topic.sentiment === 'positive'" class="h-2.5 w-2.5 shrink-0" />
                          <Frown v-else-if="topic.sentiment === 'negative'" class="h-2.5 w-2.5 shrink-0" />
                          <Meh v-else class="h-2.5 w-2.5 shrink-0" />
                          <span>{{ getSentimentLabel(topic.sentiment) }}</span>
                        </span>

                        <span
                          v-for="(tag, tIdx) in (topic.tags || []).slice(0, 4)"
                          :key="tIdx"
                          class="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border shrink-0"
                          :class="getTagBadgeClass(tag.type)"
                          :title="`${tag.type}: ${tag.label}`"
                        >
                          <User v-if="tag.type === 'person'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                          <Building2 v-else-if="tag.type === 'entity'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                          <BarChart2 v-else-if="tag.type === 'fact'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                          <Scale v-else-if="tag.type === 'option'" class="h-2.5 w-2.5 opacity-80 shrink-0" />
                          <Hash v-else class="h-2.5 w-2.5 opacity-80 shrink-0" />
                          <span class="truncate max-w-[120px]">{{ tag.label }}</span>
                        </span>
                      </div>

                      <h4 class="text-sm font-bold text-gray-900 dark:text-white group-hover:text-teal-600 dark:group-hover:text-teal-400 transition-colors">
                        {{ topic.title }}
                      </h4>
                      <div
                        v-if="topic.titleZh && topic.titleZh !== topic.title"
                        class="flex items-start gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 mt-1 mb-0.5"
                      >
                        <span class="text-[9px] uppercase font-bold tracking-wider px-1 py-0.5 rounded bg-teal-100/80 dark:bg-teal-900/60 text-teal-800 dark:text-teal-200 shrink-0">
                          中译
                        </span>
                        <span class="line-clamp-1 leading-snug">
                          {{ topic.titleZh }}
                        </span>
                      </div>
                      <p class="text-xs text-gray-500 dark:text-gray-400 mt-1 leading-relaxed">
                        {{ topic.summary }}
                      </p>
                      <p
                        v-if="topic.briefingZh && topic.briefingZh !== topic.summary"
                        class="text-xs text-teal-700/90 dark:text-teal-300/90 mt-1 leading-relaxed"
                      >
                        {{ topic.briefingZh }}
                      </p>
                    </div>
                  </div>
                  <span class="text-xs font-mono font-bold text-teal-700 dark:text-teal-300 tabular-nums shrink-0">
                    Score {{ topic.hotScore }}
                  </span>
                </div>

                <div class="flex items-center gap-2 text-xs text-gray-400 dark:text-gray-500 font-mono tabular-nums flex-wrap pt-2 border-t border-gray-100 dark:border-gray-700/40">
                  <span class="font-bold text-gray-700 dark:text-gray-300">{{ topic.postCount }} {{ topic.postCount === 1 ? 'post' : 'posts' }}</span>
                  <span aria-hidden="true">·</span>
                  <span>{{ formatNumber(topic.totalViews) }} views</span>
                  <span aria-hidden="true">·</span>
                  <span>{{ topic.channels.length }} {{ topic.channels.length === 1 ? 'channel' : 'channels' }}: {{ topic.channels.slice(0, 3).join(', ') }}</span>
                  <template v-if="topic.remoteFolderDist && topic.remoteFolderDist.length > 0">
                    <span aria-hidden="true">·</span>
                    <span class="text-sky-600 dark:text-sky-400">{{ topic.remoteFolderDist.map(f => f.folder).join(', ') }}</span>
                  </template>
                  <template v-else-if="topic.domains.length > 0">
                    <span aria-hidden="true">·</span>
                    <span class="text-teal-600 dark:text-teal-400">{{ topic.domains.join(', ') }}</span>
                  </template>
                </div>
              </div>
            </div>
          </template>

          <!-- POSTS TAB (Uses Virtualized List for performance) -->
          <template v-else-if="drillDownTab === 'posts'">
            <div>
              <VirtualPostList
                v-if="filteredDrillDownPosts.length > 5"
                :posts="filteredDrillDownPosts"
                :is-dark="isDark"
                :show-rank="true"
                :scroll-container="drillDownScrollRef"
                @open-lightbox="url => emit('open-lightbox', url)"
                @add-to-workspace="p => emit('add-to-workspace', p)"
                @share-post="p => emit('share-post', p)"
                @jump-to-channel="(u, k) => handleChannelClick(u || '')"
              />
              <div v-else class="space-y-4">
                <PostItemView
                  v-for="(post, idx) in filteredDrillDownPosts"
                  :key="post.key || post.id"
                  :post="post"
                  :compact="false"
                  :rank="idx + 1"
                  :is-dark="isDark"
                  @open-lightbox="url => emit('open-lightbox', url)"
                  @add-to-workspace="p => emit('add-to-workspace', p)"
                  @share-post="p => emit('share-post', p)"
                  @jump-to-channel="(u, k) => handleChannelClick(u || post.channelUsername || post.channelId || post.channelName)"
                />
              </div>
            </div>
          </template>

          <!-- CHANNELS TAB (Uses full ChannelViewCard matching View Mode Channel Metadata Widget) -->
          <template v-else-if="drillDownTab === 'channels'">
            <div class="space-y-4">
              <ChannelViewCard
                v-for="(channel, idx) in filteredDrillDownChannels"
                :key="channel.channelId"
                :channel="channel"
                :metadata="getChannelMeta(channel.channelUsername || channel.channelName)"
                :compact="false"
                :rank="idx + 1"
                :is-dark="isDark"
                @select-channel="handleChannelClick"
              />
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- POST DETAIL MODAL                                                     -->
    <!-- ===================================================================== -->
    <div
      v-if="inspectedPost"
      class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
    >
      <div class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200 dark:border-gray-700 shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        <div class="p-4 sm:p-5 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2">
            <span class="text-sm font-bold text-gray-900 dark:text-white">Post Detail</span>
            <span class="text-xs text-gray-400 font-mono">@{{ inspectedPost.channelUsername || inspectedPost.channelName }}</span>
          </div>
          <button
            @click="inspectedPost = null"
            class="h-8 w-8 rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 flex items-center justify-center cursor-pointer"
          >
            <X class="h-4 w-4 text-gray-500 dark:text-gray-300" />
          </button>
        </div>

        <div class="p-4 sm:p-6 overflow-y-auto space-y-4">
          <PostItemView
            :post="inspectedPost"
            :compact="false"
            :is-dark="isDark"
            @open-lightbox="url => emit('open-lightbox', url)"
            @add-to-workspace="p => emit('add-to-workspace', p)"
            @share-post="p => emit('share-post', p)"
            @jump-to-channel="(u, k) => handleChannelClick(u || inspectedPost?.channelUsername || inspectedPost?.channelId || inspectedPost?.channelName || '')"
          />
        </div>

        <div class="p-4 border-t border-gray-100 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40 flex items-center justify-end gap-2">
          <button
            type="button"
            @click="inspectedPost = null"
            class="px-4 py-2 rounded-xl text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer"
          >
            {{ t('listen.hots.close') || 'Close' }}
          </button>
          <button
            type="button"
            @click="handleChannelClick(inspectedPost?.channelUsername || inspectedPost?.channelId || inspectedPost?.channelName || '')"
            class="px-4 py-2 rounded-xl text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
          >
            <span>{{ t('listen.hots.jumpToChannel') || 'Jump to Channel' }}</span>
            <ExternalLink class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- GEMINI API CONFIGURATION MODAL                                        -->
    <!-- ===================================================================== -->
    <div
      v-if="isApiKeyModalOpen"
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
    >
      <div class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200 dark:border-gray-700 shadow-2xl w-full max-w-md overflow-hidden p-6 space-y-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <div class="h-8 w-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Key class="h-4 w-4" />
            </div>
            <h4 class="text-base font-black text-gray-900 dark:text-white">
              {{ t('listen.hots.geminiTokenModalTitle') || 'Gemini API Configuration' }}
            </h4>
          </div>
          <button
            @click="isApiKeyModalOpen = false"
            class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
          {{ t('listen.hots.geminiTokenPrompt') || 'Enter your Gemini API key to enable AI-powered topic clustering and editorial titles using gemini-3.1-flash-lite:' }}
        </p>

        <div class="space-y-1">
          <input
            v-model="apiKeyInput"
            type="password"
            :placeholder="t('listen.hots.geminiTokenPlaceholder') || 'AIzaSy...'"
            class="w-full px-3.5 py-2.5 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-mono text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500/50"
          />
          <p v-if="apiKeyFeedback" class="text-xs text-indigo-600 dark:text-indigo-400 font-medium">
            {{ apiKeyFeedback }}
          </p>
        </div>

        <div class="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            @click="apiKeyInput = ''; saveApiKey();"
            class="px-3 py-2 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
          >
            {{ t('listen.hots.clearToken') || 'Clear Key' }}
          </button>
          <button
            type="button"
            @click="saveApiKey"
            class="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs cursor-pointer"
          >
            {{ t('listen.hots.saveToken') || 'Save & Enable AI' }}
          </button>
        </div>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- LOCAL SEMANTIC EMBEDDING CACHE MODAL                                  -->
    <!-- ===================================================================== -->
    <div
      v-if="isEmbedCacheModalOpen"
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
      @click.self="isEmbedCacheModalOpen = false"
    >
      <div class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200 dark:border-gray-700 shadow-2xl w-full max-w-lg overflow-hidden p-6 space-y-4">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="h-9 w-9 rounded-xl bg-cyan-50 dark:bg-cyan-950/60 text-cyan-600 dark:text-cyan-400 border border-cyan-200/70 dark:border-cyan-800/60 flex items-center justify-center shrink-0">
              <Database class="h-4 w-4" />
            </div>
            <div class="min-w-0">
              <h4 class="text-sm sm:text-base font-black text-gray-900 dark:text-white truncate">
                {{ t('listen.hots.embedCacheTitle') || 'Local Semantic Embedding Cache' }}
              </h4>
              <p class="text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate">
                {{ HOTS_EMBED_MODEL_ID }}
              </p>
            </div>
          </div>
          <button
            type="button"
            @click="isEmbedCacheModalOpen = false"
            class="h-8 w-8 rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-500 dark:text-gray-300 flex items-center justify-center cursor-pointer shrink-0"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <p class="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
          {{ t('listen.hots.embedCacheDesc') || 'Multilingual sentence embeddings run 100% locally via ONNX Runtime & Web Workers. Both model weights and computed post vectors are cached in your browser.' }}
        </p>

        <!-- Stats Summary Grid -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="p-3 rounded-2xl bg-gray-50 dark:bg-gray-900/60 border border-gray-200/70 dark:border-gray-700/70 space-y-1">
            <div class="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
              {{ t('listen.hots.modelWeightsLabel') || 'ONNX Model Weights (INT8)' }}
            </div>
            <div class="flex items-center justify-between gap-2">
              <span
                class="text-xs font-bold"
                :class="neuralCacheStatus?.isCached ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'"
              >
                {{
                  neuralCacheStatus?.isCached
                    ? (t('listen.hots.modelCached') || 'Cached offline')
                    : (t('listen.hots.modelNotCached') || 'Not downloaded')
                }}
              </span>
              <span class="text-xs font-mono tabular-nums text-gray-700 dark:text-gray-200 font-bold">
                {{
                  neuralCacheStatus?.isCached
                    ? formatBytes(neuralCacheStatus.totalBytes || neuralCacheStatus.approxBytes)
                    : neuralCacheStatus?.partialBytes
                      ? `${formatBytes(neuralCacheStatus.partialBytes)} / ${formatBytes(neuralCacheStatus.totalBytes || neuralCacheStatus.approxBytes)}`
                      : `~${formatBytes(neuralCacheStatus?.approxBytes || 118400000)}`
                }}
              </span>
            </div>
          </div>

          <div class="p-3 rounded-2xl bg-gray-50 dark:bg-gray-900/60 border border-gray-200/70 dark:border-gray-700/70 space-y-1">
            <div class="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
              {{ t('listen.hots.vectorStoreLabel') || 'IndexedDB Post Vectors (384-d)' }}
            </div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-mono font-bold tabular-nums text-gray-900 dark:text-white">
                {{ (neuralCacheStatus?.count ?? 0).toLocaleString() }} {{ t('listen.hots.vectorsUnit') || 'vectors' }}
              </span>
              <span class="text-xs font-mono tabular-nums text-gray-500 dark:text-gray-400">
                {{ formatBytes(neuralCacheStatus?.vectorBytes) }}
              </span>
            </div>
          </div>
        </div>

        <!-- Execution Backend Preference -->
        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-gray-700 dark:text-gray-200">
              {{ t('listen.hots.executorLabel') || 'Execution Backend' }}
            </span>
            <span v-if="neuralCacheStatus?.provider" class="text-[11px] font-mono text-cyan-600 dark:text-cyan-400 font-semibold uppercase">
              Active: {{ neuralCacheStatus.provider }}
            </span>
          </div>
          <div class="grid grid-cols-3 gap-1.5 bg-gray-100/90 dark:bg-gray-900/70 p-1 rounded-xl border border-gray-200/70 dark:border-gray-700/70">
            <button
              type="button"
              @click="handleExecutorChange('auto')"
              class="px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap"
              :class="executorPreference === 'auto' ? 'bg-white dark:bg-gray-800 text-cyan-600 dark:text-cyan-400 shadow-xs' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'"
            >
              Auto (WebGPU/WASM)
            </button>
            <button
              type="button"
              @click="handleExecutorChange('webgpu')"
              class="px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap"
              :class="executorPreference === 'webgpu' ? 'bg-white dark:bg-gray-800 text-cyan-600 dark:text-cyan-400 shadow-xs' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'"
            >
              WebGPU
            </button>
            <button
              type="button"
              @click="handleExecutorChange('wasm')"
              class="px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap"
              :class="executorPreference === 'wasm' ? 'bg-white dark:bg-gray-800 text-cyan-600 dark:text-cyan-400 shadow-xs' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'"
            >
              WASM CPU
            </button>
          </div>
        </div>

        <!-- Live Warmup Progress -->
        <div
          v-if="isWarmingUpModel"
          class="p-3 rounded-2xl bg-cyan-50 dark:bg-cyan-950/40 border border-cyan-200/70 dark:border-cyan-800/60 space-y-1.5"
        >
          <div class="flex items-center justify-between gap-2 text-xs font-semibold text-cyan-900 dark:text-cyan-200">
            <span class="truncate">{{ computeProgress.message || 'Downloading embedding model...' }}</span>
            <span class="font-mono font-bold tabular-nums shrink-0">{{ computeProgress.percent }}%</span>
          </div>
          <div class="h-1.5 w-full rounded-full bg-cyan-200/60 dark:bg-cyan-900/60 overflow-hidden">
            <div
              class="h-full bg-cyan-600 dark:bg-cyan-400 transition-all duration-200"
              :style="{ width: `${Math.min(100, Math.max(4, computeProgress.percent))}%` }"
            ></div>
          </div>
        </div>

        <p v-if="embedActionFeedback" class="text-xs font-semibold text-cyan-700 dark:text-cyan-300">
          {{ embedActionFeedback }}
        </p>

        <!-- Actions Footer -->
        <div class="flex items-center justify-between gap-2 pt-2 flex-wrap">
          <button
            type="button"
            @click="handleClearEmbedCache"
            :disabled="isClearingEmbedCache || isWarmingUpModel"
            class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Trash2 class="h-3.5 w-3.5" />
            <span>{{ t('listen.hots.clearEmbedCache') || 'Clear Cache' }}</span>
          </button>

          <div class="flex items-center gap-2">
            <button
              v-if="isWarmingUpModel"
              type="button"
              @click="abortNeuralTask"
              class="px-3 py-2 rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 cursor-pointer whitespace-nowrap"
            >
              {{ t('listen.hots.abortDownload') || 'Abort' }}
            </button>
            <button
              v-else
              type="button"
              @click="handleWarmupEmbedModel"
              :disabled="isClearingEmbedCache"
              class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-cyan-600 hover:bg-cyan-700 text-white shadow-xs cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <CheckCircle2 v-if="neuralCacheStatus?.isCached" class="h-3.5 w-3.5" />
              <Download v-else class="h-3.5 w-3.5" />
              <span>
                {{
                  neuralCacheStatus?.isCached
                    ? (t('listen.hots.verifyWarmupModel') || 'Warmup Runtime')
                    : (t('listen.hots.downloadWarmupModel') || 'Download Model (~113 MB)')
                }}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- PRE-CLUSTERING SPAM FILTER SETTINGS & INSPECTOR MODAL                 -->
    <!-- ===================================================================== -->
    <HotsSpamFilterModal
      :is-open="isSpamModalOpen"
      :mode="spamFilterMode"
      :sensitivity="spamSensitivity"
      :filtered-spam-posts="analysisResult?.filteredSpamPosts || []"
      :substantive-posts="analysisResult?.substantivePosts || []"
      :is-computing="isComputing"
      @close="isSpamModalOpen = false"
      @update:mode="handleSpamFilterModeChange"
      @update:sensitivity="handleSpamSensitivityChange"
      @recompute="handleSpamRecompute"
      @select-channel="(ch) => { isSpamModalOpen = false; emit('select-channel', ch); }"
    />
  </div>
</template>
