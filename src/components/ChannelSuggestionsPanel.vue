<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from "vue";
import { useI18n } from "../i18n";
import {
  ArrowLeft,
  ArrowUpRight,
  BookmarkCheck,
  BookmarkPlus,
  Compass,
  GitFork,
  RefreshCw,
  RotateCcw,
  Search,
  Waypoints,
  X,
} from "lucide-vue-next";
import type { ListenItem } from "../types";
import {
  fetchChannelForwardGraph,
  findSimilarChannels,
  searchCachedChannelHandles,
  subscribeSimilarityIndexProgress,
  type ChannelHandleMatch,
  type ForwardGraphInput,
  type GraphRelation,
  type IndexingProgressEvent,
  type SimilarChannelHit,
  type SimilarityQueryResult,
} from "../utils/channelSimilarityClient";
import { isWorkerAutoStartAllowed } from "../utils/computeWorkerRegistry";

const props = withDefaults(
  defineProps<{
    targetChannel?: string;
    variant?: "sidebar" | "drawer";
    listenDirectory?: ListenItem[];
    /** Optional preloaded forward-graph edges for the host targetChannel (e.g. from Explorer) */
    forwardGraph?: ForwardGraphInput | null;
    /** When true, clicking "Find Similar" delegates navigation to parent via @pivot-channel instead of pivoting internally */
    delegatePivot?: boolean;
  }>(),
  {
    targetChannel: "",
    variant: "sidebar",
    listenDirectory: () => [],
    forwardGraph: null,
    delegatePivot: false,
  }
);

const emit = defineEmits<{
  (e: "explore-channel", channel: string): void;
  (e: "add-to-listen", payload: { name: string; username: string }): void;
  (e: "pivot-channel", channel: string): void;
  (e: "open-types"): void;
}>();

const { t } = useI18n();

const TOP_K_OPTIONS = [5, 10, 20] as const;
type TopKOption = (typeof TOP_K_OPTIONS)[number];

const TOPIC_LABELS: Record<string, string> = {
  technology: "Technology",
  general_news: "News",
  blog: "Blog",
  financial: "Finance",
  military: "Military",
  university: "University",
  political: "Politics",
  game: "Game",
  entertainment: "Entertainment",
  sports: "Sports",
  economy: "Economy",
  science: "Science",
  society: "Society",
  education: "Education",
  lifestyle: "Lifestyle",
  crypto: "Crypto",
  conflict: "Conflict",
  diplomacy: "Diplomacy",
  security: "Security",
  energy: "Energy",
  culture: "Culture",
  health: "Health",
  law: "Law",
  unknown: "Unknown",
};

const normalizeHandle = (raw?: string | null): string => {
  if (!raw) return "";
  return String(raw)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "")
    .trim();
};

const cleanHandleDisplay = (raw?: string | null): string => {
  if (!raw) return "";
  return String(raw)
    .trim()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "")
    .trim();
};

const formatTopicLabel = (topic?: string): string => {
  if (!topic) return "Unknown";
  const key = topic.trim().toLowerCase();
  if (TOPIC_LABELS[key]) return TOPIC_LABELS[key];
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};

const formatCountryLabel = (country?: string): string => {
  if (!country) return "Global";
  const key = country.trim();
  if (!key || key.toLowerCase() === "unknown") return "Global";
  if (key.length <= 3) return key.toUpperCase();
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};

// Saved Listen directory lookup (reactive)
const savedListenHandlesSet = computed(() => {
  const set = new Set<string>();
  const traverse = (nodes: ListenItem[] | undefined) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (node.isFolder) {
        traverse(node.children);
        continue;
      }
      if (node.type !== "keyword") {
        const key = normalizeHandle(node.argument || node.name);
        if (key) set.add(key);
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        traverse(node.children);
      }
    }
  };
  traverse(props.listenDirectory);
  return set;
});

const isChannelSaved = (channel: string): boolean =>
  savedListenHandlesSet.value.has(normalizeHandle(channel));

// Core state
const activeTarget = ref<string>(cleanHandleDisplay(props.targetChannel));
const pivotHistory = ref<string[]>([]);
const topK = ref<TopKOption>(10);

const filterSameTopic = ref(false);
const filterSameCountry = ref(false);
const filterHighReadValue = ref(false);
const filterExcludeSaved = ref(false);
const filterForwardLinkedOnly = ref(false);
const useForwardGraphSignal = ref(true);

const status = ref<"idle" | "indexing" | "querying" | "ready" | "not_found" | "cache_empty" | "error">("idle");
const indexProgress = ref<IndexingProgressEvent>({
  phase: "idle",
  processed: 0,
  total: 0,
  percent: 0,
});
const errorMessage = ref<string>("");
const queryResult = ref<SimilarityQueryResult | null>(null);
const resolvedForwardGraph = ref<ForwardGraphInput | null>(null);
const isLoadingForwardGraph = ref(false);
const avatarFallbackStage = ref<Record<string, number>>({});

const isActiveBuildPhase = (phase: IndexingProgressEvent["phase"]): boolean =>
  phase === "reading" || phase === "packing" || phase === "saving_cache" || phase === "loading_cache";

const unsubscribeProgress = subscribeSimilarityIndexProgress((evt) => {
  indexProgress.value = evt;
  if (status.value === "querying" && !queryResult.value && isActiveBuildPhase(evt.phase)) {
    status.value = "indexing";
  }
});

const indexingStatusText = computed(() => {
  const p = indexProgress.value;
  if (p.phase === "loading_cache") {
    return t("channelSuggestions.loadingCachedIndex") || "Loading pre-computed similarity index...";
  }
  if (p.phase === "saving_cache") {
    return t("channelSuggestions.savingIndex") || "Saving pre-computed index to IndexedDB...";
  }
  if (p.phase === "packing") {
    return t("channelSuggestions.packingIndex") || "Packing similarity vectors...";
  }
  if (p.phase === "reading" && p.total > 0) {
    return (
      t("channelSuggestions.indexingProgress", {
        processed: p.processed.toLocaleString(),
        total: p.total.toLocaleString(),
        percent: p.percent,
      }) ||
      `Indexing ${p.processed.toLocaleString()} / ${p.total.toLocaleString()} channels (${p.percent}%)`
    );
  }
  return t("channelSuggestions.indexing") || "Preparing channel similarity index...";
});

// Inline target lookup / autocomplete
const isLookupOpen = ref(false);
const lookupQuery = ref("");
const lookupSuggestions = ref<ChannelHandleMatch[]>([]);
const isSearchingHandles = ref(false);
let lookupDebounceTimer: ReturnType<typeof setTimeout> | null = null;

// Request sequencing & abort control
let querySeq = 0;
let forwardGraphAbortController: AbortController | null = null;

const hostTargetClean = computed(() => cleanHandleDisplay(props.targetChannel));
const isPivoted = computed(
  () =>
    pivotHistory.value.length > 0 ||
    (Boolean(hostTargetClean.value) &&
      normalizeHandle(activeTarget.value) !== normalizeHandle(hostTargetClean.value))
);

const hasActiveFilters = computed(
  () =>
    filterSameTopic.value ||
    filterSameCountry.value ||
    filterHighReadValue.value ||
    filterExcludeSaved.value ||
    filterForwardLinkedOnly.value
);

const forwardLinksTotal = computed(() => {
  const fg = resolvedForwardGraph.value;
  if (!fg) return queryResult.value?.target?.forwardLinksCount || 0;
  const set = new Set<string>();
  for (const h of fg.forwards || []) {
    const n = normalizeHandle(h);
    if (n) set.add(n);
  }
  for (const h of fg.fto || []) {
    const n = normalizeHandle(h);
    if (n) set.add(n);
  }
  return set.size;
});

const getAvatarFallbackCandidates = (channel: string): string[] => {
  const clean = cleanHandleDisplay(channel);
  if (!clean) return [];
  const encoded = encodeURIComponent(clean);
  const candidates = [`https://i.gogingko.net/api/v1/v/telegram-profile/${encoded}`];
  if (/^-?\d+$/.test(clean)) {
    const toggled = clean.startsWith("-100") ? clean.slice(4) : `-100${clean}`;
    candidates.push(`https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(toggled)}`);
  }
  candidates.push(`https://i.gogingko.net/api/v1/v/avatars/${encoded}`);
  return candidates;
};

const getChannelAvatarSrc = (channel: string): string => {
  const key = channel.toLowerCase();
  const stage = avatarFallbackStage.value[key] || 0;
  const candidates = getAvatarFallbackCandidates(channel);
  return candidates[stage] || "";
};

const handleAvatarError = (channel: string) => {
  const key = channel.toLowerCase();
  const current = avatarFallbackStage.value[key] || 0;
  avatarFallbackStage.value = {
    ...avatarFallbackStage.value,
    [key]: current + 1,
  };
};

const isAvatarBroken = (channel: string): boolean => {
  const key = channel.toLowerCase();
  const stage = avatarFallbackStage.value[key] || 0;
  return stage >= getAvatarFallbackCandidates(channel).length;
};

const getGraphRelationLabel = (rel: GraphRelation): string => {
  if (rel === "mutual") return t("channelSuggestions.relationMutual") || "Mutual fwd";
  if (rel === "forwards_from") return t("channelSuggestions.relationForwardsFrom") || "Forwards from";
  if (rel === "forwards_to") return t("channelSuggestions.relationForwardsTo") || "Forwards to";
  return "";
};

const buildExcludeHandles = (): string[] | undefined => {
  if (!filterExcludeSaved.value) return undefined;
  const arr = Array.from(savedListenHandlesSet.value);
  return arr.length > 0 ? arr : undefined;
};

const getEffectiveForwardGraphForActiveTarget = (): ForwardGraphInput | null => {
  const activeNorm = normalizeHandle(activeTarget.value);
  const hostNorm = normalizeHandle(props.targetChannel);
  if (activeNorm && hostNorm && activeNorm === hostNorm && props.forwardGraph) {
    const f = Array.isArray(props.forwardGraph.forwards) ? [...props.forwardGraph.forwards] : [];
    const tList = Array.isArray(props.forwardGraph.fto) ? [...props.forwardGraph.fto] : [];
    if (f.length > 0 || tList.length > 0) {
      return { forwards: f, fto: tList };
    }
  }
  const resolved = resolvedForwardGraph.value;
  if (!resolved) return null;
  return {
    forwards: Array.isArray(resolved.forwards) ? [...resolved.forwards] : [],
    fto: Array.isArray(resolved.fto) ? [...resolved.fto] : [],
  };
};

async function executeQuery(options?: { bypassCache?: boolean; silent?: boolean }) {
  const target = cleanHandleDisplay(activeTarget.value);
  if (!target) {
    status.value = "idle";
    queryResult.value = null;
    return;
  }

  const reqId = ++querySeq;
  if (!options?.silent) {
    // Stay in lightweight "querying" state for fast O(1) pre-computed lookups;
    // only escalate to "indexing" if the worker reports an active index build phase.
    status.value = isActiveBuildPhase(indexProgress.value.phase) && !queryResult.value
      ? "indexing"
      : "querying";
    errorMessage.value = "";
  }

  const fg = getEffectiveForwardGraphForActiveTarget();

  try {
    const res = await findSimilarChannels(
      {
        targetChannel: target,
        topK: topK.value,
        filters: {
          sameTopic: filterSameTopic.value,
          sameCountry: filterSameCountry.value,
          highReadValue: filterHighReadValue.value,
          forwardLinkedOnly: filterForwardLinkedOnly.value && forwardLinksTotal.value > 0,
          excludeHandles: buildExcludeHandles(),
          useForwardGraph: useForwardGraphSignal.value,
        },
        forwardGraph: fg,
      },
      {
        bypassCache: options?.bypassCache,
        onProgress: (evt) => {
          if (reqId === querySeq) {
            indexProgress.value = evt;
            if (!queryResult.value && isActiveBuildPhase(evt.phase)) {
              status.value = "indexing";
            }
          }
        },
      }
    );

    if (reqId !== querySeq) return;

    queryResult.value = res;
    if (res.status === "cache_empty") {
      status.value = "cache_empty";
    } else if (res.status === "not_found") {
      status.value = "not_found";
    } else {
      status.value = "ready";
    }
  } catch (err: any) {
    if (reqId !== querySeq) return;
    errorMessage.value = err?.message || t("channelSuggestions.errorFallback") || "Unable to compute similar channels.";
    status.value = "error";
  }
}

async function ensureForwardGraphAndRequery(target: string, isAutoTrigger = false) {
  if (isAutoTrigger && !isWorkerAutoStartAllowed("channel-similarity")) {
    return;
  }
  if (forwardGraphAbortController) {
    forwardGraphAbortController.abort();
    forwardGraphAbortController = null;
  }

  const clean = cleanHandleDisplay(target);
  if (!clean) {
    resolvedForwardGraph.value = null;
    return;
  }

  // If Explorer already passed populated forwardGraph for this exact target, use it directly
  const isHost = normalizeHandle(clean) === normalizeHandle(props.targetChannel);
  if (
    isHost &&
    props.forwardGraph &&
    ((props.forwardGraph.forwards?.length || 0) > 0 || (props.forwardGraph.fto?.length || 0) > 0)
  ) {
    resolvedForwardGraph.value = {
      forwards: props.forwardGraph.forwards || [],
      fto: props.forwardGraph.fto || [],
    };
    await executeQuery();
    return;
  }

  // 1. Run Types distribution query immediately so results appear in <25ms
  resolvedForwardGraph.value = null;
  await executeQuery();

  // 2. Fetch forward-graph (forwards / fto) asynchronously in background and silently re-rank if links exist
  const controller = new AbortController();
  forwardGraphAbortController = controller;
  const targetNorm = normalizeHandle(clean);
  isLoadingForwardGraph.value = true;

  try {
    const fg = await fetchChannelForwardGraph(clean, controller.signal);
    if (controller.signal.aborted || normalizeHandle(activeTarget.value) !== targetNorm) return;
    resolvedForwardGraph.value = fg;
    if (fg.forwards.length > 0 || fg.fto.length > 0) {
      await executeQuery({ silent: true });
    }
  } finally {
    if (forwardGraphAbortController === controller) {
      forwardGraphAbortController = null;
    }
    if (normalizeHandle(activeTarget.value) === targetNorm) {
      isLoadingForwardGraph.value = false;
    }
  }
}

// Actions
const selectTopK = (k: TopKOption) => {
  if (topK.value === k) return;
  topK.value = k;
  void executeQuery();
};

const toggleFilter = (which: "topic" | "country" | "rv" | "saved" | "fwd") => {
  if (which === "topic") filterSameTopic.value = !filterSameTopic.value;
  else if (which === "country") filterSameCountry.value = !filterSameCountry.value;
  else if (which === "rv") filterHighReadValue.value = !filterHighReadValue.value;
  else if (which === "saved") filterExcludeSaved.value = !filterExcludeSaved.value;
  else if (which === "fwd") filterForwardLinkedOnly.value = !filterForwardLinkedOnly.value;
  void executeQuery();
};

const resetFilters = () => {
  filterSameTopic.value = false;
  filterSameCountry.value = false;
  filterHighReadValue.value = false;
  filterExcludeSaved.value = false;
  filterForwardLinkedOnly.value = false;
  void executeQuery();
};

const handlePivotToChannel = (channel: string) => {
  const next = cleanHandleDisplay(channel);
  if (!next || normalizeHandle(next) === normalizeHandle(activeTarget.value)) return;

  if (props.delegatePivot) {
    emit("pivot-channel", next);
    return;
  }

  if (activeTarget.value) {
    pivotHistory.value = [...pivotHistory.value, activeTarget.value];
  }
  filterForwardLinkedOnly.value = false;
  isLookupOpen.value = false;
  lookupQuery.value = "";
  lookupSuggestions.value = [];
  activeTarget.value = next;
  emit("pivot-channel", next);
  void ensureForwardGraphAndRequery(next);
};

const handleStepBackPivot = () => {
  if (pivotHistory.value.length === 0) {
    handleResetToHostTarget();
    return;
  }
  const prevStack = [...pivotHistory.value];
  const prevTarget = prevStack.pop()!;
  pivotHistory.value = prevStack;
  filterForwardLinkedOnly.value = false;
  activeTarget.value = prevTarget;
  void ensureForwardGraphAndRequery(prevTarget);
};

const handleResetToHostTarget = () => {
  const host = hostTargetClean.value;
  if (!host) return;
  pivotHistory.value = [];
  filterForwardLinkedOnly.value = false;
  activeTarget.value = host;
  void ensureForwardGraphAndRequery(host);
};

const handleExploreHit = (hit: SimilarChannelHit) => {
  emit("explore-channel", hit.channel);
};

const handleAddToListenHit = (hit: SimilarChannelHit) => {
  if (isChannelSaved(hit.channel)) return;
  emit("add-to-listen", { name: hit.channel, username: hit.channel });
};

// Target lookup autocomplete
const openManualLookup = () => {
  isLookupOpen.value = !isLookupOpen.value;
  if (!isLookupOpen.value) {
    lookupQuery.value = "";
    lookupSuggestions.value = [];
  }
};

const handleLookupInput = () => {
  if (lookupDebounceTimer) {
    clearTimeout(lookupDebounceTimer);
    lookupDebounceTimer = null;
  }
  const q = cleanHandleDisplay(lookupQuery.value);
  if (!q) {
    lookupSuggestions.value = [];
    return;
  }
  lookupDebounceTimer = setTimeout(async () => {
    isSearchingHandles.value = true;
    try {
      lookupSuggestions.value = await searchCachedChannelHandles(q, 8);
    } finally {
      isSearchingHandles.value = false;
    }
  }, 120);
};

const submitManualTarget = (channel?: string) => {
  const chosen = cleanHandleDisplay(channel || lookupQuery.value);
  if (!chosen) return;
  handlePivotToChannel(chosen);
};

// React to host targetChannel changes
watch(
  () => props.targetChannel,
  (newVal) => {
    const clean = cleanHandleDisplay(newVal);
    pivotHistory.value = [];
    filterForwardLinkedOnly.value = false;
    isLookupOpen.value = false;
    lookupQuery.value = "";
    lookupSuggestions.value = [];
    activeTarget.value = clean;
    if (clean) {
      void ensureForwardGraphAndRequery(clean, true);
    } else {
      queryResult.value = null;
      status.value = "idle";
    }
  },
  { immediate: true }
);

// React when Explorer finishes loading forwards / fto for the active host channel
watch(
  () => [props.forwardGraph?.forwards?.length || 0, props.forwardGraph?.fto?.length || 0],
  () => {
    if (!activeTarget.value) return;
    if (normalizeHandle(activeTarget.value) !== normalizeHandle(props.targetChannel)) return;
    if (
      props.forwardGraph &&
      ((props.forwardGraph.forwards?.length || 0) > 0 || (props.forwardGraph.fto?.length || 0) > 0)
    ) {
      resolvedForwardGraph.value = {
        forwards: props.forwardGraph.forwards || [],
        fto: props.forwardGraph.fto || [],
      };
      void executeQuery({ silent: true });
    }
  }
);

// If Hide Saved is enabled and user saves a channel, refresh so Top-K stays full
watch(
  () => savedListenHandlesSet.value.size,
  () => {
    if (filterExcludeSaved.value && status.value === "ready") {
      void executeQuery({ silent: true });
    }
  }
);

onUnmounted(() => {
  unsubscribeProgress();
  if (lookupDebounceTimer) clearTimeout(lookupDebounceTimer);
  if (forwardGraphAbortController) forwardGraphAbortController.abort();
});

const skeletonCount = computed(() => (props.variant === "sidebar" ? 5 : 6));
const isCompact = computed(() => props.variant === "sidebar");
</script>

<template>
  <section
    :class="[
      'bg-white dark:bg-gray-800 border border-gray-200/80 dark:border-gray-700/80 transition-colors',
      isCompact ? 'rounded-3xl p-5 shadow-sm' : 'rounded-2xl p-4'
    ]"
    :aria-label="t('channelSuggestions.title') || 'Similar Channels'"
  >
    <!-- Header Row -->
    <div class="flex items-center justify-between gap-2 pb-3 border-b border-gray-100 dark:border-gray-700/70">
      <div class="flex items-center gap-2 min-w-0">
        <Compass class="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
        <h3 class="text-xs font-bold tracking-tight text-gray-900 dark:text-gray-100 truncate">
          {{ t('channelSuggestions.title') || 'Similar Channels' }}
        </h3>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <!-- Top-K Segmented Control (5 / 10 / 20) -->
        <div
          class="inline-flex items-center p-0.5 rounded-lg bg-gray-100 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-700/70"
          role="group"
          :aria-label="t('channelSuggestions.topKAria') || 'Result count'"
        >
          <button
            v-for="k in TOP_K_OPTIONS"
            :key="k"
            type="button"
            @click="selectTopK(k)"
            class="px-2 py-0.5 text-[11px] font-mono font-semibold tabular-nums rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            :class="
              topK === k
                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-2xs'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
          >
            {{ k }}
          </button>
        </div>

        <!-- Inline Target Lookup Toggle -->
        <button
          type="button"
          @click="openManualLookup"
          class="p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          :class="
            isLookupOpen
              ? 'bg-teal-50 dark:bg-teal-950/50 border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300'
              : 'border-transparent text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700/70'
          "
          :title="t('channelSuggestions.lookupTooltip') || 'Compare another target channel'"
        >
          <Search class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <!-- Pivot Back-Navigation Bar (when pivoted away from host target) -->
    <div
      v-if="isPivoted && !delegatePivot"
      class="mt-2.5 flex items-center justify-between gap-2 text-xs text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-gray-900/50 rounded-xl px-2.5 py-1.5 border border-gray-200/60 dark:border-gray-700/60"
    >
      <button
        type="button"
        @click="handleStepBackPivot"
        class="inline-flex items-center gap-1 font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer min-w-0 truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 rounded"
      >
        <ArrowLeft class="w-3 h-3 shrink-0" />
        <span class="truncate">
          {{
            pivotHistory.length > 0
              ? `@${pivotHistory[pivotHistory.length - 1]}`
              : `@${hostTargetClean}`
          }}
        </span>
      </button>
      <button
        v-if="hostTargetClean && pivotHistory.length > 1"
        type="button"
        @click="handleResetToHostTarget"
        class="text-[11px] font-medium text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 cursor-pointer whitespace-nowrap shrink-0"
      >
        {{ t('channelSuggestions.resetTarget') || 'Reset' }}
      </button>
    </div>

    <!-- Manual Target Lookup Autocomplete Box -->
    <div v-if="isLookupOpen" class="mt-2.5 space-y-1.5">
      <form @submit.prevent="submitManualTarget()" class="relative flex items-center gap-1.5">
        <div class="relative flex-1 min-w-0">
          <Search class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            v-model="lookupQuery"
            @input="handleLookupInput"
            type="text"
            :placeholder="t('channelSuggestions.lookupPlaceholder') || 'Enter @channel handle...'"
            class="w-full pl-8 pr-7 py-1.5 text-xs bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
          />
          <button
            v-if="lookupQuery"
            type="button"
            @click="lookupQuery = ''; lookupSuggestions = []"
            class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
        <button
          type="submit"
          :disabled="!lookupQuery.trim()"
          class="px-3 py-1.5 text-xs font-semibold rounded-xl bg-teal-600 hover:bg-teal-700 text-white disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          {{ t('channelSuggestions.compareBtn') || 'Compare' }}
        </button>
      </form>

      <!-- Autocomplete Matches -->
      <div
        v-if="lookupSuggestions.length > 0"
        class="rounded-xl border border-gray-200/80 dark:border-gray-700/80 bg-white dark:bg-gray-900 divide-y divide-gray-100 dark:divide-gray-800 max-h-44 overflow-y-auto"
      >
        <button
          v-for="s in lookupSuggestions"
          :key="s.channel"
          type="button"
          @click="submitManualTarget(s.channel)"
          class="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors cursor-pointer"
        >
          <span class="text-xs font-semibold text-gray-900 dark:text-gray-100 truncate">
            @{{ s.channel }}
          </span>
          <span class="text-[11px] text-gray-500 dark:text-gray-400 whitespace-nowrap shrink-0">
            {{ formatTopicLabel(s.topic) }} · {{ formatCountryLabel(s.country) }}
          </span>
        </button>
      </div>
    </div>

    <!-- Active Target Context Line (Clean Unboxed Metadata) -->
    <div
      v-if="queryResult?.target"
      class="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-gray-500 dark:text-gray-400"
    >
      <span class="font-semibold text-gray-800 dark:text-gray-200 truncate max-w-[160px]">
        @{{ queryResult.target.channel }}
      </span>
      <span aria-hidden="true">·</span>
      <span>{{ formatTopicLabel(queryResult.target.topic) }}</span>
      <span aria-hidden="true">·</span>
      <span>{{ formatCountryLabel(queryResult.target.country) }}</span>
      <template v-if="queryResult.target.hasReadValue && queryResult.target.readValueScore !== null">
        <span aria-hidden="true">·</span>
        <span class="font-mono tabular-nums">
          {{ t('channelSuggestions.rvShort') || 'RV' }} {{ queryResult.target.readValueScore.toFixed(2) }}
        </span>
      </template>
      <template v-if="forwardLinksTotal > 0">
        <span aria-hidden="true">·</span>
        <span class="font-mono tabular-nums text-teal-700 dark:text-teal-400">
          {{ forwardLinksTotal }} {{ t('channelSuggestions.fwdLinksShort') || 'fwd' }}
        </span>
      </template>
      <template v-if="queryResult.target.source === 'forward_graph_proxy'">
        <span aria-hidden="true">·</span>
        <span class="text-amber-700 dark:text-amber-400">
          {{
            t('channelSuggestions.inferredFromPeers', {
              count: queryResult.target.proxyNeighborCount || 1,
            }) || `Inferred from ${queryResult.target.proxyNeighborCount || 1} forward peers`
          }}
        </span>
      </template>
    </div>

    <!-- Quick Filter Controls (Functional Buttons) -->
    <div
      v-if="status === 'ready' || (status === 'querying' && queryResult)"
      class="mt-3 flex flex-wrap items-center gap-1.5"
    >
      <button
        type="button"
        @click="toggleFilter('topic')"
        class="px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        :class="
          filterSameTopic
            ? 'bg-teal-600 text-white border-teal-600 dark:bg-teal-500 dark:border-teal-500 dark:text-gray-950'
            : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-900 dark:hover:text-white'
        "
      >
        {{ t('channelSuggestions.filterSameTopic') || 'Same Topic' }}
      </button>

      <button
        type="button"
        @click="toggleFilter('country')"
        class="px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        :class="
          filterSameCountry
            ? 'bg-teal-600 text-white border-teal-600 dark:bg-teal-500 dark:border-teal-500 dark:text-gray-950'
            : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-900 dark:hover:text-white'
        "
      >
        {{ t('channelSuggestions.filterSameCountry') || 'Same Country' }}
      </button>

      <button
        type="button"
        @click="toggleFilter('rv')"
        class="px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        :class="
          filterHighReadValue
            ? 'bg-teal-600 text-white border-teal-600 dark:bg-teal-500 dark:border-teal-500 dark:text-gray-950'
            : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-900 dark:hover:text-white'
        "
      >
        {{ t('channelSuggestions.filterHighReadValue') || 'High Read Value' }}
      </button>

      <button
        type="button"
        @click="toggleFilter('saved')"
        class="px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        :class="
          filterExcludeSaved
            ? 'bg-teal-600 text-white border-teal-600 dark:bg-teal-500 dark:border-teal-500 dark:text-gray-950'
            : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-900 dark:hover:text-white'
        "
      >
        {{ t('channelSuggestions.filterHideSaved') || 'Hide Saved' }}
      </button>

      <button
        v-if="forwardLinksTotal > 0"
        type="button"
        @click="toggleFilter('fwd')"
        class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        :class="
          filterForwardLinkedOnly
            ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-indigo-500 dark:border-indigo-500 dark:text-white'
            : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-900 dark:hover:text-white'
        "
        :title="t('channelSuggestions.filterForwardLinkedTooltip') || 'Show only channels connected via forwards or fto'"
      >
        <GitFork class="w-3 h-3 shrink-0" />
        <span>{{ t('channelSuggestions.filterForwardLinked') || 'Forward Graph' }}</span>
      </button>
    </div>

    <!-- STATE 1: Indexing / Loading Skeleton with Live Progress -->
    <div v-if="status === 'indexing' || (status === 'querying' && !queryResult)" class="mt-3 space-y-2.5">
      <div v-if="status === 'indexing'" class="space-y-1.5">
        <div class="flex items-center justify-between gap-2 text-[11px] text-gray-500 dark:text-gray-400">
          <span class="truncate">{{ indexingStatusText }}</span>
          <span
            v-if="indexProgress.percent > 0 && indexProgress.phase !== 'ready'"
            class="font-mono tabular-nums font-semibold text-teal-700 dark:text-teal-400 shrink-0"
          >
            {{ indexProgress.percent }}%
          </span>
        </div>
        <div class="h-1.5 w-full rounded-full bg-gray-100 dark:bg-gray-700/80 overflow-hidden">
          <div
            v-if="indexProgress.percent > 0 && indexProgress.phase !== 'ready'"
            class="h-full rounded-full bg-teal-500 dark:bg-teal-400 transition-all duration-150 ease-out"
            :style="{ width: `${Math.max(4, Math.min(100, indexProgress.percent))}%` }"
          ></div>
          <div
            v-else
            class="h-full w-1/3 rounded-full bg-teal-500/70 dark:bg-teal-400/70 animate-pulse"
          ></div>
        </div>
      </div>
      <div class="divide-y divide-gray-100 dark:divide-gray-700/70">
        <div
          v-for="idx in skeletonCount"
          :key="idx"
          class="py-2.5 flex items-center gap-2.5 animate-pulse"
        >
          <div class="w-4 h-3 rounded bg-gray-200 dark:bg-gray-700 shrink-0"></div>
          <div class="w-7 h-7 rounded-full bg-gray-200 dark:bg-gray-700 shrink-0"></div>
          <div class="flex-1 min-w-0 space-y-1.5">
            <div class="h-3 w-32 rounded bg-gray-200 dark:bg-gray-700"></div>
            <div class="h-2.5 w-44 rounded bg-gray-100 dark:bg-gray-700/70"></div>
          </div>
          <div class="w-10 h-3 rounded bg-gray-200 dark:bg-gray-700 shrink-0"></div>
        </div>
      </div>
    </div>

    <!-- STATE 2: Empty Types Cache -->
    <div v-else-if="status === 'cache_empty'" class="mt-4 py-5 text-center space-y-2.5">
      <p class="text-xs font-semibold text-gray-800 dark:text-gray-200">
        {{ t('channelSuggestions.cacheEmptyTitle') || 'Types classification cache is empty' }}
      </p>
      <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed max-w-xs mx-auto">
        {{
          t('channelSuggestions.cacheEmptyHint') ||
            'Open the Types tab once to sync the local channel classification dataset for instant similarity matching.'
        }}
      </p>
      <button
        type="button"
        @click="emit('open-types')"
        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
      >
        <span>{{ t('channelSuggestions.openTypesBtn') || 'Open Types Tab' }}</span>
        <ArrowUpRight class="w-3.5 h-3.5" />
      </button>
    </div>

    <!-- STATE 3: Target Not Found in Types Cache -->
    <div v-else-if="status === 'not_found'" class="mt-4 py-4 space-y-3">
      <div class="text-center space-y-1">
        <p class="text-xs font-semibold text-gray-800 dark:text-gray-200">
          {{
            t('channelSuggestions.notFoundTitle', { channel: activeTarget }) ||
              `@${activeTarget} is not in the Types cache`
          }}
        </p>
        <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
          {{
            t('channelSuggestions.notFoundHint') ||
              'Search any classified channel handle below to find similar peers.'
          }}
        </p>
      </div>

      <form v-if="!isLookupOpen" @submit.prevent="submitManualTarget()" class="space-y-1.5">
        <div class="relative flex items-center gap-1.5">
          <div class="relative flex-1 min-w-0">
            <Search class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <input
              v-model="lookupQuery"
              @input="handleLookupInput"
              type="text"
              :placeholder="t('channelSuggestions.lookupPlaceholder') || 'Enter @channel handle...'"
              class="w-full pl-8 pr-3 py-1.5 text-xs bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
            />
          </div>
          <button
            type="submit"
            :disabled="!lookupQuery.trim()"
            class="px-3 py-1.5 text-xs font-semibold rounded-xl bg-teal-600 hover:bg-teal-700 text-white disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {{ t('channelSuggestions.compareBtn') || 'Compare' }}
          </button>
        </div>
        <div
          v-if="lookupSuggestions.length > 0"
          class="rounded-xl border border-gray-200/80 dark:border-gray-700/80 bg-white dark:bg-gray-900 divide-y divide-gray-100 dark:divide-gray-800 max-h-40 overflow-y-auto"
        >
          <button
            v-for="s in lookupSuggestions"
            :key="s.channel"
            type="button"
            @click="submitManualTarget(s.channel)"
            class="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors cursor-pointer"
          >
            <span class="text-xs font-semibold text-gray-900 dark:text-gray-100 truncate">
              @{{ s.channel }}
            </span>
            <span class="text-[11px] text-gray-500 dark:text-gray-400 whitespace-nowrap shrink-0">
              {{ formatTopicLabel(s.topic) }} · {{ formatCountryLabel(s.country) }}
            </span>
          </button>
        </div>
      </form>
    </div>

    <!-- STATE 4: Error Recovery -->
    <div v-else-if="status === 'error'" class="mt-4 py-5 text-center space-y-2.5">
      <p class="text-xs text-rose-600 dark:text-rose-400">{{ errorMessage }}</p>
      <button
        type="button"
        @click="executeQuery({ bypassCache: true })"
        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700 text-xs font-semibold text-gray-700 dark:text-gray-200 transition-colors cursor-pointer"
      >
        <RefreshCw class="w-3.5 h-3.5" />
        <span>{{ t('channelSuggestions.retryBtn') || 'Retry' }}</span>
      </button>
    </div>

    <!-- STATE 5: Populated Results (or Filtered Empty) -->
    <div v-else-if="queryResult && status === 'ready'" class="mt-3">
      <!-- Filtered Empty -->
      <div v-if="queryResult.results.length === 0" class="py-6 text-center space-y-2.5">
        <p class="text-xs text-gray-500 dark:text-gray-400">
          {{
            hasActiveFilters
              ? (t('channelSuggestions.filteredEmpty') || 'No similar channels match the active filters.')
              : (t('channelSuggestions.noResults') || 'No similar channels found.')
          }}
        </p>
        <button
          v-if="hasActiveFilters"
          type="button"
          @click="resetFilters"
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700 text-xs font-semibold text-gray-700 dark:text-gray-200 transition-colors cursor-pointer whitespace-nowrap"
        >
          <RotateCcw class="w-3.5 h-3.5" />
          <span>{{ t('channelSuggestions.resetFilters') || 'Reset Filters' }}</span>
        </button>
      </div>

      <!-- Ranked List -->
      <div v-else class="divide-y divide-gray-100 dark:divide-gray-700/70">
        <div
          v-for="(hit, idx) in queryResult.results"
          :key="hit.channel"
          class="py-2.5 -mx-2 px-2 rounded-xl hover:bg-gray-50/90 dark:hover:bg-gray-700/40 transition-colors group"
        >
          <div class="flex items-start gap-2.5">
            <!-- Rank -->
            <span
              class="w-4 pt-1 text-[11px] font-mono font-semibold tabular-nums text-gray-400 dark:text-gray-500 text-right shrink-0 select-none"
            >
              {{ idx + 1 }}
            </span>

            <!-- Avatar with clean monogram fallback -->
            <button
              type="button"
              @click="handleExploreHit(hit)"
              class="relative w-7 h-7 rounded-full shrink-0 mt-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              :title="t('channelSuggestions.actionExplore') || 'Open in Explorer'"
            >
              <img
                v-if="!isAvatarBroken(hit.channel)"
                :src="getChannelAvatarSrc(hit.channel)"
                :alt="`@${hit.channel}`"
                referrerpolicy="no-referrer"
                @error="handleAvatarError(hit.channel)"
                class="w-7 h-7 rounded-full object-cover border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-700"
              />
              <span
                v-else
                class="w-7 h-7 rounded-full bg-gray-100 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 flex items-center justify-center text-[11px] font-bold uppercase"
              >
                {{ hit.channel.charAt(0) }}
              </span>
            </button>

            <!-- Handle, Unboxed Metadata, Match Bar & Sub-Scores -->
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-2">
                <button
                  type="button"
                  @click="handleExploreHit(hit)"
                  class="text-xs font-semibold text-gray-900 dark:text-gray-100 hover:text-teal-600 dark:hover:text-teal-400 hover:underline truncate text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 rounded"
                  :title="`@${hit.channel}`"
                >
                  @{{ hit.channel }}
                </button>

                <span
                  class="text-xs font-mono font-bold tabular-nums shrink-0"
                  :class="
                    hit.score >= 0.9
                      ? 'text-teal-700 dark:text-teal-400'
                      : hit.score >= 0.78
                        ? 'text-indigo-700 dark:text-indigo-400'
                        : 'text-gray-700 dark:text-gray-300'
                  "
                  :title="`${t('channelSuggestions.scoreLabel') || 'Similarity'}: ${(hit.score * 100).toFixed(1)}%`"
                >
                  {{ (hit.score * 100).toFixed(1) }}%
                </span>
              </div>

              <!-- Unboxed Primary Metadata (Topic · Country · RV · Forward Graph Cue) -->
              <div class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-gray-500 dark:text-gray-400">
                <span>{{ formatTopicLabel(hit.metadata.topic) }}</span>
                <span aria-hidden="true">·</span>
                <span>{{ formatCountryLabel(hit.metadata.country) }}</span>
                <template v-if="hit.metadata.hasReadValue && hit.metadata.readValueScore !== null">
                  <span aria-hidden="true">·</span>
                  <span class="font-mono tabular-nums">
                    {{ t('channelSuggestions.rvShort') || 'RV' }} {{ hit.metadata.readValueScore.toFixed(2) }}
                  </span>
                </template>
                <template v-if="hit.graphRelation">
                  <span aria-hidden="true">·</span>
                  <span class="font-medium text-indigo-600 dark:text-indigo-400">
                    {{ getGraphRelationLabel(hit.graphRelation) }}
                  </span>
                </template>
              </div>

              <!-- Hairline Match Bar + Detailed Breakdown (Drawer variant or subtle inline on Sidebar) -->
              <div class="mt-1.5 flex items-center gap-2">
                <div class="flex-1 h-1 rounded-full bg-gray-100 dark:bg-gray-700/80 overflow-hidden">
                  <div
                    class="h-full rounded-full transition-opacity"
                    :class="
                      hit.score >= 0.9
                        ? 'bg-teal-500 dark:bg-teal-400'
                        : 'bg-indigo-500 dark:bg-indigo-400'
                    "
                    :style="{ width: `${Math.max(8, Math.round(hit.score * 100))}%` }"
                  ></div>
                </div>
              </div>

              <!-- Sub-score transparency & Quick Actions Row -->
              <div class="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-1.5 text-[10px] font-mono tabular-nums text-gray-400 dark:text-gray-500">
                  <span>{{ t('channelSuggestions.dimTopic') || 'T' }} {{ Math.round(hit.breakdown.topic * 100) }}%</span>
                  <span aria-hidden="true">·</span>
                  <span>{{ t('channelSuggestions.dimRegion') || 'R' }} {{ Math.round(hit.breakdown.country * 100) }}%</span>
                  <template v-if="hit.breakdown.readValue !== null && !isCompact">
                    <span aria-hidden="true">·</span>
                    <span>{{ t('channelSuggestions.dimQuality') || 'Q' }} {{ Math.round(hit.breakdown.readValue * 100) }}%</span>
                  </template>
                </div>

                <!-- 3 Confirmed Quick Actions -->
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    @click="handlePivotToChannel(hit.channel)"
                    class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-gray-500 dark:text-gray-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    :title="t('channelSuggestions.actionSimilar') || 'Find channels similar to this result'"
                  >
                    <Waypoints class="w-3 h-3 shrink-0" />
                    <span v-if="!isCompact">{{ t('channelSuggestions.actionSimilarShort') || 'Similar' }}</span>
                  </button>

                  <button
                    type="button"
                    @click="handleAddToListenHit(hit)"
                    :disabled="isChannelSaved(hit.channel)"
                    class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                    :class="
                      isChannelSaved(hit.channel)
                        ? 'text-emerald-700 dark:text-emerald-400 cursor-default'
                        : 'text-gray-500 dark:text-gray-400 hover:text-teal-700 dark:hover:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/50 cursor-pointer'
                    "
                    :title="
                      isChannelSaved(hit.channel)
                        ? (t('channelSuggestions.actionSaved') || 'Already in Listen directory')
                        : (t('channelSuggestions.actionAddListen') || 'Add to Listen directory')
                    "
                  >
                    <BookmarkCheck v-if="isChannelSaved(hit.channel)" class="w-3 h-3 shrink-0" />
                    <BookmarkPlus v-else class="w-3 h-3 shrink-0" />
                    <span v-if="!isCompact || isChannelSaved(hit.channel)">
                      {{
                        isChannelSaved(hit.channel)
                          ? (t('channelSuggestions.actionSavedShort') || 'Saved')
                          : (t('channelSuggestions.actionListenShort') || 'Listen')
                      }}
                    </span>
                  </button>

                  <button
                    type="button"
                    @click="handleExploreHit(hit)"
                    class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-gray-500 dark:text-gray-400 hover:text-teal-700 dark:hover:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                    :title="t('channelSuggestions.actionExplore') || 'Open in Explorer'"
                  >
                    <ArrowUpRight class="w-3.5 h-3.5 shrink-0" />
                    <span v-if="!isCompact">{{ t('channelSuggestions.actionExploreShort') || 'Explore' }}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Quiet Footer Summary (Real Count Only, Zero Fake Telemetry) -->
      <div class="mt-2.5 pt-2 border-t border-gray-100 dark:border-gray-700/70 flex items-center justify-between gap-2 text-[11px] text-gray-400 dark:text-gray-500">
        <span class="font-mono tabular-nums">
          {{
            t('channelSuggestions.comparedSummary', {
              shown: queryResult.results.length,
              pool: queryResult.candidatePoolCount.toLocaleString(),
            }) || `Top ${queryResult.results.length} of ${queryResult.candidatePoolCount.toLocaleString()} channels`
          }}
        </span>
        <span v-if="isLoadingForwardGraph" class="text-[10px] text-gray-400 dark:text-gray-500">
          {{ t('channelSuggestions.checkingForwardGraph') || 'Checking forward graph...' }}
        </span>
        <span
          v-else-if="queryResult.fromCache"
          class="text-[10px] text-gray-400 dark:text-gray-500 font-mono"
        >
          {{ t('channelSuggestions.cachedBadge') || 'IndexedDB cache' }}
        </span>
      </div>
    </div>
  </section>
</template>
