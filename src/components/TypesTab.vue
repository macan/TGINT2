<script setup lang="ts">
import { ref, reactive, computed, onMounted, onUnmounted, watch, nextTick } from "vue";
import {
  Tag,
  Search,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowUpRight,
  Eye,
  Waypoints,
  X,
  RefreshCw,
  Pause,
  Play,
  RotateCcw,
  ExternalLink,
  ShieldAlert,
  Globe2,
  Sparkles,
  BarChart3,
  Layers,
  Cpu,
  Clock,
  Check,
  Radio,
  FileText,
  BookmarkCheck,
  Award,
  AlertTriangle,
  WifiOff,
  Zap,
  Users,
  CheckCircle2,
  Copy,
  Loader2,
  Image as ImageIcon,
  Info,
  Languages,
  Database,
  LayoutGrid,
  Cloud,
  CloudOff,
  Download,
  MessageSquare,
  ChevronDown
} from "lucide-vue-next";
import { useI18n } from "../i18n";
import {
  probeLz4Endpoint,
  StreamingLz4FrameDecoder,
  CLASSIFY_LZ4_URL,
  CLASSIFY_RAW_URL
} from "../utils/lz4Stream";
import {
  parseNaturalLanguageQueryWithSystemOne,
  parseQueryFastRules,
  matchesDistributionAwareFilter,
  calculateDistributionAwareScore,
  type ParsedFilterCriteria
} from "../utils/systemoneFilter";
import {
  initTypesDB,
  getTypesCacheMeta,
  saveTypesCacheMeta,
  batchSaveClassifiedChannels,
  saveLz4Blob,
  getLz4Blob,
  savePartialLz4Checkpoint,
  getPartialLz4Checkpoint,
  clearPartialLz4Checkpoint,
  loadAllCompactRecords,
  saveCompactRecordsSnapshot,
  getChannelsByHandles,
  getChannelByHandle,
  clearTypesCache,
  clearChannelsStoreOnly,
  getTypesDbStats,
  getCachedChannelsCount,
  cleanChannelHandle,
  normalizeChannelKey,
  type TypesCacheMeta,
  type CompactChannelRecord,
  type ClassifiedChannel
} from "../utils/indexedDbTypes";
import {
  toCompactRecord,
  matchesCompactFilter,
  compareCompactRecords
} from "../utils/typesCompactIndex";
import TypesTileTreemapFilter from "./types/TypesTileTreemapFilter.vue";
import TypesChannelSimilarityLookup from "./types/TypesChannelSimilarityLookup.vue";
import ChannelSuggestionsPanel from "./ChannelSuggestionsPanel.vue";
import {
  searchSimilarChannelsByChannel,
  type ChannelClassificationProfile,
  type ChannelSimilarityHit,
} from "../utils/remoteChannelSimilarity";
import {
  fetchDirectorySummary,
  queryDirectoryChannels,
  lookupDirectoryChannel,
  buildDirectoryExportUrl,
  clearDirectoryChannelsCache,
  mapDirectoryChannelToClassified,
  mapUiSortToDirectorySort,
  TypesDirectoryApiError,
  type DirectorySummaryResponse,
  type DirectoryFilterParams,
  type EnrichedClassifiedChannel,
} from "../utils/remoteTypesDirectory";

import type { ListenItem } from "../types";

const { t } = useI18n();

const props = withDefaults(
  defineProps<{
    listenDirectory?: ListenItem[];
  }>(),
  {
    listenDirectory: () => [],
  }
);

const emit = defineEmits<{
  (e: "explore-channel", channel: string): void;
  (e: "add-to-listen", payload: { name: string; username: string }): void;
}>();

const normalizeListenHandle = (raw?: string | null): string => {
  if (!raw) return "";
  return String(raw)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "")
    .trim();
};

const listenChannelMap = computed(() => {
  const map = new Map<string, ListenItem>();
  const traverse = (nodes: ListenItem[] | undefined) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (node.isFolder) {
        traverse(node.children);
        continue;
      }
      if (node.type !== "keyword") {
        const key = normalizeListenHandle(node.argument || node.name);
        if (key && !map.has(key)) {
          map.set(key, node);
        }
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        traverse(node.children);
      }
    }
  };
  traverse(props.listenDirectory);
  return map;
});

const getListenDirectoryItem = (channel?: string | null): ListenItem | null => {
  const key = normalizeListenHandle(channel);
  if (!key) return null;
  return listenChannelMap.value.get(key) || null;
};

const isInListenDirectory = (channel?: string | null): boolean =>
  getListenDirectoryItem(channel) !== null;

// Ingestion and Streaming State
const compactItems = ref<CompactChannelRecord[]>([]);
const items = compactItems; // Backwards-compatible alias for reactive length and filtering bindings
const channelIndexMap = new Map<string, number>();

// IndexedDB Cache and Background Sync State
const cachedChannelsCount = ref<number>(0);
const cachedTotalBytes = ref<number | null>(null);
const isCacheLoaded = ref<boolean>(false);
const isCheckingCache = ref<boolean>(false);
const isClearingCache = ref<boolean>(false);
const cacheLoadingProgress = ref<string>("");

// Active Page Lazy Hydration Map
const hydratedPageMap = reactive(new Map<string, ClassifiedChannel>());
const isHydratingPage = ref<boolean>(false);

// Background Sync & Revalidation State
const isBackgroundSyncing = ref(false);
const isBackgroundSyncPaused = ref(false);
const backgroundSyncStatus = ref<"fresh" | "checking" | "syncing" | "paused" | "uncertain" | "remote_updated" | "error" | "">("");
const backgroundSyncMessage = ref<string>("");
const bgSyncLoadedBytes = ref(0);
const bgSyncTotalBytes = ref<number | null>(null);
const bgSyncDecompressedBytes = ref(0);
const bgSyncIsUsingLz4 = ref(false);
const bgSyncIsProbing = ref(false);
let backgroundSyncTimer: any = null;
let backgroundSyncAbortController: AbortController | null = null;
let probedStreamLastModified: string | null = null;
let probedStreamEtag: string | null = null;

const isStreaming = ref(false);
const isPaused = ref(false);
const isCompleted = ref(false);
const streamError = ref<string | null>(null);
const loadedBytes = ref(0);
const totalBytesEstimated = ref(139125200); // Exact size on i.gogingko.net: 139125200 bytes (~139.13 MB)
const totalParsedLines = ref(0);

// Memory safety limit for multi-million scaling
const MAX_LIMIT_OPTIONS = [
  { label: "25,000", value: 25000 },
  { label: "50,000", value: 50000 },
  { label: "100,000", value: 100000 },
  { label: "250,000", value: 250000 },
  { label: "Unlimited", value: Infinity }
];
const memoryLimit = ref<number>(Infinity);

// Resumable Range Streaming & Auto-Recovery State
const isAutoRetrying = ref(false);
const retryAttempt = ref(0);
const maxRetries = 25;
const retryCountdown = ref(0);
const lastResumedByteOffset = ref<number | null>(null);
const isRangeSupported = ref(true);
const hasParsedTotalFromContentRange = ref(false);
const contentRangeTotalLength = ref<number | null>(null);
const serverTotalLength = ref<number | null>(null);

// LZ4 Compressed Stream & Probing State
const isUsingLz4 = ref(false);
const isProbingLz4 = ref(false);
const lz4ProbeStatus = ref<"probing" | "available" | "unavailable">("probing");
const lz4ProbeMessage = ref<string>("");
const decompressedBytesCount = ref(0);
const activeStreamEndpoint = ref<string>(CLASSIFY_RAW_URL);

let abortController: AbortController | null = null;
let readerRef: ReadableStreamDefaultReader<Uint8Array> | null = null;
let streamLineRemainder = "";
let lastChunkReceivedTime = Date.now();
let stallWatchdogTimer: any = null;
let isStallTriggered = false;
let retryTimeoutId: any = null;
let retryCountdownInterval: any = null;
let profileHoverTimer: any = null;
let profileLeaveTimer: any = null;

// Resumable LZ4 stream state & watchdog tuning (shared across Range resume boundaries)
const STREAM_STALL_TIMEOUT_MS = 15000;
const STREAM_STALL_CHECK_INTERVAL_MS = 2000;
const PARTIAL_CHECKPOINT_INTERVAL_BYTES = 4 * 1024 * 1024; // checkpoint every 4 MB
const BG_SYNC_MAX_RETRIES = 25;

// Foreground resumable LZ4 state (preserved across pauses, stalls, and Range retries)
let fgLz4Chunks: Uint8Array[] = [];
let fgLz4ChunksTotalBytes = 0;
let fgLastCheckpointedBytes = 0;
let fgLz4Decoder: StreamingLz4FrameDecoder | null = null;
let fgTextDecoder: TextDecoder | null = null;
let fgBatch: ClassifiedChannel[] = [];
let fgLastFlushTime = Date.now();

// Background sync resumable LZ4 state & stall watchdog
let bgLz4Chunks: Uint8Array[] = [];
let bgLz4ChunksTotalBytes = 0;
let bgLastCheckpointedBytes = 0;
let bgLz4Decoder: StreamingLz4FrameDecoder | null = null;
let bgTextDecoder: TextDecoder | null = null;
let bgSyncRemainder = "";
let bgSyncBatch: ClassifiedChannel[] = [];
let bgSyncEtag: string | null = null;
let bgSyncLastModified: string | null = null;
let bgSyncExpectedLength: number | null = null;
let bgSyncLastChunkTime = Date.now();
let bgSyncStallTimer: any = null;
let bgSyncStallTriggered = false;
let bgSyncRetryTimer: any = null;
let bgSyncRetryAttempt = 0;
let bgReaderRef: ReadableStreamDefaultReader<Uint8Array> | null = null;

// Unified Progress Bar Computeds (shared between initial/manual stream and background sync)
const isBgSyncProgressActive = computed(
  () =>
    isBackgroundSyncing.value ||
    ((backgroundSyncStatus.value === "paused" || backgroundSyncStatus.value === "syncing") &&
      bgSyncLoadedBytes.value > 0)
);

const displayProgressIsUsingLz4 = computed(() =>
  isBgSyncProgressActive.value ? bgSyncIsUsingLz4.value : isUsingLz4.value
);

const displayProgressDecompressedBytes = computed(() =>
  isBgSyncProgressActive.value ? bgSyncDecompressedBytes.value : decompressedBytesCount.value
);

const displayProgressLoadedBytes = computed(() => {
  if (isBgSyncProgressActive.value) return bgSyncLoadedBytes.value;
  if (isStreaming.value || isPaused.value || loadedBytes.value > 0) return loadedBytes.value;
  if (isCacheLoaded.value && cachedTotalBytes.value && cachedTotalBytes.value > 0) {
    return cachedTotalBytes.value;
  }
  return 0;
});

const displayProgressExactTotalBytes = computed<number | null>(() => {
  if (isBgSyncProgressActive.value) return bgSyncTotalBytes.value;
  if (isStreaming.value || isPaused.value || loadedBytes.value > 0) {
    return contentRangeTotalLength.value ?? serverTotalLength.value;
  }
  if (isCacheLoaded.value && cachedTotalBytes.value && cachedTotalBytes.value > 0) {
    return cachedTotalBytes.value;
  }
  return null;
});

const displayProgressTotalBytes = computed(() => {
  if (displayProgressExactTotalBytes.value && displayProgressExactTotalBytes.value > 0) {
    return displayProgressExactTotalBytes.value;
  }
  if (isBgSyncProgressActive.value) {
    return bgSyncIsUsingLz4.value ? 40608576 : 88906687;
  }
  return totalBytesEstimated.value;
});

const displayProgressPercent = computed(() => {
  if (isBgSyncProgressActive.value && bgSyncIsProbing.value && bgSyncLoadedBytes.value === 0) {
    return 0;
  }
  if (
    !isBgSyncProgressActive.value &&
    !isStreaming.value &&
    !isPaused.value &&
    isCompleted.value &&
    displayProgressLoadedBytes.value === 0
  ) {
    return 100;
  }
  const total = displayProgressTotalBytes.value;
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.round((displayProgressLoadedBytes.value / total) * 100));
});

// Hybrid Data Source State (HTTP Directory API primary + Intelligent IndexedDB Cache failover)
const dataSourceMode = ref<"api" | "local">("api");
const apiHealth = ref<"checking" | "healthy" | "offline">("checking");
const apiFailureReason = ref<string>("");
const remoteSummary = ref<DirectorySummaryResponse | null>(null);
const remoteChannels = ref<EnrichedClassifiedChannel[]>([]);
const remoteTotal = ref<number>(0);
const isLoadingRemote = ref<boolean>(false);
const isProbingApi = ref<boolean>(false);
const lastApiQueryMs = ref<number | null>(null);
const showCachePanel = ref<boolean>(false);
const showExportMenu = ref<boolean>(false);

let directoryAbortController: AbortController | null = null;
let directoryDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let bgCacheStartupTimer: ReturnType<typeof setTimeout> | null = null;
let activeRemoteRequestSeq = 0;

// Quiet non-reactive compact accumulator used when background LZ4 sync runs during Live API mode
// so 339k records never churn Vue reactivity or JS heap while browsing HTTP API results.
let bgQuietCompactRecords: CompactChannelRecord[] = [];
let bgQuietIndexMap = new Map<string, number>();

// Filtering and Search State (Multi-Select Topics & Regions + Multi-Domain Directory Filters)
const searchQuery = ref("");
const selectedTopics = ref<string[]>([]);
const selectedCountries = ref<string[]>([]);
const includeSecondaryTopic = ref(false);
const includeSecondaryCountry = ref(false);
const inListenFilter = ref<boolean | null>(null); // null = all, true = monitored in Listen, false = undiscovered
const hasLinkedGroupFilter = ref(false);

const toggleTopic = (topicKey: string) => {
  if (topicKey === "all") {
    selectedTopics.value = [];
    return;
  }
  const idx = selectedTopics.value.indexOf(topicKey);
  if (idx >= 0) {
    selectedTopics.value = selectedTopics.value.filter((k) => k !== topicKey);
  } else {
    selectedTopics.value = [...selectedTopics.value, topicKey];
  }
};

const toggleCountry = (countryKey: string) => {
  if (countryKey === "all") {
    selectedCountries.value = [];
    return;
  }
  const idx = selectedCountries.value.indexOf(countryKey);
  if (idx >= 0) {
    selectedCountries.value = selectedCountries.value.filter((k) => k !== countryKey);
  } else {
    selectedCountries.value = [...selectedCountries.value, countryKey];
  }
};

const clearTopics = () => {
  selectedTopics.value = [];
};

const clearCountries = () => {
  selectedCountries.value = [];
};

// View mode for category filters (classic chip buttons vs tile treemap matrix)
const filterViewMode = ref<"classic" | "tile">(
  typeof window !== "undefined" && localStorage.getItem("types_filter_view_mode") === "classic"
    ? "classic"
    : "tile"
);

watch(filterViewMode, (newVal) => {
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem("types_filter_view_mode", newVal);
    } catch {}
  }
});

// Natural Language SystemOne Filter State
const nlQuery = ref("");
const isNlParsing = ref(false);
const activeNlFilter = ref<ParsedFilterCriteria | null>(null);

const hasActiveNlRules = computed(() => {
  if (!activeNlFilter.value) return false;
  return (
    !!activeNlFilter.value.topic ||
    (activeNlFilter.value.targetTopics && activeNlFilter.value.targetTopics.length > 0) ||
    (activeNlFilter.value.targetRegions && activeNlFilter.value.targetRegions.length > 0) ||
    !!activeNlFilter.value.domesticOrientation ||
    (activeNlFilter.value.minReadValue !== null && activeNlFilter.value.minReadValue !== undefined)
  );
});

const NL_SUGGESTIONS = computed(() => [
  { label: `🇨🇳 🇯🇵 ${t('types.sugChinaTech')}`, query: "High Technology in China" },
  { label: `🪖 🇺🇦 ${t('types.sugUkraineMilitary')}`, query: "critical military updates in Ukraine" },
  { label: `🇷🇺 📰 ${t('types.sugRussiaDomestic')}`, query: "domestic Russia news" },
  { label: `🌏 🤖 ${t('types.sugUsAllies')}`, query: "strategic US allies asia" },
  { label: `📈 🇪🇺 ${t('types.sugEuHighQuality')}`, query: "substantive financial European Union" },
  { label: `🏛️ 🇺🇸 ${t('types.sugFinanceCritical')}`, query: "critical finance and markets" }
]);

const handleNlSearch = async (queryText?: string) => {
  const target = (queryText !== undefined ? queryText : nlQuery.value).trim();
  if (!target) {
    activeNlFilter.value = null;
    return;
  }
  nlQuery.value = target;

  // 1. Immediate instant fast-rules pre-filter (<5ms latency)
  activeNlFilter.value = parseQueryFastRules(target);
  sortBy.value = "aiRelevance";

  // 2. Background Kev SystemOne AI call
  isNlParsing.value = true;
  try {
    const aiParsed = await parseNaturalLanguageQueryWithSystemOne(target);
    if (nlQuery.value.trim() === target) {
      activeNlFilter.value = aiParsed;
    }
  } catch (err) {
    console.warn("Kev SystemOne NL parse error:", err);
  } finally {
    isNlParsing.value = false;
  }
};

const clearNlFilter = () => {
  nlQuery.value = "";
  activeNlFilter.value = null;
  if (sortBy.value === "aiRelevance") {
    sortBy.value = "readValDesc";
  }
};

const removeTopicCriteria = (topicToRemove?: string) => {
  if (!activeNlFilter.value) return;
  if (!topicToRemove) {
    activeNlFilter.value = {
      ...activeNlFilter.value,
      topic: null,
      topicConfidence: undefined,
      targetTopics: [],
      topicConfidences: {}
    };
    return;
  }
  const updatedTopics = (activeNlFilter.value.targetTopics || []).filter((t) => t !== topicToRemove);
  const updatedConf = { ...(activeNlFilter.value.topicConfidences || {}) };
  delete updatedConf[topicToRemove];
  activeNlFilter.value = {
    ...activeNlFilter.value,
    targetTopics: updatedTopics,
    topicConfidences: updatedConf,
    topic: updatedTopics[0] || null,
    topicConfidence: updatedTopics[0] ? updatedConf[updatedTopics[0]] : undefined
  };
};

const removeRegionCriteria = (region: string) => {
  if (!activeNlFilter.value) return;
  const updatedRegions = activeNlFilter.value.targetRegions.filter((r) => r !== region);
  const updatedConf = { ...(activeNlFilter.value.regionConfidences || {}) };
  delete updatedConf[region];
  activeNlFilter.value = {
    ...activeNlFilter.value,
    targetRegions: updatedRegions,
    regionConfidences: updatedConf
  };
};

const removeDomesticCriteria = () => {
  if (!activeNlFilter.value) return;
  activeNlFilter.value = {
    ...activeNlFilter.value,
    domesticOrientation: null,
    domesticConfidence: undefined
  };
};

const removeReadValueCriteria = () => {
  if (!activeNlFilter.value) return;
  activeNlFilter.value = {
    ...activeNlFilter.value,
    minReadValue: null,
    readValueTier: null,
    readValueConfidence: undefined
  };
};

const applyNlPreset = (presetQuery: string) => {
  handleNlSearch(presetQuery);
};

// Domestic Affairs filter
const domesticPreset = ref<"all" | "high" | "mid" | "low">("all");
const domesticMinScore = ref<number>(0);

// Read Value filter (Supports score slider, presets, and mixed legacy format)
const readValuePreset = ref<"all" | "critical" | "substantive" | "background" | "low" | "hasReadValue" | "legacyOnly" | "custom">("all");
const readValueMinScore = ref<number>(0);

const sortBy = ref<
  "aiRelevance" | "readValDesc" | "readValAsc" | "topicConf" | "countryConf" | "domesticDesc" | "domesticAsc" | "channelAsc" | "updatedDesc" | "latencyAsc"
>("readValDesc");

// Pagination State
const currentPage = ref(1);
const pageSize = ref(24);
const PAGE_SIZE_OPTIONS = [24, 48, 96];

// Slide-over Drawer for Deep Inspection
const selectedInspectionItem = ref<EnrichedClassifiedChannel | null>(null);
const isDrawerOpen = ref(false);
const drawerHistory = ref<EnrichedClassifiedChannel[]>([]);
const drawerSuggestionsRef = ref<HTMLElement | null>(null);

const openDrawer = async (
  item: EnrichedClassifiedChannel,
  options?: { focusSimilar?: boolean; pushHistory?: boolean }
) => {
  const mapKey = normalizeChannelKey(item.channel);
  let fullItem: EnrichedClassifiedChannel = hydratedPageMap.get(mapKey) || item;
  const needsHydration =
    Object.keys(fullItem.topicProbs || {}).length <= 1 ||
    Object.keys(fullItem.countryProbs || {}).length <= 1;

  if (needsHydration) {
    if (dataSourceMode.value === "api") {
      try {
        const remoteRecord = await lookupDirectoryChannel(item.channel);
        if (remoteRecord) {
          fullItem = mapDirectoryChannelToClassified(remoteRecord);
          hydratedPageMap.set(mapKey, fullItem);
        }
      } catch {
        // Fall through to local IndexedDB lookup
      }
    }
    if (Object.keys(fullItem.topicProbs || {}).length <= 1) {
      const fromDb = await getChannelByHandle(item.channel);
      if (fromDb) {
        fullItem = { ...fullItem, ...fromDb };
        hydratedPageMap.set(mapKey, fullItem);
      }
    }
  }
  if (options?.pushHistory && selectedInspectionItem.value) {
    drawerHistory.value = [...drawerHistory.value, selectedInspectionItem.value];
  } else if (!options?.pushHistory) {
    drawerHistory.value = [];
  }
  selectedInspectionItem.value = fullItem;
  isDrawerOpen.value = true;
  fetchChannelJobMeta(fullItem.channel);

  if (options?.focusSimilar) {
    await nextTick();
    setTimeout(() => {
      drawerSuggestionsRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 120);
  }
};

const similarityLookupRef = ref<InstanceType<typeof TypesChannelSimilarityLookup> | null>(null);

const profileToClassifiedChannel = (profile: ChannelClassificationProfile): EnrichedClassifiedChannel => {
  const topicProbs =
    profile.topic_probs && Object.keys(profile.topic_probs).length > 0
      ? profile.topic_probs
      : profile.topic
        ? { [profile.topic]: profile.topic_confidence ?? 1 }
        : {};
  const countryProbs =
    profile.country_probs && Object.keys(profile.country_probs).length > 0
      ? profile.country_probs
      : profile.target_country
        ? { [profile.target_country]: profile.target_country_confidence ?? 1 }
        : {};
  const readValueProbs = profile.read_value_probs || {};
  return {
    channel: profile.channel_key,
    channelLower: profile.channel_key_lower || profile.channel_key.toLowerCase(),
    topic: profile.topic || "unknown",
    topicConf: profile.topic_confidence ?? topicProbs[profile.topic || ""] ?? 0,
    topicProbs,
    country: profile.target_country || "unknown",
    countryConf: profile.target_country_confidence ?? countryProbs[profile.target_country || ""] ?? 0,
    countryProbs,
    domestic: profile.is_domestic_affairs ?? 0,
    hasReadValue: profile.read_value_score != null,
    readValueScore: profile.read_value_score ?? null,
    readValueProbs,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    model: profile.model || "tg-hots-mc",
  };
};

const handleInspectSimilarityHit = async (hit: ChannelSimilarityHit) => {
  if (dataSourceMode.value === "api") {
    try {
      const remoteRecord = await lookupDirectoryChannel(hit.channel_key);
      if (remoteRecord) {
        await openDrawer(mapDirectoryChannelToClassified(remoteRecord));
        return;
      }
    } catch {
      // Fall back to local IndexedDB or hit profile
    }
  }
  const fromDb = await getChannelByHandle(hit.channel_key);
  if (fromDb) {
    await openDrawer(fromDb);
    return;
  }
  await openDrawer(profileToClassifiedChannel(hit));
};

const handlePivotDrawerChannel = async (channelHandle: string) => {
  const clean = channelHandle.replace(/^@/, "").trim();
  if (!clean) return;
  if (dataSourceMode.value === "api") {
    try {
      const remoteRecord = await lookupDirectoryChannel(clean);
      if (remoteRecord) {
        await openDrawer(mapDirectoryChannelToClassified(remoteRecord), { pushHistory: true });
        return;
      }
    } catch {
      // Fall through to IndexedDB / similarity fallback
    }
  }
  const fromDb = await getChannelByHandle(clean);
  if (fromDb) {
    await openDrawer(fromDb, { pushHistory: true });
    return;
  }
  try {
    const remote = await searchSimilarChannelsByChannel(clean, { top_k: 1 });
    if (remote?.query) {
      await openDrawer(profileToClassifiedChannel(remote.query), { pushHistory: true });
      return;
    }
  } catch {
    // Fall back to minimal shell if channel is not indexed on remote API
  }
  await openDrawer(
    {
      channel: clean,
      topic: "unknown",
      topicConf: 0,
      topicProbs: {},
      country: "unknown",
      countryConf: 0,
      countryProbs: {},
      domestic: 0,
      hasReadValue: false,
      readValueScore: null,
      readValueProbs: {},
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      model: "",
    },
    { pushHistory: true }
  );
};

const handleStepBackDrawer = () => {
  if (drawerHistory.value.length === 0) return;
  const nextStack = [...drawerHistory.value];
  const prevItem = nextStack.pop()!;
  drawerHistory.value = nextStack;
  selectedInspectionItem.value = prevItem;
  fetchChannelJobMeta(prevItem.channel);
};

const closeDrawer = () => {
  isDrawerOpen.value = false;
  drawerHistory.value = [];
};

// Topic Metadata & Styling
const TOPIC_CONFIG: Record<string, { label: string; color: string; bg: string; border: string }> = {
  technology: { label: "Technology", color: "text-cyan-700 dark:text-cyan-300", bg: "bg-cyan-50 dark:bg-cyan-950/60", border: "border-cyan-200 dark:border-cyan-800" },
  general_news: { label: "News", color: "text-blue-700 dark:text-blue-300", bg: "bg-blue-50 dark:bg-blue-950/60", border: "border-blue-200 dark:border-blue-800" },
  blog: { label: "Blog", color: "text-emerald-700 dark:text-emerald-300", bg: "bg-emerald-50 dark:bg-emerald-950/60", border: "border-emerald-200 dark:border-emerald-800" },
  financial: { label: "Finance", color: "text-amber-700 dark:text-amber-300", bg: "bg-amber-50 dark:bg-amber-950/60", border: "border-amber-200 dark:border-amber-800" },
  military: { label: "Military", color: "text-rose-700 dark:text-rose-300", bg: "bg-rose-50 dark:bg-rose-950/60", border: "border-rose-200 dark:border-rose-800" },
  university: { label: "University", color: "text-purple-700 dark:text-purple-300", bg: "bg-purple-50 dark:bg-purple-950/60", border: "border-purple-200 dark:border-purple-800" },
  political: { label: "Politics", color: "text-indigo-700 dark:text-indigo-300", bg: "bg-indigo-50 dark:bg-indigo-950/60", border: "border-indigo-200 dark:border-indigo-800" },
  game: { label: "Game", color: "text-fuchsia-700 dark:text-fuchsia-300", bg: "bg-fuchsia-50 dark:bg-fuchsia-950/60", border: "border-fuchsia-200 dark:border-fuchsia-800" },
  social_movements: { label: "Social Movements", color: "text-violet-700 dark:text-violet-300", bg: "bg-violet-50 dark:bg-violet-950/60", border: "border-violet-200 dark:border-violet-800" },
  spam: { label: "Spam", color: "text-gray-700 dark:text-gray-300", bg: "bg-gray-100 dark:bg-gray-800/80", border: "border-gray-200 dark:border-gray-700" }
};

// Target Country Metadata & Styling (Expanded with us_allies_asia, european_union, africa)
export interface CountryMeta {
  label: string;
  flag: string;
  isNew?: boolean;
}

const COUNTRY_CONFIG: Record<string, CountryMeta> = {
  russia: { label: "Russia", flag: "🇷🇺" },
  china: { label: "China", flag: "🇨🇳" },
  united_states: { label: "United States", flag: "🇺🇸" },
  european_union: { label: "European Union", flag: "🇪🇺", isNew: true },
  us_allies_asia: { label: "US Allies (Asia)", flag: "🌏", isNew: true },
  ukraine: { label: "Ukraine", flag: "🇺🇦" },
  taiwan: { label: "Taiwan", flag: "🇹🇼" },
  israel_palestine: { label: "Israel/Palestine", flag: "🕊️" },
  iran: { label: "Iran", flag: "🇮🇷" },
  africa: { label: "Africa", flag: "🌍", isNew: true },
  international: { label: "International", flag: "🌐" },
  other: { label: "Other", flag: "🗺️" }
};

// Standard Read Value Legend (localized fallback)
const getReadValueLegend = (item: ClassifiedChannel | null, level: string) => {
  if (item?.readValueLegend?.[level]) {
    return item.readValueLegend[level];
  }
  return t(`types.readValue.legend${level}` as any);
};

// Read Value Level Definition Helper
const getReadValueTier = (score: number | null) => {
  if (score === null || score === undefined) {
    return {
      label: t("types.readValue.legacyLabel"),
      shortLabel: t("types.readValue.legacyShort"),
      color: "text-gray-500 dark:text-gray-400",
      bg: "bg-gray-100 dark:bg-gray-800",
      border: "border-gray-200 dark:border-gray-700",
      level: -1
    };
  }
  if (score >= 2.2) {
    return {
      label: t("types.readValue.criticalLabel"),
      shortLabel: t("types.readValue.criticalShort"),
      color: "text-emerald-700 dark:text-emerald-300",
      bg: "bg-emerald-50 dark:bg-emerald-950/60",
      border: "border-emerald-200 dark:border-emerald-800",
      level: 3
    };
  }
  if (score >= 1.5) {
    return {
      label: t("types.readValue.substantiveLabel"),
      shortLabel: t("types.readValue.substantiveShort"),
      color: "text-blue-700 dark:text-blue-300",
      bg: "bg-blue-50 dark:bg-blue-950/60",
      border: "border-blue-200 dark:border-blue-800",
      level: 2
    };
  }
  if (score >= 0.8) {
    return {
      label: t("types.readValue.backgroundLabel"),
      shortLabel: t("types.readValue.backgroundShort"),
      color: "text-amber-700 dark:text-amber-300",
      bg: "bg-amber-50 dark:bg-amber-950/60",
      border: "border-amber-200 dark:border-amber-800",
      level: 1
    };
  }
  return {
    label: t("types.readValue.lowLabel"),
    shortLabel: t("types.readValue.lowShort"),
    color: "text-slate-600 dark:text-slate-400",
    bg: "bg-slate-100 dark:bg-slate-800/80",
    border: "border-slate-200 dark:border-slate-700",
    level: 0
  };
};

// Parse NDJSON line into strongly-typed ClassifiedChannel
const parseLineToItem = (raw: string): ClassifiedChannel | null => {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.channel || !parsed.res || !parsed.res.answers) {
      return null;
    }

    const answers = parsed.res.answers;
    const topic = answers.topic?.choice || "unknown";
    const topicConf = Number(answers.topic?.confidence || 0);
    const topicProbs = answers.topic?.probabilities || {};

    const country = answers.target_country?.choice || "unknown";
    const countryConf = Number(answers.target_country?.confidence || 0);
    const countryProbs = answers.target_country?.probabilities || {};

    const domestic = Number(answers.is_domestic_affairs?.noul ?? 0);

    // Parse read_value (handles both old format without read_value and new format with read_value)
    const readVal = answers.read_value;
    const hasReadValue = Boolean(readVal && typeof readVal.score === "number");
    const readValueScore = hasReadValue ? Number(readVal.score) : null;
    const readValueProbs = (hasReadValue && readVal.probabilities) ? readVal.probabilities : {};
    const readValueLegend = (hasReadValue && readVal.legend) ? readVal.legend : null;

    const tokensIn = Number(parsed.res.usage?.input_tokens || 0);
    const tokensOut = Number(parsed.res.usage?.output_tokens || 0);
    const latencyMs = Number(parsed.res.latency_ms || 0);
    const model = String(parsed.res.model || "kev-latest");

    const originalChannel = cleanChannelHandle(parsed.channel);
    if (!originalChannel) return null;

    return {
      channel: originalChannel,
      topic,
      topicConf,
      topicProbs,
      country,
      countryConf,
      countryProbs,
      domestic,
      hasReadValue,
      readValueScore,
      readValueProbs,
      readValueLegend,
      tokensIn,
      tokensOut,
      latencyMs,
      model
    };
  } catch (e) {
    return null;
  }
};

// Retry Timer and Watchdog Management
const clearRetryTimers = () => {
  if (retryTimeoutId) {
    clearTimeout(retryTimeoutId);
    retryTimeoutId = null;
  }
  if (retryCountdownInterval) {
    clearInterval(retryCountdownInterval);
    retryCountdownInterval = null;
  }
  isAutoRetrying.value = false;
  retryCountdown.value = 0;
};

const stopStallWatchdog = () => {
  if (stallWatchdogTimer) {
    clearInterval(stallWatchdogTimer);
    stallWatchdogTimer = null;
  }
};

const startStallWatchdog = () => {
  stopStallWatchdog();
  stallWatchdogTimer = setInterval(() => {
    if (isStreaming.value && !isPaused.value && abortController) {
      const elapsed = Date.now() - lastChunkReceivedTime;
      // If 15 seconds pass with zero bytes received (including stalled fetch or stalled body stream),
      // abort the stalled request and trigger an automatic HTTP Range resume from loadedBytes.
      if (elapsed > STREAM_STALL_TIMEOUT_MS) {
        console.warn(
          `[Stream Watchdog] Stall detected (${Math.round(elapsed / 1000)}s without incoming data). Cancelling old fetch and triggering Range resumption from byte ${loadedBytes.value}...`
        );
        isStallTriggered = true;
        if (readerRef) {
          void readerRef.cancel().catch(() => {});
        }
        if (abortController) {
          abortController.abort();
        }
      }
    }
  }, STREAM_STALL_CHECK_INTERVAL_MS);
};

// RFC 7233 / 9110 Content-Range parser
export interface ParsedContentRange {
  unit: string;
  start: number | null;
  end: number | null;
  total: number | null;
  raw: string;
}

const parseContentRangeHeader = (headerValue: string | null): ParsedContentRange | null => {
  if (!headerValue) return null;
  const raw = headerValue.trim();
  const match = raw.match(/^([a-zA-Z]+)\s+(?:(\d+)-(\d+)|\*)\/(\d+|\*)$/);
  if (match) {
    const unit = match[1];
    const start = match[2] !== undefined ? parseInt(match[2], 10) : null;
    const end = match[3] !== undefined ? parseInt(match[3], 10) : null;
    const total = match[4] !== "*" ? parseInt(match[4], 10) : null;
    return { unit, start, end, total, raw };
  }

  const totalMatch = raw.match(/\/(\d+)/);
  return {
    unit: "bytes",
    start: null,
    end: null,
    total: totalMatch ? parseInt(totalMatch[1], 10) : null,
    raw
  };
};

const flushFgBatch = () => {
  if (fgBatch.length > 0) {
    const itemsToSave: ClassifiedChannel[] = [];
    for (let i = 0; i < fgBatch.length; i++) {
      const item = fgBatch[i];
      const channelKey = normalizeChannelKey(item.channel);
      if (!channelKey) continue;
      itemsToSave.push(item);

      const compactRec = toCompactRecord(item);
      const existingIdx = channelIndexMap.get(channelKey);
      if (existingIdx !== undefined) {
        compactItems.value[existingIdx] = compactRec;
      } else {
        channelIndexMap.set(channelKey, compactItems.value.length);
        compactItems.value.push(compactRec);
      }
      hydratedPageMap.set(channelKey, item);
    }

    batchSaveClassifiedChannels(itemsToSave)
      .then(() => {
        cachedChannelsCount.value = Math.max(cachedChannelsCount.value, compactItems.value.length);
      })
      .catch((e) => {
        console.warn("IndexedDB batch save error:", e);
      });

    fgBatch.length = 0;
    fgLastFlushTime = Date.now();
  }
};

const resetFgStreamState = (clearPersisted = false) => {
  fgLz4Chunks = [];
  fgLz4ChunksTotalBytes = 0;
  fgLastCheckpointedBytes = 0;
  fgLz4Decoder = null;
  fgTextDecoder = null;
  fgBatch = [];
  streamLineRemainder = "";
  if (clearPersisted) {
    void clearPartialLz4Checkpoint("fg");
  }
};

const ensureFgDecoders = () => {
  if (!fgTextDecoder) {
    fgTextDecoder = new TextDecoder("utf-8");
  }
  if (isUsingLz4.value && !fgLz4Decoder) {
    fgLz4Decoder = new StreamingLz4FrameDecoder((decompBlock) => {
      decompressedBytesCount.value += decompBlock.byteLength;
      const chunkText = fgTextDecoder!.decode(decompBlock, { stream: true });
      const lines = (streamLineRemainder + chunkText).split("\n");
      streamLineRemainder = lines.pop() || "";

      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i].trim();
        if (!rawLine) continue;

        totalParsedLines.value++;
        const item = parseLineToItem(rawLine);
        if (item) {
          fgBatch.push(item);
          if (items.value.length + fgBatch.length >= memoryLimit.value) {
            break;
          }
        }
      }
    });
  }
};

const persistFgCheckpointNow = async () => {
  if (!isUsingLz4.value || fgLz4Chunks.length === 0 || fgLz4ChunksTotalBytes <= fgLastCheckpointedBytes) {
    return;
  }
  try {
    const blob = new Blob(fgLz4Chunks, { type: "application/octet-stream" });
    fgLastCheckpointedBytes = fgLz4ChunksTotalBytes;
    await savePartialLz4Checkpoint("fg", {
      blob,
      loadedBytes: fgLz4ChunksTotalBytes,
      totalBytes: contentRangeTotalLength.value ?? serverTotalLength.value,
      etag: probedStreamEtag,
      lastModified: probedStreamLastModified
    });
  } catch (err) {
    console.warn("[LZ4 Checkpoint] Failed to persist foreground partial blob:", err);
  }
};

const replayFgChunksIntoDecoder = async () => {
  fgLz4Decoder = null;
  fgTextDecoder = new TextDecoder("utf-8");
  streamLineRemainder = "";
  decompressedBytesCount.value = 0;
  totalParsedLines.value = 0;
  fgBatch = [];
  items.value = [];
  channelIndexMap.clear();
  ensureFgDecoders();

  const SLICE_SIZE = 256 * 1024;
  for (let c = 0; c < fgLz4Chunks.length; c++) {
    const chunk = fgLz4Chunks[c];
    for (let off = 0; off < chunk.byteLength; off += SLICE_SIZE) {
      const sub = chunk.subarray(off, Math.min(off + SLICE_SIZE, chunk.byteLength));
      fgLz4Decoder!.append(sub);
      if (fgBatch.length >= 2500) {
        flushFgBatch();
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  }
  flushFgBatch();
};

const tryRestoreFgPartialCheckpoint = async (): Promise<boolean> => {
  if (!isUsingLz4.value) return false;
  const cp = await getPartialLz4Checkpoint("fg");
  if (!cp || cp.loadedBytes <= 0) return false;

  const expectedTotal = contentRangeTotalLength.value ?? serverTotalLength.value;
  if (probedStreamEtag && cp.etag && probedStreamEtag !== cp.etag) {
    void clearPartialLz4Checkpoint("fg");
    return false;
  }
  if (probedStreamLastModified && cp.lastModified && probedStreamLastModified !== cp.lastModified) {
    void clearPartialLz4Checkpoint("fg");
    return false;
  }
  if (expectedTotal !== null && cp.totalBytes !== null && expectedTotal !== cp.totalBytes) {
    void clearPartialLz4Checkpoint("fg");
    return false;
  }
  if (expectedTotal !== null && cp.loadedBytes >= expectedTotal) {
    void clearPartialLz4Checkpoint("fg");
    return false;
  }

  try {
    const buf = await cp.blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength === 0) return false;

    fgLz4Chunks = [bytes];
    fgLz4ChunksTotalBytes = bytes.byteLength;
    fgLastCheckpointedBytes = bytes.byteLength;
    loadedBytes.value = bytes.byteLength;
    lastResumedByteOffset.value = bytes.byteLength;
    if (cp.totalBytes && !serverTotalLength.value) {
      serverTotalLength.value = cp.totalBytes;
      totalBytesEstimated.value = cp.totalBytes;
    }

    await replayFgChunksIntoDecoder();
    console.log(
      `[LZ4 Resume] Restored ${(bytes.byteLength / (1024 * 1024)).toFixed(2)} MB foreground checkpoint from IndexedDB; resuming with Range: bytes=${loadedBytes.value}-`
    );
    return true;
  } catch (err) {
    console.warn("[LZ4 Resume] Failed to restore foreground checkpoint, starting from 0:", err);
    resetFgStreamState(true);
    loadedBytes.value = 0;
    return false;
  }
};

// Stream Ingestion Logic with HTTP Range Resume (LZ4 + NDJSON) and Stall Watchdog
const startStreaming = async (resume = false, ignoreSavedCheckpoint = false) => {
  clearRetryTimers();
  if (isStreaming.value && !isPaused.value) return;

  let restoredFromCheckpoint = false;

  if (!resume) {
    items.value = [];
    channelIndexMap.clear();
    loadedBytes.value = 0;
    decompressedBytesCount.value = 0;
    totalParsedLines.value = 0;
    lastResumedByteOffset.value = null;
    isCompleted.value = false;
    streamError.value = null;
    retryAttempt.value = 0;
    hasParsedTotalFromContentRange.value = false;
    contentRangeTotalLength.value = null;
    serverTotalLength.value = null;
    probedStreamLastModified = null;
    probedStreamEtag = null;
    resetFgStreamState(ignoreSavedCheckpoint);

    // Step 1: Probe whether compressed object classify.json.lz4 is available
    isProbingLz4.value = true;
    lz4ProbeStatus.value = "probing";
    lz4ProbeMessage.value = t("types.probingAttempt", { attempt: 1, max: 2 });
    try {
      const PROBE_TIMEOUT_MS = 25000;
      let probe = await probeLz4Endpoint(CLASSIFY_LZ4_URL, PROBE_TIMEOUT_MS);

      // If timed out on the first probe, make a second LZ4 probe before falling back to raw NDJSON
      if (!probe.available && (probe.isTimeout || probe.error?.toLowerCase().includes("time"))) {
        console.warn(`[LZ4 Probe] First probe timed out (${probe.error}). Retrying second LZ4 probe before falling back to NDJSON...`);
        lz4ProbeMessage.value = t("types.probingTimeoutRetry");
        probe = await probeLz4Endpoint(CLASSIFY_LZ4_URL, PROBE_TIMEOUT_MS);
      }

      if (probe.available) {
        isUsingLz4.value = true;
        lz4ProbeStatus.value = "available";
        activeStreamEndpoint.value = CLASSIFY_LZ4_URL;
        lz4ProbeMessage.value = `LZ4 frame active (${CLASSIFY_LZ4_URL})`;
        probedStreamLastModified = probe.lastModified ?? null;
        probedStreamEtag = probe.etag ?? null;
        if (probe.totalBytes && probe.totalBytes > 0) {
          serverTotalLength.value = probe.totalBytes;
          totalBytesEstimated.value = probe.totalBytes;
        }
        console.log(`[LZ4 Probe] Detected valid LZ4 stream at ${CLASSIFY_LZ4_URL}. Streaming in LZ4 frame mode.`);
      } else {
        isUsingLz4.value = false;
        lz4ProbeStatus.value = "unavailable";
        activeStreamEndpoint.value = CLASSIFY_RAW_URL;
        lz4ProbeMessage.value = probe.error || "LZ4 endpoint not found, falling back to NDJSON";
        totalBytesEstimated.value = 88906687; // fallback to uncompressed size
        const rawMeta = await fetchHeadMetadata(CLASSIFY_RAW_URL);
        probedStreamLastModified = rawMeta.lastModified;
        probedStreamEtag = rawMeta.etag;
        if (rawMeta.contentLength) {
          serverTotalLength.value = rawMeta.contentLength;
          totalBytesEstimated.value = rawMeta.contentLength;
        }
        console.log(`[LZ4 Probe] classify.json.lz4 not available (${probe.error || '404'}). Cleanly falling back to NDJSON stream on ${CLASSIFY_RAW_URL}.`);
      }
    } catch (probeErr: any) {
      isUsingLz4.value = false;
      lz4ProbeStatus.value = "unavailable";
      activeStreamEndpoint.value = CLASSIFY_RAW_URL;
      totalBytesEstimated.value = 88906687;
      console.warn("[LZ4 Probe Error, falling back to uncompressed stream]:", probeErr);
    } finally {
      isProbingLz4.value = false;
    }

    // Check if an interrupted partial LZ4 download exists in IndexedDB for this exact remote object
    if (!ignoreSavedCheckpoint && isUsingLz4.value) {
      restoredFromCheckpoint = await tryRestoreFgPartialCheckpoint();
    }
  } else {
    // Resuming an active/paused/stalled download
    if (isUsingLz4.value && loadedBytes.value > 0) {
      if (fgLz4ChunksTotalBytes === 0) {
        restoredFromCheckpoint = await tryRestoreFgPartialCheckpoint();
        if (!restoredFromCheckpoint) {
          loadedBytes.value = 0;
          resetFgStreamState(false);
        }
      } else if (fgLz4ChunksTotalBytes !== loadedBytes.value || !fgLz4Decoder) {
        loadedBytes.value = fgLz4ChunksTotalBytes;
        await replayFgChunksIntoDecoder();
      }
    }
    lastResumedByteOffset.value = loadedBytes.value;
  }

  const isEffectiveResume = (resume || restoredFromCheckpoint) && loadedBytes.value > 0;

  isStreaming.value = true;
  isPaused.value = false;
  abortController = new AbortController();
  lastChunkReceivedTime = Date.now();
  isStallTriggered = false;
  fgLastFlushTime = Date.now();

  const FLUSH_INTERVAL = 150;
  let bytesReceivedThisAttempt = 0;
  let shouldRestartFromZero = false;

  const finalizeCompletedStream = async (resHeaders: Headers | null, targetUrl: string, streamReachedEof: boolean) => {
    isCompleted.value = true;
    isCacheLoaded.value = true;
    retryAttempt.value = 0;
    isAutoRetrying.value = false;
    streamError.value = null;

    const expectedFullLength = contentRangeTotalLength.value ?? serverTotalLength.value;
    const lz4FrameComplete = !isUsingLz4.value || Boolean(fgLz4Decoder?.completed);
    const isFullObjectLengthConfirmed =
      streamReachedEof &&
      loadedBytes.value > 0 &&
      lz4FrameComplete &&
      (expectedFullLength !== null
        ? loadedBytes.value === expectedFullLength
        : isUsingLz4.value && lz4FrameComplete);

    // Save raw LZ4 blob only when the entire LZ4 frame & object length are confirmed complete
    if (isFullObjectLengthConfirmed && isUsingLz4.value && fgLz4Chunks.length > 0) {
      try {
        const lz4Blob = new Blob(fgLz4Chunks, { type: "application/octet-stream" });
        await saveLz4Blob(lz4Blob);
        void clearPartialLz4Checkpoint("fg");
        // Release raw compressed chunks from RAM now that latest_blob is persisted
        fgLz4Chunks = [];
        fgLz4ChunksTotalBytes = 0;
        fgLastCheckpointedBytes = 0;
        fgLz4Decoder = null;
      } catch (blobErr) {
        console.warn("Failed to cache LZ4 blob:", blobErr);
      }
    }

    try {
      let etag =
        resHeaders?.get("etag") ||
        resHeaders?.get("x-amz-version-id") ||
        probedStreamEtag;
      let lastModified =
        resHeaders?.get("last-modified")?.trim() ||
        probedStreamLastModified;
      if (isFullObjectLengthConfirmed && !lastModified) {
        const headMeta = await fetchHeadMetadata(targetUrl);
        lastModified = headMeta.lastModified;
        etag = etag || headMeta.etag;
      }
      if (isFullObjectLengthConfirmed) {
        cachedTotalBytes.value = loadedBytes.value;
      }
      await saveTypesCacheMeta({
        id: "classify_meta",
        etag: isFullObjectLengthConfirmed ? etag : null,
        lastModified: isFullObjectLengthConfirmed ? lastModified : null,
        contentLength: isFullObjectLengthConfirmed ? loadedBytes.value : null,
        totalChannels: compactItems.value.length,
        cachedAt: Date.now(),
        lastCheckedAt: Date.now(),
        isUsingLz4: isUsingLz4.value,
        channelCasePreserved: true
      });
      cachedChannelsCount.value = await getCachedChannelsCount();
      void saveCompactRecordsSnapshot(compactItems.value);
    } catch (metaErr) {
      console.warn("Failed to save cache metadata:", metaErr);
    }
  };

  try {
    const headers: Record<string, string> = {};
    // Send HTTP Range header when resuming from any fetched offset > 0 (both LZ4 & raw NDJSON)
    if (isEffectiveResume) {
      headers["Range"] = `bytes=${loadedBytes.value}-`;
    }

    const targetUrl = isUsingLz4.value ? CLASSIFY_LZ4_URL : CLASSIFY_RAW_URL;

    // Start stall watchdog BEFORE fetch so even a hung HTTP handshake is cancelled and auto-retried
    lastChunkReceivedTime = Date.now();
    startStallWatchdog();

    let res = await fetch(targetUrl, {
      signal: abortController.signal,
      headers
    });

    // If LZ4 mode was requested on fresh start and returned 404, fallback to raw NDJSON stream
    if (isUsingLz4.value && !isEffectiveResume && (res.status === 404 || (!res.ok && res.status !== 206))) {
      console.warn(`[LZ4 Stream] ${targetUrl} returned ${res.status}. Falling back to ${CLASSIFY_RAW_URL}.`);
      isUsingLz4.value = false;
      resetFgStreamState(true);
      loadedBytes.value = 0;
      totalBytesEstimated.value = 88906687;
      delete headers["Range"];
      res = await fetch(CLASSIFY_RAW_URL, {
        signal: abortController.signal,
        headers
      });
    }

    // 416: Range Not Satisfiable
    if (res.status === 416) {
      stopStallWatchdog();
      const expectedTotal = contentRangeTotalLength.value ?? serverTotalLength.value;
      // If we already hold the complete LZ4 frame locally, finalize cleanly
      if (
        isUsingLz4.value &&
        fgLz4Decoder?.completed &&
        fgLz4ChunksTotalBytes > 0 &&
        (expectedTotal === null || loadedBytes.value >= expectedTotal)
      ) {
        flushFgBatch();
        await finalizeCompletedStream(res.headers, targetUrl, true);
        return;
      }

      const headerMeta: Record<string, string> = {};
      res.headers.forEach((val, key) => {
        headerMeta[key] = val;
      });

      if (hasParsedTotalFromContentRange.value && contentRangeTotalLength.value !== null) {
        console.warn(
          `[Stream 416 Warning] Received HTTP 416 (Range Not Satisfiable), but total object length was previously parsed from Content-Range as ${contentRangeTotalLength.value} bytes (currently loaded ${loadedBytes.value} bytes). Not marking stream as completed.`,
          {
            status: res.status,
            statusText: res.statusText,
            requestedRange: headers["Range"],
            loadedBytes: loadedBytes.value,
            parsedTotalLength: contentRangeTotalLength.value,
            responseHeaders: headerMeta
          }
        );
        isStreaming.value = false;
        isAutoRetrying.value = false;
        streamError.value = `Server returned HTTP 416 (Range Not Satisfiable) at offset ${loadedBytes.value} bytes of total ${contentRangeTotalLength.value} bytes. Stream halted without marking completed.`;
        return;
      }

      console.warn(
        `[Stream 416] Received HTTP 416 with no prior Content-Range total length parsed. Marking completed.`,
        {
          status: res.status,
          statusText: res.statusText,
          requestedRange: headers["Range"],
          loadedBytes: loadedBytes.value,
          responseHeaders: headerMeta
        }
      );
      isCompleted.value = true;
      isStreaming.value = false;
      retryAttempt.value = 0;
      streamError.value = null;
      return;
    }

    if (!res.ok) {
      throw new Error(`HTTP error! status: ${res.status} (${res.statusText})`);
    }

    let bytesToSkip = 0;

    // Inspect server response status (only parse Content-Range on 206 / 200)
    if (res.status === 206) {
      isRangeSupported.value = true;
      const respEtag = res.headers.get("etag") || res.headers.get("x-amz-version-id");
      const respLastMod = res.headers.get("last-modified")?.trim() || null;
      const contentRange = res.headers.get("content-range");
      const cr = contentRange ? parseContentRangeHeader(contentRange) : null;

      // Verify remote object identity did not change mid-download
      const prevTotal = contentRangeTotalLength.value ?? serverTotalLength.value;
      const totalChanged = Boolean(cr && cr.total !== null && prevTotal !== null && cr.total !== prevTotal);
      const etagChanged = Boolean(probedStreamEtag && respEtag && probedStreamEtag !== respEtag);
      const lastModChanged = Boolean(probedStreamLastModified && respLastMod && probedStreamLastModified !== respLastMod);

      if (isEffectiveResume && (totalChanged || etagChanged || lastModChanged)) {
        console.warn("[Stream Sync] Remote object changed mid-download; restarting cleanly from byte 0.");
        shouldRestartFromZero = true;
        return;
      }

      if (respEtag && !probedStreamEtag) probedStreamEtag = respEtag;
      if (respLastMod && !probedStreamLastModified) probedStreamLastModified = respLastMod;

      if (cr) {
        if (cr.total !== null && cr.total > 0) {
          serverTotalLength.value = cr.total;
          contentRangeTotalLength.value = cr.total;
          totalBytesEstimated.value = cr.total;
          hasParsedTotalFromContentRange.value = true;
        }

        if (cr.start !== null && isEffectiveResume) {
          if (isUsingLz4.value) {
            if (cr.start > loadedBytes.value) {
              console.warn(`[LZ4 Range] Server returned start offset ${cr.start} > loadedBytes ${loadedBytes.value}; restarting from 0.`);
              shouldRestartFromZero = true;
              return;
            } else if (cr.start < loadedBytes.value) {
              bytesToSkip = loadedBytes.value - cr.start;
              console.log(`[LZ4 Range] Server returned overlapping start ${cr.start}; skipping ${bytesToSkip} duplicate bytes.`);
            }
          } else if (loadedBytes.value !== cr.start) {
            console.log(`[Stream Sync] Syncing loadedBytes offset from ${loadedBytes.value} to server range start ${cr.start}`);
            loadedBytes.value = cr.start;
          }
        }

        // If server indicated range is already at or past the end
        if (cr.total !== null && cr.start !== null && cr.start >= cr.total) {
          console.log(`[Stream Complete] Server 206 confirmed offset ${cr.start} has reached total object length ${cr.total} bytes.`);
          loadedBytes.value = cr.total;
          flushFgBatch();
          await finalizeCompletedStream(res.headers, targetUrl, true);
          return;
        }
      }
    } else if (res.status === 200) {
      // Server returned 200 OK (initial request, or server ignored Range header)
      if (isEffectiveResume) {
        console.warn("Server responded with 200 OK instead of 206 Partial Content. Resetting offset to 0 to prevent corruption.");
        resetFgStreamState(true);
        items.value = [];
        channelIndexMap.clear();
        totalParsedLines.value = 0;
        loadedBytes.value = 0;
        decompressedBytesCount.value = 0;
        lastResumedByteOffset.value = 0;
      }
      const contentLength =
        res.headers.get("x-gos-content-length") || res.headers.get("content-length");
      if (contentLength) {
        const parsedLen = parseInt(contentLength, 10);
        if (!isNaN(parsedLen) && parsedLen > 0) {
          serverTotalLength.value = parsedLen;
          totalBytesEstimated.value = parsedLen;
        }
      }
    }

    if (!res.body) {
      throw new Error("ReadableStream not supported or empty body");
    }

    const reader = res.body.getReader();
    readerRef = reader;
    ensureFgDecoders();

    // Refresh stall timer right as body stream begins
    lastChunkReceivedTime = Date.now();
    let streamReachedEof = false;

    while (true) {
      if (isPaused.value || abortController?.signal.aborted) {
        break;
      }

      if (items.value.length + fgBatch.length >= memoryLimit.value) {
        break;
      }

      const { done, value } = await reader.read();
      if (done) {
        if (isUsingLz4.value && fgLz4Decoder) {
          fgLz4Decoder.finish();
        }

        const expectedTotal = contentRangeTotalLength.value ?? serverTotalLength.value;
        if (expectedTotal !== null && expectedTotal > 0) {
          if (loadedBytes.value < expectedTotal && items.value.length + fgBatch.length < memoryLimit.value) {
            console.warn(
              `[Stream Premature Break] Reader returned done=true prematurely! Received ${loadedBytes.value} of ${expectedTotal} bytes (missing ${expectedTotal - loadedBytes.value} bytes). Auto-retrying with Range header...`
            );
            throw new Error(
              `Connection closed prematurely (${(loadedBytes.value / (1024 * 1024)).toFixed(1)} MB of ${(expectedTotal / (1024 * 1024)).toFixed(1)} MB received)`
            );
          }
        } else if (
          isUsingLz4.value &&
          fgLz4Decoder &&
          !fgLz4Decoder.completed &&
          items.value.length + fgBatch.length < memoryLimit.value
        ) {
          console.warn(`[Stream Premature Break] LZ4 stream ended without EndMark at ${loadedBytes.value} bytes. Auto-retrying with Range header...`);
          throw new Error(`LZ4 stream ended prematurely at ${(loadedBytes.value / (1024 * 1024)).toFixed(1)} MB`);
        }

        streamReachedEof = true;
        break;
      }

      if (value && value.byteLength > 0) {
        lastChunkReceivedTime = Date.now();

        let chunk: Uint8Array = value;
        if (bytesToSkip > 0) {
          if (chunk.byteLength <= bytesToSkip) {
            bytesToSkip -= chunk.byteLength;
            continue;
          }
          chunk = chunk.subarray(bytesToSkip);
          bytesToSkip = 0;
        }

        bytesReceivedThisAttempt += chunk.byteLength;

        // Reset consecutive retry counter immediately as soon as real byte progress occurs
        if (retryAttempt.value > 0 || streamError.value || isAutoRetrying.value) {
          retryAttempt.value = 0;
          isAutoRetrying.value = false;
          streamError.value = null;
        }

        loadedBytes.value += chunk.byteLength;

        if (isUsingLz4.value && fgLz4Decoder) {
          const copy = new Uint8Array(chunk);
          fgLz4Chunks.push(copy);
          fgLz4ChunksTotalBytes += copy.byteLength;
          fgLz4Decoder.append(copy);

          if (fgLz4ChunksTotalBytes - fgLastCheckpointedBytes >= PARTIAL_CHECKPOINT_INTERVAL_BYTES) {
            void persistFgCheckpointNow();
          }
        } else if (fgTextDecoder) {
          const chunkText = fgTextDecoder.decode(chunk, { stream: true });
          const lines = (streamLineRemainder + chunkText).split("\n");
          streamLineRemainder = lines.pop() || "";

          for (let i = 0; i < lines.length; i++) {
            const rawLine = lines[i].trim();
            if (!rawLine) continue;

            totalParsedLines.value++;
            const item = parseLineToItem(rawLine);
            if (item) {
              fgBatch.push(item);
              if (items.value.length + fgBatch.length >= memoryLimit.value) {
                break;
              }
            }
          }
        }

        if (Date.now() - fgLastFlushTime > FLUSH_INTERVAL) {
          flushFgBatch();
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }

    stopStallWatchdog();

    // If the stall watchdog fired between reader.read() calls, force entry into catch so Range auto-resume runs
    if (!isPaused.value && isStallTriggered) {
      throw new Error(
        `Stream stalled (${(loadedBytes.value / (1024 * 1024)).toFixed(1)} MB loaded, no incoming data for 15s)`
      );
    }

    // Process leftover line only if completed naturally without pause/abort
    if (!isPaused.value && !abortController?.signal.aborted && streamLineRemainder.trim() && items.value.length + fgBatch.length < memoryLimit.value) {
      const item = parseLineToItem(streamLineRemainder.trim());
      if (item) {
        fgBatch.push(item);
      }
      streamLineRemainder = "";
    }

    flushFgBatch();

    if (!isPaused.value && !abortController?.signal.aborted) {
      await finalizeCompletedStream(res.headers, targetUrl, streamReachedEof);
    }
  } catch (err: any) {
    stopStallWatchdog();
    const wasStall = isStallTriggered;
    isStallTriggered = false;

    // Flush any parsed items and persist partial LZ4 bytes so Range resume picks up from exact offset
    flushFgBatch();
    void persistFgCheckpointNow();

    // If user clicked Pause, exit cleanly without retrying (preserving LZ4 chunks + decoder state)
    if (isPaused.value) {
      return;
    }

    const errorMsg = wasStall
      ? `Stream stalled (${(loadedBytes.value / (1024 * 1024)).toFixed(1)} MB loaded, no incoming data for 15s)`
      : (err.message || "Network stream connection dropped");

    console.warn("[Classification Stream Error/Stall]:", errorMsg);
    streamError.value = errorMsg;

    // If we made forward progress before stalling/dropping, resume rapidly with Range without burning retry budget
    const madeProgressBeforeInterrupt = bytesReceivedThisAttempt > 0;
    if (madeProgressBeforeInterrupt || retryAttempt.value < maxRetries) {
      if (!madeProgressBeforeInterrupt) {
        retryAttempt.value++;
      }
      isAutoRetrying.value = true;
      const delaySec = madeProgressBeforeInterrupt
        ? 1
        : Math.min(8, Math.max(1, retryAttempt.value * 1.5));
      retryCountdown.value = Math.ceil(delaySec);

      clearInterval(retryCountdownInterval);
      retryCountdownInterval = setInterval(() => {
        retryCountdown.value--;
        if (retryCountdown.value <= 0) {
          clearInterval(retryCountdownInterval);
        }
      }, 1000);

      clearTimeout(retryTimeoutId);
      retryTimeoutId = setTimeout(() => {
        if (!isPaused.value && !isCompleted.value) {
          console.log(
            `Auto-resuming ${isUsingLz4.value ? "LZ4" : "NDJSON"} stream with Range header: bytes=${loadedBytes.value}- (consecutive retries: ${retryAttempt.value}/${maxRetries})`
          );
          void startStreaming(true);
        }
      }, delaySec * 1000);
    } else {
      isAutoRetrying.value = false;
      streamError.value = `${errorMsg}. Stopped after ${retryAttempt.value} attempts. Click Resume to restart with Range offset.`;
    }
  } finally {
    isStreaming.value = false;
    readerRef = null;
    stopStallWatchdog();
    if (shouldRestartFromZero && !isPaused.value) {
      resetFgStreamState(true);
      loadedBytes.value = 0;
      setTimeout(() => {
        void startStreaming(false, true);
      }, 200);
    }
  }
};

const pauseStream = () => {
  isPaused.value = true;
  clearRetryTimers();
  stopStallWatchdog();
  void persistFgCheckpointNow();
  if (abortController) {
    abortController.abort();
  }
  isStreaming.value = false;
};

const reloadStream = () => {
  pauseStream();
  resetFgStreamState(true);
  void startStreaming(false, true);
};

const reprobeAndReload = () => {
  pauseStream();
  resetFgStreamState(true);
  void startStreaming(false, true);
};

const manualResumeNow = () => {
  clearRetryTimers();
  void startStreaming(true);
};

const parsePositiveHeaderInt = (value: string | null): number | null => {
  if (!value) return null;
  const parsed = parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

// GOS streaming GET responses omit Last-Modified and x-gos-content-length,
// whereas HEAD responses expose them cleanly.
const fetchHeadMetadata = async (
  url: string,
  signal?: AbortSignal
): Promise<{
  etag: string | null;
  lastModified: string | null;
  contentLength: number | null;
}> => {
  try {
    const headRes = await fetch(url, {
      method: "HEAD",
      cache: "no-cache",
      signal
    });
    if (!headRes.ok) {
      return { etag: null, lastModified: null, contentLength: null };
    }
    return {
      etag: headRes.headers.get("etag") || headRes.headers.get("x-amz-version-id") || null,
      lastModified: headRes.headers.get("last-modified")?.trim() || null,
      contentLength:
        parsePositiveHeaderInt(headRes.headers.get("x-gos-content-length")) ??
        parsePositiveHeaderInt(headRes.headers.get("content-length"))
    };
  } catch {
    return { etag: null, lastModified: null, contentLength: null };
  }
};

// Check remote dataset via HEAD request and handle non-standard GOS responses
const checkRemoteDatasetChanged = async (cachedEtag: string | null): Promise<'unchanged' | 'changed' | 'uncertain'> => {
  try {
    const cachedMeta = await getTypesCacheMeta();
    const targetUrl = cachedMeta?.isUsingLz4 === false ? CLASSIFY_RAW_URL : CLASSIFY_LZ4_URL;

    const headRes = await fetch(targetUrl, {
      method: "HEAD",
      cache: "no-cache"
    });

    if (!headRes.ok) {
      return 'uncertain';
    }

    const remoteEtag = headRes.headers.get("etag") || headRes.headers.get("x-amz-version-id");
    // Prefer x-gos-content-length when exposed (same-origin or via Access-Control-Expose-Headers),
    // falling back to CORS-safelisted content-length; ignore invalid or "0" values.
    const remoteClNum =
      parsePositiveHeaderInt(headRes.headers.get("x-gos-content-length")) ??
      parsePositiveHeaderInt(headRes.headers.get("content-length"));
    const remoteLastMod = headRes.headers.get("last-modified")?.trim() || null;

    const effectiveCachedEtag = cachedEtag || cachedMeta?.etag || null;
    if (remoteEtag && effectiveCachedEtag) {
      const cleanRemote = remoteEtag.replace(/^(W\/)?"|"$/g, "");
      const cleanCached = effectiveCachedEtag.replace(/^(W\/)?"|"$/g, "");
      return cleanRemote === cleanCached ? 'unchanged' : 'changed';
    }

    const cachedLastMod = cachedMeta?.lastModified?.trim() || null;
    const cachedClNum =
      typeof cachedMeta?.contentLength === "number" && cachedMeta.contentLength > 0
        ? cachedMeta.contentLength
        : null;

    // 1. If Last-Modified is available on both sides and differs, the remote object definitely changed
    if (remoteLastMod && cachedLastMod && remoteLastMod !== cachedLastMod) {
      return 'changed';
    }

    // 2. Compare exact object byte length (x-gos-content-length / content-length) against cached length
    if (remoteClNum !== null && cachedClNum !== null) {
      if (remoteClNum === cachedClNum) {
        return 'unchanged';
      }
      return 'changed';
    }

    // 3. Fallback to matching Last-Modified when content-length is unavailable
    if (remoteLastMod && cachedLastMod && remoteLastMod === cachedLastMod) {
      return 'unchanged';
    }

    return 'uncertain';
  } catch (err) {
    console.warn("[Types Cache] Remote HEAD check failed:", err);
    return 'uncertain';
  }
};

// Background revalidation scheduler
const scheduleBackgroundRevalidation = async (cachedEtag: string | null, lastSyncTime: number | null) => {
  if (isBackgroundSyncing.value || isStreaming.value) return;

  backgroundSyncStatus.value = "checking";
  backgroundSyncMessage.value = t("types.checkingRemote");

  try {
    const changeStatus = await checkRemoteDatasetChanged(cachedEtag);

    if (changeStatus === "unchanged") {
      backgroundSyncStatus.value = "fresh";
      backgroundSyncMessage.value = t("types.cacheUpToDate");
      return;
    }

    if (changeStatus === "uncertain") {
      // Per user comment:
      // "Note that the GOS object maybe return non-standard HTTP response, so when you can't determine whether the object changed, just wait a few minutes to start the background update stream."
      backgroundSyncStatus.value = "uncertain";
      backgroundSyncMessage.value = t("types.gosNonStandard");
      console.log("[Types Cache] GOS object returned non-standard response. Scheduling background update check in 5 minutes...");
      clearTimeout(backgroundSyncTimer);
      backgroundSyncTimer = setTimeout(() => {
        if (!isBackgroundSyncPaused.value && !isStreaming.value) {
          startBackgroundSync(false);
        }
      }, 5 * 60 * 1000);
      return;
    }

    if (changeStatus === "changed") {
      backgroundSyncStatus.value = "remote_updated";
      backgroundSyncMessage.value = t("types.remoteUpdated");
      if (!isBackgroundSyncPaused.value) {
        startBackgroundSync(false);
      }
    }
  } catch (err) {
    console.warn("Background revalidation error:", err);
    backgroundSyncStatus.value = "uncertain";
    backgroundSyncMessage.value = t("types.gosNonStandard");
    clearTimeout(backgroundSyncTimer);
    backgroundSyncTimer = setTimeout(() => {
      if (!isBackgroundSyncPaused.value && !isStreaming.value) {
        startBackgroundSync(false);
      }
    }, 5 * 60 * 1000);
  }
};

const stopBgSyncStallWatchdog = () => {
  if (bgSyncStallTimer) {
    clearInterval(bgSyncStallTimer);
    bgSyncStallTimer = null;
  }
};

const clearBgSyncRetryTimer = () => {
  if (bgSyncRetryTimer) {
    clearTimeout(bgSyncRetryTimer);
    bgSyncRetryTimer = null;
  }
};

const startBgSyncStallWatchdog = () => {
  stopBgSyncStallWatchdog();
  bgSyncStallTimer = setInterval(() => {
    if (isBackgroundSyncing.value && !isBackgroundSyncPaused.value && backgroundSyncAbortController) {
      const elapsed = Date.now() - bgSyncLastChunkTime;
      if (elapsed > STREAM_STALL_TIMEOUT_MS) {
        console.warn(
          `[BG Sync Watchdog] Stall detected (${Math.round(elapsed / 1000)}s without incoming data). Cancelling stalled fetch and auto-resuming Range from byte ${bgSyncLoadedBytes.value}...`
        );
        bgSyncStallTriggered = true;
        if (bgReaderRef) {
          void bgReaderRef.cancel().catch(() => {});
        }
        backgroundSyncAbortController.abort();
      }
    }
  }, STREAM_STALL_CHECK_INTERVAL_MS);
};

const resetBgStreamState = (clearPersisted = false) => {
  bgLz4Chunks = [];
  bgLz4ChunksTotalBytes = 0;
  bgLastCheckpointedBytes = 0;
  bgLz4Decoder = null;
  bgTextDecoder = null;
  bgSyncRemainder = "";
  bgSyncBatch = [];
  bgSyncLoadedBytes.value = 0;
  bgSyncDecompressedBytes.value = 0;
  if (clearPersisted) {
    void clearPartialLz4Checkpoint("bg");
  }
};

const flushBgSyncBatch = async () => {
  if (bgSyncBatch.length > 0) {
    const toSave = [...bgSyncBatch];
    bgSyncBatch.length = 0;
    await batchSaveClassifiedChannels(toSave);

    // When browsing via Live API with local compactItems unloaded, avoid mutating reactive compactItems
    // on every chunk so UI rendering stays zero-jank while IndexedDB warms up quietly in the background.
    const updateReactiveStore = dataSourceMode.value === "local" || compactItems.value.length > 0;
    for (const item of toSave) {
      const compact = toCompactRecord(item);
      const channelKey = normalizeChannelKey(compact.channel);
      if (!channelKey) continue;
      if (updateReactiveStore) {
        const idx = channelIndexMap.get(channelKey);
        if (idx !== undefined) {
          compactItems.value[idx] = compact;
        } else {
          channelIndexMap.set(channelKey, compactItems.value.length);
          compactItems.value.push(compact);
        }
        if (hydratedPageMap.has(channelKey)) {
          hydratedPageMap.set(channelKey, item);
        }
      } else {
        const qIdx = bgQuietIndexMap.get(channelKey);
        if (qIdx !== undefined) {
          bgQuietCompactRecords[qIdx] = compact;
        } else {
          bgQuietIndexMap.set(channelKey, bgQuietCompactRecords.length);
          bgQuietCompactRecords.push(compact);
        }
      }
    }
    cachedChannelsCount.value = updateReactiveStore
      ? compactItems.value.length
      : Math.max(cachedChannelsCount.value, bgQuietCompactRecords.length);
  }
};

const ensureBgDecoders = () => {
  if (!bgTextDecoder) {
    bgTextDecoder = new TextDecoder("utf-8");
  }
  if (bgSyncIsUsingLz4.value && !bgLz4Decoder) {
    bgLz4Decoder = new StreamingLz4FrameDecoder((decompBlock) => {
      bgSyncDecompressedBytes.value += decompBlock.byteLength;
      const chunkText = bgTextDecoder!.decode(decompBlock, { stream: true });
      const lines = (bgSyncRemainder + chunkText).split("\n");
      bgSyncRemainder = lines.pop() || "";
      for (let i = 0; i < lines.length; i++) {
        const item = parseLineToItem(lines[i].trim());
        if (item) bgSyncBatch.push(item);
      }
    });
  }
};

const persistBgCheckpointNow = async () => {
  if (!bgSyncIsUsingLz4.value || bgLz4Chunks.length === 0 || bgLz4ChunksTotalBytes <= bgLastCheckpointedBytes) {
    return;
  }
  try {
    const blob = new Blob(bgLz4Chunks, { type: "application/octet-stream" });
    bgLastCheckpointedBytes = bgLz4ChunksTotalBytes;
    await savePartialLz4Checkpoint("bg", {
      blob,
      loadedBytes: bgLz4ChunksTotalBytes,
      totalBytes: bgSyncExpectedLength ?? bgSyncTotalBytes.value,
      etag: bgSyncEtag,
      lastModified: bgSyncLastModified
    });
  } catch (err) {
    console.warn("[BG Sync Checkpoint] Failed to persist partial LZ4 blob:", err);
  }
};

const replayBgChunksIntoDecoder = async () => {
  bgLz4Decoder = null;
  bgTextDecoder = new TextDecoder("utf-8");
  bgSyncRemainder = "";
  bgSyncDecompressedBytes.value = 0;
  bgSyncBatch = [];
  ensureBgDecoders();

  const SLICE_SIZE = 256 * 1024;
  for (let c = 0; c < bgLz4Chunks.length; c++) {
    const chunk = bgLz4Chunks[c];
    for (let off = 0; off < chunk.byteLength; off += SLICE_SIZE) {
      const sub = chunk.subarray(off, Math.min(off + SLICE_SIZE, chunk.byteLength));
      bgLz4Decoder!.append(sub);
      if (bgSyncBatch.length >= 2500) {
        await flushBgSyncBatch();
      }
    }
  }
  await flushBgSyncBatch();
};

const tryRestoreBgPartialCheckpoint = async (): Promise<boolean> => {
  if (!bgSyncIsUsingLz4.value) return false;
  const cp = await getPartialLz4Checkpoint("bg");
  if (!cp || cp.loadedBytes <= 0) return false;

  if (bgSyncEtag && cp.etag && bgSyncEtag !== cp.etag) {
    void clearPartialLz4Checkpoint("bg");
    return false;
  }
  if (bgSyncLastModified && cp.lastModified && bgSyncLastModified !== cp.lastModified) {
    void clearPartialLz4Checkpoint("bg");
    return false;
  }
  if (bgSyncExpectedLength !== null && cp.totalBytes !== null && bgSyncExpectedLength !== cp.totalBytes) {
    void clearPartialLz4Checkpoint("bg");
    return false;
  }
  if (bgSyncExpectedLength !== null && cp.loadedBytes >= bgSyncExpectedLength) {
    void clearPartialLz4Checkpoint("bg");
    return false;
  }

  try {
    const buf = await cp.blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength === 0) return false;

    bgLz4Chunks = [bytes];
    bgLz4ChunksTotalBytes = bytes.byteLength;
    bgLastCheckpointedBytes = bytes.byteLength;
    bgSyncLoadedBytes.value = bytes.byteLength;
    if (cp.totalBytes && !bgSyncExpectedLength) {
      bgSyncExpectedLength = cp.totalBytes;
      bgSyncTotalBytes.value = cp.totalBytes;
    }

    await replayBgChunksIntoDecoder();
    console.log(
      `[BG Sync Resume] Restored ${(bytes.byteLength / (1024 * 1024)).toFixed(2)} MB background checkpoint from IndexedDB; resuming with Range: bytes=${bgSyncLoadedBytes.value}-`
    );
    return true;
  } catch (err) {
    console.warn("[BG Sync Resume] Failed to restore background checkpoint, restarting from 0:", err);
    resetBgStreamState(true);
    return false;
  }
};

// Background stream sync with HTTP Range resumption (LZ4 + NDJSON) and stall auto-recovery
const startBackgroundSync = async (isResume = false) => {
  clearBgSyncRetryTimer();
  if (isBackgroundSyncing.value || isStreaming.value || isBackgroundSyncPaused.value) {
    return;
  }

  isBackgroundSyncing.value = true;
  backgroundSyncStatus.value = "syncing";
  backgroundSyncMessage.value = t("types.backgroundSyncActive");
  backgroundSyncAbortController = new AbortController();
  bgSyncStallTriggered = false;

  let bytesReceivedThisAttempt = 0;
  let shouldRestartBgFromZero = false;
  let scheduleAutoResumeAfterFinally = false;
  let autoResumeDelayMs = 1000;

  const finalizeCompletedBgSync = async (
    etag: string | null,
    lastModified: string | null,
    finalBytes: number,
    isLz4: boolean
  ) => {
    if (isLz4 && bgLz4Chunks.length > 0) {
      const blob = new Blob(bgLz4Chunks, { type: "application/octet-stream" });
      await saveLz4Blob(blob);
      void clearPartialLz4Checkpoint("bg");
      bgLz4Chunks = [];
      bgLz4ChunksTotalBytes = 0;
      bgLastCheckpointedBytes = 0;
      bgLz4Decoder = null;
    }

    const snapshotSource =
      compactItems.value.length > 0 ? compactItems.value : bgQuietCompactRecords;
    const totalSynced = snapshotSource.length || (await getCachedChannelsCount());

    await saveTypesCacheMeta({
      id: "classify_meta",
      etag,
      lastModified,
      contentLength: finalBytes,
      totalChannels: totalSynced,
      cachedAt: Date.now(),
      lastCheckedAt: Date.now(),
      isUsingLz4: isLz4,
      channelCasePreserved: true
    });

    cachedTotalBytes.value = finalBytes;
    isUsingLz4.value = isLz4;
    cachedChannelsCount.value = totalSynced;
    bgSyncRetryAttempt = 0;
    if (snapshotSource.length > 0) {
      await saveCompactRecordsSnapshot(snapshotSource);
    }
    // Release quiet RAM buffer once persisted to IndexedDB snapshot if we are still in Live API mode
    if (dataSourceMode.value === "api") {
      bgQuietCompactRecords = [];
      bgQuietIndexMap.clear();
    }
    backgroundSyncStatus.value = "fresh";
    backgroundSyncMessage.value = t("types.syncComplete");
  };

  try {
    let restoredFromCheckpoint = false;

    if (!isResume) {
      bgSyncIsProbing.value = true;
      bgSyncRetryAttempt = 0;
      bgSyncTotalBytes.value = null;
      bgSyncEtag = null;
      bgSyncLastModified = null;
      bgSyncExpectedLength = null;
      resetBgStreamState(false);

      let isLz4 = false;
      try {
        const probe = await probeLz4Endpoint(CLASSIFY_LZ4_URL, 25000);
        isLz4 = probe.available;
        if (isLz4) {
          bgSyncLastModified = probe.lastModified ?? null;
          bgSyncEtag = probe.etag ?? null;
          bgSyncExpectedLength = probe.totalBytes ?? null;
        }
      } catch {
        isLz4 = false;
      }

      const targetUrl = isLz4 ? CLASSIFY_LZ4_URL : CLASSIFY_RAW_URL;
      if (!bgSyncLastModified || !bgSyncExpectedLength) {
        const headMeta = await fetchHeadMetadata(targetUrl, backgroundSyncAbortController.signal);
        bgSyncLastModified = bgSyncLastModified || headMeta.lastModified;
        bgSyncEtag = bgSyncEtag || headMeta.etag;
        bgSyncExpectedLength = bgSyncExpectedLength ?? headMeta.contentLength;
      }

      bgSyncIsUsingLz4.value = isLz4;
      bgSyncTotalBytes.value = bgSyncExpectedLength;
      bgSyncIsProbing.value = false;

      if (isLz4) {
        restoredFromCheckpoint = await tryRestoreBgPartialCheckpoint();
      }
    } else {
      bgSyncIsProbing.value = false;
      if (bgSyncIsUsingLz4.value && bgSyncLoadedBytes.value > 0) {
        if (bgLz4ChunksTotalBytes === 0) {
          restoredFromCheckpoint = await tryRestoreBgPartialCheckpoint();
          if (!restoredFromCheckpoint) {
            resetBgStreamState(false);
          }
        } else if (bgLz4ChunksTotalBytes !== bgSyncLoadedBytes.value || !bgLz4Decoder) {
          bgSyncLoadedBytes.value = bgLz4ChunksTotalBytes;
          await replayBgChunksIntoDecoder();
        }
      }
    }

    const isLz4 = bgSyncIsUsingLz4.value;
    const targetUrl = isLz4 ? CLASSIFY_LZ4_URL : CLASSIFY_RAW_URL;
    const isEffectiveBgResume = (isResume || restoredFromCheckpoint) && bgSyncLoadedBytes.value > 0;

    const headers: Record<string, string> = {};
    if (isEffectiveBgResume) {
      headers["Range"] = `bytes=${bgSyncLoadedBytes.value}-`;
    }

    // Start background sync stall watchdog BEFORE fetch so stalled handshakes also auto-recover
    bgSyncLastChunkTime = Date.now();
    startBgSyncStallWatchdog();

    const res = await fetch(targetUrl, {
      signal: backgroundSyncAbortController.signal,
      headers
    });

    if (res.status === 416) {
      stopBgSyncStallWatchdog();
      if (
        isLz4 &&
        bgLz4Decoder?.completed &&
        bgLz4ChunksTotalBytes > 0 &&
        (bgSyncExpectedLength === null || bgSyncLoadedBytes.value >= bgSyncExpectedLength)
      ) {
        await flushBgSyncBatch();
        await finalizeCompletedBgSync(bgSyncEtag, bgSyncLastModified, bgSyncLoadedBytes.value, true);
        return;
      }
      // Range rejected unexpectedly; restart from byte 0
      shouldRestartBgFromZero = true;
      return;
    }

    if (!res.ok || !res.body) {
      throw new Error(`Sync fetch failed with status ${res.status}`);
    }

    const respEtag = res.headers.get("etag") || res.headers.get("x-amz-version-id");
    const respLastMod = res.headers.get("last-modified")?.trim() || null;
    let bytesToSkip = 0;

    if (res.status === 206) {
      const contentRange = res.headers.get("content-range");
      const cr = contentRange ? parseContentRangeHeader(contentRange) : null;

      const totalChanged = Boolean(
        cr && cr.total !== null && bgSyncExpectedLength !== null && cr.total !== bgSyncExpectedLength
      );
      const etagChanged = Boolean(bgSyncEtag && respEtag && bgSyncEtag !== respEtag);
      const lastModChanged = Boolean(bgSyncLastModified && respLastMod && bgSyncLastModified !== respLastMod);

      if (isEffectiveBgResume && (totalChanged || etagChanged || lastModChanged)) {
        console.warn("[BG Sync] Remote object changed mid-sync; restarting cleanly from byte 0.");
        shouldRestartBgFromZero = true;
        return;
      }

      if (cr) {
        if (cr.total !== null && cr.total > 0) {
          bgSyncExpectedLength = cr.total;
          bgSyncTotalBytes.value = cr.total;
        }
        if (cr.start !== null && isEffectiveBgResume) {
          if (isLz4) {
            if (cr.start > bgSyncLoadedBytes.value) {
              console.warn(`[BG Sync] Server returned Range start ${cr.start} > loaded ${bgSyncLoadedBytes.value}; restarting from 0.`);
              shouldRestartBgFromZero = true;
              return;
            } else if (cr.start < bgSyncLoadedBytes.value) {
              bytesToSkip = bgSyncLoadedBytes.value - cr.start;
            }
          } else if (bgSyncLoadedBytes.value !== cr.start) {
            bgSyncLoadedBytes.value = cr.start;
          }
        }
        if (cr.total !== null && cr.start !== null && cr.start >= cr.total) {
          await flushBgSyncBatch();
          if (!isLz4 || bgLz4Decoder?.completed) {
            await finalizeCompletedBgSync(
              respEtag || bgSyncEtag,
              respLastMod || bgSyncLastModified,
              cr.total,
              isLz4
            );
            return;
          }
        }
      }
    } else if (res.status === 200) {
      if (isEffectiveBgResume) {
        console.warn("[BG Sync] Server returned 200 OK instead of 206 Partial Content. Resetting background sync to byte 0.");
        resetBgStreamState(true);
      }
      const cl =
        parsePositiveHeaderInt(res.headers.get("x-gos-content-length")) ??
        parsePositiveHeaderInt(res.headers.get("content-length"));
      if (cl) {
        bgSyncExpectedLength = cl;
        bgSyncTotalBytes.value = cl;
      }
    }

    if (respEtag) bgSyncEtag = respEtag;
    if (respLastMod) bgSyncLastModified = respLastMod;

    const reader = res.body.getReader();
    bgReaderRef = reader;
    ensureBgDecoders();

    let streamReachedEof = false;
    let lastProgressUpdateMs = 0;
    let localLoadedBytes = bgSyncLoadedBytes.value;
    bgSyncLastChunkTime = Date.now();

    while (true) {
      if (isBackgroundSyncPaused.value || backgroundSyncAbortController?.signal.aborted) {
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        if (isLz4 && bgLz4Decoder) bgLz4Decoder.finish();
        streamReachedEof = true;
        break;
      }
      if (value && value.byteLength > 0) {
        bgSyncLastChunkTime = Date.now();

        let chunk: Uint8Array = value;
        if (bytesToSkip > 0) {
          if (chunk.byteLength <= bytesToSkip) {
            bytesToSkip -= chunk.byteLength;
            continue;
          }
          chunk = chunk.subarray(bytesToSkip);
          bytesToSkip = 0;
        }

        bytesReceivedThisAttempt += chunk.byteLength;
        if (bgSyncRetryAttempt > 0) {
          bgSyncRetryAttempt = 0;
        }

        localLoadedBytes += chunk.byteLength;
        if (isLz4 && bgLz4Decoder) {
          const copy = new Uint8Array(chunk);
          bgLz4Chunks.push(copy);
          bgLz4ChunksTotalBytes += copy.byteLength;
          bgLz4Decoder.append(copy);

          if (bgLz4ChunksTotalBytes - bgLastCheckpointedBytes >= PARTIAL_CHECKPOINT_INTERVAL_BYTES) {
            void persistBgCheckpointNow();
          }
        } else if (bgTextDecoder) {
          const chunkText = bgTextDecoder.decode(chunk, { stream: true });
          const lines = (bgSyncRemainder + chunkText).split("\n");
          bgSyncRemainder = lines.pop() || "";
          for (let i = 0; i < lines.length; i++) {
            const item = parseLineToItem(lines[i].trim());
            if (item) bgSyncBatch.push(item);
          }
        }

        const now = Date.now();
        if (now - lastProgressUpdateMs >= 100) {
          bgSyncLoadedBytes.value = localLoadedBytes;
          lastProgressUpdateMs = now;
        }
        if (bgSyncBatch.length >= 2500) {
          await flushBgSyncBatch();
        }
      }
    }

    stopBgSyncStallWatchdog();
    bgSyncLoadedBytes.value = localLoadedBytes;

    const wasStoppedByUser = isBackgroundSyncPaused.value;
    const wasAbortedByWatchdog = bgSyncStallTriggered;

    if (wasStoppedByUser) {
      await flushBgSyncBatch();
      void persistBgCheckpointNow();
      backgroundSyncStatus.value = "paused";
      backgroundSyncMessage.value = t("types.syncPaused");
      return;
    }

    if (wasAbortedByWatchdog) {
      throw new Error(
        `Background sync stalled (${(bgSyncLoadedBytes.value / (1024 * 1024)).toFixed(1)} MB loaded, no incoming data for 15s)`
      );
    }

    if (streamReachedEof && bgSyncRemainder.trim()) {
      const item = parseLineToItem(bgSyncRemainder.trim());
      if (item) bgSyncBatch.push(item);
      bgSyncRemainder = "";
    }
    await flushBgSyncBatch();

    const lz4FrameComplete = !isLz4 || Boolean(bgLz4Decoder?.completed);
    const fullLengthConfirmed =
      streamReachedEof &&
      bgSyncLoadedBytes.value > 0 &&
      lz4FrameComplete &&
      (bgSyncExpectedLength !== null
        ? bgSyncLoadedBytes.value === bgSyncExpectedLength
        : isLz4 && lz4FrameComplete);

    if (!fullLengthConfirmed) {
      throw new Error(
        `Background sync closed prematurely (${bgSyncLoadedBytes.value} of ${bgSyncExpectedLength ?? "unknown"} bytes)`
      );
    }

    await finalizeCompletedBgSync(bgSyncEtag, bgSyncLastModified, bgSyncLoadedBytes.value, isLz4);
  } catch (syncErr: any) {
    stopBgSyncStallWatchdog();
    const wasStall = bgSyncStallTriggered;
    bgSyncStallTriggered = false;

    await flushBgSyncBatch().catch(() => {});
    void persistBgCheckpointNow();

    if (isBackgroundSyncPaused.value) {
      backgroundSyncStatus.value = "paused";
      backgroundSyncMessage.value = t("types.syncPaused");
      return;
    }

    const madeProgress = bytesReceivedThisAttempt > 0;
    console.warn(
      `[BG Sync ${wasStall ? "Stall" : "Error"}]:`,
      syncErr?.message || syncErr
    );

    if (madeProgress || bgSyncRetryAttempt < BG_SYNC_MAX_RETRIES) {
      if (!madeProgress) {
        bgSyncRetryAttempt++;
      }
      autoResumeDelayMs = madeProgress
        ? 1000
        : Math.min(10000, Math.max(1500, bgSyncRetryAttempt * 1500));
      scheduleAutoResumeAfterFinally = true;
      backgroundSyncStatus.value = "syncing";
      backgroundSyncMessage.value = `${t("types.backgroundSyncActive")} (Range ${(bgSyncLoadedBytes.value / (1024 * 1024)).toFixed(1)} MB...)`;
    } else {
      backgroundSyncStatus.value = "error";
      backgroundSyncMessage.value = t("types.syncInterrupted");
    }
  } finally {
    stopBgSyncStallWatchdog();
    bgReaderRef = null;
    bgSyncIsProbing.value = false;
    isBackgroundSyncing.value = false;
    backgroundSyncAbortController = null;

    if (shouldRestartBgFromZero && !isBackgroundSyncPaused.value) {
      resetBgStreamState(true);
      bgSyncRetryTimer = setTimeout(() => {
        if (!isBackgroundSyncPaused.value && !isStreaming.value) {
          void startBackgroundSync(false);
        }
      }, 500);
    } else if (scheduleAutoResumeAfterFinally && !isBackgroundSyncPaused.value) {
      bgSyncRetryTimer = setTimeout(() => {
        if (!isBackgroundSyncPaused.value && !isStreaming.value) {
          console.log(
            `[BG Sync Auto-Resume] Starting Range fetch from byte ${bgSyncLoadedBytes.value} (consecutive retries: ${bgSyncRetryAttempt}/${BG_SYNC_MAX_RETRIES})`
          );
          void startBackgroundSync(bgSyncLoadedBytes.value > 0);
        }
      }, autoResumeDelayMs);
    }
  }
};

// Pause / Resume background sync trigger
const toggleBackgroundSync = () => {
  isBackgroundSyncPaused.value = !isBackgroundSyncPaused.value;
  if (isBackgroundSyncPaused.value) {
    stopBgSyncStallWatchdog();
    clearBgSyncRetryTimer();
    void persistBgCheckpointNow();
    if (backgroundSyncAbortController) {
      backgroundSyncAbortController.abort();
      backgroundSyncAbortController = null;
    }
    bgSyncIsProbing.value = false;
    isBackgroundSyncing.value = false;
    backgroundSyncStatus.value = "paused";
    backgroundSyncMessage.value = t("types.syncPaused");
  } else {
    backgroundSyncStatus.value = "syncing";
    backgroundSyncMessage.value = t("types.backgroundSyncActive");
    void startBackgroundSync(bgSyncLoadedBytes.value > 0);
  }
};

// Clear cache action
const handleClearCache = async () => {
  if (!confirm(t("types.clearCacheConfirm"))) {
    return;
  }
  isClearingCache.value = true;
  try {
    pauseStream();
    stopBgSyncStallWatchdog();
    clearBgSyncRetryTimer();
    if (backgroundSyncAbortController) {
      backgroundSyncAbortController.abort();
      backgroundSyncAbortController = null;
    }
    clearTimeout(backgroundSyncTimer);
    resetFgStreamState(true);
    resetBgStreamState(true);
    await clearTypesCache();
    compactItems.value = [];
    channelIndexMap.clear();
    bgQuietCompactRecords = [];
    bgQuietIndexMap.clear();
    hydratedPageMap.clear();
    cachedChannelsCount.value = 0;
    cachedTotalBytes.value = null;
    bgSyncLoadedBytes.value = 0;
    bgSyncTotalBytes.value = null;
    bgSyncDecompressedBytes.value = 0;
    isCacheLoaded.value = false;
    isCompleted.value = false;
    backgroundSyncStatus.value = "";
    backgroundSyncMessage.value = "";
    memoryLimit.value = Infinity;
    if (dataSourceMode.value === "local") {
      void startStreaming(false, true);
    } else {
      // In Live API mode, quietly re-warm the offline IndexedDB cache in the background
      isBackgroundSyncPaused.value = false;
      void startBackgroundSync(false);
    }
  } catch (err) {
    console.warn("Failed to clear cache:", err);
  } finally {
    isClearingCache.value = false;
  }
};

// Rebuild classified_channels table locally from cached raw LZ4 blob (preserves exact channel casing without network re-download)
const rebuildChannelsFromCachedLz4Blob = async (
  blob: Blob,
  existingMeta: TypesCacheMeta | null
): Promise<boolean> => {
  try {
    const decoder = new TextDecoder("utf-8");
    const rebuiltCompact: CompactChannelRecord[] = [];
    const rebuiltIndexMap = new Map<string, number>();
    const pendingBatch: ClassifiedChannel[] = [];
    let remainder = "";

    const flushRebuildBatch = async () => {
      if (pendingBatch.length === 0) return;
      const toSave = [...pendingBatch];
      pendingBatch.length = 0;
      await batchSaveClassifiedChannels(toSave);
      for (const item of toSave) {
        const compact = toCompactRecord(item);
        const key = normalizeChannelKey(compact.channel);
        if (!key) continue;
        const existingIdx = rebuiltIndexMap.get(key);
        if (existingIdx !== undefined) {
          rebuiltCompact[existingIdx] = compact;
        } else {
          rebuiltIndexMap.set(key, rebuiltCompact.length);
          rebuiltCompact.push(compact);
        }
      }
      cachedChannelsCount.value = rebuiltCompact.length;
      const msg = `Rebuilding local channel index (${rebuiltCompact.length.toLocaleString()} channels)...`;
      cacheLoadingProgress.value = msg;
      backgroundSyncStatus.value = "syncing";
      backgroundSyncMessage.value = msg;
    };

    const lz4Decoder = new StreamingLz4FrameDecoder((decompBlock) => {
      const chunkText = decoder.decode(decompBlock, { stream: true });
      const lines = (remainder + chunkText).split("\n");
      remainder = lines.pop() || "";
      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i].trim();
        if (!rawLine) continue;
        const item = parseLineToItem(rawLine);
        if (item) {
          pendingBatch.push(item);
        }
      }
    });

    const CHUNK_SIZE = 512 * 1024; // 512 KB slices keep UI responsive
    for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
      const sliceBuf = await blob.slice(offset, Math.min(blob.size, offset + CHUNK_SIZE)).arrayBuffer();
      lz4Decoder.append(new Uint8Array(sliceBuf));
      if (pendingBatch.length >= 2500) {
        await flushRebuildBatch();
      }
    }

    lz4Decoder.finish();
    const trailing = (remainder + decoder.decode()).trim();
    if (trailing) {
      const item = parseLineToItem(trailing);
      if (item) {
        pendingBatch.push(item);
      }
    }
    await flushRebuildBatch();

    if (!lz4Decoder.completed || rebuiltCompact.length === 0) {
      console.warn("[Types Cache] Local LZ4 blob rebuild was incomplete; falling back to remote stream.");
      return false;
    }

    compactItems.value = rebuiltCompact;
    channelIndexMap.clear();
    rebuiltIndexMap.forEach((idx, key) => channelIndexMap.set(key, idx));
    hydratedPageMap.clear();
    totalParsedLines.value = rebuiltCompact.length;
    cachedChannelsCount.value = rebuiltCompact.length;
    cachedTotalBytes.value = existingMeta?.contentLength ?? blob.size;
    isUsingLz4.value = true;
    isCompleted.value = true;
    isCacheLoaded.value = true;

    await saveTypesCacheMeta({
      id: "classify_meta",
      etag: existingMeta?.etag ?? null,
      lastModified: existingMeta?.lastModified ?? null,
      contentLength: existingMeta?.contentLength ?? blob.size,
      totalChannels: rebuiltCompact.length,
      cachedAt: existingMeta?.cachedAt ?? Date.now(),
      lastCheckedAt: Date.now(),
      isUsingLz4: true,
      channelCasePreserved: true
    });
    void saveCompactRecordsSnapshot(rebuiltCompact);

    console.log(
      `[Types Cache] Rebuilt ${rebuiltCompact.length.toLocaleString()} original-case channels locally from cached LZ4 blob.`
    );
    return true;
  } catch (err) {
    console.warn("[Types Cache] Failed to rebuild from cached LZ4 blob:", err);
    return false;
  }
};

// Startup initialization: load from IndexedDB cache, rebuild from cached LZ4 blob on v2 upgrade, or start fresh stream
const checkAndInitializeFromCache = async () => {
  try {
    isCheckingCache.value = true;
    cacheLoadingProgress.value = "Inspecting local database...";
    const [stats, meta] = await Promise.all([getTypesDbStats(), getTypesCacheMeta()]);
    cachedChannelsCount.value = stats.channelCount;

    if (stats.channelCount > 0 && stats.channelCasePreserved) {
      cacheLoadingProgress.value = `Loading ${stats.channelCount.toLocaleString()} channels from IndexedDB...`;
      const tLoad0 = performance.now();
      const { records, fromSnapshot } = await loadAllCompactRecords((loaded, total) => {
        const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
        cacheLoadingProgress.value = `Loading ${loaded.toLocaleString()} / ${total.toLocaleString()} channels (${pct}%)...`;
      });
      compactItems.value = records;
      channelIndexMap.clear();
      for (let i = 0; i < records.length; i++) {
        const key = normalizeChannelKey(records[i].channel);
        if (key) {
          channelIndexMap.set(key, i);
        }
      }
      totalParsedLines.value = records.length;
      cachedTotalBytes.value = stats.contentLength;
      isUsingLz4.value = stats.isUsingLz4;
      isCompleted.value = true;
      isCacheLoaded.value = true;
      const elapsed = Math.round(performance.now() - tLoad0);
      console.log(
        `[Types Cache] Restored ${records.length.toLocaleString()} channels from IndexedDB in ${elapsed}ms (snapshot=${Boolean(fromSnapshot)}).`
      );

      // Asynchronously revalidate remote dataset in background
      scheduleBackgroundRevalidation(stats.etag, stats.lastSyncTime);
      return;
    }

    // Either upgraded from v1 (classified_channels wiped to fix lowercased names)
    // or legacy non-case-preserved records exist: rebuild locally from cached LZ4 blob if available.
    if (stats.channelCount > 0 && !stats.channelCasePreserved) {
      await clearChannelsStoreOnly();
      cachedChannelsCount.value = 0;
    }

    if (stats.hasLz4Blob) {
      const cachedBlob = await getLz4Blob();
      if (cachedBlob && cachedBlob.size > 0) {
        cacheLoadingProgress.value = "Rebuilding local channel index with original casing...";
        const rebuilt = await rebuildChannelsFromCachedLz4Blob(cachedBlob, meta);
        if (rebuilt) {
          scheduleBackgroundRevalidation(meta?.etag ?? null, meta?.cachedAt ?? null);
          return;
        }
      }
      // Cached blob was unreadable/incomplete — wipe stale cache before re-streaming
      backgroundSyncStatus.value = "";
      backgroundSyncMessage.value = "";
      await clearTypesCache();
    } else if (meta) {
      // Old metadata existed without an LZ4 blob (e.g. raw NDJSON v1 cache) — clear before rebuilding
      backgroundSyncStatus.value = "";
      backgroundSyncMessage.value = "";
      await clearTypesCache();
    }

    // First time without local cache (or rebuilding without cached LZ4 blob):
    // Set memoryLimit to Unlimited per user comment:
    // "For the first time without local cache, you should load the lz4 stream without item limits (e.g. change from 100,000 to unlimited)."
    memoryLimit.value = Infinity;
    startStreaming(false);
  } catch (err) {
    console.warn("Failed to initialize from cache, starting stream:", err);
    memoryLimit.value = Infinity;
    startStreaming(false);
  } finally {
    isCheckingCache.value = false;
    cacheLoadingProgress.value = "";
  }
};

// Build server DirectoryFilterParams from active UI + Natural Language filters
const activeDirectoryFilterParams = computed<DirectoryFilterParams>(() => {
  const nl = activeNlFilter.value;
  const mergedTopics = new Set<string>(selectedTopics.value);
  if (nl?.targetTopics && nl.targetTopics.length > 0) {
    nl.targetTopics.forEach((tKey) => mergedTopics.add(tKey));
  } else if (nl?.topic) {
    mergedTopics.add(nl.topic);
  }

  const mergedCountries = new Set<string>(selectedCountries.value);
  if (nl?.targetRegions && nl.targetRegions.length > 0) {
    nl.targetRegions.forEach((rKey) => mergedCountries.add(rKey));
  }

  const params: DirectoryFilterParams = {};
  if (mergedTopics.size > 0) {
    params.topics = Array.from(mergedTopics);
    if (includeSecondaryTopic.value) {
      params.include_secondary_topic = true;
    }
  }
  if (mergedCountries.size > 0) {
    params.target_countries = Array.from(mergedCountries);
    if (includeSecondaryCountry.value) {
      params.include_secondary_country = true;
    }
  }

  // Read Value preset & slider
  if (readValuePreset.value === "critical") {
    params.read_value_tiers = ["critical"];
  } else if (readValuePreset.value === "substantive") {
    params.read_value_tiers = ["substantive"];
  } else if (readValuePreset.value === "background") {
    params.read_value_tiers = ["background"];
  } else if (readValuePreset.value === "low") {
    params.read_value_tiers = ["low_value"];
  } else if (readValuePreset.value === "legacyOnly") {
    params.read_value_tiers = ["unknown"];
  } else if (readValuePreset.value === "hasReadValue") {
    params.min_read_value = 0;
  } else if (readValuePreset.value === "custom" && readValueMinScore.value > 0) {
    params.min_read_value = readValueMinScore.value;
  }

  if (
    readValuePreset.value !== "legacyOnly" &&
    nl?.minReadValue !== null &&
    nl?.minReadValue !== undefined
  ) {
    params.min_read_value =
      params.min_read_value != null
        ? Math.max(params.min_read_value, nl.minReadValue)
        : nl.minReadValue;
  }

  // Domestic orientation preset / NL orientation
  if (domesticPreset.value === "high") {
    params.domestic_orientations = ["domestic"];
  } else if (domesticPreset.value === "mid") {
    params.domestic_orientations = ["balanced"];
  } else if (domesticPreset.value === "low") {
    params.domestic_orientations = ["external"];
  } else if (nl?.domesticOrientation) {
    params.domestic_orientations = [nl.domesticOrientation];
  }

  if (inListenFilter.value !== null) {
    params.in_listen = inListenFilter.value;
  }
  if (hasLinkedGroupFilter.value) {
    params.has_linked_group = true;
  }
  const q = searchQuery.value.trim();
  if (q) {
    params.q = q;
  }
  return params;
});

// Quiet background IndexedDB cache check/warming after API-first paint succeeds
const initializeBackgroundCacheQuietly = async () => {
  try {
    const [stats, meta] = await Promise.all([getTypesDbStats(), getTypesCacheMeta()]);
    cachedChannelsCount.value = stats.channelCount;
    cachedTotalBytes.value = stats.contentLength;
    isUsingLz4.value = stats.isUsingLz4;

    if (stats.channelCount > 0 && stats.channelCasePreserved) {
      // Cache is already valid in IndexedDB; keep JS heap lean in API mode and only revalidate ETag quietly
      void scheduleBackgroundRevalidation(stats.etag, stats.lastSyncTime);
      return;
    }

    if (stats.channelCount > 0 && !stats.channelCasePreserved) {
      await clearChannelsStoreOnly();
      cachedChannelsCount.value = 0;
    }

    if (stats.hasLz4Blob) {
      const cachedBlob = await getLz4Blob();
      if (cachedBlob && cachedBlob.size > 0) {
        const rebuilt = await rebuildChannelsFromCachedLz4Blob(cachedBlob, meta);
        if (rebuilt) {
          if (dataSourceMode.value === "api") {
            // Persisted cleanly to IndexedDB snapshot; keep RAM lean while browsing Live API
            compactItems.value = [];
            channelIndexMap.clear();
            isCacheLoaded.value = false;
          }
          void scheduleBackgroundRevalidation(meta?.etag ?? null, meta?.cachedAt ?? null);
          return;
        }
      }
      await clearTypesCache();
    } else if (meta) {
      await clearTypesCache();
    }

    // No valid offline cache yet: quietly stream classify.json.lz4 into IndexedDB in the background
    if (!isBackgroundSyncPaused.value && !isStreaming.value && !isBackgroundSyncing.value) {
      void startBackgroundSync(false);
    }
  } catch (err) {
    console.warn("[Types Background Cache] Quiet initialization skipped:", err);
  }
};

// Hydrate local IndexedDB records into compactItems on demand when entering Local Cache mode
const ensureLocalCacheHydrated = async () => {
  if (compactItems.value.length > 0) {
    isCacheLoaded.value = true;
    return;
  }
  if (bgQuietCompactRecords.length > 0) {
    // Promote live background sync buffer directly into reactive compactItems
    compactItems.value = [...bgQuietCompactRecords];
    channelIndexMap.clear();
    bgQuietIndexMap.forEach((idx, key) => channelIndexMap.set(key, idx));
    bgQuietCompactRecords = [];
    bgQuietIndexMap.clear();
    totalParsedLines.value = compactItems.value.length;
    cachedChannelsCount.value = compactItems.value.length;
    isCacheLoaded.value = true;
    return;
  }
  // If background sync is actively running with no compact records yet, wait briefly or inspect IndexedDB
  await checkAndInitializeFromCache();
};

const switchToLocalCacheMode = async (reason?: string, markOffline = true) => {
  if (directoryAbortController) {
    directoryAbortController.abort();
    directoryAbortController = null;
  }
  if (directoryDebounceTimer) {
    clearTimeout(directoryDebounceTimer);
    directoryDebounceTimer = null;
  }
  isLoadingRemote.value = false;
  dataSourceMode.value = "local";
  if (markOffline) {
    apiHealth.value = "offline";
    apiFailureReason.value = reason || t("types.directory.apiUnreachableReason");
  }
  await ensureLocalCacheHydrated();
};

const fetchRemoteChannelsPage = async (options?: { bypassCache?: boolean; probeOnly?: boolean }): Promise<boolean> => {
  if (dataSourceMode.value !== "api" && !options?.probeOnly) return false;

  if (directoryAbortController) {
    directoryAbortController.abort();
  }
  const controller = new AbortController();
  directoryAbortController = controller;
  const reqSeq = ++activeRemoteRequestSeq;

  isLoadingRemote.value = true;
  try {
    const sortParam = mapUiSortToDirectorySort(sortBy.value);
    const res = await queryDirectoryChannels(
      {
        ...activeDirectoryFilterParams.value,
        sort: sortParam,
        include_probs: true,
        include_facets: false,
        limit: pageSize.value,
        offset: (currentPage.value - 1) * pageSize.value,
      },
      {
        signal: controller.signal,
        bypassCache: options?.bypassCache,
      }
    );

    if (reqSeq !== activeRemoteRequestSeq) return true;

    remoteChannels.value = res.channels.map(mapDirectoryChannelToClassified);
    remoteTotal.value = res.total;
    lastApiQueryMs.value = res.query_ms ?? null;
    apiHealth.value = "healthy";
    apiFailureReason.value = "";
    dataSourceMode.value = "api";
    return true;
  } catch (err: any) {
    if (err?.name === "AbortError" || controller.signal.aborted) {
      return false;
    }
    if (reqSeq !== activeRemoteRequestSeq) return false;

    const msg =
      err instanceof TypesDirectoryApiError
        ? err.message
        : err?.message || "HTTP Types directory endpoint unavailable";
    console.warn("[Types Directory API] Query failed, failing over to local IndexedDB cache:", msg);
    await switchToLocalCacheMode(msg, true);
    return false;
  } finally {
    if (reqSeq === activeRemoteRequestSeq) {
      isLoadingRemote.value = false;
    }
  }
};

const scheduleRemoteFetch = (debounceMs = 0) => {
  if (dataSourceMode.value !== "api") return;
  if (directoryDebounceTimer) {
    clearTimeout(directoryDebounceTimer);
    directoryDebounceTimer = null;
  }
  if (debounceMs <= 0) {
    void fetchRemoteChannelsPage();
  } else {
    directoryDebounceTimer = setTimeout(() => {
      directoryDebounceTimer = null;
      void fetchRemoteChannelsPage();
    }, debounceMs);
  }
};

const switchToApiMode = async (forceRefresh = false) => {
  if (isProbingApi.value) return;
  isProbingApi.value = true;
  apiHealth.value = "checking";
  if (forceRefresh) {
    clearDirectoryChannelsCache();
  }
  if (sortBy.value === "latencyAsc") {
    sortBy.value = "readValDesc";
  }
  try {
    const [summaryResult, pageOk] = await Promise.all([
      fetchDirectorySummary(undefined, { force: forceRefresh }).catch(() => null),
      fetchRemoteChannelsPage({ bypassCache: forceRefresh, probeOnly: true }),
    ]);
    if (summaryResult) {
      remoteSummary.value = summaryResult;
    }
    if (!pageOk) {
      // fetchRemoteChannelsPage already triggered clean local cache failover
      return;
    }
  } finally {
    isProbingApi.value = false;
  }
};

const initializeApiFirst = async () => {
  apiHealth.value = "checking";
  dataSourceMode.value = "api";

  // Fire global summary and page 1 channel list in parallel (<1s first meaningful paint)
  const [summaryResult, pageOk] = await Promise.all([
    fetchDirectorySummary().catch((err) => {
      console.warn("[Types Directory API] Summary fetch failed:", err?.message || err);
      return null;
    }),
    fetchRemoteChannelsPage({ probeOnly: true }),
  ]);

  if (summaryResult) {
    remoteSummary.value = summaryResult;
  }

  if (pageOk) {
    // Schedule quiet background IndexedDB cache check/warming after initial paint settles
    bgCacheStartupTimer = setTimeout(() => {
      void initializeBackgroundCacheQuietly();
    }, 1500);
  }
};

const getExportUrl = (format: "csv" | "ndjson" | "keys"): string => {
  return buildDirectoryExportUrl(
    {
      ...activeDirectoryFilterParams.value,
      sort: mapUiSortToDirectorySort(sortBy.value),
    },
    format,
    5000
  );
};

// Start API-first on mount with quiet background IndexedDB cache management
onMounted(async () => {
  window.addEventListener("mouseup", handleWindowMouseUp);
  window.addEventListener("mousedown", handleGlobalMouseDown);
  window.addEventListener("keydown", handleGlobalKeyDown);

  await initializeApiFirst();
});

onUnmounted(() => {
  stopStallWatchdog();
  stopBgSyncStallWatchdog();
  clearRetryTimers();
  clearBgSyncRetryTimer();
  clearTimeout(backgroundSyncTimer);
  if (bgCacheStartupTimer) clearTimeout(bgCacheStartupTimer);
  if (directoryDebounceTimer) clearTimeout(directoryDebounceTimer);
  if (directoryAbortController) directoryAbortController.abort();
  void persistFgCheckpointNow();
  void persistBgCheckpointNow();
  if (backgroundSyncAbortController) {
    backgroundSyncAbortController.abort();
  }
  closeProfileTooltip();
  window.removeEventListener("mouseup", handleWindowMouseUp);
  window.removeEventListener("mousedown", handleGlobalMouseDown);
  window.removeEventListener("keydown", handleGlobalKeyDown);
  if (abortController) {
    abortController.abort();
  }
});

// Total dataset channel count (server summary in API mode, local compactItems in Cache mode)
const totalDatasetCount = computed(() => {
  if (dataSourceMode.value === "api" && remoteSummary.value) {
    return remoteSummary.value.total_channels;
  }
  return items.value.length;
});

// Topic & Country count aggregations for quick filter badges & Tile Treemap
const topicCounts = computed(() => {
  const map: Record<string, number> = {};
  if (dataSourceMode.value === "api" && remoteSummary.value) {
    for (const bucket of remoteSummary.value.topics || []) {
      if (bucket.key && bucket.key !== "none") {
        map[bucket.key] = bucket.count;
      }
    }
    return map;
  }
  for (const item of items.value) {
    map[item.topic] = (map[item.topic] || 0) + 1;
  }
  return map;
});

const countryCounts = computed(() => {
  const map: Record<string, number> = {};
  if (dataSourceMode.value === "api" && remoteSummary.value) {
    for (const bucket of remoteSummary.value.target_countries || []) {
      if (bucket.key && bucket.key !== "none") {
        map[bucket.key] = bucket.count;
      }
    }
    return map;
  }
  for (const item of items.value) {
    map[item.country] = (map[item.country] || 0) + 1;
  }
  return map;
});

// Count of items with Read Value
const readValueStats = computed(() => {
  if (dataSourceMode.value === "api" && remoteSummary.value) {
    const tiers = remoteSummary.value.read_value_tiers || [];
    const tierMap = new Map(tiers.map((b) => [b.key, b.count]));
    const hasCount = remoteSummary.value.with_read_value_count || 0;
    const total = remoteSummary.value.total_channels || 0;
    return {
      hasCount,
      criticalCount: tierMap.get("critical") || 0,
      substantiveCount: tierMap.get("substantive") || 0,
      backgroundCount: tierMap.get("background") || 0,
      lowCount: tierMap.get("low_value") || 0,
      legacyCount: tierMap.get("unknown") ?? Math.max(0, total - hasCount),
    };
  }
  let hasCount = 0;
  let criticalCount = 0;
  let substantiveCount = 0;
  let backgroundCount = 0;
  let lowCount = 0;
  for (const item of items.value) {
    if (item.hasReadValue && item.readValueScore !== null) {
      hasCount++;
      if (item.readValueScore >= 2.25) criticalCount++;
      else if (item.readValueScore >= 1.5) substantiveCount++;
      else if (item.readValueScore >= 0.75) backgroundCount++;
      else lowCount++;
    }
  }
  return {
    hasCount,
    criticalCount,
    substantiveCount,
    backgroundCount,
    lowCount,
    legacyCount: items.value.length - hasCount,
  };
});

// Preset domestic handler
const applyDomesticPreset = (preset: "all" | "high" | "mid" | "low") => {
  domesticPreset.value = preset;
  if (preset === "all") domesticMinScore.value = 0;
  else if (preset === "high") domesticMinScore.value = 0.6;
  else if (preset === "mid") domesticMinScore.value = 0.3;
  else if (preset === "low") domesticMinScore.value = 0;
};

// Preset Read Value handler
const applyReadValuePreset = (preset: "all" | "critical" | "substantive" | "background" | "low" | "hasReadValue" | "legacyOnly") => {
  readValuePreset.value = preset;
  if (preset === "all") readValueMinScore.value = 0;
  else if (preset === "critical") readValueMinScore.value = 2.25;
  else if (preset === "substantive") readValueMinScore.value = 1.5;
  else if (preset === "background") readValueMinScore.value = 0.75;
  else if (preset === "low") readValueMinScore.value = 0;
  else if (preset === "hasReadValue") readValueMinScore.value = 0;
  else if (preset === "legacyOnly") readValueMinScore.value = 0;
};

const resetAllFilters = () => {
  searchQuery.value = "";
  selectedTopics.value = [];
  selectedCountries.value = [];
  includeSecondaryTopic.value = false;
  includeSecondaryCountry.value = false;
  inListenFilter.value = null;
  hasLinkedGroupFilter.value = false;
  applyDomesticPreset("all");
  applyReadValuePreset("all");
  clearNlFilter();
};

const hasAnyActiveFilter = computed(() => {
  return (
    searchQuery.value.trim().length > 0 ||
    selectedTopics.value.length > 0 ||
    selectedCountries.value.length > 0 ||
    domesticPreset.value !== "all" ||
    readValuePreset.value !== "all" ||
    readValueMinScore.value > 0 ||
    inListenFilter.value !== null ||
    hasLinkedGroupFilter.value ||
    hasActiveNlRules.value
  );
});

const listenChannelKeySet = computed(() => new Set(listenChannelMap.value.keys()));

// Filtered and Sorted Channel List (Used in Local Cache Mode over compact in-memory index)
const filteredItems = computed<CompactChannelRecord[]>(() => {
  if (dataSourceMode.value === "api") {
    return [];
  }
  const query = searchQuery.value.trim().toLowerCase();
  const topicsFilter = selectedTopics.value;
  const countriesFilter = selectedCountries.value;

  const domPreset = domesticPreset.value;
  const minDom = domesticMinScore.value;

  const rvPreset = readValuePreset.value;
  const minRv = readValueMinScore.value;
  const sort = sortBy.value;
  const nlFilter = activeNlFilter.value;
  const listenFilter = inListenFilter.value;
  const listenSet = listenChannelKeySet.value;

  const seenChannels = new Set<string>();

  return compactItems.value
    .filter((item) => {
      const chKey = normalizeChannelKey(item.channel);
      if (!chKey || seenChannels.has(chKey)) {
        return false;
      }
      seenChannels.add(chKey);

      return matchesCompactFilter(item, {
        searchQuery: query,
        selectedTopics: topicsFilter,
        selectedCountries: countriesFilter,
        domesticPreset: domPreset,
        domesticMinScore: minDom,
        readValuePreset: rvPreset,
        readValueMinScore: minRv,
        activeNlFilter: nlFilter,
        inListenFilter: listenFilter,
        listenChannelSet: listenSet,
      });
    })
    .sort((a, b) => compareCompactRecords(a, b, sort));
});

// Reset page on discrete filter changes & trigger immediate API query when in Live API mode
watch(
  [
    selectedTopics,
    selectedCountries,
    includeSecondaryTopic,
    includeSecondaryCountry,
    domesticPreset,
    readValuePreset,
    inListenFilter,
    hasLinkedGroupFilter,
    sortBy,
    pageSize,
    activeNlFilter,
  ],
  () => {
    const pageWasOne = currentPage.value === 1;
    currentPage.value = 1;
    if (dataSourceMode.value === "api" && pageWasOne) {
      scheduleRemoteFetch(0);
    }
  }
);

// Debounce text search & slider changes in Live API mode
watch([searchQuery, readValueMinScore, domesticMinScore], () => {
  const pageWasOne = currentPage.value === 1;
  currentPage.value = 1;
  if (dataSourceMode.value === "api" && pageWasOne) {
    scheduleRemoteFetch(260);
  }
});

// Fetch new page when currentPage changes in Live API mode
watch(currentPage, () => {
  if (dataSourceMode.value === "api") {
    scheduleRemoteFetch(0);
  }
});

// Unified Total & Paginated View Items (API Mode vs Local Cache Mode)
const displayedTotalCount = computed(() =>
  dataSourceMode.value === "api" ? remoteTotal.value : filteredItems.value.length
);

const totalFilteredPages = computed(() =>
  Math.max(1, Math.ceil(displayedTotalCount.value / pageSize.value))
);

const paginatedCompactItems = computed<CompactChannelRecord[]>(() => {
  if (dataSourceMode.value === "api") return [];
  const start = (currentPage.value - 1) * pageSize.value;
  return filteredItems.value.slice(start, start + pageSize.value);
});

const paginatedItems = computed<EnrichedClassifiedChannel[]>(() => {
  return paginatedCompactItems.value.map((compact) => {
    const full = hydratedPageMap.get(normalizeChannelKey(compact.channel));
    if (full) return { ...full, source: "local" as const };
    return {
      channel: compact.channel,
      topic: compact.topic,
      topicConf: compact.topicConf,
      topicProbs: { [compact.topic]: compact.topicConf },
      country: compact.country,
      countryConf: compact.countryConf,
      countryProbs: { [compact.country]: compact.countryConf },
      domestic: compact.domestic,
      hasReadValue: compact.hasReadValue,
      readValueScore: compact.readValueScore,
      readValueProbs: compact.hasReadValue && compact.readValueScore !== null ? { [String(Math.round(compact.readValueScore))]: 0.9 } : {},
      readValueLegend: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: compact.latencyMs,
      model: "kev-latest",
      source: "local" as const,
    };
  });
});

const displayedPageItems = computed<EnrichedClassifiedChannel[]>(() =>
  dataSourceMode.value === "api" ? remoteChannels.value : paginatedItems.value
);

const hydrateCurrentPage = async () => {
  if (dataSourceMode.value === "api") return;
  const channels = paginatedCompactItems.value.map((c) => c.channel);
  const missing = channels.filter((ch) => !hydratedPageMap.has(normalizeChannelKey(ch)));
  if (missing.length === 0) return;

  isHydratingPage.value = true;
  try {
    const fullRecords = await getChannelsByHandles(missing);
    for (const [ch, rec] of Object.entries(fullRecords)) {
      hydratedPageMap.set(normalizeChannelKey(rec.channel || ch), rec);
    }
  } catch (err) {
    console.warn("Failed to hydrate current page:", err);
  } finally {
    isHydratingPage.value = false;
  }
};

watch(
  () => paginatedCompactItems.value.map((c) => c.channel).join(","),
  () => {
    hydrateCurrentPage();
  },
  { immediate: true }
);

// Helper for topic configuration with i18n
const getTopicInfo = (topic: string) => {
  const cfg = TOPIC_CONFIG[topic];
  const translated = t(`types.topics.${topic}`);
  const label = (translated && translated !== `types.topics.${topic}`) ? translated : (cfg?.label || topic);
  return {
    label,
    color: cfg?.color || "text-gray-700 dark:text-gray-300",
    bg: cfg?.bg || "bg-gray-100 dark:bg-gray-800",
    border: cfg?.border || "border-gray-200 dark:border-gray-700"
  };
};

// Helper for country configuration with i18n
const getCountryInfo = (country: string) => {
  const cfg = COUNTRY_CONFIG[country];
  const translated = t(`types.countries.${country}`);
  const label = (translated && translated !== `types.countries.${country}`) ? translated : (cfg?.label || country.replace(/_/g, " "));
  return {
    label,
    flag: cfg?.flag || "🌐",
    isNew: cfg?.isNew
  };
};

// Sort probabilities for multi-segment bars
const getSortedProbs = (probs: Record<string, number>, max = 3) => {
  if (!probs) return [];
  return Object.entries(probs)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max);
};

// Color palettes for multi-segment bars
const getTopicSegmentColor = (topic: string) => {
  const map: Record<string, string> = {
    technology: "bg-cyan-500",
    general_news: "bg-blue-500",
    blog: "bg-emerald-500",
    financial: "bg-amber-500",
    military: "bg-rose-500",
    university: "bg-purple-500",
    political: "bg-indigo-500",
    game: "bg-fuchsia-500",
    social_movements: "bg-violet-500",
    spam: "bg-gray-400"
  };
  return map[topic] || "bg-indigo-400";
};

const getCountrySegmentColor = (country: string) => {
  const map: Record<string, string> = {
    russia: "bg-rose-500",
    china: "bg-red-500",
    united_states: "bg-blue-500",
    us_allies_asia: "bg-sky-500",
    european_union: "bg-blue-600",
    ukraine: "bg-yellow-400",
    taiwan: "bg-emerald-500",
    israel_palestine: "bg-teal-500",
    iran: "bg-green-600",
    africa: "bg-amber-500",
    international: "bg-indigo-500",
    other: "bg-slate-400"
  };
  return map[country] || "bg-sky-400";
};

// Trigger Explorer Tab Jump
const handleExplore = (channel: string) => {
  emit("explore-channel", channel);
};

// Channel Profile Hover Hint Card State (Explorer Tab Style)
export interface ChannelProfileMetadata {
  title?: string;
  username?: string;
  verified?: boolean;
  photo?: string;
  description?: string;
  members?: number;
  participants_count?: number;
  photos?: number;
  files?: number;
  videos?: number;
  links?: number;
  _type?: string;
  cdnNumber?: number;
  cdnRegion?: string[];
}

export interface ChannelJobMeta {
  channel: string;
  lang?: string;
  tags?: string[];
  loading?: boolean;
  error?: boolean;
}

const channelProfileCache = new Map<string, ChannelProfileMetadata | null>();
const channelJobMetaCache = reactive(new Map<string, ChannelJobMeta>());

const LANGUAGE_CONFIG: Record<string, { name: string; flag: string; short: string }> = {
  "zh-cn": { name: "Chinese (Simplified)", flag: "🇨🇳", short: "ZH" },
  "zh-tw": { name: "Chinese (Traditional)", flag: "🇹🇼", short: "ZH" },
  "zh-hk": { name: "Chinese (HK)", flag: "🇭🇰", short: "ZH" },
  "zh": { name: "Chinese", flag: "🇨🇳", short: "ZH" },
  "en": { name: "English", flag: "🇬🇧", short: "EN" },
  "en-us": { name: "English (US)", flag: "🇺🇸", short: "EN" },
  "en-gb": { name: "English (UK)", flag: "🇬🇧", short: "EN" },
  "ru": { name: "Russian", flag: "🇷🇺", short: "RU" },
  "uk": { name: "Ukrainian", flag: "🇺🇦", short: "UK" },
  "fa": { name: "Persian", flag: "🇮🇷", short: "FA" },
  "ar": { name: "Arabic", flag: "🇸🇦", short: "AR" },
  "es": { name: "Spanish", flag: "🇪🇸", short: "ES" },
  "fr": { name: "French", flag: "🇫🇷", short: "FR" },
  "de": { name: "German", flag: "🇩🇪", short: "DE" },
  "pt": { name: "Portuguese", flag: "🇵🇹", short: "PT" },
  "pt-br": { name: "Portuguese (BR)", flag: "🇧🇷", short: "PT" },
  "tr": { name: "Turkish", flag: "🇹🇷", short: "TR" },
  "ja": { name: "Japanese", flag: "🇯🇵", short: "JA" },
  "ko": { name: "Korean", flag: "🇰🇷", short: "KO" },
  "it": { name: "Italian", flag: "🇮🇹", short: "IT" },
  "pl": { name: "Polish", flag: "🇵🇱", short: "PL" },
  "nl": { name: "Dutch", flag: "🇳🇱", short: "NL" },
  "he": { name: "Hebrew", flag: "🇮🇱", short: "HE" },
  "iw": { name: "Hebrew", flag: "🇮🇱", short: "HE" },
  "vi": { name: "Vietnamese", flag: "🇻🇳", short: "VI" },
  "id": { name: "Indonesian", flag: "🇮🇩", short: "ID" },
  "th": { name: "Thai", flag: "🇹🇭", short: "TH" },
  "uz": { name: "Uzbek", flag: "🇺🇿", short: "UZ" },
  "kk": { name: "Kazakh", flag: "🇰🇿", short: "KK" },
  "az": { name: "Azerbaijani", flag: "🇦🇿", short: "AZ" },
  "hy": { name: "Armenian", flag: "🇦🇲", short: "HY" },
  "ka": { name: "Georgian", flag: "🇬🇪", short: "KA" },
  "be": { name: "Belarusian", flag: "🇧🇾", short: "BE" },
  "hi": { name: "Hindi", flag: "🇮🇳", short: "HI" },
  "cs": { name: "Czech", flag: "🇨🇿", short: "CS" },
  "sv": { name: "Swedish", flag: "🇸🇪", short: "SV" },
  "el": { name: "Greek", flag: "🇬🇷", short: "EL" },
  "ro": { name: "Romanian", flag: "🇷🇴", short: "RO" },
  "hu": { name: "Hungarian", flag: "🇭🇺", short: "HU" }
};

const getLanguageInfo = (langCode?: string) => {
  if (!langCode) return null;
  const key = langCode.trim().toLowerCase();
  if (LANGUAGE_CONFIG[key]) {
    return LANGUAGE_CONFIG[key];
  }
  const base = key.split(/[-_]/)[0];
  if (LANGUAGE_CONFIG[base]) {
    return LANGUAGE_CONFIG[base];
  }
  return {
    name: langCode.toUpperCase(),
    flag: "🌐",
    short: (base || langCode).substring(0, 3).toUpperCase()
  };
};

const formatLanguageCode = (langCode?: string): string => {
  if (!langCode) return "";
  const info = getLanguageInfo(langCode);
  return info?.short || langCode.toUpperCase();
};

const getLanguageFlag = (langCode?: string): string => {
  if (!langCode) return "🌐";
  const info = getLanguageInfo(langCode);
  return info?.flag || "🌐";
};

const getLanguageDisplayName = (langCode?: string): string => {
  if (!langCode) return "";
  const info = getLanguageInfo(langCode);
  return info?.name || langCode;
};

const getChannelJobMeta = (rawChannel: string): ChannelJobMeta | undefined => {
  const clean = (rawChannel || "").replace(/^@/, "").trim();
  return channelJobMetaCache.get(clean);
};

const getChannelLang = (rawChannel: string): string | undefined => {
  const clean = (rawChannel || "").replace(/^@/, "").trim();
  return channelJobMetaCache.get(clean)?.lang;
};

const fetchChannelJobMeta = async (rawChannel: string): Promise<ChannelJobMeta | null> => {
  const clean = (rawChannel || "").replace(/^@/, "").trim();
  if (!clean) return null;
  const existing = channelJobMetaCache.get(clean);
  if (existing && (existing.loading || !existing.error)) {
    return existing;
  }

  channelJobMetaCache.set(clean, { channel: clean, loading: true, error: false });

  try {
    const res = await fetch(`https://i.gogingko.net/api/v1/z/JOB_TG/metas/${encodeURIComponent(clean)}`);
    if (!res.ok) {
      channelJobMetaCache.set(clean, { channel: clean, loading: false, error: true });
      return null;
    }
    const data = await res.json();
    if (data.state === 0 && data.gso?.result) {
      let parsed: any = null;
      if (typeof data.gso.result === "object" && data.gso.result !== null) {
        parsed = data.gso.result;
      } else if (typeof data.gso.result === "string") {
        try {
          parsed = JSON.parse(data.gso.result);
        } catch {
          try {
            parsed = JSON.parse(data.gso.result.replace(/'/g, '"'));
          } catch {
            const matchLang = data.gso.result.match(/['"]l['"]\s*:\s*['"]([^'"]+)['"]/);
            if (matchLang) {
              parsed = { l: matchLang[1] };
            }
          }
        }
      }
      const lang = parsed?.l || parsed?.lang || undefined;
      const tags = Array.isArray(parsed?.t)
        ? parsed.t
        : Array.isArray(parsed?.tags)
          ? parsed.tags
          : undefined;
      const metaRecord: ChannelJobMeta = {
        channel: clean,
        lang,
        tags,
        loading: false,
        error: false
      };
      channelJobMetaCache.set(clean, metaRecord);
      return metaRecord;
    } else {
      channelJobMetaCache.set(clean, { channel: clean, loading: false, error: true });
      return null;
    }
  } catch (err) {
    channelJobMetaCache.set(clean, { channel: clean, loading: false, error: true });
    return null;
  }
};

const fetchJobMetasForVisibleItems = () => {
  const channels = displayedPageItems.value.map((item) => item.channel.replace(/^@/, "").trim());
  const missing = channels.filter((ch) => ch && !channelJobMetaCache.has(ch));
  if (missing.length === 0) return;

  missing.forEach((ch) => {
    fetchChannelJobMeta(ch);
  });
};

watch(
  () => displayedPageItems.value.map((it) => it.channel),
  () => {
    fetchJobMetasForVisibleItems();
  },
  { immediate: true }
);
const isProfileTooltipVisible = ref(false);
const hoveredProfileChannel = ref<string | null>(null);
const hoveredProfileMetadata = ref<ChannelProfileMetadata | null>(null);
const isProfileLoading = ref(false);
const profileTooltipPos = ref({ top: 0, left: 0, placement: "bottom" as "bottom" | "top" });
const isProfileCopied = ref(false);
const profileTooltipRef = ref<HTMLElement | null>(null);
const isMouseDownInsideTooltip = ref(false);

const closeProfileTooltip = () => {
  if (profileHoverTimer) {
    clearTimeout(profileHoverTimer);
    profileHoverTimer = null;
  }
  if (profileLeaveTimer) {
    clearTimeout(profileLeaveTimer);
    profileLeaveTimer = null;
  }
  isMouseDownInsideTooltip.value = false;
  isProfileTooltipVisible.value = false;
  hoveredProfileChannel.value = null;
};

const handleTooltipCardMouseDown = () => {
  isMouseDownInsideTooltip.value = true;
  if (profileLeaveTimer) {
    clearTimeout(profileLeaveTimer);
    profileLeaveTimer = null;
  }
};

const handleWindowMouseUp = () => {
  isMouseDownInsideTooltip.value = false;
};

const hasActiveSelectionInsideTooltip = (): boolean => {
  const sel = window.getSelection();
  if (!sel || !sel.toString().trim()) return false;
  if (!profileTooltipRef.value) return false;
  try {
    if (sel.anchorNode && profileTooltipRef.value.contains(sel.anchorNode)) return true;
    if (sel.focusNode && profileTooltipRef.value.contains(sel.focusNode)) return true;
  } catch {
    return false;
  }
  return false;
};

const formatMemberCount = (num?: number): string => {
  if (num === undefined || num === null) return "N/A";
  if (num >= 1_000_000) {
    return (num / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  }
  if (num >= 1_000) {
    return (num / 1_000).toFixed(1).replace(/\.0$/, "") + "K";
  }
  return num.toLocaleString();
};

const getChannelAvatarSrc = (channelName: string): string => {
  const clean = (channelName || "").replace(/^@/, "").trim();
  const cached = channelProfileCache.get(clean);
  if (cached?.photo && cached.photo.startsWith("data:")) {
    return cached.photo;
  }
  return `https://i.gogingko.net/api/v1/v/telegram-profile/${clean}`;
};

const fetchChannelMetadata = async (cleanChannel: string): Promise<ChannelProfileMetadata | null> => {
  if (channelProfileCache.has(cleanChannel)) {
    return channelProfileCache.get(cleanChannel) || null;
  }
  try {
    const res = await fetch(`https://i.gogingko.net/api/v1/v/telegram-channel/${encodeURIComponent(cleanChannel)}`);
    if (!res.ok) {
      channelProfileCache.set(cleanChannel, null);
      return null;
    }
    const data = await res.json();
    channelProfileCache.set(cleanChannel, data);
    return data;
  } catch (e) {
    console.warn(`[Profile Hover] Failed to fetch channel profile for ${cleanChannel}:`, e);
    channelProfileCache.set(cleanChannel, null);
    return null;
  }
};

const handleChannelMouseEnter = (event: MouseEvent, rawChannel: string) => {
  if (profileLeaveTimer) {
    clearTimeout(profileLeaveTimer);
    profileLeaveTimer = null;
  }
  if (profileHoverTimer) {
    clearTimeout(profileHoverTimer);
  }

  const cleanChannel = rawChannel.replace(/^@/, "").trim();
  const targetEl = event.currentTarget as HTMLElement | null;
  if (!targetEl || !cleanChannel) return;

  // Short 180ms debounce so mouse movement over cards does not flicker
  profileHoverTimer = setTimeout(async () => {
    hoveredProfileChannel.value = cleanChannel;
    isProfileCopied.value = false;
    fetchChannelJobMeta(cleanChannel);

    // Viewport-aware boundary positioning
    const rect = targetEl.getBoundingClientRect();
    const tooltipWidth = 340;
    const tooltipHeight = 280;

    let left = rect.left;
    if (left + tooltipWidth > window.innerWidth - 16) {
      left = Math.max(16, window.innerWidth - tooltipWidth - 16);
    }
    if (left < 16) left = 16;

    let top = rect.bottom + 8;
    let placement: "bottom" | "top" = "bottom";

    if (top + tooltipHeight > window.innerHeight - 16 && rect.top > tooltipHeight + 16) {
      top = rect.top - tooltipHeight - 8;
      placement = "top";
    }

    profileTooltipPos.value = { top, left, placement };
    isProfileTooltipVisible.value = true;

    // Check cache first for instant display
    if (channelProfileCache.has(cleanChannel)) {
      hoveredProfileMetadata.value = channelProfileCache.get(cleanChannel) || null;
      isProfileLoading.value = false;
    } else {
      isProfileLoading.value = true;
      hoveredProfileMetadata.value = null;
      const meta = await fetchChannelMetadata(cleanChannel);
      if (hoveredProfileChannel.value === cleanChannel) {
        hoveredProfileMetadata.value = meta;
        isProfileLoading.value = false;
      }
    }
  }, 180);
};

const handleChannelMouseLeave = () => {
  if (profileHoverTimer) {
    clearTimeout(profileHoverTimer);
    profileHoverTimer = null;
  }
  if (profileLeaveTimer) {
    clearTimeout(profileLeaveTimer);
  }
  profileLeaveTimer = setTimeout(() => {
    // If user is selecting text or mouse is pressed, keep open
    if (isMouseDownInsideTooltip.value || hasActiveSelectionInsideTooltip()) {
      return;
    }
    isProfileTooltipVisible.value = false;
    hoveredProfileChannel.value = null;
  }, 300);
};

const handleTooltipCardMouseEnter = () => {
  if (profileLeaveTimer) {
    clearTimeout(profileLeaveTimer);
    profileLeaveTimer = null;
  }
};

const handleTooltipCardMouseLeave = () => {
  if (profileLeaveTimer) {
    clearTimeout(profileLeaveTimer);
  }
  profileLeaveTimer = setTimeout(() => {
    // If user is selecting text or mouse is pressed, keep open
    if (isMouseDownInsideTooltip.value || hasActiveSelectionInsideTooltip()) {
      return;
    }
    isProfileTooltipVisible.value = false;
    hoveredProfileChannel.value = null;
  }, 350);
};

const handleGlobalMouseDown = (e: MouseEvent) => {
  if (!isProfileTooltipVisible.value) return;
  const target = e.target as HTMLElement | null;
  if (!target) return;
  // If clicked inside tooltip card, allow selection and interaction
  if (profileTooltipRef.value && profileTooltipRef.value.contains(target)) {
    return;
  }
  // If clicked on a channel trigger, allow trigger handler to respond
  if (target.closest("[data-profile-trigger]")) {
    return;
  }
  // User clicked elsewhere on the page: close tooltip
  closeProfileTooltip();
};

const handleGlobalKeyDown = (e: KeyboardEvent) => {
  if (e.key === "Escape" && isProfileTooltipVisible.value) {
    closeProfileTooltip();
  }
};

const copyProfileChannelName = async (channel: string) => {
  try {
    await navigator.clipboard.writeText(`@${channel}`);
    isProfileCopied.value = true;
    setTimeout(() => {
      isProfileCopied.value = false;
    }, 2000);
  } catch {
    // fallback
  }
};
</script>

<template>
  <div class="w-full max-w-full mx-auto px-0 pt-1 pb-20 space-y-6">
    <!-- Header & Hybrid Directory Control Bar -->
    <div class="bg-white dark:bg-gray-800/90 rounded-2xl border border-gray-200/80 dark:border-gray-700/80 p-5 space-y-4">
      <div class="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <!-- Left: Title & Unboxed Tabular Summary -->
        <div class="flex items-start gap-3 min-w-0">
          <div class="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200/60 dark:border-indigo-800/50 shrink-0 mt-0.5">
            <Tag class="w-5 h-5" />
          </div>
          <div class="min-w-0 space-y-1">
            <div class="flex items-center gap-2.5 flex-wrap">
              <h2 class="text-lg font-extrabold text-gray-900 dark:text-white tracking-tight">
                {{ t('types.headerTitle') }}
              </h2>
              <span
                class="inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold"
                :class="dataSourceMode === 'api'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'"
              >
                <Cloud v-if="dataSourceMode === 'api'" class="w-3.5 h-3.5 shrink-0" />
                <Database v-else class="w-3.5 h-3.5 shrink-0" />
                <span>
                  {{ dataSourceMode === 'api' ? t('types.directory.liveApiBadge') : t('types.directory.localCacheBadge') }}
                </span>
                <span
                  v-if="dataSourceMode === 'api' && lastApiQueryMs !== null"
                  class="text-gray-400 dark:text-gray-500 font-normal tabular-nums"
                >
                  · {{ Math.round(lastApiQueryMs) }}ms
                </span>
              </span>
            </div>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              {{ t('types.headerSubtitle') }}
            </p>
            <!-- Unboxed Tabular KPI Strip -->
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] font-mono tabular-nums text-gray-600 dark:text-gray-300">
              <span>
                <strong class="text-gray-900 dark:text-white">{{ totalDatasetCount.toLocaleString() }}</strong>
                {{ t('types.directory.metricChannels') }}
              </span>
              <span class="text-gray-300 dark:text-gray-700">·</span>
              <span class="text-emerald-700 dark:text-emerald-400">
                <strong>{{ readValueStats.hasCount.toLocaleString() }}</strong>
                {{ t('types.directory.metricScored') }}
              </span>
              <template v-if="dataSourceMode === 'api' && remoteSummary?.in_listen_count != null">
                <span class="text-gray-300 dark:text-gray-700">·</span>
                <span class="text-teal-700 dark:text-teal-400">
                  <strong>{{ remoteSummary.in_listen_count.toLocaleString() }}</strong>
                  {{ t('types.directory.metricInListen') }}
                </span>
              </template>
              <template v-if="dataSourceMode === 'api' && remoteSummary?.has_linked_group_count != null">
                <span class="text-gray-300 dark:text-gray-700">·</span>
                <span class="text-indigo-700 dark:text-indigo-400">
                  <strong>{{ remoteSummary.has_linked_group_count.toLocaleString() }}</strong>
                  {{ t('types.directory.metricLinkedGroups') }}
                </span>
              </template>
            </div>
          </div>
        </div>

        <!-- Right: Source Switcher, Refresh, Export & Offline Cache Drawer Toggle -->
        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <!-- Data Source Segmented Switcher -->
          <div class="inline-flex items-center p-0.5 bg-gray-100 dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 text-xs">
            <button
              type="button"
              @click="switchToApiMode(false)"
              :disabled="isProbingApi"
              :class="[
                'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-bold transition cursor-pointer',
                dataSourceMode === 'api'
                  ? 'bg-white dark:bg-gray-800 text-emerald-700 dark:text-emerald-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white font-medium'
              ]"
              :title="t('types.directory.switchToApiTooltip')"
            >
              <Loader2 v-if="isProbingApi" class="w-3.5 h-3.5 animate-spin" />
              <Cloud v-else class="w-3.5 h-3.5" />
              <span>{{ t('types.directory.liveApi') }}</span>
            </button>
            <button
              type="button"
              @click="switchToLocalCacheMode(undefined, false)"
              :class="[
                'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-bold transition cursor-pointer',
                dataSourceMode === 'local'
                  ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white font-medium'
              ]"
              :title="t('types.directory.switchToLocalTooltip')"
            >
              <Database class="w-3.5 h-3.5" />
              <span>{{ t('types.directory.localCache') }}</span>
            </button>
          </div>

          <!-- Refresh Active Source -->
          <button
            type="button"
            @click="dataSourceMode === 'api' ? switchToApiMode(true) : reloadStream()"
            class="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-700/80 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-200/80 dark:border-gray-600/60 transition cursor-pointer"
            :title="t('types.reload')"
          >
            <RefreshCw :class="['w-3.5 h-3.5', (isLoadingRemote || isProbingApi || isStreaming) ? 'animate-spin text-indigo-500' : '']" />
            <span class="hidden sm:inline">{{ t('types.reload') }}</span>
          </button>

          <!-- Server Export Menu (Live API Mode) -->
          <div v-if="dataSourceMode === 'api'" class="relative">
            <button
              type="button"
              @click="showExportMenu = !showExportMenu"
              class="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-xl bg-white hover:bg-gray-50 dark:bg-gray-900/70 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700 transition cursor-pointer"
              :title="t('types.directory.exportTooltip')"
            >
              <Download class="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>{{ t('types.directory.export') }}</span>
              <ChevronDown class="w-3 h-3 text-gray-400" />
            </button>
            <div
              v-if="showExportMenu"
              @mouseleave="showExportMenu = false"
              class="absolute right-0 mt-1.5 w-48 rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-lg py-1 z-30 text-xs"
            >
              <a
                :href="getExportUrl('csv')"
                target="_blank"
                rel="noopener noreferrer"
                @click="showExportMenu = false"
                class="flex items-center justify-between px-3 py-2 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 font-medium"
              >
                <span>{{ t('types.directory.exportCsv') }}</span>
                <span class="text-[10px] font-mono text-gray-400">.csv</span>
              </a>
              <a
                :href="getExportUrl('ndjson')"
                target="_blank"
                rel="noopener noreferrer"
                @click="showExportMenu = false"
                class="flex items-center justify-between px-3 py-2 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 font-medium"
              >
                <span>{{ t('types.directory.exportNdjson') }}</span>
                <span class="text-[10px] font-mono text-gray-400">.ndjson</span>
              </a>
              <a
                :href="getExportUrl('keys')"
                target="_blank"
                rel="noopener noreferrer"
                @click="showExportMenu = false"
                class="flex items-center justify-between px-3 py-2 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 font-medium"
              >
                <span>{{ t('types.directory.exportKeys') }}</span>
                <span class="text-[10px] font-mono text-gray-400">.txt</span>
              </a>
            </div>
          </div>

          <!-- Offline Cache Drawer Toggle -->
          <button
            type="button"
            @click="showCachePanel = !showCachePanel"
            :class="[
              'flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-xl border transition cursor-pointer font-mono tabular-nums',
              showCachePanel
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                : 'bg-gray-50 hover:bg-gray-100 dark:bg-gray-900/60 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700'
            ]"
            :title="t('types.directory.offlineCacheToggleTooltip')"
          >
            <RefreshCw v-if="isBackgroundSyncing" class="w-3 h-3 animate-spin text-sky-500 shrink-0" />
            <Database v-else class="w-3.5 h-3.5 text-gray-400 shrink-0" />
            <span class="font-sans font-bold">{{ t('types.directory.offlineCacheLabel') }}</span>
            <span v-if="isBackgroundSyncing && displayProgressPercent > 0" class="text-[10px] text-sky-600 dark:text-sky-400 font-bold">
              {{ displayProgressPercent }}%
            </span>
            <span v-else-if="cachedChannelsCount > 0" class="text-[10px] text-gray-500 dark:text-gray-400">
              {{ cachedChannelsCount >= 1000 ? `${Math.round(cachedChannelsCount / 1000)}k` : cachedChannelsCount }}
            </span>
            <ChevronDown :class="['w-3 h-3 text-gray-400 transition-transform', showCachePanel ? 'rotate-180' : '']" />
          </button>
        </div>
      </div>

      <!-- Automatic Failover Banner (shown when HTTP API failed and fell back to IndexedDB cache) -->
      <div
        v-if="apiHealth === 'offline'"
        class="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200/90 dark:border-amber-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
      >
        <div class="flex items-start sm:items-center gap-2 text-amber-900 dark:text-amber-200 min-w-0">
          <CloudOff class="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
          <div class="min-w-0">
            <span class="font-bold">{{ t('types.directory.failoverTitle') }}</span>
            <span class="text-amber-800 dark:text-amber-300 ml-1.5">
              {{ t('types.directory.failoverDesc') }}
            </span>
            <span v-if="apiFailureReason" class="text-[11px] font-mono text-amber-700/80 dark:text-amber-400/80 ml-1.5">
              ({{ apiFailureReason }})
            </span>
          </div>
        </div>
        <button
          type="button"
          @click="switchToApiMode(true)"
          :disabled="isProbingApi"
          class="px-3 py-1.5 text-xs font-bold rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white cursor-pointer transition flex items-center gap-1.5 shrink-0"
        >
          <RefreshCw :class="['w-3.5 h-3.5', isProbingApi ? 'animate-spin' : '']" />
          <span>{{ t('types.directory.reconnectApi') }}</span>
        </button>
      </div>

      <!-- Collapsible Offline IndexedDB Cache & Background Stream Drawer -->
      <div
        v-if="showCachePanel || dataSourceMode === 'local' || isStreaming || isAutoRetrying || (streamError && !isPaused)"
        class="pt-3 border-t border-gray-100 dark:border-gray-700/60 space-y-3"
      >
        <!-- Stream & Local Cache Controls Row -->
        <div class="flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-bold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
              <Database class="w-3.5 h-3.5 text-indigo-500" />
              <span>{{ t('types.indexedDbCache') }}</span>
            </span>
            <span class="font-mono tabular-nums text-indigo-600 dark:text-indigo-400 font-bold">
              {{ cachedChannelsCount.toLocaleString() }}
            </span>
            <span class="text-gray-500 dark:text-gray-400">{{ t('types.channelsCached') }}</span>
            <span class="text-gray-300 dark:text-gray-700">·</span>
            <span class="text-[11px] font-mono text-gray-600 dark:text-gray-300">
              {{ backgroundSyncMessage || (isCacheLoaded ? t('types.loadedInstantly') : (cachedChannelsCount > 0 ? t('types.directory.standbyReady') : t('types.ready'))) }}
            </span>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <!-- Memory Cap Selector (Relevant in Local Cache Mode) -->
            <div
              v-if="dataSourceMode === 'local'"
              class="flex items-center gap-1.5 text-xs bg-gray-50 dark:bg-gray-900/60 px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700"
            >
              <span class="text-gray-500 dark:text-gray-400 font-medium">{{ t('types.memoryCap') }}</span>
              <select
                v-model="memoryLimit"
                @change="reloadStream"
                class="bg-transparent font-bold text-gray-800 dark:text-gray-200 outline-none cursor-pointer"
              >
                <option
                  v-for="opt in MAX_LIMIT_OPTIONS"
                  :key="opt.label"
                  :value="opt.value"
                  class="dark:bg-gray-800 text-gray-900 dark:text-white"
                >
                  {{ opt.label }}
                </option>
              </select>
            </div>

            <!-- Foreground Stream Pause/Resume (Local Mode) -->
            <button
              v-if="isStreaming && !isPaused"
              type="button"
              @click="pauseStream"
              class="flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800 transition cursor-pointer"
            >
              <Pause class="w-3 h-3" />
              <span>{{ t('types.pause') }}</span>
            </button>
            <button
              v-else-if="dataSourceMode === 'local' && !isCompleted"
              type="button"
              @click="startStreaming(true)"
              class="flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 transition cursor-pointer"
            >
              <Play class="w-3 h-3" />
              <span>{{ t('types.resume') }}</span>
            </button>

            <!-- Background Sync Pause / Resume -->
            <button
              v-if="isBackgroundSyncing || backgroundSyncStatus === 'paused'"
              type="button"
              @click="toggleBackgroundSync"
              class="px-2.5 py-1 text-xs font-semibold rounded-lg border transition cursor-pointer flex items-center gap-1"
              :class="isBackgroundSyncPaused
                ? 'bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                : 'bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'"
            >
              <Play v-if="isBackgroundSyncPaused" class="w-3 h-3" />
              <Pause v-else class="w-3 h-3" />
              <span>{{ isBackgroundSyncPaused ? t('types.resumeSync') : t('types.pauseSync') }}</span>
            </button>

            <!-- Check Remote ETag / Warm Cache -->
            <button
              v-if="!isBackgroundSyncing && !isStreaming"
              type="button"
              @click="cachedChannelsCount > 0 ? scheduleBackgroundRevalidation(null, null) : startBackgroundSync(false)"
              class="px-2.5 py-1 text-xs font-medium rounded-lg bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition cursor-pointer flex items-center gap-1"
            >
              <RefreshCw class="w-3 h-3 text-slate-500" :class="{ 'animate-spin': backgroundSyncStatus === 'checking' }" />
              <span>{{ cachedChannelsCount > 0 ? t('types.checkRemote') : t('types.directory.warmCacheNow') }}</span>
            </button>

            <!-- Clear Cache -->
            <button
              type="button"
              @click="handleClearCache"
              :disabled="isClearingCache"
              class="px-2.5 py-1 text-xs font-medium rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-900 transition cursor-pointer flex items-center gap-1"
            >
              <RotateCcw class="w-3 h-3 text-rose-500" :class="{ 'animate-spin': isClearingCache }" />
              <span>{{ t('types.clearCache') }}</span>
            </button>
          </div>
        </div>

        <!-- Unified Ingestion & Background Sync Progress Bar -->
        <div class="space-y-1.5">
          <div class="flex items-center justify-between text-[11px] font-mono text-gray-500 dark:text-gray-400">
            <div class="flex items-center gap-2 flex-wrap">
              <span v-if="isBackgroundSyncing && bgSyncIsProbing" class="flex items-center gap-1.5 text-sky-600 dark:text-sky-400 font-bold">
                <RefreshCw class="w-3 h-3 animate-spin text-sky-500" />
                {{ t('types.probingLz4') }}
              </span>
              <span v-else-if="isBackgroundSyncing" class="flex items-center gap-1.5 text-sky-600 dark:text-sky-400 font-bold">
                <RefreshCw class="w-3 h-3 animate-spin text-sky-500" />
                {{ t('types.backgroundSyncActive') }}
              </span>
              <span v-else-if="backgroundSyncStatus === 'paused' && bgSyncLoadedBytes > 0" class="text-amber-600 dark:text-amber-400 font-bold">
                {{ t('types.syncPaused') }}
              </span>
              <span v-else-if="isProbingLz4" class="flex items-center gap-1.5 text-purple-600 dark:text-purple-400 font-bold">
                <RefreshCw class="w-3 h-3 animate-spin text-purple-500" />
                {{ lz4ProbeMessage || t('types.probingLz4') }}
              </span>
              <span v-else-if="isAutoRetrying" class="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-bold">
                <RefreshCw class="w-3 h-3 animate-spin text-amber-500" />
                {{ t('types.retrying', { seconds: retryCountdown, attempt: retryAttempt, max: maxRetries }) }}
              </span>
              <span v-else-if="isStreaming" class="flex items-center gap-1.5 font-bold" :class="isUsingLz4 ? 'text-purple-600 dark:text-purple-400' : 'text-indigo-600 dark:text-indigo-400'">
                <RefreshCw class="w-3 h-3 animate-spin" />
                {{ isUsingLz4 ? t('types.streamingLz4') : t('types.streamingNdjson') }}
              </span>
              <span v-else-if="isCompleted || cachedChannelsCount > 0" class="text-emerald-600 dark:text-emerald-400 font-bold">
                {{ t('types.ingestionComplete') }}
              </span>
              <span v-else-if="isPaused" class="text-amber-600 dark:text-amber-400 font-bold">
                {{ t('types.paused') }}
              </span>

              <!-- Stream Format Label -->
              <span class="hidden sm:inline-flex items-center gap-1 text-[10px] font-mono text-gray-500 dark:text-gray-400">
                <Zap v-if="displayProgressIsUsingLz4" class="w-2.5 h-2.5 text-purple-500" />
                <span>{{ displayProgressIsUsingLz4 ? t('types.lz4Stream') : t('types.rawNdjson') }}</span>
                <span v-if="displayProgressIsUsingLz4 && displayProgressDecompressedBytes > 0">
                  {{ t('types.decompressed', { size: (displayProgressDecompressedBytes / (1024 * 1024)).toFixed(1) }) }}
                </span>
              </span>
            </div>
            <div class="flex items-center gap-2 tabular-nums">
              <div v-if="isBackgroundSyncing && bgSyncIsProbing && bgSyncLoadedBytes === 0" class="text-sky-600 dark:text-sky-400">
                ...
              </div>
              <div v-else-if="displayProgressLoadedBytes > 0 || isStreaming || isBgSyncProgressActive">
                {{ (displayProgressLoadedBytes / (1024 * 1024)).toFixed(1) }} MB
                <span class="text-gray-400">
                  / {{ displayProgressExactTotalBytes ? '' : '~' }}{{ (displayProgressTotalBytes / (1024 * 1024)).toFixed(1) }} MB
                </span>
                <span class="font-bold" :class="isBackgroundSyncing ? 'text-sky-600 dark:text-sky-400' : ''">
                  ({{ displayProgressPercent }}%)
                </span>
              </div>
              <div v-else-if="isCompleted || cachedChannelsCount > 0" class="text-emerald-600 dark:text-emerald-400 font-bold">
                100%
              </div>
            </div>
          </div>
          <div class="w-full h-1.5 bg-gray-100 dark:bg-gray-700/60 rounded-full overflow-hidden">
            <div
              v-if="isBackgroundSyncing && bgSyncIsProbing && bgSyncLoadedBytes === 0"
              class="h-full w-1/3 bg-gradient-to-r from-sky-400 via-blue-500 to-indigo-500 rounded-full animate-pulse"
            ></div>
            <div
              v-else
              class="h-full transition-all duration-300 rounded-full"
              :class="isBackgroundSyncing
                ? 'bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500'
                : (backgroundSyncStatus === 'paused' && bgSyncLoadedBytes > 0)
                  ? 'bg-gradient-to-r from-amber-400 to-amber-500'
                  : 'bg-gradient-to-r from-indigo-500 via-cyan-500 to-emerald-500'"
              :style="{ width: `${cachedChannelsCount > 0 && !isStreaming && !isBgSyncProgressActive ? 100 : displayProgressPercent}%` }"
            ></div>
          </div>
        </div>

        <!-- Network Throttle Auto-Recovery Banner -->
        <div
          v-if="isAutoRetrying"
          class="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
        >
          <div class="flex items-start sm:items-center gap-2 text-amber-800 dark:text-amber-200">
            <RefreshCw class="w-4 h-4 text-amber-600 dark:text-amber-400 animate-spin shrink-0 mt-0.5 sm:mt-0" />
            <div>
              <span class="font-bold">{{ t('types.networkThrottledTitle') }}</span>
              <span class="text-amber-700 dark:text-amber-300 ml-1">
                {{ t('types.autoResumingDesc', { size: (loadedBytes / (1024 * 1024)).toFixed(2), seconds: retryCountdown, attempt: retryAttempt, max: maxRetries }) }}
              </span>
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              @click="manualResumeNow"
              class="px-2.5 py-1 text-xs font-bold rounded-lg bg-amber-600 hover:bg-amber-700 text-white cursor-pointer transition"
            >
              {{ t('types.resumeNow') }}
            </button>
            <button
              @click="pauseStream"
              class="px-2.5 py-1 text-xs font-semibold rounded-lg bg-amber-100 hover:bg-amber-200 dark:bg-amber-900/60 dark:hover:bg-amber-900 text-amber-800 dark:text-amber-200 cursor-pointer transition"
            >
              {{ t('types.pause') }}
            </button>
          </div>
        </div>

        <!-- Error & Manual Resume Banner -->
        <div
          v-else-if="streamError && !isPaused"
          class="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
        >
          <div class="flex items-start sm:items-center gap-2 text-rose-800 dark:text-rose-200">
            <AlertTriangle class="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
            <div>
              <span class="font-bold">{{ t('types.streamStoppedTitle') }}</span>
              <span class="text-rose-700 dark:text-rose-300 ml-1">{{ streamError }}</span>
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              v-if="loadedBytes > 0"
              @click="manualResumeNow"
              class="px-2.5 py-1 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer transition"
            >
              {{ t('types.resumeFrom', { size: (loadedBytes / (1024 * 1024)).toFixed(1) }) }}
            </button>
            <button
              @click="reloadStream"
              class="px-2.5 py-1 text-xs font-semibold rounded-lg bg-rose-100 hover:bg-rose-200 dark:bg-rose-900/60 dark:hover:bg-rose-900 text-rose-800 dark:text-rose-200 cursor-pointer transition"
            >
              {{ t('types.reloadFromZero') }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Server-Backed Channel Similarity Lookup Studio (tg-hots-mc) -->
    <TypesChannelSimilarityLookup
      ref="similarityLookupRef"
      :listen-directory="props.listenDirectory"
      @explore-channel="handleExplore"
      @add-to-listen="(payload) => emit('add-to-listen', payload)"
      @inspect-hit="handleInspectSimilarityHit"
    />

    <!-- Filters, Search & Facet Control Deck -->
    <div class="bg-white dark:bg-gray-800/90 rounded-2xl border border-gray-200/80 dark:border-gray-700/80 p-5 shadow-sm space-y-4">
      <!-- Natural Language Multi-Aspect Filter Bar (Kev SystemOne AI) -->
      <div class="rounded-xl p-3.5 bg-gradient-to-r from-indigo-50/80 via-purple-50/60 to-sky-50/80 dark:from-indigo-950/40 dark:via-purple-950/30 dark:to-sky-950/40 border border-indigo-200/80 dark:border-indigo-800/70 space-y-3">
        <!-- Input row with AI icon, submit and clear buttons -->
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div class="relative flex-1">
            <div class="absolute left-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none">
              <Sparkles class="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            </div>
            <input
              v-model="nlQuery"
              @keydown.enter.prevent="handleNlSearch()"
              type="text"
              :placeholder="t('types.nlPlaceholder')"
              class="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-white dark:bg-gray-900 border border-indigo-200 dark:border-indigo-800/80 rounded-xl focus:ring-2 focus:ring-indigo-500/50 outline-none text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 shadow-xs"
            />
            <button
              v-if="nlQuery"
              @click="clearNlFilter"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-0.5 cursor-pointer"
              :title="t('types.clearNlQuery')"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <button
              @click="handleNlSearch()"
              :disabled="!nlQuery.trim() || isNlParsing"
              class="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white transition cursor-pointer shadow-xs"
            >
              <RefreshCw v-if="isNlParsing" class="w-3.5 h-3.5 animate-spin" />
              <Sparkles v-else class="w-3.5 h-3.5" />
              <span>{{ isNlParsing ? t('types.kevAiParsing') : t('types.filterWithKevAi') }}</span>
            </button>

            <button
              v-if="activeNlFilter"
              @click="clearNlFilter"
              class="px-2.5 py-2 text-xs font-semibold rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 transition cursor-pointer"
              :title="t('types.reset')"
            >
              {{ t('types.reset') }}
            </button>
          </div>
        </div>

        <!-- 1-Click Suggestion Presets -->
        <div class="flex items-center gap-1.5 flex-wrap text-[11px]">
          <span class="text-gray-500 dark:text-gray-400 font-semibold flex items-center gap-1 shrink-0">
            <span>{{ t('types.suggestions') }}</span>
          </span>
          <button
            v-for="sug in NL_SUGGESTIONS"
            :key="sug.query"
            @click="applyNlPreset(sug.query)"
            :class="[
              'px-2 py-0.5 rounded-lg border transition cursor-pointer text-left',
              nlQuery.trim().toLowerCase() === sug.query.toLowerCase()
                ? 'bg-indigo-100 dark:bg-indigo-900/60 border-indigo-300 dark:border-indigo-700 text-indigo-800 dark:text-indigo-200 font-bold'
                : 'bg-white/80 dark:bg-gray-900/60 border-indigo-100 dark:border-indigo-900/50 text-gray-700 dark:text-gray-300 hover:bg-indigo-50/80 dark:hover:bg-indigo-950/60'
            ]"
          >
            {{ sug.label }}
          </button>
        </div>

        <!-- Interactive Editable Filter Chips Ribbon -->
        <div
          v-if="hasActiveNlRules && activeNlFilter"
          class="pt-2 border-t border-indigo-100 dark:border-indigo-900/50 flex flex-wrap items-center gap-2 text-xs"
        >
          <span class="text-[10px] font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300 flex items-center gap-1">
            <span>{{ t('types.parsedRules') }}</span>
          </span>

          <!-- Topic Chips (Supports multi-aspect distribution-aware topics) -->
          <template v-if="activeNlFilter.targetTopics && activeNlFilter.targetTopics.length > 0">
            <div
              v-for="top in activeNlFilter.targetTopics"
              :key="top"
              class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-100 dark:bg-indigo-900/70 border border-indigo-300 dark:border-indigo-700 text-indigo-900 dark:text-indigo-100 text-xs font-semibold shadow-2xs"
            >
              <span class="text-[10px] font-bold uppercase text-indigo-600 dark:text-indigo-400">{{ t('types.ruleTopic') }}</span>
              <span>{{ getTopicInfo(top).label }}</span>
              <span
                v-if="activeNlFilter.topicConfidences?.[top] || (top === activeNlFilter.topic && activeNlFilter.topicConfidence)"
                class="text-[10px] font-mono px-1 rounded bg-indigo-200/80 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-200"
              >
                {{ Math.round((activeNlFilter.topicConfidences?.[top] || activeNlFilter.topicConfidence || 0) * 100) }}%
              </span>
              <button
                @click="removeTopicCriteria(top)"
                class="text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-200 ml-0.5 cursor-pointer"
                :title="t('types.removeTopicRule')"
              >
                <X class="w-3 h-3" />
              </button>
            </div>
          </template>
          <div
            v-else-if="activeNlFilter.topic"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-100 dark:bg-indigo-900/70 border border-indigo-300 dark:border-indigo-700 text-indigo-900 dark:text-indigo-100 text-xs font-semibold shadow-2xs"
          >
            <span class="text-[10px] font-bold uppercase text-indigo-600 dark:text-indigo-400">{{ t('types.ruleTopic') }}</span>
            <span>{{ getTopicInfo(activeNlFilter.topic).label }}</span>
            <span
              v-if="activeNlFilter.topicConfidence"
              class="text-[10px] font-mono px-1 rounded bg-indigo-200/80 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-200"
            >
              {{ Math.round(activeNlFilter.topicConfidence * 100) }}%
            </span>
            <button
              @click="removeTopicCriteria()"
              class="text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-200 ml-0.5 cursor-pointer"
              :title="t('types.removeTopicRule')"
            >
              <X class="w-3 h-3" />
            </button>
          </div>

          <!-- Region Chips (Supports multi-aspect distribution-aware regions) -->
          <template v-if="activeNlFilter.targetRegions && activeNlFilter.targetRegions.length > 0">
            <div
              v-for="region in activeNlFilter.targetRegions"
              :key="region"
              class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-100 dark:bg-sky-900/70 border border-sky-300 dark:border-sky-700 text-sky-900 dark:text-sky-100 text-xs font-semibold shadow-2xs"
            >
              <span class="text-[10px] font-bold uppercase text-sky-600 dark:text-sky-400">{{ t('types.ruleRegion') }}</span>
              <span>{{ getCountryInfo(region).flag }} {{ getCountryInfo(region).label }}</span>
              <span
                v-if="activeNlFilter.regionConfidences?.[region]"
                class="text-[10px] font-mono px-1 rounded bg-sky-200/80 dark:bg-sky-950 text-sky-800 dark:text-sky-200"
              >
                {{ Math.round(activeNlFilter.regionConfidences[region] * 100) }}%
              </span>
              <button
                @click="removeRegionCriteria(region)"
                class="text-sky-400 hover:text-sky-700 dark:hover:text-sky-200 ml-0.5 cursor-pointer"
                :title="t('types.removeRegionRule')"
              >
                <X class="w-3 h-3" />
              </button>
            </div>
          </template>

          <!-- Domestic Orientation Chip -->
          <div
            v-if="activeNlFilter.domesticOrientation"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-purple-100 dark:bg-purple-900/70 border border-purple-300 dark:border-purple-700 text-purple-900 dark:text-purple-100 text-xs font-semibold shadow-2xs"
          >
            <span class="text-[10px] font-bold uppercase text-purple-600 dark:text-purple-400">{{ t('types.ruleOrientation') }}</span>
            <span>
              {{
                activeNlFilter.domesticOrientation === "domestic"
                  ? t('types.domesticFocusRule')
                  : activeNlFilter.domesticOrientation === "external"
                  ? t('types.foreignFocusRule')
                  : t('types.balancedFocusRule')
              }}
            </span>
            <button
              @click="removeDomesticCriteria"
              class="text-purple-400 hover:text-purple-700 dark:hover:text-purple-200 ml-0.5 cursor-pointer"
              :title="t('types.removeOrientationRule')"
            >
              <X class="w-3 h-3" />
            </button>
          </div>

          <!-- Read Value Chip -->
          <div
            v-if="activeNlFilter.minReadValue !== null && activeNlFilter.minReadValue !== undefined"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-900/70 border border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100 text-xs font-semibold shadow-2xs"
          >
            <span class="text-[10px] font-bold uppercase text-emerald-600 dark:text-emerald-400">{{ t('types.ruleQuality') }}</span>
            <span>{{ activeNlFilter.readValueTier || `≥ ${activeNlFilter.minReadValue}` }}</span>
            <button
              @click="removeReadValueCriteria"
              class="text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-200 ml-0.5 cursor-pointer"
              :title="t('types.removeQualityRule')"
            >
              <X class="w-3 h-3" />
            </button>
          </div>

          <!-- Matching Count & AI Status Tag -->
          <div class="ml-auto flex items-center gap-2">
            <span class="text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400">
              {{ t('types.matchesCount', { count: displayedTotalCount.toLocaleString() }) }}
            </span>
            <span
              v-if="activeNlFilter.isAiParsed"
              class="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400"
            >
              {{ t('types.kevSystemOneVerified') }}
            </span>
            <span
              v-else
              class="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400"
            >
              {{ t('types.fastRulePreFiltered') }}
            </span>
          </div>
        </div>
      </div>

      <!-- Row 1: Search, Directory Scope Toggles, Sort & View Mode -->
      <div class="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
        <!-- Channel Search -->
        <div class="relative flex-1 max-w-md">
          <Search class="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            v-model="searchQuery"
            type="text"
            :placeholder="t('types.searchPlaceholder')"
            class="w-full pl-10 pr-9 py-2 text-xs sm:text-sm bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl focus:ring-2 focus:ring-indigo-500/40 outline-none text-gray-900 dark:text-white transition"
          />
          <button
            v-if="searchQuery"
            type="button"
            @click="searchQuery = ''"
            class="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>

        <!-- Controls Cluster: Listen Scope + Linked Group + Sort Select + View Mode -->
        <div class="flex items-center gap-2 flex-wrap justify-between lg:justify-end">
          <!-- Listen Scope Segmented Filter -->
          <div
            class="flex items-center p-0.5 bg-gray-100 dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 text-xs"
            :title="t('types.directory.listenScopeTooltip')"
          >
            <button
              type="button"
              @click="inListenFilter = null"
              :class="[
                'px-2 py-1 rounded-lg font-bold transition cursor-pointer',
                inListenFilter === null
                  ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white font-medium'
              ]"
            >
              {{ t('types.all') }}
            </button>
            <button
              type="button"
              @click="inListenFilter = true"
              :class="[
                'flex items-center gap-1 px-2 py-1 rounded-lg font-bold transition cursor-pointer',
                inListenFilter === true
                  ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-400 shadow-xs'
                  : 'text-gray-500 hover:text-teal-700 dark:hover:text-teal-300 font-medium'
              ]"
            >
              <BookmarkCheck class="w-3 h-3" />
              <span>{{ t('types.directory.inListenOnly') }}</span>
            </button>
            <button
              type="button"
              @click="inListenFilter = false"
              :class="[
                'px-2 py-1 rounded-lg font-bold transition cursor-pointer',
                inListenFilter === false
                  ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white font-medium'
              ]"
            >
              {{ t('types.directory.undiscoveredOnly') }}
            </button>
          </div>

          <!-- Linked Group Toggle (Live API Mode) -->
          <button
            v-if="dataSourceMode === 'api'"
            type="button"
            @click="hasLinkedGroupFilter = !hasLinkedGroupFilter"
            :class="[
              'flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer',
              hasLinkedGroupFilter
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-gray-50 dark:bg-gray-900 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800'
            ]"
            :title="t('types.directory.linkedGroupTooltip')"
          >
            <MessageSquare class="w-3.5 h-3.5" />
            <span>{{ t('types.directory.hasLinkedGroup') }}</span>
          </button>

          <!-- Sort Select -->
          <div class="flex items-center gap-1.5 text-xs bg-gray-50 dark:bg-gray-900 px-3 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700">
            <SlidersHorizontal class="w-3.5 h-3.5 text-gray-400" />
            <select
              v-model="sortBy"
              class="bg-transparent font-bold text-gray-800 dark:text-gray-200 outline-none cursor-pointer py-0.5"
            >
              <option v-if="activeNlFilter && dataSourceMode === 'local'" value="aiRelevance" class="dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 font-bold">{{ t('types.sortAiRelevance') }}</option>
              <option value="readValDesc" class="dark:bg-gray-800">{{ t('types.sortReadValDesc') }}</option>
              <option value="readValAsc" class="dark:bg-gray-800">{{ t('types.sortReadValAsc') }}</option>
              <option value="topicConf" class="dark:bg-gray-800">{{ t('types.sortTopicConf') }}</option>
              <option value="countryConf" class="dark:bg-gray-800">{{ t('types.sortCountryConf') }}</option>
              <option value="domesticDesc" class="dark:bg-gray-800">{{ t('types.sortDomesticDesc') }}</option>
              <option value="domesticAsc" class="dark:bg-gray-800">{{ t('types.sortDomesticAsc') }}</option>
              <option value="channelAsc" class="dark:bg-gray-800">{{ t('types.sortChannelAsc') }}</option>
              <option v-if="dataSourceMode === 'api'" value="updatedDesc" class="dark:bg-gray-800">{{ t('types.directory.sortUpdatedDesc') }}</option>
              <option v-if="dataSourceMode === 'local'" value="latencyAsc" class="dark:bg-gray-800">{{ t('types.sortLatencyAsc') }}</option>
            </select>
          </div>

          <!-- View Mode Segmented Control (Classic vs Tile Treemap) -->
          <div class="flex items-center p-0.5 bg-gray-100 dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 text-xs">
            <button
              type="button"
              @click="filterViewMode = 'classic'"
              :class="[
                'flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold transition cursor-pointer',
                filterViewMode === 'classic'
                  ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white font-medium'
              ]"
              :title="t('types.classicMode')"
            >
              <Tag class="w-3.5 h-3.5" />
              <span class="hidden sm:inline">{{ t('types.classicMode') }}</span>
              <span class="sm:hidden">Classic</span>
            </button>
            <button
              type="button"
              @click="filterViewMode = 'tile'"
              :class="[
                'flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold transition cursor-pointer',
                filterViewMode === 'tile'
                  ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white font-medium'
              ]"
              :title="t('types.tileMode')"
            >
              <LayoutGrid class="w-3.5 h-3.5" />
              <span class="hidden sm:inline">{{ t('types.tileMode') }}</span>
              <span class="sm:hidden">Tile</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Row 2: Read Value Scoring & Domestic Presets (Double Feature Row) -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-2 border-t border-gray-100 dark:border-gray-700/60">
        <!-- Read Value Filters (7 cols) -->
        <div class="lg:col-span-7 space-y-1.5">
          <div class="flex items-center justify-between">
            <label class="block text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
              <Award class="w-3.5 h-3.5" />
              <span>{{ t('types.readValueScoring') }}</span>
            </label>
            <div class="flex items-center gap-2">
              <span class="text-[10px] font-mono text-gray-400">
                {{ t('types.minScore', { score: readValueMinScore.toFixed(1) }) }}
              </span>
              <button
                @click="sortBy = 'readValDesc'"
                :class="[
                  'px-2 py-0.5 rounded-lg text-[10px] font-bold transition flex items-center gap-1 cursor-pointer',
                  sortBy === 'readValDesc'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-gray-100 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 hover:text-emerald-600'
                ]"
                :title="t('types.sortReadValDesc')"
              >
                <span>{{ t('types.highToLow') }}</span>
              </button>
            </div>
          </div>

          <!-- Interactive Score Slider -->
          <div class="flex items-center gap-2 pt-0.5">
            <span class="text-[10px] font-mono text-gray-400 shrink-0">0.0</span>
            <input
              type="range"
              min="0"
              max="3"
              step="0.05"
              v-model.number="readValueMinScore"
              @input="readValuePreset = 'custom'"
              class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-emerald-600 dark:accent-emerald-500"
              :title="t('types.slideTooltip')"
            />
            <span class="text-[10px] font-mono text-gray-400 shrink-0">3.0</span>
            <button
              v-if="readValueMinScore > 0"
              @click="readValueMinScore = 0; readValuePreset = 'all'"
              class="text-[10px] font-bold text-gray-400 hover:text-rose-500 dark:hover:text-rose-400 px-1 py-0.5 transition cursor-pointer shrink-0"
              :title="t('types.resetSlider')"
            >
              {{ t('types.resetSlider') }}
            </button>
          </div>

          <!-- Quick Presets -->
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              @click="applyReadValuePreset('all')"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer',
                readValuePreset === 'all'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-gray-100 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 hover:bg-gray-200'
              ]"
            >
              {{ t('types.all') }}
            </button>
            <button
              @click="applyReadValuePreset('critical')"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1',
                readValuePreset === 'critical'
                  ? 'bg-emerald-600 text-white shadow-sm ring-2 ring-emerald-500/40'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100'
              ]"
            >
              <span>{{ t('types.l3Critical') }}</span>
              <span class="text-[10px] px-1 rounded-full font-mono bg-black/10 dark:bg-white/10">
                {{ readValueStats.criticalCount.toLocaleString() }}
              </span>
            </button>
            <button
              @click="applyReadValuePreset('substantive')"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1',
                readValuePreset === 'substantive'
                  ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-500/40'
                  : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 hover:bg-blue-100'
              ]"
            >
              <span>{{ t('types.l2Substantive') }}</span>
              <span class="text-[10px] px-1 rounded-full font-mono bg-black/10 dark:bg-white/10">
                {{ readValueStats.substantiveCount.toLocaleString() }}
              </span>
            </button>
            <button
              @click="applyReadValuePreset('background')"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1',
                readValuePreset === 'background'
                  ? 'bg-amber-600 text-white shadow-sm ring-2 ring-amber-500/40'
                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100'
              ]"
            >
              <span>{{ t('types.l1Background') }}</span>
            </button>
            <button
              @click="applyReadValuePreset('low')"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1',
                readValuePreset === 'low'
                  ? 'bg-slate-600 text-white shadow-sm ring-2 ring-slate-500/40'
                  : 'bg-slate-100 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-200'
              ]"
            >
              <span>{{ t('types.l0Low') }}</span>
            </button>
            <button
              @click="applyReadValuePreset('hasReadValue')"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1',
                readValuePreset === 'hasReadValue'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-gray-100 dark:bg-gray-900/60 text-gray-700 dark:text-gray-300 hover:bg-gray-200'
              ]"
            >
              <span>{{ t('types.scored') }}</span>
              <span class="text-[10px] px-1 rounded-full font-mono bg-black/10 dark:bg-white/10">
                {{ readValueStats.hasCount.toLocaleString() }}
              </span>
            </button>
            <button
              @click="applyReadValuePreset('legacyOnly')"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1',
                readValuePreset === 'legacyOnly'
                  ? 'bg-gray-700 text-white shadow-sm'
                  : 'bg-gray-100 dark:bg-gray-900/60 text-gray-500 dark:text-gray-400 hover:bg-gray-200'
              ]"
              :title="t('types.legacyTooltip')"
            >
              <span>{{ t('types.legacy') }}</span>
              <span class="text-[10px] px-1 rounded-full font-mono bg-black/10 dark:bg-white/10">
                {{ readValueStats.legacyCount.toLocaleString() }}
              </span>
            </button>
          </div>
        </div>

        <!-- Domestic Affairs Filter (5 cols) -->
        <div class="lg:col-span-5 space-y-1.5">
          <div class="flex items-center justify-between">
            <label class="block text-[10px] font-black uppercase tracking-wider text-purple-600 dark:text-purple-400">
              {{ t('types.domesticOrientation') }}
            </label>
            <span class="text-[10px] font-mono text-gray-400">
              {{ t('types.ratio') }}
            </span>
          </div>

          <div class="flex items-center gap-1 p-1 bg-gray-100 dark:bg-gray-900/60 rounded-xl border border-gray-200/60 dark:border-gray-700/60 text-xs">
            <button
              @click="applyDomesticPreset('all')"
              :class="[
                'flex-1 py-1 rounded-lg font-bold transition text-center cursor-pointer',
                domesticPreset === 'all'
                  ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 shadow-sm'
                  : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('types.all') }}
            </button>
            <button
              @click="applyDomesticPreset('high')"
              :class="[
                'flex-1 py-1 rounded-lg font-bold transition text-center cursor-pointer',
                domesticPreset === 'high'
                  ? 'bg-white dark:bg-gray-800 text-purple-600 dark:text-purple-400 shadow-sm'
                  : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('types.domesticHigh') }}
            </button>
            <button
              @click="applyDomesticPreset('mid')"
              :class="[
                'flex-1 py-1 rounded-lg font-bold transition text-center cursor-pointer',
                domesticPreset === 'mid'
                  ? 'bg-white dark:bg-gray-800 text-purple-600 dark:text-purple-400 shadow-sm'
                  : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('types.domesticMid') }}
            </button>
            <button
              @click="applyDomesticPreset('low')"
              :class="[
                'flex-1 py-1 rounded-lg font-bold transition text-center cursor-pointer',
                domesticPreset === 'low'
                  ? 'bg-white dark:bg-gray-800 text-purple-600 dark:text-purple-400 shadow-sm'
                  : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('types.domesticLow') }}
            </button>
          </div>
        </div>
      </div>

      <!-- CATEGORY FILTERS: Multi-Select Classic Mode Chips vs Multi-Select Tile Treemap Matrix -->
      <template v-if="filterViewMode === 'classic'">
        <!-- Row 3: Multi-Select Topic Chips -->
        <div class="space-y-1.5 pt-2 border-t border-gray-100 dark:border-gray-700/60">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <label class="text-[10px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500 flex items-center gap-2">
              <span>{{ t('types.filterByTopic') }}</span>
              <span class="text-[10px] font-normal normal-case text-gray-400">
                {{ t('types.directory.multiSelectHint') }}
              </span>
            </label>
            <div class="flex items-center gap-2.5">
              <label
                v-if="dataSourceMode === 'api' && selectedTopics.length > 0"
                class="inline-flex items-center gap-1.5 text-[11px] text-gray-600 dark:text-gray-300 cursor-pointer select-none"
              >
                <input
                  type="checkbox"
                  v-model="includeSecondaryTopic"
                  class="rounded border-gray-300 dark:border-gray-600 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                />
                <span>{{ t('types.directory.includeSecondaryTopic') }}</span>
              </label>
              <button
                v-if="selectedTopics.length > 0"
                type="button"
                @click="clearTopics"
                class="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
              >
                {{ t('types.directory.clearSelectedCount', { count: selectedTopics.length }) }}
              </button>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              @click="clearTopics"
              :class="[
                'px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer',
                selectedTopics.length === 0
                  ? 'bg-indigo-600 text-white'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-700/60 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300'
              ]"
            >
              <span>{{ t('types.allTopics') }}</span>
              <span class="text-[10px] font-mono tabular-nums opacity-80">
                {{ totalDatasetCount.toLocaleString() }}
              </span>
            </button>
            <button
              v-for="(cfg, key) in TOPIC_CONFIG"
              :key="key"
              type="button"
              @click="toggleTopic(key)"
              :aria-pressed="selectedTopics.includes(key)"
              :class="[
                'px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer',
                selectedTopics.includes(key)
                  ? 'bg-indigo-600 text-white ring-2 ring-indigo-500/35'
                  : `${cfg.bg} ${cfg.color} border ${cfg.border} hover:opacity-85`
              ]"
            >
              <Check v-if="selectedTopics.includes(key)" class="w-3 h-3 shrink-0" />
              <span>{{ getTopicInfo(key).label }}</span>
              <span class="text-[10px] font-mono tabular-nums opacity-75">
                {{ (topicCounts[key] || 0).toLocaleString() }}
              </span>
            </button>
          </div>
        </div>

        <!-- Row 4: Multi-Select Target Region / Country Chips -->
        <div class="space-y-1.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <label class="text-[10px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500 flex items-center gap-2">
              <span>{{ t('types.filterByCountry') }}</span>
              <span class="text-[10px] font-normal normal-case text-gray-400">
                {{ t('types.directory.multiSelectHint') }}
              </span>
            </label>
            <div class="flex items-center gap-2.5">
              <label
                v-if="dataSourceMode === 'api' && selectedCountries.length > 0"
                class="inline-flex items-center gap-1.5 text-[11px] text-gray-600 dark:text-gray-300 cursor-pointer select-none"
              >
                <input
                  type="checkbox"
                  v-model="includeSecondaryCountry"
                  class="rounded border-gray-300 dark:border-gray-600 text-cyan-600 focus:ring-cyan-500 cursor-pointer"
                />
                <span>{{ t('types.directory.includeSecondaryRegion') }}</span>
              </label>
              <button
                v-if="selectedCountries.length > 0"
                type="button"
                @click="clearCountries"
                class="text-[11px] font-bold text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
              >
                {{ t('types.directory.clearSelectedCount', { count: selectedCountries.length }) }}
              </button>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              @click="clearCountries"
              :class="[
                'px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer',
                selectedCountries.length === 0
                  ? 'bg-cyan-600 text-white'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-700/60 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300'
              ]"
            >
              <span>{{ t('types.allCountries') }}</span>
              <span class="text-[10px] font-mono tabular-nums opacity-80">
                {{ totalDatasetCount.toLocaleString() }}
              </span>
            </button>
            <button
              v-for="(cfg, key) in COUNTRY_CONFIG"
              :key="key"
              type="button"
              @click="toggleCountry(key)"
              :aria-pressed="selectedCountries.includes(key)"
              :class="[
                'px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer relative',
                selectedCountries.includes(key)
                  ? 'bg-cyan-600 text-white ring-2 ring-cyan-500/35'
                  : cfg.isNew
                    ? 'bg-cyan-50/80 dark:bg-cyan-950/30 text-cyan-800 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800/60 hover:bg-cyan-100 dark:hover:bg-cyan-900/50'
                    : 'bg-gray-50 dark:bg-gray-900/60 text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800'
              ]"
            >
              <Check v-if="selectedCountries.includes(key)" class="w-3 h-3 shrink-0" />
              <span>{{ cfg.flag }} {{ getCountryInfo(key).label }}</span>
              <span class="text-[10px] font-mono tabular-nums opacity-75">
                {{ (countryCounts[key] || 0).toLocaleString() }}
              </span>
            </button>
          </div>
        </div>
      </template>

      <!-- TILE MODE: Multi-Select Squarified Treemap Filter Matrix for Topics and Regions -->
      <TypesTileTreemapFilter
        v-else
        :topic-counts="topicCounts"
        :country-counts="countryCounts"
        :selected-topics="selectedTopics"
        :selected-countries="selectedCountries"
        :total-channels="totalDatasetCount"
        :topic-config="TOPIC_CONFIG"
        :country-config="COUNTRY_CONFIG"
        :show-secondary-toggles="dataSourceMode === 'api'"
        :include-secondary-topic="includeSecondaryTopic"
        :include-secondary-country="includeSecondaryCountry"
        @toggle-topic="toggleTopic"
        @toggle-country="toggleCountry"
        @clear-topics="clearTopics"
        @clear-countries="clearCountries"
        @update:include-secondary-topic="includeSecondaryTopic = $event"
        @update:include-secondary-country="includeSecondaryCountry = $event"
      />

      <!-- Active Filters Summary Ribbon (1-Click Removable Chips + Reset All) -->
      <div
        v-if="hasAnyActiveFilter"
        class="pt-3 border-t border-gray-100 dark:border-gray-700/60 flex flex-wrap items-center gap-1.5 text-xs"
      >
        <span class="text-[10px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500 mr-1">
          {{ t('types.directory.activeFilters') }}
        </span>

        <button
          v-for="topKey in selectedTopics"
          :key="`active-topic-${topKey}`"
          type="button"
          @click="toggleTopic(topKey)"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 font-semibold hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition cursor-pointer"
        >
          <span>{{ getTopicInfo(topKey).label }}</span>
          <X class="w-3 h-3 opacity-70" />
        </button>

        <button
          v-for="cKey in selectedCountries"
          :key="`active-country-${cKey}`"
          type="button"
          @click="toggleCountry(cKey)"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-cyan-50 dark:bg-cyan-950/60 text-cyan-800 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800 font-semibold hover:bg-cyan-100 dark:hover:bg-cyan-900/60 transition cursor-pointer"
        >
          <span>{{ getCountryInfo(cKey).flag }} {{ getCountryInfo(cKey).label }}</span>
          <X class="w-3 h-3 opacity-70" />
        </button>

        <button
          v-if="inListenFilter !== null"
          type="button"
          @click="inListenFilter = null"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800 font-semibold hover:bg-teal-100 transition cursor-pointer"
        >
          <span>{{ inListenFilter ? t('types.directory.inListenOnly') : t('types.directory.undiscoveredOnly') }}</span>
          <X class="w-3 h-3 opacity-70" />
        </button>

        <button
          v-if="hasLinkedGroupFilter"
          type="button"
          @click="hasLinkedGroupFilter = false"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 font-semibold hover:bg-indigo-100 transition cursor-pointer"
        >
          <span>{{ t('types.directory.hasLinkedGroup') }}</span>
          <X class="w-3 h-3 opacity-70" />
        </button>

        <button
          v-if="readValuePreset !== 'all' || readValueMinScore > 0"
          type="button"
          @click="applyReadValuePreset('all')"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-semibold hover:bg-emerald-100 transition cursor-pointer"
        >
          <span>RV: {{ readValuePreset === 'custom' ? `≥ ${readValueMinScore.toFixed(2)}` : readValuePreset }}</span>
          <X class="w-3 h-3 opacity-70" />
        </button>

        <button
          v-if="domesticPreset !== 'all'"
          type="button"
          @click="applyDomesticPreset('all')"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 font-semibold hover:bg-purple-100 transition cursor-pointer"
        >
          <span>{{ domesticPreset === 'high' ? t('types.domesticHigh') : domesticPreset === 'mid' ? t('types.domesticMid') : t('types.domesticLow') }}</span>
          <X class="w-3 h-3 opacity-70" />
        </button>

        <button
          type="button"
          @click="resetAllFilters"
          class="ml-auto text-[11px] font-bold text-gray-500 hover:text-rose-600 dark:text-gray-400 dark:hover:text-rose-400 transition cursor-pointer"
        >
          {{ t('types.resetFilters') }}
        </button>
      </div>
    </div>

    <!-- Active Filter Summary & Pagination Bar -->
    <div class="flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-gray-500 dark:text-gray-400 px-1">
      <div class="flex items-center gap-2 font-mono tabular-nums">
        <Loader2 v-if="isLoadingRemote" class="w-3.5 h-3.5 animate-spin text-indigo-500 shrink-0" />
        <span>
          {{ t('types.showingChannels', {
            start: displayedTotalCount === 0 ? 0 : (currentPage - 1) * pageSize + 1,
            end: Math.min(currentPage * pageSize, displayedTotalCount),
            total: displayedTotalCount.toLocaleString()
          }) }}
        </span>
      </div>

      <!-- Page Nav Controls -->
      <div class="flex items-center gap-2">
        <!-- Page size selector -->
        <div class="flex items-center gap-1">
          <span class="text-[11px]">{{ t('types.perPage') }}</span>
          <select
            v-model="pageSize"
            class="bg-gray-100 dark:bg-gray-800 font-bold px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-700 outline-none cursor-pointer"
          >
            <option v-for="sz in PAGE_SIZE_OPTIONS" :key="sz" :value="sz">{{ sz }}</option>
          </select>
        </div>

        <div class="flex items-center gap-1">
          <button
            @click="currentPage = Math.max(1, currentPage - 1)"
            :disabled="currentPage <= 1 || isLoadingRemote"
            class="p-1.5 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
          >
            <ChevronLeft class="w-4 h-4" />
          </button>
          <span class="px-2 font-mono tabular-nums font-bold text-gray-800 dark:text-gray-200">
            {{ currentPage }} / {{ totalFilteredPages }}
          </span>
          <button
            @click="currentPage = Math.min(totalFilteredPages, currentPage + 1)"
            :disabled="currentPage >= totalFilteredPages || isLoadingRemote"
            class="p-1.5 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
          >
            <ChevronRight class="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>

    <!-- Loading Skeleton Grid (API First Load) -->
    <div
      v-if="dataSourceMode === 'api' && isLoadingRemote && displayedPageItems.length === 0"
      class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
    >
      <div
        v-for="idx in 8"
        :key="`skeleton-${idx}`"
        class="bg-white dark:bg-gray-800/90 rounded-2xl border border-gray-200/80 dark:border-gray-700/80 p-4.5 space-y-3 animate-pulse"
      >
        <div class="flex items-center gap-2.5">
          <div class="w-9 h-9 rounded-full bg-gray-200 dark:bg-gray-700 shrink-0"></div>
          <div class="flex-1 space-y-1.5">
            <div class="h-3.5 bg-gray-200 dark:bg-gray-700 rounded w-3/5"></div>
            <div class="h-2.5 bg-gray-100 dark:bg-gray-700/60 rounded w-2/5"></div>
          </div>
        </div>
        <div class="h-14 rounded-xl bg-gray-100 dark:bg-gray-900/50"></div>
        <div class="h-14 rounded-xl bg-gray-100 dark:bg-gray-900/50"></div>
        <div class="grid grid-cols-2 gap-2">
          <div class="h-16 rounded-xl bg-gray-100 dark:bg-gray-900/50"></div>
          <div class="h-16 rounded-xl bg-gray-100 dark:bg-gray-900/50"></div>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div
      v-else-if="displayedTotalCount === 0"
      class="bg-white dark:bg-gray-800/80 rounded-3xl border border-gray-200 dark:border-gray-700 p-12 text-center space-y-3"
    >
      <div class="w-12 h-12 rounded-2xl bg-gray-100 dark:bg-gray-700 text-gray-400 mx-auto flex items-center justify-center">
        <Search class="w-6 h-6" />
      </div>
      <h3 class="text-sm font-bold text-gray-900 dark:text-white">{{ t('types.emptyTitle') }}</h3>
      <p class="text-xs text-gray-500 dark:text-gray-400 max-w-md mx-auto">
        {{ t('types.emptyDesc') }}
      </p>
      <button
        type="button"
        @click="resetAllFilters"
        class="px-4 py-2 text-xs font-bold rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 transition cursor-pointer"
      >
        {{ t('types.resetFilters') }}
      </button>
    </div>

    <!-- Classified Channels Card Grid -->
    <div
      v-else
      :class="[
        'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 transition-opacity duration-150',
        isLoadingRemote ? 'opacity-60 pointer-events-none' : 'opacity-100'
      ]"
    >
      <div
        v-for="item in displayedPageItems"
        :key="item.channel"
        :id="`types-channel-${item.channel.replace(/^@/, '')}`"
        :data-types-channel="item.channel.replace(/^@/, '')"
        :data-in-listen-directory="(item.inListenRemote || isInListenDirectory(item.channel)) ? 'true' : undefined"
        :class="[
          'bg-white dark:bg-gray-800/90 rounded-2xl border p-4.5 hover:border-indigo-300 dark:hover:border-indigo-700/80 transition-colors duration-150 flex flex-col justify-between space-y-3 group relative',
          (item.inListenRemote || isInListenDirectory(item.channel))
            ? 'border-teal-500 ring-1 ring-teal-500/30 hover:border-teal-600 dark:border-teal-400/90 dark:ring-teal-400/25 dark:hover:border-teal-300'
            : 'border-gray-200/80 dark:border-gray-700/80'
        ]"
      >
        <!-- Card Header: Avatar, Name & Actions -->
        <div class="flex items-start justify-between gap-2.5">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <div
              class="relative shrink-0 cursor-pointer"
              data-profile-trigger="true"
              @mouseenter="handleChannelMouseEnter($event, item.channel)"
              @mouseleave="handleChannelMouseLeave"
              @click.stop="handleExplore(item.channel)"
              :title="t('types.channelCard.viewProfileHint', { channel: item.channel })"
            >
              <img
                :src="getChannelAvatarSrc(item.channel)"
                @error="($event.target as HTMLElement).style.display = 'none'"
                class="w-9 h-9 rounded-full object-cover border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-700 hover:ring-2 hover:ring-indigo-500/40 transition"
                alt=""
              />
              <div class="w-9 h-9 rounded-full bg-indigo-100 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400 flex items-center justify-center text-xs font-bold uppercase -z-10 absolute inset-0">
                {{ item.channel.charAt(0) }}
              </div>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <h4
                  class="text-xs font-extrabold text-gray-900 dark:text-white truncate hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline cursor-pointer transition select-text"
                  data-profile-trigger="true"
                  :title="item.displayName ? `${item.displayName} (@${item.channel})` : t('types.channelCard.viewProfileHint', { channel: item.channel })"
                  @mouseenter="handleChannelMouseEnter($event, item.channel)"
                  @mouseleave="handleChannelMouseLeave"
                  @click.stop="handleExplore(item.channel)"
                >
                  @{{ item.channel }}
                </h4>

                <span
                  v-if="item.inListenRemote || isInListenDirectory(item.channel)"
                  class="inline-flex items-center text-teal-600 dark:text-teal-400 shrink-0"
                  :title="item.listenFolderPath ? `${t('listen.listenDirectory')} · ${item.listenFolderPath}` : `${t('listen.listenDirectory')} · ${t('explorer.listenDirectoryLinked')}`"
                >
                  <BookmarkCheck class="w-3.5 h-3.5 shrink-0" />
                </span>

                <!-- Language Easy View Badge -->
                <div
                  v-if="getChannelLang(item.channel)"
                  class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-black tracking-wider uppercase border shrink-0 bg-violet-50 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300 border-violet-200 dark:border-violet-800/80"
                  :title="`Language: ${getLanguageDisplayName(getChannelLang(item.channel))} (${getChannelLang(item.channel)})`"
                >
                  <Languages class="w-2.5 h-2.5 shrink-0 text-violet-600 dark:text-violet-400" />
                  <span v-if="getLanguageFlag(getChannelLang(item.channel))" class="text-[10px] leading-none">{{ getLanguageFlag(getChannelLang(item.channel)) }}</span>
                  <span>{{ formatLanguageCode(getChannelLang(item.channel)) }}</span>
                </div>
                <div
                  v-else-if="getChannelJobMeta(item.channel)?.loading"
                  class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[8.5px] font-bold tracking-wider border shrink-0 bg-gray-50 text-gray-400 dark:bg-gray-800 dark:text-gray-500 border-gray-200 dark:border-gray-700"
                  :title="t('types.channelCard.detectingLang')"
                >
                  <Languages class="w-2.5 h-2.5 shrink-0 opacity-60 animate-spin" />
                  <span>LANG...</span>
                </div>

                <!-- Quality Score Badge on Card -->
                <div
                  v-if="item.hasReadValue && item.readValueScore !== null"
                  :class="[
                    'inline-flex items-center gap-1 px-1.5 py-0.2 rounded-md text-[9px] font-black tracking-wide border shrink-0 font-mono tabular-nums',
                    item.readValueScore >= 2.25
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                      : item.readValueScore >= 1.5
                        ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/80 dark:text-blue-300 border-blue-300 dark:border-blue-700'
                        : item.readValueScore >= 0.75
                          ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/80 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  ]"
                  :title="`Read Value Score: ${item.readValueScore.toFixed(2)} / 3.0`"
                >
                  <Award class="w-2.5 h-2.5 shrink-0" />
                  <span>{{ item.readValueScore.toFixed(2) }} · {{ getReadValueTier(item.readValueScore).shortLabel }}</span>
                </div>
                <!-- AI Match Affinity Badge -->
                <div
                  v-if="activeNlFilter"
                  class="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-md text-[9px] font-black tracking-wide border shrink-0 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/80 dark:text-indigo-300 border-indigo-300 dark:border-indigo-700 font-mono tabular-nums"
                  :title="t('types.channelCard.matchAffinity', { percent: Math.round(calculateDistributionAwareScore(item, activeNlFilter) * 100) })"
                >
                  <Sparkles class="w-2.5 h-2.5 shrink-0 text-indigo-500" />
                  <span>{{ t('types.channelCard.matchAffinity', { percent: Math.round(calculateDistributionAwareScore(item, activeNlFilter) * 100) }) }}</span>
                </div>
                <div
                  v-else-if="!item.hasReadValue"
                  class="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-md text-[9px] font-medium text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 border border-dashed border-gray-300 dark:border-gray-700 shrink-0"
                  :title="t('types.legacyTooltip')"
                >
                  <span>{{ t('types.legacy') }}</span>
                </div>
              </div>
              <div
                v-if="item.displayName && item.displayName.toLowerCase() !== item.channel.toLowerCase()"
                class="text-[11px] font-medium text-gray-600 dark:text-gray-300 truncate mt-0.5"
                :title="item.displayName"
              >
                {{ item.displayName }}
              </div>
              <div class="flex items-center gap-1.5 text-[10px] text-gray-400 font-mono mt-0.5 flex-wrap">
                <span>{{ item.model }}</span>
                <template v-if="item.latencyMs > 0">
                  <span>·</span>
                  <span>{{ Math.round(item.latencyMs) }}ms</span>
                </template>
                <template v-if="getChannelLang(item.channel)">
                  <span>·</span>
                  <span class="inline-flex items-center gap-1 text-gray-600 dark:text-gray-300 font-sans font-medium" :title="getLanguageDisplayName(getChannelLang(item.channel))">
                    <Languages class="w-2.5 h-2.5 text-violet-500 shrink-0" />
                    <span>{{ getLanguageDisplayName(getChannelLang(item.channel)) }}</span>
                  </span>
                </template>
                <template v-if="getChannelJobMeta(item.channel)?.tags?.length">
                  <span>·</span>
                  <span class="text-indigo-500 font-semibold truncate max-w-[120px]" :title="`Tags: ${getChannelJobMeta(item.channel)?.tags?.join(', ')}`">
                    #{{ getChannelJobMeta(item.channel)?.tags?.[0] }}
                  </span>
                </template>
              </div>
            </div>
          </div>

          <!-- Quick Action Buttons -->
          <div class="flex items-center gap-1 shrink-0">
            <button
              @click="openDrawer(item, { focusSimilar: true })"
              class="p-1.5 rounded-lg text-gray-400 hover:text-teal-600 dark:hover:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition cursor-pointer"
              :title="t('types.channelCard.findSimilarTooltip') || 'Find similar channels'"
            >
              <Waypoints class="w-4 h-4" />
            </button>
            <button
              @click="openDrawer(item)"
              class="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition cursor-pointer"
              :title="t('types.channelCard.inspectTooltip')"
            >
              <Eye class="w-4 h-4" />
            </button>
            <button
              @click="handleExplore(item.channel)"
              class="p-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900 text-indigo-600 dark:text-indigo-300 transition cursor-pointer"
              :title="t('types.channelCard.jumpToExplorer')"
            >
              <ArrowUpRight class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- Section 1: Topic Distribution -->
        <div class="space-y-1.5 bg-gray-50/70 dark:bg-gray-900/40 p-2.5 rounded-xl border border-gray-100 dark:border-gray-800/60">
          <div class="flex items-center justify-between text-xs">
            <span class="text-[10px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500">
              {{ t('types.channelCard.topic') }}
            </span>
            <span class="font-extrabold text-gray-800 dark:text-gray-200 capitalize">
              {{ getTopicInfo(item.topic).label }}
              <span class="text-[10px] font-mono font-normal text-indigo-600 dark:text-indigo-400 tabular-nums">
                ({{ Math.round(item.topicConf * 100) }}%)
              </span>
            </span>
          </div>

          <!-- Proportional Multi-Segment Topic Bar -->
          <div class="w-full h-2 bg-gray-200/80 dark:bg-gray-700/60 rounded-full overflow-hidden flex" title="Topic probability distribution">
            <div
              v-for="[topKey, prob] in getSortedProbs(item.topicProbs, 4)"
              :key="topKey"
              :class="getTopicSegmentColor(topKey)"
              :style="{ width: `${Math.round(prob * 100)}%` }"
              :title="`${getTopicInfo(topKey).label}: ${Math.round(prob * 100)}%`"
            ></div>
          </div>

          <div class="flex items-center justify-between text-[10px] text-gray-400 font-mono">
            <span class="truncate">
              {{ getSortedProbs(item.topicProbs, 2).map(([k, p]) => `${getTopicInfo(k).label} ${Math.round(p * 100)}%`).join(' · ') }}
            </span>
          </div>
        </div>

        <!-- Section 2: Target Country Distribution (Supports expanded regions) -->
        <div class="space-y-1.5 bg-gray-50/70 dark:bg-gray-900/40 p-2.5 rounded-xl border border-gray-100 dark:border-gray-800/60">
          <div class="flex items-center justify-between text-xs">
            <span class="text-[10px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500">
              {{ t('types.channelCard.targetRegion') }}
            </span>
            <span class="font-extrabold text-gray-800 dark:text-gray-200 capitalize flex items-center gap-1 truncate max-w-[170px]" :title="getCountryInfo(item.country).label">
              <span>{{ getCountryInfo(item.country).flag }}</span>
              <span class="truncate">{{ getCountryInfo(item.country).label }}</span>
              <span class="text-[10px] font-mono font-normal text-cyan-600 dark:text-cyan-400 tabular-nums shrink-0">
                ({{ Math.round(item.countryConf * 100) }}%)
              </span>
            </span>
          </div>

          <!-- Proportional Multi-Segment Country Bar -->
          <div class="w-full h-2 bg-gray-200/80 dark:bg-gray-700/60 rounded-full overflow-hidden flex" title="Country probability distribution">
            <div
              v-for="[cKey, prob] in getSortedProbs(item.countryProbs, 4)"
              :key="cKey"
              :class="getCountrySegmentColor(cKey)"
              :style="{ width: `${Math.round(prob * 100)}%` }"
              :title="`${getCountryInfo(cKey).label}: ${Math.round(prob * 100)}%`"
            ></div>
          </div>

          <div class="flex items-center justify-between text-[10px] text-gray-400 font-mono">
            <span class="truncate">
              {{ getSortedProbs(item.countryProbs, 2).map(([k, p]) => `${getCountryInfo(k).label} ${Math.round(p * 100)}%`).join(' · ') }}
            </span>
          </div>
        </div>

        <!-- Section 3: Dual Intelligence Strip: Domestic Affairs & Read Value -->
        <div class="grid grid-cols-2 gap-2">
          <!-- Domestic Affairs -->
          <div class="space-y-1 bg-gray-50/70 dark:bg-gray-900/40 p-2.5 rounded-xl border border-gray-100 dark:border-gray-800/60">
            <div class="flex items-center justify-between text-xs">
              <span class="text-[9px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500">
                {{ t('types.channelCard.domestic') }}
              </span>
              <span class="font-mono font-extrabold text-[11px] tabular-nums" :class="item.domestic >= 0.6 ? 'text-purple-600 dark:text-purple-400' : 'text-gray-700 dark:text-gray-300'">
                {{ item.domestic.toFixed(2) }}
              </span>
            </div>
            <div class="w-full h-1.5 bg-gray-200/80 dark:bg-gray-700/60 rounded-full overflow-hidden">
              <div
                class="h-full bg-gradient-to-r from-purple-500 to-indigo-500"
                :style="{ width: `${Math.round(item.domestic * 100)}%` }"
              ></div>
            </div>
            <div class="text-[9px] text-gray-400 truncate">
              {{ item.domestic >= 0.6 ? t('types.channelCard.domesticFocus') : item.domestic >= 0.3 ? t('types.channelCard.balanced') : t('types.channelCard.externalFocus') }}
            </div>
          </div>

          <!-- Read Value (Quality score badge with level meter and breakdown bar) -->
          <div class="space-y-1.5 bg-gray-50/70 dark:bg-gray-900/40 p-2.5 rounded-xl border border-gray-100 dark:border-gray-800/60">
            <div class="flex items-center justify-between text-xs">
              <span class="text-[9px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                <Award class="w-3 h-3" />
                <span>{{ t('types.channelCard.readValue') }}</span>
              </span>
              <span
                v-if="item.hasReadValue && item.readValueScore !== null"
                class="font-mono font-extrabold text-[11px] tabular-nums text-emerald-600 dark:text-emerald-400"
              >
                {{ item.readValueScore.toFixed(2) }}
              </span>
              <span v-else class="text-[10px] text-gray-400 font-mono">
                {{ t('types.legacy') }}
              </span>
            </div>

            <!-- Stepped Level Meter (0..3) -->
            <div class="space-y-0.5">
              <div class="grid grid-cols-4 gap-1 py-0.5" title="Stepped Quality Meter (L0: Chatter, L1: Background, L2: Substantive, L3: Critical)">
                <div
                  :class="[
                    'h-2 rounded-xs transition-all flex items-center justify-center text-[7.5px] font-mono font-black',
                    (item.hasReadValue && item.readValueScore !== null)
                      ? 'bg-slate-400 text-white'
                      : 'bg-gray-200 dark:bg-gray-700 text-gray-400 opacity-40'
                  ]"
                  :title="t('types.readValue.meterL0')"
                >
                  0
                </div>
                <div
                  :class="[
                    'h-2 rounded-xs transition-all flex items-center justify-center text-[7.5px] font-mono font-black',
                    (item.hasReadValue && item.readValueScore !== null && item.readValueScore >= 0.8)
                      ? 'bg-amber-500 text-white shadow-xs'
                      : 'bg-gray-200 dark:bg-gray-700 text-gray-400 opacity-40'
                  ]"
                  :title="t('types.readValue.meterL1')"
                >
                  1
                </div>
                <div
                  :class="[
                    'h-2 rounded-xs transition-all flex items-center justify-center text-[7.5px] font-mono font-black',
                    (item.hasReadValue && item.readValueScore !== null && item.readValueScore >= 1.5)
                      ? 'bg-blue-500 text-white shadow-xs'
                      : 'bg-gray-200 dark:bg-gray-700 text-gray-400 opacity-40'
                  ]"
                  :title="t('types.readValue.meterL2')"
                >
                  2
                </div>
                <div
                  :class="[
                    'h-2 rounded-xs transition-all flex items-center justify-center text-[7.5px] font-mono font-black',
                    (item.hasReadValue && item.readValueScore !== null && item.readValueScore >= 2.2)
                      ? 'bg-emerald-500 text-white shadow-xs ring-1 ring-emerald-300'
                      : 'bg-gray-200 dark:bg-gray-700 text-gray-400 opacity-40'
                  ]"
                  :title="t('types.readValue.meterL3')"
                >
                  3
                </div>
              </div>
            </div>

            <!-- 4-Level Read Value Breakdown Bar (0..3) -->
            <div
              v-if="item.hasReadValue && Object.keys(item.readValueProbs).length > 0"
              class="w-full h-1.5 bg-gray-200/80 dark:bg-gray-700/60 rounded-full overflow-hidden flex"
              :title="`L0: ${Math.round((item.readValueProbs['0'] || 0) * 100)}% · L1: ${Math.round((item.readValueProbs['1'] || 0) * 100)}% · L2: ${Math.round((item.readValueProbs['2'] || 0) * 100)}% · L3: ${Math.round((item.readValueProbs['3'] || 0) * 100)}%`"
            >
              <div
                class="bg-slate-400"
                :style="{ width: `${Math.round((item.readValueProbs['0'] || 0) * 100)}%` }"
                :title="t('types.readValue.meterL0')"
              ></div>
              <div
                class="bg-amber-400"
                :style="{ width: `${Math.round((item.readValueProbs['1'] || 0) * 100)}%` }"
                :title="t('types.readValue.meterL1')"
              ></div>
              <div
                class="bg-sky-500"
                :style="{ width: `${Math.round((item.readValueProbs['2'] || 0) * 100)}%` }"
                :title="t('types.readValue.meterL2')"
              ></div>
              <div
                class="bg-emerald-500"
                :style="{ width: `${Math.round((item.readValueProbs['3'] || 0) * 100)}%` }"
                :title="t('types.readValue.meterL3')"
              ></div>
            </div>
            <div v-else class="w-full h-1.5 bg-gray-200/60 dark:bg-gray-800 rounded-full border border-dashed border-gray-300 dark:border-gray-700" title="Legacy format without score breakdown"></div>

            <div class="flex items-center justify-between text-[9px]">
              <span class="truncate font-bold" :class="getReadValueTier(item.readValueScore).color">
                {{ getReadValueTier(item.readValueScore).shortLabel }}
              </span>
              <span v-if="item.hasReadValue" class="text-gray-400 font-mono text-[8.5px]">
                L3: {{ Math.round((item.readValueProbs['3'] || 0) * 100) }}%
              </span>
            </div>
          </div>
        </div>

        <!-- Card Footer Action Bar -->
        <div class="pt-2 border-t border-gray-100 dark:border-gray-700/60 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-[10px] font-mono text-gray-400 min-w-0">
            <span v-if="item.tokensIn > 0" class="shrink-0">
              {{ t('types.channelCard.tokensIn', { tokens: (item.tokensIn / 1000).toFixed(1) }) }}
            </span>
            <a
              v-if="item.hasLinkedGroup && item.groupUsername"
              :href="item.groupUrl || `https://t.me/${item.groupUsername}`"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline truncate"
              :title="item.groupTitle || `@${item.groupUsername}`"
            >
              <MessageSquare class="w-3 h-3 shrink-0" />
              <span class="truncate">@{{ item.groupUsername }}</span>
            </a>
          </div>
          <button
            type="button"
            @click="handleExplore(item.channel)"
            class="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-1 cursor-pointer shrink-0"
          >
            <span>{{ t('types.channelCard.exploreChannel') }}</span>
            <ArrowUpRight class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>

    <!-- Bottom Pagination Footer -->
    <div v-if="displayedTotalCount > 0" class="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-gray-200/80 dark:border-gray-700/80 text-xs">
      <div class="text-gray-500 dark:text-gray-400 font-mono tabular-nums">
        {{ t('types.pageSummary', { current: currentPage, total: totalFilteredPages, count: displayedTotalCount.toLocaleString() }) }}
      </div>

      <div class="flex items-center gap-1.5">
        <button
          @click="currentPage = 1"
          :disabled="currentPage <= 1 || isLoadingRemote"
          class="px-2.5 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700 font-bold hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
        >
          {{ t('types.first') }}
        </button>
        <button
          @click="currentPage = Math.max(1, currentPage - 1)"
          :disabled="currentPage <= 1 || isLoadingRemote"
          class="px-3 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700 font-bold hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition flex items-center gap-1"
        >
          <ChevronLeft class="w-3.5 h-3.5" />
          <span>{{ t('types.prev') }}</span>
        </button>
        <button
          @click="currentPage = Math.min(totalFilteredPages, currentPage + 1)"
          :disabled="currentPage >= totalFilteredPages || isLoadingRemote"
          class="px-3 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700 font-bold hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition flex items-center gap-1"
        >
          <span>{{ t('types.next') }}</span>
          <ChevronRight class="w-3.5 h-3.5" />
        </button>
        <button
          @click="currentPage = totalFilteredPages"
          :disabled="currentPage >= totalFilteredPages || isLoadingRemote"
          class="px-2.5 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700 font-bold hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
        >
          {{ t('types.last') }}
        </button>
      </div>
    </div>

    <!-- Slide-over Inspection Drawer -->
    <Teleport to="body">
      <Transition
        enter-active-class="transition-opacity ease-out duration-300"
        enter-from-class="opacity-0"
        enter-to-class="opacity-100"
        leave-active-class="transition-opacity ease-in duration-200"
        leave-from-class="opacity-100"
        leave-to-class="opacity-0"
      >
        <div
          v-if="isDrawerOpen && selectedInspectionItem"
          class="fixed inset-0 z-[120] bg-black/60 backdrop-blur-xs flex justify-end"
          @click="closeDrawer"
        >
          <div
            class="w-full max-w-lg bg-white dark:bg-gray-800 h-full shadow-2xl p-6 overflow-y-auto space-y-6 flex flex-col justify-between"
            @click.stop
          >
            <!-- Drawer Header -->
            <div class="space-y-4">
              <div
                v-if="drawerHistory.length > 0"
                class="flex items-center justify-between text-xs pb-1"
              >
                <button
                  type="button"
                  @click="handleStepBackDrawer"
                  class="inline-flex items-center gap-1.5 font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
                >
                  <ArrowLeft class="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {{ t('channelSuggestions.backTo') || 'Back to' }} @{{ drawerHistory[drawerHistory.length - 1].channel }}
                  </span>
                </button>
              </div>
              <div class="flex items-center justify-between pb-3 border-b border-gray-100 dark:border-gray-700/60">
                <div class="flex items-center gap-3">
                  <img
                    :src="getChannelAvatarSrc(selectedInspectionItem.channel)"
                    class="w-11 h-11 rounded-full object-cover border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-700"
                    alt=""
                  />
                  <div>
                    <div class="flex items-center gap-2 flex-wrap">
                      <h3 class="text-base font-extrabold text-gray-900 dark:text-white">
                        @{{ selectedInspectionItem.channel }}
                      </h3>
                      <!-- Language Easy View Badge -->
                      <div
                        v-if="getChannelLang(selectedInspectionItem.channel)"
                        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black tracking-wider uppercase border shrink-0 bg-violet-50 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300 border-violet-200 dark:border-violet-800/80 shadow-2xs"
                        :title="`Primary Language: ${getLanguageDisplayName(getChannelLang(selectedInspectionItem.channel))}`"
                      >
                        <Languages class="w-3 h-3 text-violet-600 dark:text-violet-400" />
                        <span v-if="getLanguageFlag(getChannelLang(selectedInspectionItem.channel))">{{ getLanguageFlag(getChannelLang(selectedInspectionItem.channel)) }}</span>
                        <span>{{ getLanguageDisplayName(getChannelLang(selectedInspectionItem.channel)) }} ({{ formatLanguageCode(getChannelLang(selectedInspectionItem.channel)) }})</span>
                      </div>
                    </div>
                    <p class="text-xs text-gray-500 dark:text-gray-400">
                      {{ t('types.drawer.subtitle') }}
                    </p>
                  </div>
                </div>
                <button
                  @click="closeDrawer"
                  class="p-2 rounded-xl text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition cursor-pointer"
                >
                  <X class="w-5 h-5" />
                </button>
              </div>

              <!-- Primary Highlights: 4-Grid Breakdown -->
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                <!-- Topic -->
                <div class="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/60 dark:border-indigo-800/60">
                  <div class="text-[9px] font-black uppercase text-indigo-700 dark:text-indigo-300">{{ t('types.drawer.topic') }}</div>
                  <div class="text-xs font-bold text-gray-900 dark:text-white capitalize truncate mt-0.5">
                    {{ getTopicInfo(selectedInspectionItem.topic).label }}
                  </div>
                  <div class="text-[11px] font-mono font-bold text-indigo-600 dark:text-indigo-400">
                    {{ Math.round(selectedInspectionItem.topicConf * 100) }}%
                  </div>
                </div>

                <!-- Country -->
                <div class="p-2.5 rounded-xl bg-cyan-50 dark:bg-cyan-950/40 border border-cyan-200/60 dark:border-cyan-800/60">
                  <div class="text-[9px] font-black uppercase text-cyan-700 dark:text-cyan-300">{{ t('types.drawer.region') }}</div>
                  <div class="text-xs font-bold text-gray-900 dark:text-white capitalize truncate mt-0.5" :title="getCountryInfo(selectedInspectionItem.country).label">
                    {{ getCountryInfo(selectedInspectionItem.country).label }}
                  </div>
                  <div class="text-[11px] font-mono font-bold text-cyan-600 dark:text-cyan-400">
                    {{ Math.round(selectedInspectionItem.countryConf * 100) }}%
                  </div>
                </div>

                <!-- Domestic -->
                <div class="p-2.5 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200/60 dark:border-purple-800/60">
                  <div class="text-[9px] font-black uppercase text-purple-700 dark:text-purple-300">{{ t('types.drawer.domestic') }}</div>
                  <div class="text-xs font-bold text-gray-900 dark:text-white truncate mt-0.5">
                    {{ selectedInspectionItem.domestic >= 0.6 ? t('types.drawer.domesticValue') : t('types.drawer.externalValue') }}
                  </div>
                  <div class="text-[11px] font-mono font-bold text-purple-600 dark:text-purple-400">
                    {{ selectedInspectionItem.domestic.toFixed(2) }}
                  </div>
                </div>

                <!-- Read Value -->
                <div class="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/60 dark:border-emerald-800/60">
                  <div class="text-[9px] font-black uppercase text-emerald-700 dark:text-emerald-300">{{ t('types.drawer.readValue') }}</div>
                  <div class="text-xs font-bold text-gray-900 dark:text-white truncate mt-0.5">
                    {{ selectedInspectionItem.hasReadValue ? getReadValueTier(selectedInspectionItem.readValueScore).shortLabel : t('types.legacy') }}
                  </div>
                  <div class="text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
                    {{ selectedInspectionItem.hasReadValue && selectedInspectionItem.readValueScore !== null ? selectedInspectionItem.readValueScore.toFixed(2) : 'N/A' }}
                  </div>
                </div>
              </div>

              <!-- Read Value Deep Analysis Section -->
              <div class="space-y-2.5 bg-gray-50/70 dark:bg-gray-900/40 p-3.5 rounded-2xl border border-gray-100 dark:border-gray-800/60">
                <div class="flex items-center justify-between">
                  <h4 class="text-xs font-black uppercase tracking-wider text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
                    <Award class="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>{{ t('types.drawer.qualityBreakdown') }}</span>
                  </h4>
                  <span
                    v-if="selectedInspectionItem.hasReadValue && selectedInspectionItem.readValueScore !== null"
                    class="font-mono text-xs font-extrabold px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700"
                  >
                    {{ t('types.drawer.score', { score: selectedInspectionItem.readValueScore.toFixed(3) }) }}
                  </span>
                  <span v-else class="text-[10px] text-gray-400 font-mono">
                    {{ t('types.drawer.legacyNotice') }}
                  </span>
                </div>

                <div v-if="selectedInspectionItem.hasReadValue" class="space-y-2">
                  <!-- Levels 0 to 3 with Official Model Legend -->
                  <div class="space-y-2">
                    <!-- Level 3 -->
                    <div class="space-y-1 bg-white dark:bg-gray-900/70 p-2.5 rounded-xl border border-emerald-200/60 dark:border-emerald-900/60">
                      <div class="flex items-center justify-between text-xs">
                        <span class="font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                          <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
                          {{ t('types.readValue.level3Title') }}
                        </span>
                        <span class="font-mono text-[11px] font-bold tabular-nums text-emerald-800 dark:text-emerald-200">
                          {{ (((selectedInspectionItem.readValueProbs['3'] || 0)) * 100).toFixed(2) }}%
                        </span>
                      </div>
                      <div class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                        <div class="h-full bg-emerald-500 rounded-full" :style="{ width: `${Math.round((selectedInspectionItem.readValueProbs['3'] || 0) * 100)}%` }"></div>
                      </div>
                      <p class="text-[10px] text-gray-500 dark:text-gray-400 italic leading-snug">
                        {{ getReadValueLegend(selectedInspectionItem, '3') }}
                      </p>
                    </div>

                    <!-- Level 2 -->
                    <div class="space-y-1 bg-white dark:bg-gray-900/70 p-2.5 rounded-xl border border-blue-200/60 dark:border-blue-900/60">
                      <div class="flex items-center justify-between text-xs">
                        <span class="font-bold text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                          <span class="w-2 h-2 rounded-full bg-blue-500"></span>
                          {{ t('types.readValue.level2Title') }}
                        </span>
                        <span class="font-mono text-[11px] font-bold tabular-nums text-blue-800 dark:text-blue-200">
                          {{ (((selectedInspectionItem.readValueProbs['2'] || 0)) * 100).toFixed(2) }}%
                        </span>
                      </div>
                      <div class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                        <div class="h-full bg-blue-500 rounded-full" :style="{ width: `${Math.round((selectedInspectionItem.readValueProbs['2'] || 0) * 100)}%` }"></div>
                      </div>
                      <p class="text-[10px] text-gray-500 dark:text-gray-400 italic leading-snug">
                        {{ getReadValueLegend(selectedInspectionItem, '2') }}
                      </p>
                    </div>

                    <!-- Level 1 -->
                    <div class="space-y-1 bg-white dark:bg-gray-900/70 p-2.5 rounded-xl border border-amber-200/60 dark:border-amber-900/60">
                      <div class="flex items-center justify-between text-xs">
                        <span class="font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                          <span class="w-2 h-2 rounded-full bg-amber-500"></span>
                          {{ t('types.readValue.level1Title') }}
                        </span>
                        <span class="font-mono text-[11px] font-bold tabular-nums text-amber-800 dark:text-amber-200">
                          {{ (((selectedInspectionItem.readValueProbs['1'] || 0)) * 100).toFixed(2) }}%
                        </span>
                      </div>
                      <div class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                        <div class="h-full bg-amber-500 rounded-full" :style="{ width: `${Math.round((selectedInspectionItem.readValueProbs['1'] || 0) * 100)}%` }"></div>
                      </div>
                      <p class="text-[10px] text-gray-500 dark:text-gray-400 italic leading-snug">
                        {{ getReadValueLegend(selectedInspectionItem, '1') }}
                      </p>
                    </div>

                    <!-- Level 0 -->
                    <div class="space-y-1 bg-white dark:bg-gray-900/70 p-2.5 rounded-xl border border-slate-200/60 dark:border-slate-800/60">
                      <div class="flex items-center justify-between text-xs">
                        <span class="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                          <span class="w-2 h-2 rounded-full bg-slate-400"></span>
                          {{ t('types.readValue.level0Title') }}
                        </span>
                        <span class="font-mono text-[11px] font-bold tabular-nums text-slate-800 dark:text-slate-200">
                          {{ (((selectedInspectionItem.readValueProbs['0'] || 0)) * 100).toFixed(2) }}%
                        </span>
                      </div>
                      <div class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                        <div class="h-full bg-slate-400 rounded-full" :style="{ width: `${Math.round((selectedInspectionItem.readValueProbs['0'] || 0) * 100)}%` }"></div>
                      </div>
                      <p class="text-[10px] text-gray-500 dark:text-gray-400 italic leading-snug">
                        {{ getReadValueLegend(selectedInspectionItem, '0') }}
                      </p>
                    </div>
                  </div>
                </div>

                <div v-else class="text-xs text-gray-500 dark:text-gray-400 italic bg-white dark:bg-gray-900/50 p-3 rounded-xl border border-gray-200/60 dark:border-gray-800">
                  {{ t('types.drawer.legacyNotice') }}
                </div>
              </div>

              <!-- Topic Probabilities Table -->
              <div class="space-y-2">
                <h4 class="text-xs font-black uppercase tracking-wider text-gray-600 dark:text-gray-300 flex items-center justify-between">
                  <span>{{ t('types.drawer.allTopicsTitle') }}</span>
                  <span class="text-[10px] font-mono font-normal text-gray-400">{{ t('types.drawer.probabilities') }}</span>
                </h4>
                <div class="space-y-1.5 bg-gray-50 dark:bg-gray-900/60 p-3 rounded-xl border border-gray-200/60 dark:border-gray-700/60">
                  <div
                    v-for="[key, prob] in Object.entries(selectedInspectionItem.topicProbs).sort((a,b) => b[1] - a[1])"
                    :key="key"
                    class="space-y-0.5"
                  >
                    <div class="flex items-center justify-between text-xs">
                      <span class="capitalize text-gray-700 dark:text-gray-300 font-medium">
                        {{ getTopicInfo(key).label }}
                      </span>
                      <span class="font-mono text-[11px] tabular-nums font-bold text-gray-900 dark:text-gray-100">
                        {{ (prob * 100).toFixed(2) }}%
                      </span>
                    </div>
                    <div class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                      <div
                        class="h-full bg-indigo-500 rounded-full"
                        :style="{ width: `${Math.round(prob * 100)}%` }"
                      ></div>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Target Country Probabilities Table (Supports 12 regions) -->
              <div class="space-y-2">
                <h4 class="text-xs font-black uppercase tracking-wider text-gray-600 dark:text-gray-300 flex items-center justify-between">
                  <span>{{ t('types.drawer.allRegionsTitle') }}</span>
                  <span class="text-[10px] font-mono font-normal text-gray-400">{{ t('types.drawer.probabilities') }}</span>
                </h4>
                <div class="space-y-1.5 bg-gray-50 dark:bg-gray-900/60 p-3 rounded-xl border border-gray-200/60 dark:border-gray-700/60">
                  <div
                    v-for="[key, prob] in Object.entries(selectedInspectionItem.countryProbs).sort((a,b) => b[1] - a[1])"
                    :key="key"
                    class="space-y-0.5"
                  >
                    <div class="flex items-center justify-between text-xs">
                      <span class="capitalize text-gray-700 dark:text-gray-300 font-medium flex items-center gap-1.5">
                        <span>{{ getCountryInfo(key).flag }}</span>
                        <span>{{ getCountryInfo(key).label }}</span>
                      </span>
                      <span class="font-mono text-[11px] tabular-nums font-bold text-gray-900 dark:text-gray-100">
                        {{ (prob * 100).toFixed(2) }}%
                      </span>
                    </div>
                    <div class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                      <div
                        class="h-full bg-cyan-500 rounded-full"
                        :style="{ width: `${Math.round(prob * 100)}%` }"
                      ></div>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Inference Telemetry -->
              <div class="space-y-2">
                <h4 class="text-xs font-black uppercase tracking-wider text-gray-600 dark:text-gray-300">
                  {{ t('types.drawer.telemetry') }}
                </h4>
                <div class="grid grid-cols-2 gap-2 text-xs bg-gray-50 dark:bg-gray-900/60 p-3 rounded-xl border border-gray-200/60 dark:border-gray-700/60 font-mono">
                  <div>
                    <span class="text-gray-400">{{ t('types.drawer.model') }}</span>
                    <span class="ml-1 text-gray-800 dark:text-gray-200 font-bold">{{ selectedInspectionItem.model }}</span>
                  </div>
                  <div>
                    <span class="text-gray-400">{{ t('types.drawer.latency') }}</span>
                    <span class="ml-1 text-gray-800 dark:text-gray-200 font-bold">{{ selectedInspectionItem.latencyMs.toFixed(1) }}ms</span>
                  </div>
                  <div>
                    <span class="text-gray-400">{{ t('types.drawer.inputTokens') }}</span>
                    <span class="ml-1 text-gray-800 dark:text-gray-200 font-bold">{{ selectedInspectionItem.tokensIn.toLocaleString() }}</span>
                  </div>
                  <div>
                    <span class="text-gray-400">{{ t('types.drawer.outputTokens') }}</span>
                    <span class="ml-1 text-gray-800 dark:text-gray-200 font-bold">{{ selectedInspectionItem.tokensOut.toLocaleString() }}</span>
                  </div>
                </div>
              </div>

              <!-- Embedded Channel Suggestion Module -->
              <div ref="drawerSuggestionsRef" class="pt-1 scroll-mt-4">
                <ChannelSuggestionsPanel
                  variant="drawer"
                  :target-channel="selectedInspectionItem.channel"
                  :listen-directory="props.listenDirectory"
                  :delegate-pivot="true"
                  @explore-channel="(ch) => { handleExplore(ch); closeDrawer(); }"
                  @add-to-listen="(payload) => emit('add-to-listen', payload)"
                  @pivot-channel="handlePivotDrawerChannel"
                />
              </div>
            </div>

            <!-- Drawer Bottom Actions -->
            <div class="pt-4 border-t border-gray-100 dark:border-gray-700/60 space-y-2">
              <button
                @click="handleExplore(selectedInspectionItem.channel); closeDrawer()"
                class="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md shadow-indigo-600/20 transition flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>{{ t('types.drawer.jumpToExplorer') }}</span>
                <ArrowUpRight class="w-4 h-4" />
              </button>
              <a
                :href="`https://t.me/${selectedInspectionItem.channel}`"
                target="_blank"
                rel="noopener noreferrer"
                class="w-full py-2 px-4 rounded-xl border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 text-xs font-bold transition flex items-center justify-center gap-1.5"
              >
                <span>{{ t('types.drawer.openTelegram') }}</span>
                <ExternalLink class="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Beautiful Channel Profile Popup Hint Card (Explorer Tab Style) -->
    <Teleport to="body">
      <div
        ref="profileTooltipRef"
        v-if="isProfileTooltipVisible && hoveredProfileChannel"
        class="fixed z-[99999] pointer-events-auto transition-all duration-150 ease-out select-text"
        :style="{
          top: `${profileTooltipPos.top}px`,
          left: `${profileTooltipPos.left}px`,
        }"
        @mouseenter="handleTooltipCardMouseEnter"
        @mouseleave="handleTooltipCardMouseLeave"
        @mousedown="handleTooltipCardMouseDown"
        @click.stop
      >
        <div
          class="w-[330px] sm:w-[350px] bg-white/95 dark:bg-gray-900/95 backdrop-blur-xl border border-gray-200/90 dark:border-gray-700/80 rounded-3xl shadow-2xl p-4.5 flex flex-col gap-3 animate-in fade-in zoom-in-95 duration-150 ring-1 ring-black/5 dark:ring-white/10 select-text selection:bg-indigo-500 selection:text-white dark:selection:bg-indigo-600 dark:selection:text-white"
        >
          <!-- Top Header: Avatar + Title + Handle + Channel Badge + Close Button -->
          <div class="flex items-start justify-between gap-2.5">
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
              <!-- Avatar with fallback -->
              <div class="relative w-11 h-11 rounded-2xl shrink-0 overflow-hidden border border-indigo-500/25 bg-gradient-to-br from-indigo-500/20 to-indigo-700/15 flex items-center justify-center shadow-xs select-none">
                <img
                  :key="hoveredProfileChannel"
                  :src="(hoveredProfileMetadata?.photo && hoveredProfileMetadata.photo.startsWith('data:'))
                    ? hoveredProfileMetadata.photo
                    : `https://i.gogingko.net/api/v1/v/telegram-profile/${hoveredProfileChannel}`"
                  @error="($event.target as HTMLElement).style.display = 'none'"
                  class="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                  alt=""
                />
                <div class="absolute inset-0 flex items-center justify-center text-xs font-black font-mono text-indigo-600 dark:text-indigo-400 -z-10 uppercase select-none">
                  {{ hoveredProfileChannel.charAt(0) }}
                </div>
                <!-- Entity Type Icon Badge -->
                <span class="absolute -bottom-0.5 -right-0.5 p-0.5 rounded-md text-white shadow-xs bg-indigo-600 select-none">
                  <Radio class="w-2.5 h-2.5" />
                </span>
              </div>

              <!-- Channel Title & Handle -->
              <div class="min-w-0 flex-1 select-text">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <h4
                    class="text-xs font-black text-gray-900 dark:text-white truncate max-w-[170px] select-text cursor-text"
                    :title="hoveredProfileMetadata?.title || hoveredProfileChannel"
                  >
                    {{ hoveredProfileMetadata?.title || `@${hoveredProfileChannel}` }}
                  </h4>
                  <!-- Channel Badge -->
                  <span class="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 rounded-md shrink-0 select-text cursor-text">
                    {{ t('types.profile.channelBadge') }}
                  </span>
                  <!-- Language Easy View Badge -->
                  <div
                    v-if="getChannelLang(hoveredProfileChannel)"
                    class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-black tracking-wider uppercase border shrink-0 bg-violet-50 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300 border-violet-200 dark:border-violet-800/80 shadow-2xs select-text cursor-text"
                    :title="`Primary Language: ${getLanguageDisplayName(getChannelLang(hoveredProfileChannel))}`"
                  >
                    <Languages class="w-2.5 h-2.5 text-violet-600 dark:text-violet-400" />
                    <span v-if="getLanguageFlag(getChannelLang(hoveredProfileChannel))">{{ getLanguageFlag(getChannelLang(hoveredProfileChannel)) }}</span>
                    <span>{{ formatLanguageCode(getChannelLang(hoveredProfileChannel)) }}</span>
                  </div>
                  <!-- Verified Badge -->
                  <span
                    v-if="hoveredProfileMetadata?.verified"
                    class="text-[9px] font-bold text-teal-600 dark:text-teal-400 shrink-0 select-none"
                    :title="t('types.profile.verified')"
                  >
                    <CheckCircle2 class="w-3.5 h-3.5" />
                  </span>
                </div>
                <div class="flex items-center gap-1 mt-0.5 select-text">
                  <span class="text-[11px] font-mono font-medium truncate text-indigo-600 dark:text-indigo-400 select-text cursor-text">
                    @{{ hoveredProfileChannel }}
                  </span>
                </div>
              </div>
            </div>

            <!-- Dismiss Button -->
            <button
              @click="closeProfileTooltip"
              class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors shrink-0 cursor-pointer select-none"
              :title="t('types.profile.close')"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <!-- Loading State Skeleton -->
          <div v-if="isProfileLoading" class="py-3 px-1 flex flex-col items-center justify-center gap-2 text-center select-none">
            <div class="flex items-center gap-2 text-xs font-bold text-indigo-600 dark:text-indigo-400">
              <Loader2 class="w-3.5 h-3.5 animate-spin" />
              <span>{{ t('types.profile.fetchingProfile') }}</span>
            </div>
            <div class="w-full space-y-1.5 mt-1">
              <div class="h-2 bg-gray-100 dark:bg-gray-800 rounded-full animate-pulse w-4/5 mx-auto"></div>
              <div class="h-1.5 bg-gray-100 dark:bg-gray-800 rounded-full animate-pulse w-3/5 mx-auto"></div>
            </div>
          </div>

          <!-- Metadata Found State -->
          <div v-else-if="hoveredProfileMetadata" class="space-y-2.5 select-text">
            <!-- Bio / About Description if present -->
            <div v-if="hoveredProfileMetadata.description" class="space-y-1 select-text">
              <p class="text-[11px] text-gray-600 dark:text-gray-300 font-normal leading-relaxed bg-gray-50/80 dark:bg-gray-950/40 p-2.5 rounded-xl border border-gray-150/40 dark:border-gray-800/50 max-h-24 overflow-y-auto custom-scrollbar break-words whitespace-pre-wrap select-text cursor-text">
                {{ hoveredProfileMetadata.description }}
              </p>
            </div>

            <!-- Bento Stats Grid -->
            <div class="grid grid-cols-2 gap-1.5 text-[11px] select-text">
              <!-- Subscribers / Members Count -->
              <div class="p-2 rounded-xl bg-gray-50/70 dark:bg-gray-800/60 border border-gray-150/40 dark:border-gray-700/50 select-text">
                <span class="text-[9px] uppercase font-black tracking-wider text-gray-400 flex items-center gap-1 select-text cursor-text">
                  <Users class="w-2.5 h-2.5 select-none" />
                  {{ t('types.profile.subscribers') }}
                </span>
                <span class="font-bold font-mono text-indigo-600 dark:text-indigo-400 text-xs block mt-0.5 select-text cursor-text">
                  {{ formatMemberCount(hoveredProfileMetadata.members || hoveredProfileMetadata.participants_count) }}
                </span>
              </div>

              <!-- Media Highlights (Photos / Files / Links) -->
              <div class="p-2 rounded-xl bg-gray-50/70 dark:bg-gray-800/60 border border-gray-150/40 dark:border-gray-700/50 select-text">
                <span class="text-[9px] uppercase font-black tracking-wider text-gray-400 flex items-center gap-1 select-text cursor-text">
                  <ImageIcon class="w-2.5 h-2.5 select-none" />
                  {{ t('types.profile.mediaItems') }}
                </span>
                <span class="font-bold font-mono text-gray-800 dark:text-gray-200 text-xs block mt-0.5 select-text cursor-text">
                  {{ ((hoveredProfileMetadata.photos || 0) + (hoveredProfileMetadata.files || 0) + (hoveredProfileMetadata.videos || 0)).toLocaleString() }}
                </span>
              </div>

              <!-- Detailed media breakdown pills -->
              <div
                v-if="hoveredProfileMetadata.photos !== undefined || hoveredProfileMetadata.links !== undefined || hoveredProfileMetadata.files !== undefined"
                class="col-span-2 px-2.5 py-1.5 rounded-xl bg-gray-50/70 dark:bg-gray-800/60 border border-gray-150/40 dark:border-gray-700/50 flex items-center justify-between text-[10px] select-text"
              >
                <span class="font-mono text-gray-500 dark:text-gray-400 select-text cursor-text">
                  <span class="font-bold text-gray-700 dark:text-gray-200 select-text cursor-text">{{ hoveredProfileMetadata.photos ?? 0 }}</span> {{ t('types.profile.photos') }}
                </span>
                <span class="font-mono text-gray-500 dark:text-gray-400 select-text cursor-text">
                  <span class="font-bold text-gray-700 dark:text-gray-200 select-text cursor-text">{{ hoveredProfileMetadata.files ?? 0 }}</span> {{ t('types.profile.files') }}
                </span>
                <span class="font-mono text-gray-500 dark:text-gray-400 select-text cursor-text">
                  <span class="font-bold text-gray-700 dark:text-gray-200 select-text cursor-text">{{ hoveredProfileMetadata.links ?? 0 }}</span> {{ t('types.profile.links') }}
                </span>
              </div>
            </div>
          </div>

          <!-- Uncached / Not Found Fallback State -->
          <div v-else class="space-y-1.5 py-1.5 text-center select-text">
            <div class="flex items-center justify-center gap-1.5 text-amber-600 dark:text-amber-400 text-xs font-bold select-text cursor-text">
              <Info class="w-3.5 h-3.5 shrink-0 select-none" />
              <span>{{ t('types.profile.bioNotCached') }}</span>
            </div>
            <p class="text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed select-text cursor-text">
              {{ t('types.profile.bioNotCachedDesc') }}
            </p>
          </div>

          <!-- Action Footer Buttons -->
          <div class="pt-2 border-t border-gray-150/70 dark:border-gray-800/70 flex items-center gap-1.5 select-none">
            <!-- Jump to Explorer Button -->
            <button
              @click="handleExplore(hoveredProfileChannel); closeProfileTooltip();"
              class="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors cursor-pointer select-none"
            >
              <ArrowUpRight class="w-3.5 h-3.5" />
              <span>{{ t('types.profile.exploreChannel') }}</span>
            </button>

            <!-- Open in Telegram Web -->
            <a
              :href="`https://t.me/${hoveredProfileChannel}`"
              target="_blank"
              rel="noopener noreferrer"
              class="flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-xl text-xs font-bold bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-750 text-gray-700 dark:text-gray-300 border border-gray-200/60 dark:border-gray-700/60 transition-colors select-none"
              :title="t('types.drawer.openTelegram')"
            >
              <ExternalLink class="w-3.5 h-3.5" />
              <span class="hidden sm:inline">{{ t('types.profile.telegramWeb') }}</span>
            </a>

            <!-- Copy Handle -->
            <button
              @click="copyProfileChannelName(hoveredProfileChannel)"
              class="p-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-750 text-gray-600 dark:text-gray-300 border border-gray-200/60 dark:border-gray-700/60 transition-colors cursor-pointer shrink-0 select-none"
              :title="isProfileCopied ? t('types.profile.copied') : t('types.profile.copyHandle')"
            >
              <CheckCircle2 v-if="isProfileCopied" class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <Copy v-else class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
