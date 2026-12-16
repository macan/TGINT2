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
  MessagesSquare,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Waypoints,
  X,
} from "lucide-vue-next";
import type { ListenItem } from "../types";
import {
  ChannelSimilarityApiError,
  DEFAULT_CHANNEL_SIMILARITY_WEIGHTS,
  fetchChannelForwardGraphLightweight,
  formatSimilarityRegionLabel,
  formatSimilaritySentimentLabel,
  formatSimilarityTopicLabel,
  getSimilarityAvatarCandidates,
  normalizeChannelSimilarityKey,
  searchSimilarChannelsByChannel,
  type ChannelClassificationProfile,
  type ChannelSimilarityByChannelParams,
  type ChannelSimilarityByChannelResponse,
  type ChannelSimilarityHit,
  type ChannelSimilarityWeights,
  type ForwardGraphInput,
  type GraphRelation,
} from "../utils/remoteChannelSimilarity";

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

const normalizeHandle = (raw?: string | null): string =>
  normalizeChannelSimilarityKey(raw || "").toLowerCase();

const cleanHandleDisplay = (raw?: string | null): string =>
  normalizeChannelSimilarityKey(raw || "");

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

// Server-side & client-side filter controls
const filterSameTopic = ref(false);
const filterSameCountry = ref(false);
const filterHighReadValue = ref(false);
const filterInListenOnly = ref(false);
const filterHasLinkedGroup = ref(false);
const filterExcludeSaved = ref(false);
const filterForwardLinkedOnly = ref(false);

// Optional Hellinger weight & threshold tuning drawer
const isTuningOpen = ref(false);
const minScoreThreshold = ref(0);
const weights = ref<ChannelSimilarityWeights>({ ...DEFAULT_CHANNEL_SIMILARITY_WEIGHTS });

const status = ref<"idle" | "querying" | "ready" | "not_found" | "error">("idle");
const errorMessage = ref<string>("");
const apiResponse = ref<ChannelSimilarityByChannelResponse | null>(null);
const lastKnownTargetProfile = ref<ChannelClassificationProfile | null>(null);

// Optional forward graph enrichment
const resolvedForwardGraph = ref<ForwardGraphInput | null>(null);
const isLoadingForwardGraph = ref(false);
const avatarFallbackStage = ref<Record<string, number>>({});

// Inline target lookup box
const isLookupOpen = ref(false);
const lookupQuery = ref("");

// Request sequencing & abort controllers
let querySeq = 0;
let queryAbortController: AbortController | null = null;
let forwardGraphAbortController: AbortController | null = null;
let tuningDebounceTimer: ReturnType<typeof setTimeout> | null = null;

const hostTargetClean = computed(() => cleanHandleDisplay(props.targetChannel));
const isPivoted = computed(
  () =>
    pivotHistory.value.length > 0 ||
    (Boolean(hostTargetClean.value) &&
      normalizeHandle(activeTarget.value) !== normalizeHandle(hostTargetClean.value))
);

const isCustomWeightsActive = computed(() => {
  const w = weights.value;
  const d = DEFAULT_CHANNEL_SIMILARITY_WEIGHTS;
  return (
    Math.abs(w.topic - d.topic) > 0.001 ||
    Math.abs(w.region - d.region) > 0.001 ||
    Math.abs(w.read_value - d.read_value) > 0.001 ||
    Math.abs(w.domestic - d.domestic) > 0.001 ||
    Math.abs(w.sentiment - d.sentiment) > 0.001 ||
    minScoreThreshold.value > 0
  );
});

const hasActiveFilters = computed(
  () =>
    filterSameTopic.value ||
    filterSameCountry.value ||
    filterHighReadValue.value ||
    filterInListenOnly.value ||
    filterHasLinkedGroup.value ||
    filterExcludeSaved.value ||
    filterForwardLinkedOnly.value ||
    minScoreThreshold.value > 0
);

const activeTargetProfile = computed<ChannelClassificationProfile | null>(
  () => apiResponse.value?.query || lastKnownTargetProfile.value
);

// Normalized forward graph sets for O(1) lookup
const forwardSets = computed(() => {
  const fg = resolvedForwardGraph.value;
  const fwd = new Set<string>();
  const fto = new Set<string>();
  if (fg) {
    for (const h of fg.forwards || []) {
      const n = normalizeHandle(h);
      if (n) fwd.add(n);
    }
    for (const h of fg.fto || []) {
      const n = normalizeHandle(h);
      if (n) fto.add(n);
    }
  }
  return { fwd, fto };
});

const forwardLinksTotal = computed(() => {
  const merged = new Set<string>([...forwardSets.value.fwd, ...forwardSets.value.fto]);
  return merged.size;
});

const getGraphRelation = (channel: string): GraphRelation => {
  const key = normalizeHandle(channel);
  if (!key) return null;
  const inFwd = forwardSets.value.fwd.has(key);
  const inFto = forwardSets.value.fto.has(key);
  if (inFwd && inFto) return "mutual";
  if (inFwd) return "forwards_from";
  if (inFto) return "forwards_to";
  return null;
};

const getGraphRelationLabel = (rel: GraphRelation): string => {
  if (rel === "mutual") return t("channelSuggestions.relationMutual") || "Mutual fwd";
  if (rel === "forwards_from") return t("channelSuggestions.relationForwardsFrom") || "Forwards from";
  if (rel === "forwards_to") return t("channelSuggestions.relationForwardsTo") || "Forwards to";
  return "";
};

// Displayed results after optional client-side Hide Saved & Forward Graph filtering
interface DisplayHit extends ChannelSimilarityHit {
  graphRelation: GraphRelation;
}

const displayedHits = computed<DisplayHit[]>(() => {
  const raw = apiResponse.value?.results || [];
  const out: DisplayHit[] = [];
  for (const hit of raw) {
    if (filterExcludeSaved.value && isChannelSaved(hit.channel_key)) {
      continue;
    }
    const rel = getGraphRelation(hit.channel_key);
    if (filterForwardLinkedOnly.value && forwardLinksTotal.value > 0 && !rel) {
      continue;
    }
    out.push({
      ...hit,
      graphRelation: rel,
    });
    if (out.length >= topK.value) break;
  }
  return out;
});

const getChannelAvatarSrc = (hit: ChannelSimilarityHit): string => {
  const key = hit.channel_key.toLowerCase();
  const stage = avatarFallbackStage.value[key] || 0;
  const candidates = getSimilarityAvatarCandidates(hit);
  return candidates[stage] || "";
};

const handleAvatarError = (hit: ChannelSimilarityHit) => {
  const key = hit.channel_key.toLowerCase();
  const current = avatarFallbackStage.value[key] || 0;
  avatarFallbackStage.value = {
    ...avatarFallbackStage.value,
    [key]: current + 1,
  };
};

const isAvatarBroken = (hit: ChannelSimilarityHit): boolean => {
  const key = hit.channel_key.toLowerCase();
  const stage = avatarFallbackStage.value[key] || 0;
  return stage >= getSimilarityAvatarCandidates(hit).length;
};

const formatHitDisplayName = (hit: ChannelSimilarityHit): string => {
  const dn = (hit.display_name || "").trim();
  if (dn && dn.toLowerCase() !== hit.channel_key.toLowerCase()) {
    return dn;
  }
  return `@${hit.channel_key}`;
};

const buildRequestParams = (): ChannelSimilarityByChannelParams => {
  const profile = activeTargetProfile.value;
  const needOverfetch =
    filterExcludeSaved.value || (filterForwardLinkedOnly.value && forwardLinksTotal.value > 0);
  const requestedTopK = filterForwardLinkedOnly.value && forwardLinksTotal.value > 0
    ? Math.min(200, Math.max(100, topK.value * 5))
    : needOverfetch
      ? Math.min(200, topK.value + Math.min(savedListenHandlesSet.value.size, 60) + 12)
      : topK.value;

  const params: ChannelSimilarityByChannelParams = {
    top_k: requestedTopK,
    min_score: minScoreThreshold.value > 0 ? minScoreThreshold.value : undefined,
    in_listen_only: filterInListenOnly.value || undefined,
    has_linked_group: filterHasLinkedGroup.value || undefined,
    min_read_value: filterHighReadValue.value ? 2.0 : undefined,
  };

  if (filterSameTopic.value && profile?.topic && profile.topic !== "none" && profile.topic !== "unknown") {
    params.topic = profile.topic;
  }
  if (
    filterSameCountry.value &&
    profile?.target_country &&
    profile.target_country !== "none" &&
    profile.target_country !== "unknown"
  ) {
    params.region = profile.target_country;
  }

  const w = weights.value;
  const d = DEFAULT_CHANNEL_SIMILARITY_WEIGHTS;
  if (
    Math.abs(w.topic - d.topic) > 0.001 ||
    Math.abs(w.region - d.region) > 0.001 ||
    Math.abs(w.read_value - d.read_value) > 0.001 ||
    Math.abs(w.domestic - d.domestic) > 0.001 ||
    Math.abs(w.sentiment - d.sentiment) > 0.001
  ) {
    params.w_topic = w.topic;
    params.w_region = w.region;
    params.w_read_value = w.read_value;
    params.w_domestic = w.domestic;
    params.w_sentiment = w.sentiment;
  }

  return params;
};

async function executeQuery(options?: { bypassCache?: boolean; silent?: boolean }) {
  const target = cleanHandleDisplay(activeTarget.value);
  if (!target) {
    status.value = "idle";
    apiResponse.value = null;
    return;
  }

  if (queryAbortController) {
    queryAbortController.abort();
    queryAbortController = null;
  }

  const reqId = ++querySeq;
  const controller = new AbortController();
  queryAbortController = controller;

  if (!options?.silent) {
    status.value = "querying";
    errorMessage.value = "";
  }

  try {
    const res = await searchSimilarChannelsByChannel(target, buildRequestParams(), {
      signal: controller.signal,
      bypassCache: options?.bypassCache,
    });
    if (reqId !== querySeq || controller.signal.aborted) return;

    apiResponse.value = res;
    if (res.query) {
      lastKnownTargetProfile.value = res.query;
    }
    status.value = "ready";
  } catch (err: any) {
    if (reqId !== querySeq || err?.name === "AbortError") return;
    if (err instanceof ChannelSimilarityApiError && err.status === 404) {
      apiResponse.value = null;
      lastKnownTargetProfile.value = null;
      status.value = "not_found";
      return;
    }
    errorMessage.value =
      err?.message || t("channelSuggestions.errorFallback") || "Unable to fetch similar channels.";
    status.value = "error";
  } finally {
    if (queryAbortController === controller) {
      queryAbortController = null;
    }
  }
}

async function loadTargetAndForwardGraph(target: string) {
  if (forwardGraphAbortController) {
    forwardGraphAbortController.abort();
    forwardGraphAbortController = null;
  }

  const clean = cleanHandleDisplay(target);
  if (!clean) {
    resolvedForwardGraph.value = null;
    apiResponse.value = null;
    lastKnownTargetProfile.value = null;
    status.value = "idle";
    return;
  }

  // Use host forwardGraph if provided by Explorer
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

  resolvedForwardGraph.value = null;
  const queryPromise = executeQuery();

  // Lightweight background forward-graph enrichment for peer relation cues
  const controller = new AbortController();
  forwardGraphAbortController = controller;
  const targetNorm = normalizeHandle(clean);
  isLoadingForwardGraph.value = true;

  const fgPromise = fetchChannelForwardGraphLightweight(clean, controller.signal)
    .then((fg) => {
      if (controller.signal.aborted || normalizeHandle(activeTarget.value) !== targetNorm) return;
      resolvedForwardGraph.value = fg;
    })
    .finally(() => {
      if (forwardGraphAbortController === controller) {
        forwardGraphAbortController = null;
      }
      if (normalizeHandle(activeTarget.value) === targetNorm) {
        isLoadingForwardGraph.value = false;
      }
    });

  await Promise.all([queryPromise, fgPromise]);
}

// Actions
const selectTopK = (k: TopKOption) => {
  if (topK.value === k) return;
  topK.value = k;
  void executeQuery();
};

const toggleFilter = (which: "topic" | "country" | "rv" | "listen" | "group" | "saved" | "fwd") => {
  if (which === "topic") filterSameTopic.value = !filterSameTopic.value;
  else if (which === "country") filterSameCountry.value = !filterSameCountry.value;
  else if (which === "rv") filterHighReadValue.value = !filterHighReadValue.value;
  else if (which === "listen") filterInListenOnly.value = !filterInListenOnly.value;
  else if (which === "group") filterHasLinkedGroup.value = !filterHasLinkedGroup.value;
  else if (which === "saved") filterExcludeSaved.value = !filterExcludeSaved.value;
  else if (which === "fwd") filterForwardLinkedOnly.value = !filterForwardLinkedOnly.value;
  void executeQuery();
};

const scheduleTuningRequery = () => {
  if (tuningDebounceTimer) clearTimeout(tuningDebounceTimer);
  tuningDebounceTimer = setTimeout(() => {
    void executeQuery();
  }, 220);
};

const resetWeightsAndThreshold = () => {
  minScoreThreshold.value = 0;
  weights.value = { ...DEFAULT_CHANNEL_SIMILARITY_WEIGHTS };
  void executeQuery();
};

const resetFilters = () => {
  filterSameTopic.value = false;
  filterSameCountry.value = false;
  filterHighReadValue.value = false;
  filterInListenOnly.value = false;
  filterHasLinkedGroup.value = false;
  filterExcludeSaved.value = false;
  filterForwardLinkedOnly.value = false;
  minScoreThreshold.value = 0;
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
  filterSameTopic.value = false;
  filterSameCountry.value = false;
  isLookupOpen.value = false;
  lookupQuery.value = "";
  lastKnownTargetProfile.value = null;
  activeTarget.value = next;
  emit("pivot-channel", next);
  void loadTargetAndForwardGraph(next);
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
  filterSameTopic.value = false;
  filterSameCountry.value = false;
  lastKnownTargetProfile.value = null;
  activeTarget.value = prevTarget;
  void loadTargetAndForwardGraph(prevTarget);
};

const handleResetToHostTarget = () => {
  const host = hostTargetClean.value;
  if (!host) return;
  pivotHistory.value = [];
  filterForwardLinkedOnly.value = false;
  filterSameTopic.value = false;
  filterSameCountry.value = false;
  lastKnownTargetProfile.value = null;
  activeTarget.value = host;
  void loadTargetAndForwardGraph(host);
};

const handleExploreHit = (hit: ChannelSimilarityHit) => {
  emit("explore-channel", hit.channel_key);
};

const handleAddToListenHit = (hit: ChannelSimilarityHit) => {
  if (isChannelSaved(hit.channel_key)) return;
  emit("add-to-listen", {
    name: (hit.display_name || "").trim() || hit.channel_key,
    username: hit.channel_key,
  });
};

const openManualLookup = () => {
  isLookupOpen.value = !isLookupOpen.value;
  if (!isLookupOpen.value) {
    lookupQuery.value = "";
  }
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
    filterSameTopic.value = false;
    filterSameCountry.value = false;
    isLookupOpen.value = false;
    lookupQuery.value = "";
    lastKnownTargetProfile.value = null;
    activeTarget.value = clean;
    if (clean) {
      void loadTargetAndForwardGraph(clean);
    } else {
      apiResponse.value = null;
      status.value = "idle";
    }
  },
  { immediate: true }
);

// Sync forwardGraph when Explorer finishes loading forwards / fto for active host channel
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
  if (tuningDebounceTimer) clearTimeout(tuningDebounceTimer);
  if (queryAbortController) queryAbortController.abort();
  if (forwardGraphAbortController) forwardGraphAbortController.abort();
});

const skeletonCount = computed(() => (props.variant === "sidebar" ? 5 : 6));
const isCompact = computed(() => props.variant === "sidebar");

const normalizedWeightPercent = (key: keyof ChannelSimilarityWeights): number => {
  const w = weights.value;
  const sum = w.topic + w.region + w.read_value + w.domestic + w.sentiment;
  if (sum <= 0) return 0;
  return Math.round((w[key] / sum) * 100);
};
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

        <!-- Weights & Threshold Tuner Toggle -->
        <button
          type="button"
          @click="isTuningOpen = !isTuningOpen"
          class="p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          :class="
            isTuningOpen || isCustomWeightsActive
              ? 'bg-teal-50 dark:bg-teal-950/50 border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300'
              : 'border-transparent text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700/70'
          "
          :title="t('channelSuggestions.tuneWeightsTooltip') || 'Adjust similarity weights & threshold'"
        >
          <SlidersHorizontal class="w-3.5 h-3.5" />
        </button>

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

    <!-- Pivot Back-Navigation Bar -->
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

    <!-- Manual Target Lookup Input -->
    <div v-if="isLookupOpen" class="mt-2.5">
      <form @submit.prevent="submitManualTarget()" class="relative flex items-center gap-1.5">
        <div class="relative flex-1 min-w-0">
          <Search class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            v-model="lookupQuery"
            type="text"
            :placeholder="t('channelSuggestions.lookupPlaceholder') || 'Enter @channel handle or t.me link...'"
            class="w-full pl-8 pr-7 py-1.5 text-xs bg-gray-50 dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
          />
          <button
            v-if="lookupQuery"
            type="button"
            @click="lookupQuery = ''"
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
    </div>

    <!-- Expandable Weights & Min-Score Tuner -->
    <div
      v-if="isTuningOpen"
      class="mt-2.5 p-3 rounded-xl bg-gray-50/90 dark:bg-gray-900/50 border border-gray-200/70 dark:border-gray-700/70 space-y-2.5"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-semibold text-gray-700 dark:text-gray-200">
          {{ t('channelSuggestions.weightsTitle') || 'Similarity Weights & Threshold' }}
        </span>
        <button
          v-if="isCustomWeightsActive"
          type="button"
          @click="resetWeightsAndThreshold"
          class="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
        >
          <RotateCcw class="w-3 h-3" />
          <span>{{ t('channelSuggestions.resetTarget') || 'Reset' }}</span>
        </button>
      </div>

      <!-- Min Score Threshold -->
      <div class="space-y-1">
        <div class="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400 tabular-nums">
          <span>{{ t('channelSuggestions.minScoreLabel') || 'Min Similarity' }}</span>
          <span class="font-mono font-semibold text-gray-800 dark:text-gray-200">
            {{ Math.round(minScoreThreshold * 100) }}%
          </span>
        </div>
        <input
          v-model.number="minScoreThreshold"
          @input="scheduleTuningRequery"
          type="range"
          min="0"
          max="0.95"
          step="0.05"
          class="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full appearance-none cursor-pointer accent-teal-600"
        />
      </div>

      <!-- 5-Axis Hellinger Weights -->
      <div class="grid grid-cols-1 gap-1.5 pt-1 border-t border-gray-200/60 dark:border-gray-700/60">
        <label
          v-for="axis in ([
            { key: 'topic', label: t('channelSuggestions.weightTopic') || 'Topic' },
            { key: 'region', label: t('channelSuggestions.weightRegion') || 'Region' },
            { key: 'read_value', label: t('channelSuggestions.weightReadValue') || 'Read Value' },
            { key: 'domestic', label: t('channelSuggestions.weightDomestic') || 'Domestic' },
            { key: 'sentiment', label: t('channelSuggestions.weightSentiment') || 'Sentiment' },
          ] as const)"
          :key="axis.key"
          class="flex items-center gap-2 text-[11px] text-gray-600 dark:text-gray-300"
        >
          <span class="w-16 shrink-0 truncate">{{ axis.label }}</span>
          <input
            v-model.number="weights[axis.key]"
            @input="scheduleTuningRequery"
            type="range"
            min="0"
            max="1"
            step="0.02"
            class="flex-1 h-1 bg-gray-200 dark:bg-gray-700 rounded-full appearance-none cursor-pointer accent-teal-600"
          />
          <span class="w-8 text-right font-mono tabular-nums text-[10px] text-gray-500 dark:text-gray-400 shrink-0">
            {{ normalizedWeightPercent(axis.key) }}%
          </span>
        </label>
      </div>
    </div>

    <!-- Active Target Context Line (Clean Unboxed Metadata) -->
    <div
      v-if="activeTargetProfile"
      class="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-gray-500 dark:text-gray-400"
    >
      <span class="font-semibold text-gray-800 dark:text-gray-200 truncate max-w-[160px]">
        @{{ activeTargetProfile.channel_key }}
      </span>
      <span aria-hidden="true">·</span>
      <span>{{ formatSimilarityTopicLabel(activeTargetProfile.topic) }}</span>
      <span aria-hidden="true">·</span>
      <span>{{ formatSimilarityRegionLabel(activeTargetProfile.target_country) }}</span>
      <template v-if="activeTargetProfile.read_value_score != null">
        <span aria-hidden="true">·</span>
        <span class="font-mono tabular-nums">
          {{ t('channelSuggestions.rvShort') || 'RV' }} {{ activeTargetProfile.read_value_score.toFixed(2) }}
        </span>
      </template>
      <template v-if="activeTargetProfile.sentiment">
        <span aria-hidden="true">·</span>
        <span>{{ formatSimilaritySentimentLabel(activeTargetProfile.sentiment) }}</span>
      </template>
      <template v-if="forwardLinksTotal > 0">
        <span aria-hidden="true">·</span>
        <span class="font-mono tabular-nums text-teal-700 dark:text-teal-400">
          {{ forwardLinksTotal }} {{ t('channelSuggestions.fwdLinksShort') || 'fwd' }}
        </span>
      </template>
    </div>

    <!-- Quick Filter Controls (Functional Buttons wired to tg-hots-mc API) -->
    <div
      v-if="status === 'ready' || (status === 'querying' && apiResponse)"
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
        @click="toggleFilter('listen')"
        class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        :class="
          filterInListenOnly
            ? 'bg-teal-600 text-white border-teal-600 dark:bg-teal-500 dark:border-teal-500 dark:text-gray-950'
            : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-900 dark:hover:text-white'
        "
      >
        <Radio class="w-3 h-3 shrink-0" />
        <span>{{ t('channelSuggestions.filterInListen') || 'In Listen' }}</span>
      </button>

      <button
        type="button"
        @click="toggleFilter('group')"
        class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        :class="
          filterHasLinkedGroup
            ? 'bg-teal-600 text-white border-teal-600 dark:bg-teal-500 dark:border-teal-500 dark:text-gray-950'
            : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-900 dark:hover:text-white'
        "
      >
        <MessagesSquare class="w-3 h-3 shrink-0" />
        <span>{{ t('channelSuggestions.filterLinkedGroup') || 'Linked Group' }}</span>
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

    <!-- STATE 1: Loading Skeleton -->
    <div v-if="status === 'querying' && !apiResponse" class="mt-3 divide-y divide-gray-100 dark:divide-gray-700/70">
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

    <!-- STATE 2: Target Not Found in Classification Index (404) -->
    <div v-else-if="status === 'not_found'" class="mt-4 py-4 space-y-3">
      <div class="text-center space-y-1">
        <p class="text-xs font-semibold text-gray-800 dark:text-gray-200">
          {{
            t('channelSuggestions.notFoundTitle', { channel: activeTarget }) ||
              `@${activeTarget} is not in the similarity index`
          }}
        </p>
        <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
          {{
            t('channelSuggestions.notFoundRemoteHint') ||
              'This channel has not been classified in the remote similarity index yet. Compare another classified handle below or explore custom profiles in Types.'
          }}
        </p>
      </div>

      <form v-if="!isLookupOpen" @submit.prevent="submitManualTarget()" class="relative flex items-center gap-1.5">
        <div class="relative flex-1 min-w-0">
          <Search class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            v-model="lookupQuery"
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
      </form>
    </div>

    <!-- STATE 3: Error Recovery -->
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

    <!-- STATE 4: Populated Results (or Filtered Empty) -->
    <div v-else-if="apiResponse && (status === 'ready' || status === 'querying')" class="mt-3">
      <!-- Subtle refreshing bar when re-querying with filters -->
      <div
        v-if="status === 'querying'"
        class="mb-2 h-0.5 w-full rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden"
      >
        <div class="h-full w-1/3 bg-teal-500 dark:bg-teal-400 animate-pulse rounded-full"></div>
      </div>

      <!-- Filtered Empty -->
      <div v-if="displayedHits.length === 0" class="py-6 text-center space-y-2.5">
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
      <div
        v-else
        :class="[
          'divide-y divide-gray-100 dark:divide-gray-700/70 transition-opacity',
          status === 'querying' ? 'opacity-65' : 'opacity-100',
        ]"
      >
        <div
          v-for="(hit, idx) in displayedHits"
          :key="hit.channel_key"
          class="py-2.5 -mx-2 px-2 rounded-xl hover:bg-gray-50/90 dark:hover:bg-gray-700/40 transition-colors group"
        >
          <div class="flex items-start gap-2.5">
            <!-- Rank -->
            <span
              class="w-4 pt-1 text-[11px] font-mono font-semibold tabular-nums text-gray-400 dark:text-gray-500 text-right shrink-0 select-none"
            >
              {{ idx + 1 }}
            </span>

            <!-- Avatar with profile URL + monogram fallback -->
            <button
              type="button"
              @click="handleExploreHit(hit)"
              class="relative w-7 h-7 rounded-full shrink-0 mt-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              :title="t('channelSuggestions.actionExplore') || 'Open in Explorer'"
            >
              <img
                v-if="!isAvatarBroken(hit)"
                :src="getChannelAvatarSrc(hit)"
                :alt="`@${hit.channel_key}`"
                referrerpolicy="no-referrer"
                @error="handleAvatarError(hit)"
                class="w-7 h-7 rounded-full object-cover border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-700"
              />
              <span
                v-else
                class="w-7 h-7 rounded-full bg-gray-100 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 flex items-center justify-center text-[11px] font-bold uppercase"
              >
                {{ hit.channel_key.charAt(0) }}
              </span>
            </button>

            <!-- Handle, Unboxed Metadata, Match Bar & 5-Dimension Breakdown -->
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-2">
                <button
                  type="button"
                  @click="handleExploreHit(hit)"
                  class="text-xs font-semibold text-gray-900 dark:text-gray-100 hover:text-teal-600 dark:hover:text-teal-400 hover:underline truncate text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 rounded"
                  :title="`${formatHitDisplayName(hit)} (@${hit.channel_key})`"
                >
                  {{ formatHitDisplayName(hit) }}
                </button>

                <span
                  class="text-xs font-mono font-bold tabular-nums shrink-0"
                  :class="
                    hit.similarity >= 0.9
                      ? 'text-teal-700 dark:text-teal-400'
                      : hit.similarity >= 0.78
                        ? 'text-indigo-700 dark:text-indigo-400'
                        : 'text-gray-700 dark:text-gray-300'
                  "
                  :title="`${t('channelSuggestions.scoreLabel') || 'Similarity'}: ${(hit.similarity * 100).toFixed(1)}%`"
                >
                  {{ (hit.similarity * 100).toFixed(1) }}%
                </span>
              </div>

              <!-- Unboxed Primary Metadata -->
              <div class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-gray-500 dark:text-gray-400">
                <template v-if="hit.display_name && hit.display_name.toLowerCase() !== hit.channel_key.toLowerCase()">
                  <span class="truncate max-w-[110px]">@{{ hit.channel_key }}</span>
                  <span aria-hidden="true">·</span>
                </template>
                <span>{{ formatSimilarityTopicLabel(hit.topic) }}</span>
                <span aria-hidden="true">·</span>
                <span>{{ formatSimilarityRegionLabel(hit.target_country) }}</span>
                <template v-if="hit.read_value_score != null">
                  <span aria-hidden="true">·</span>
                  <span class="font-mono tabular-nums">
                    {{ t('channelSuggestions.rvShort') || 'RV' }} {{ hit.read_value_score.toFixed(2) }}
                  </span>
                </template>
                <template v-if="hit.sentiment">
                  <span aria-hidden="true">·</span>
                  <span>{{ formatSimilaritySentimentLabel(hit.sentiment) }}</span>
                </template>
                <template v-if="hit.has_linked_group">
                  <span aria-hidden="true">·</span>
                  <span class="text-teal-700 dark:text-teal-400">
                    {{ t('channelSuggestions.groupTagShort') || 'Group' }}
                  </span>
                </template>
                <template v-if="hit.graphRelation">
                  <span aria-hidden="true">·</span>
                  <span class="font-medium text-indigo-600 dark:text-indigo-400">
                    {{ getGraphRelationLabel(hit.graphRelation) }}
                  </span>
                </template>
              </div>

              <!-- Hairline Match Bar -->
              <div class="mt-1.5 flex items-center gap-2">
                <div class="flex-1 h-1 rounded-full bg-gray-100 dark:bg-gray-700/80 overflow-hidden">
                  <div
                    class="h-full rounded-full transition-opacity"
                    :class="
                      hit.similarity >= 0.9
                        ? 'bg-teal-500 dark:bg-teal-400'
                        : 'bg-indigo-500 dark:bg-indigo-400'
                    "
                    :style="{ width: `${Math.max(8, Math.round(hit.similarity * 100))}%` }"
                  ></div>
                </div>
              </div>

              <!-- Per-Dimension Breakdown & Quick Actions Row -->
              <div class="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-1.5 text-[10px] font-mono tabular-nums text-gray-400 dark:text-gray-500">
                  <span v-if="hit.breakdown?.topic_sim != null">
                    {{ t('channelSuggestions.dimTopic') || 'T' }} {{ Math.round(hit.breakdown.topic_sim * 100) }}%
                  </span>
                  <template v-if="hit.breakdown?.region_sim != null">
                    <span aria-hidden="true">·</span>
                    <span>{{ t('channelSuggestions.dimRegion') || 'R' }} {{ Math.round(hit.breakdown.region_sim * 100) }}%</span>
                  </template>
                  <template v-if="hit.breakdown?.read_value_sim != null && !isCompact">
                    <span aria-hidden="true">·</span>
                    <span>{{ t('channelSuggestions.dimQuality') || 'Q' }} {{ Math.round(hit.breakdown.read_value_sim * 100) }}%</span>
                  </template>
                  <template v-if="hit.breakdown?.domestic_sim != null && !isCompact">
                    <span aria-hidden="true">·</span>
                    <span>{{ t('channelSuggestions.dimDomestic') || 'D' }} {{ Math.round(hit.breakdown.domestic_sim * 100) }}%</span>
                  </template>
                  <template v-if="hit.breakdown?.sentiment_sim != null && !isCompact">
                    <span aria-hidden="true">·</span>
                    <span>{{ t('channelSuggestions.dimSentiment') || 'S' }} {{ Math.round(hit.breakdown.sentiment_sim * 100) }}%</span>
                  </template>
                </div>

                <!-- 3 Quick Actions -->
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    @click="handlePivotToChannel(hit.channel_key)"
                    class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-gray-500 dark:text-gray-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    :title="t('channelSuggestions.actionSimilar') || 'Find channels similar to this result'"
                  >
                    <Waypoints class="w-3 h-3 shrink-0" />
                    <span v-if="!isCompact">{{ t('channelSuggestions.actionSimilarShort') || 'Similar' }}</span>
                  </button>

                  <button
                    type="button"
                    @click="handleAddToListenHit(hit)"
                    :disabled="isChannelSaved(hit.channel_key)"
                    class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                    :class="
                      isChannelSaved(hit.channel_key)
                        ? 'text-emerald-700 dark:text-emerald-400 cursor-default'
                        : 'text-gray-500 dark:text-gray-400 hover:text-teal-700 dark:hover:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/50 cursor-pointer'
                    "
                    :title="
                      isChannelSaved(hit.channel_key)
                        ? (t('channelSuggestions.actionSaved') || 'Already in Listen directory')
                        : (t('channelSuggestions.actionAddListen') || 'Add to Listen directory')
                    "
                  >
                    <BookmarkCheck v-if="isChannelSaved(hit.channel_key)" class="w-3 h-3 shrink-0" />
                    <BookmarkPlus v-else class="w-3 h-3 shrink-0" />
                    <span v-if="!isCompact || isChannelSaved(hit.channel_key)">
                      {{
                        isChannelSaved(hit.channel_key)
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

      <!-- Quiet Footer Summary -->
      <div class="mt-2.5 pt-2 border-t border-gray-100 dark:border-gray-700/70 flex items-center justify-between gap-2 text-[11px] text-gray-400 dark:text-gray-500">
        <span class="font-mono tabular-nums">
          {{
            t('channelSuggestions.comparedSummary', {
              shown: displayedHits.length,
              pool: (apiResponse.indexed_count || 0).toLocaleString(),
            }) || `Top ${displayedHits.length} of ${(apiResponse.indexed_count || 0).toLocaleString()} channels`
          }}
        </span>
        <span v-if="isLoadingForwardGraph" class="text-[10px] text-gray-400 dark:text-gray-500">
          {{ t('channelSuggestions.checkingForwardGraph') || 'Checking forward graph...' }}
        </span>
      </div>
    </div>
  </section>
</template>
