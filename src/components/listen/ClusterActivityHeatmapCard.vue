<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import {
  Flame,
  Eye,
  Radio,
  MessageSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Grid2x2,
  Loader2,
} from 'lucide-vue-next';
import { useI18n } from '../../i18n';
import type {
  HotPostItem,
  HotTopicCluster,
  HotsDateRange,
  HotsRemoteHeatmapMeta,
} from '../../utils/hotsEngine';
import {
  buildClusterHeatmapData,
  type HeatmapCell,
  type HeatmapClusterRow,
  type HeatmapMetric,
  type HeatmapWindowMode,
} from '../../utils/clusterHeatmapData';
import {
  type RemoteHotsTimescale,
  fetchRemoteTopicBucketPostsCached,
  getCachedRemoteTopicBucketPosts,
  getCachedRemoteTopicPosts,
  mapDateRangeToRemoteTimescale,
} from '../../utils/remoteHotsClient';

const props = withDefaults(
  defineProps<{
    topics: HotTopicCluster[];
    dateRange: HotsDateRange;
    dayKey?: string;
    isDark?: boolean;
    isComputing?: boolean;
    isRemote?: boolean;
    remoteHeatmap?: HotsRemoteHeatmapMeta | null;
  }>(),
  {
    dayKey: '',
    isDark: false,
    isComputing: false,
    isRemote: false,
    remoteHeatmap: null,
  }
);

const emit = defineEmits<{
  (e: 'inspect-topic', topic: HotTopicCluster): void;
}>();

const { t } = useI18n();

const activeMetric = ref<HeatmapMetric>('posts');
const windowMode = ref<HeatmapWindowMode>('range');
const maxClusters = ref<number>(12);
const isCollapsed = ref<boolean>(false);
const currentTimeTick = ref<number>(Date.now());
let currentTimeTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  currentTimeTimer = setInterval(() => {
    currentTimeTick.value = Date.now();
  }, 60_000);
});

// Cached topic/bucket posts in Remote mode (bucket fallback only needed when activity.top_posts is absent)
const loadedTopicPosts = ref<Record<string, HotPostItem[]>>({});
const loadedBucketPosts = ref<Record<string, HotPostItem[]>>({});
const bucketFetchStatus = ref<Record<string, 'loading' | 'loaded' | 'error'>>({});
let hoverFetchTimer: ReturnType<typeof setTimeout> | null = null;
let hoverSessionToken = 0;

function resolveRemoteTimescale(topic: HotTopicCluster): RemoteHotsTimescale {
  const ts = topic.remoteTimescale;
  if (ts === 'today' || ts === 'yesterday' || ts === '3d' || ts === '7d' || ts === '30d') {
    return ts;
  }
  return mapDateRangeToRemoteTimescale(props.dateRange);
}

function hydrateCachedRemoteTopics(topics: HotTopicCluster[]) {
  if (!props.isRemote || !Array.isArray(topics) || topics.length === 0) return;
  const nextPosts: Record<string, HotPostItem[]> = {};
  for (const topic of topics) {
    if (topic.remoteClusterId == null) continue;
    const cached = getCachedRemoteTopicPosts(
      resolveRemoteTimescale(topic),
      topic.remoteClusterId,
      topic.remoteRunId
    );
    if (cached && cached.posts.length > 0) {
      nextPosts[topic.id] = cached.posts;
    }
  }
  loadedTopicPosts.value = nextPosts;
  loadedBucketPosts.value = {};
  bucketFetchStatus.value = {};
}

onUnmounted(() => {
  if (currentTimeTimer) {
    clearInterval(currentTimeTimer);
    currentTimeTimer = null;
  }
  if (hoverFetchTimer) {
    clearTimeout(hoverFetchTimer);
    hoverFetchTimer = null;
  }
});

// Reset to active range mode whenever user switches the top-level date range
// (keeps 'yesterday' cleanly in range mode since yesterday is strictly outside last 24h)
watch(
  () => props.dateRange,
  (nextRange) => {
    if (nextRange === 'yesterday') {
      windowMode.value = 'range';
    } else if (windowMode.value === '24h' && nextRange !== 'today') {
      windowMode.value = 'range';
    }
  }
);

// Re-hydrate from shared in-memory cache whenever remote topics snapshot refreshes
watch(
  [() => props.topics, () => props.isRemote, () => props.remoteHeatmap],
  ([topics, isRemote]) => {
    if (hoverFetchTimer) {
      clearTimeout(hoverFetchTimer);
      hoverFetchTimer = null;
    }
    hoverSessionToken++;
    if (isRemote) {
      hydrateCachedRemoteTopics(topics || []);
    } else {
      loadedTopicPosts.value = {};
      loadedBucketPosts.value = {};
      bucketFetchStatus.value = {};
    }
  },
  { immediate: true }
);

const hasPrecomputedRemoteHeatmap = computed(() =>
  Boolean(
    props.remoteHeatmap &&
      Array.isArray(props.remoteHeatmap.labels) &&
      props.remoteHeatmap.labels.length > 0
  )
);

const canToggle24h = computed(
  () => !hasPrecomputedRemoteHeatmap.value && props.dateRange !== 'yesterday'
);

const matrix = computed(() => {
  void props.dayKey;
  return buildClusterHeatmapData(props.topics || [], props.dateRange, {
    metric: activeMetric.value,
    windowMode: canToggle24h.value ? windowMode.value : 'range',
    maxClusters: maxClusters.value,
    now: new Date(currentTimeTick.value),
    remoteHeatmap: props.remoteHeatmap,
    extraTopicPosts: props.isRemote ? loadedTopicPosts.value : undefined,
    extraBucketPosts: props.isRemote ? loadedBucketPosts.value : undefined,
  });
});

const showDayGroupHeader = computed(() => matrix.value.dayGroups.length > 1);

const activeRangeButtonLabel = computed(() => {
  switch (props.dateRange) {
    case 'today':
      return t('listen.hots.today') || 'Today';
    case 'yesterday':
      return t('listen.hots.yesterday') || 'Yesterday';
    case '3days':
      return t('listen.hots.last3Days') || 'Last 3 Days';
    case 'week':
      return t('listen.hots.lastWeek') || 'Last Week';
    default:
      return props.isRemote
        ? (t('listen.hots.last30Days') || '30 Days')
        : (t('listen.hots.allTime') || 'All Time');
  }
});

// Interactive hover & focus tooltip state (reactive to live matrix updates!)
const hoveredRowId = ref<string | null>(null);
const hoveredColIdx = ref<number | null>(null);
const hoveredCellRect = ref<DOMRect | null>(null);
const tooltipElRef = ref<HTMLElement | null>(null);
const tooltipPos = ref<{ x: number; y: number }>({ x: 0, y: 0 });

const activeTooltip = computed(() => {
  if (!hoveredRowId.value || hoveredColIdx.value == null || !hoveredCellRect.value) {
    return null;
  }
  const row = matrix.value.rows.find((r) => r.topicId === hoveredRowId.value);
  if (!row) return null;
  const cell = row.cells[hoveredColIdx.value];
  if (!cell) return null;
  const bucketKey = `${row.topicId}:${cell.bucketIndex}`;
  const fetchState = bucketFetchStatus.value[bucketKey];
  return {
    row,
    cell,
    isLoadingPosts: fetchState === 'loading',
    hasFetchedPosts: fetchState === 'loaded' || Boolean(row.topic.remotePostsLoaded),
    hasFetchError: fetchState === 'error',
  };
});

function positionTooltipFromRect(rect: DOMRect, measuredHeight = 250) {
  const tooltipWidth = 368;
  const pad = 12;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;

  let x = rect.left + rect.width / 2 - tooltipWidth / 2;
  x = Math.max(pad, Math.min(vw - tooltipWidth - pad, x));

  let y = rect.top - measuredHeight - 10;
  if (y < pad) {
    y = rect.bottom + 10;
  }
  if (y + measuredHeight > vh - pad) {
    y = Math.max(pad, vh - measuredHeight - pad);
  }
  return { x: Math.round(x), y: Math.round(y) };
}

function repositionActiveTooltip() {
  if (!hoveredCellRect.value) return;
  const measuredHeight = tooltipElRef.value?.offsetHeight || 250;
  const next = positionTooltipFromRect(hoveredCellRect.value, measuredHeight);
  if (next.x !== tooltipPos.value.x || next.y !== tooltipPos.value.y) {
    tooltipPos.value = next;
  }
}

const tooltipLayoutKey = computed(() => {
  const tip = activeTooltip.value;
  if (!tip) return '';
  return `${tip.row.topicId}:${tip.cell.bucketIndex}:${tip.cell.samplePosts.length}:${tip.isLoadingPosts ? 1 : 0}`;
});

watch(tooltipLayoutKey, (nextKey) => {
  if (!nextKey || !hoveredCellRect.value) return;
  void nextTick(() => {
    repositionActiveTooltip();
  });
});

async function ensureRemoteBucketPostsLoaded(
  topic: HotTopicCluster,
  bucketIndex: number,
  bucketStartSec: number,
  bucketEndSec: number,
  sessionToken: number
) {
  if (!props.isRemote || topic.remoteClusterId == null) return;
  const bucketKey = `${topic.id}:${bucketIndex}`;
  const status = bucketFetchStatus.value[bucketKey];
  if (status === 'loading' || status === 'loaded') return;

  const timescale = resolveRemoteTimescale(topic);
  const cached = getCachedRemoteTopicBucketPosts(
    timescale,
    topic.remoteClusterId,
    bucketStartSec,
    bucketEndSec,
    topic.remoteRunId
  );
  if (cached) {
    loadedBucketPosts.value = { ...loadedBucketPosts.value, [bucketKey]: cached.posts };
    bucketFetchStatus.value = { ...bucketFetchStatus.value, [bucketKey]: 'loaded' };
    return;
  }

  bucketFetchStatus.value = { ...bucketFetchStatus.value, [bucketKey]: 'loading' };
  try {
    const entry = await fetchRemoteTopicBucketPostsCached(
      timescale,
      topic.remoteClusterId,
      bucketStartSec,
      bucketEndSec,
      {
        runId: topic.remoteRunId,
        sort: 'views',
        limit: 3,
      }
    );
    if (sessionToken !== hoverSessionToken) return;
    loadedBucketPosts.value = { ...loadedBucketPosts.value, [bucketKey]: entry.posts };
    bucketFetchStatus.value = { ...bucketFetchStatus.value, [bucketKey]: 'loaded' };
  } catch (err) {
    if (sessionToken !== hoverSessionToken) return;
    console.warn('Failed to fetch lightweight remote bucket posts for heatmap tooltip:', err);
    bucketFetchStatus.value = { ...bucketFetchStatus.value, [bucketKey]: 'error' };
  }
}

function handleCellEnter(
  row: HeatmapClusterRow,
  cell: HeatmapCell,
  event: MouseEvent | FocusEvent
) {
  hoveredRowId.value = row.topicId;
  hoveredColIdx.value = cell.bucketIndex;
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  hoveredCellRect.value = rect;
  tooltipPos.value = positionTooltipFromRect(rect, tooltipElRef.value?.offsetHeight || 250);

  if (hoverFetchTimer) {
    clearTimeout(hoverFetchTimer);
    hoverFetchTimer = null;
  }

  // Fallback only if server-precomputed activity.top_posts did not fully cover this active slot
  const bucket = matrix.value.buckets[cell.bucketIndex];
  if (
    props.isRemote &&
    cell.postCount > 0 &&
    cell.isIncomplete &&
    row.topic.remoteClusterId != null &&
    bucket &&
    bucket.startTs > 1e11 &&
    bucket.endTs > bucket.startTs
  ) {
    const bucketKey = `${row.topicId}:${cell.bucketIndex}`;
    const status = bucketFetchStatus.value[bucketKey];
    if (status !== 'loaded' && status !== 'loading') {
      const timescale = resolveRemoteTimescale(row.topic);
      const bucketStartSec = Math.floor(bucket.startTs / 1000);
      const bucketEndSec = Math.floor(bucket.endTs / 1000);
      const cached = getCachedRemoteTopicBucketPosts(
        timescale,
        row.topic.remoteClusterId,
        bucketStartSec,
        bucketEndSec,
        row.topic.remoteRunId
      );
      const token = hoverSessionToken;
      if (cached) {
        loadedBucketPosts.value = { ...loadedBucketPosts.value, [bucketKey]: cached.posts };
        bucketFetchStatus.value = { ...bucketFetchStatus.value, [bucketKey]: 'loaded' };
      } else {
        hoverFetchTimer = setTimeout(() => {
          hoverFetchTimer = null;
          if (hoveredRowId.value === row.topicId && hoveredColIdx.value === cell.bucketIndex) {
            void ensureRemoteBucketPostsLoaded(
              row.topic,
              cell.bucketIndex,
              bucketStartSec,
              bucketEndSec,
              token
            );
          }
        }, 90);
      }
    }
  }
}

function handleCellLeave() {
  if (hoverFetchTimer) {
    clearTimeout(hoverFetchTimer);
    hoverFetchTimer = null;
  }
  hoveredRowId.value = null;
  hoveredColIdx.value = null;
  hoveredCellRect.value = null;
}

function handleCellClick(row: HeatmapClusterRow) {
  handleCellLeave();
  emit('inspect-topic', row.topic);
}

function formatCompact(num: number): string {
  if (!num) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

function formatFull(num: number): string {
  return Number(num || 0).toLocaleString();
}

function getCellColorClass(level: 0 | 1 | 2 | 3 | 4): string {
  switch (level) {
    case 0:
      return 'bg-gray-100/85 dark:bg-gray-900/65 text-transparent hover:bg-gray-200/80 dark:hover:bg-gray-800';
    case 1:
      return 'bg-teal-100 dark:bg-teal-950/90 text-teal-800 dark:text-teal-300';
    case 2:
      return 'bg-teal-400/85 dark:bg-teal-600/85 text-teal-950 dark:text-white';
    case 3:
      return 'bg-amber-400 dark:bg-amber-500/90 text-amber-950 dark:text-gray-950';
    case 4:
      return 'bg-orange-600 dark:bg-orange-500 text-white dark:text-white';
  }
}

function getCellDisplayText(cell: HeatmapCell): string {
  if (cell.metricValue <= 0) return '';
  if (activeMetric.value === 'views') {
    return cell.views >= 1000 ? formatCompact(cell.views) : '';
  }
  return cell.metricValue > 99 ? '99+' : String(cell.metricValue);
}

function formatPeakMetricLabel(): string {
  const peak = matrix.value.peakCell;
  if (!peak) return '—';
  if (activeMetric.value === 'views') {
    return `${formatCompact(peak.views)} ${t('listen.hots.viewsCount') || 'views'}`;
  }
  if (activeMetric.value === 'channels') {
    return `${peak.channelCount} ${t('listen.hots.channelsInvolved') || 'channels'}`;
  }
  return `${peak.postCount} ${t('listen.hots.postsCount') || 'posts'}`;
}
</script>

<template>
  <section
    class="bg-white dark:bg-gray-800 rounded-3xl border border-gray-200/80 dark:border-gray-700/80 shadow-sm overflow-hidden transition-colors"
    aria-label="Cluster Activity Density Heat Map"
  >
    <!-- Header Strip -->
    <div
      class="p-4 sm:p-5 border-b border-gray-100 dark:border-gray-700/80 bg-gray-50/50 dark:bg-gray-800/40 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
    >
      <!-- Left: Title & Clean Unboxed Subtitle -->
      <div class="flex items-center gap-3 min-w-0">
        <div
          class="h-9 w-9 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-200/70 dark:border-amber-800/60 flex items-center justify-center shrink-0"
        >
          <Grid2x2 class="h-5 w-5" />
        </div>
        <div class="min-w-0">
          <h4 class="text-sm sm:text-base font-black text-gray-900 dark:text-white tracking-tight truncate">
            {{ t('listen.hots.heatmapTitle') || 'Cluster Activity Heat Map' }}
          </h4>
          <p class="text-xs text-gray-500 dark:text-gray-400 font-mono tabular-nums mt-0.5 truncate">
            <span>{{ matrix.windowLabel }}</span>
            <span aria-hidden="true" class="mx-1.5 text-gray-300 dark:text-gray-600">·</span>
            <span>{{ matrix.rows.length }} / {{ matrix.totalClustersAvailable }} {{ t('listen.hots.heatmapClustersUnit') || 'clusters' }}</span>
            <span aria-hidden="true" class="mx-1.5 text-gray-300 dark:text-gray-600">·</span>
            <span>{{ formatFull(matrix.totalPostsPlotted) }} {{ t('listen.hots.postsCount') || 'posts' }}</span>
          </p>
        </div>
      </div>

      <!-- Right: Interactive Controls (Time Window, Metric, Row Count, Collapse) -->
      <div class="flex items-center gap-2 flex-wrap justify-between sm:justify-end">
        <!-- Time Window Toggle: Active Range vs Rolling Last 24h -->
        <div
          v-if="canToggle24h"
          class="flex items-center gap-0.5 bg-gray-100/90 dark:bg-gray-900/70 p-1 rounded-2xl border border-gray-200/60 dark:border-gray-700/60 text-xs"
          role="group"
          aria-label="Heat map time window"
        >
          <button
            type="button"
            @click="windowMode = 'range'"
            class="flex items-center gap-1 px-2.5 py-1 rounded-xl font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0"
            :class="[
              windowMode === 'range'
                ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-2xs'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            ]"
          >
            <span>{{ activeRangeButtonLabel }}</span>
          </button>
          <button
            type="button"
            @click="windowMode = '24h'"
            class="flex items-center gap-1 px-2.5 py-1 rounded-xl font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0"
            :class="[
              windowMode === '24h'
                ? 'bg-white dark:bg-gray-800 text-amber-600 dark:text-amber-400 shadow-2xs'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            ]"
            :title="t('listen.hots.heatmapLast24hHint') || 'Rolling 24-hour density ending at the current hour'"
          >
            <Clock class="h-3 w-3 shrink-0" />
            <span>{{ t('listen.hots.heatmapLast24h') || 'Last 24h' }}</span>
          </button>
        </div>

        <!-- Metric Selector: Posts | Views | Channels -->
        <div
          class="flex items-center gap-0.5 bg-gray-100/90 dark:bg-gray-900/70 p-1 rounded-2xl border border-gray-200/60 dark:border-gray-700/60 text-xs"
          role="group"
          aria-label="Heat map intensity metric"
        >
          <button
            type="button"
            @click="activeMetric = 'posts'"
            class="flex items-center gap-1 px-2.5 py-1 rounded-xl font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0"
            :class="[
              activeMetric === 'posts'
                ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-2xs'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            ]"
          >
            <MessageSquare class="h-3 w-3 shrink-0" />
            <span>{{ t('listen.hots.heatmapMetricPosts') || 'Posts' }}</span>
          </button>
          <button
            type="button"
            @click="activeMetric = 'views'"
            class="flex items-center gap-1 px-2.5 py-1 rounded-xl font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0"
            :class="[
              activeMetric === 'views'
                ? 'bg-white dark:bg-gray-800 text-amber-600 dark:text-amber-400 shadow-2xs'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            ]"
          >
            <Eye class="h-3 w-3 shrink-0" />
            <span>{{ t('listen.hots.heatmapMetricViews') || 'Views' }}</span>
          </button>
          <button
            type="button"
            @click="activeMetric = 'channels'"
            class="flex items-center gap-1 px-2.5 py-1 rounded-xl font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0"
            :class="[
              activeMetric === 'channels'
                ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            ]"
          >
            <Radio class="h-3 w-3 shrink-0" />
            <span>{{ t('listen.hots.heatmapMetricChannels') || 'Channels' }}</span>
          </button>
        </div>

        <!-- Row Count Segmented Selector -->
        <div
          class="flex items-center gap-0.5 bg-gray-100/90 dark:bg-gray-900/70 p-1 rounded-2xl border border-gray-200/60 dark:border-gray-700/60 text-xs font-mono tabular-nums"
          role="group"
          aria-label="Clusters shown"
        >
          <button
            v-for="limit in [8, 12, 20]"
            :key="limit"
            type="button"
            @click="maxClusters = limit"
            class="px-2 py-1 rounded-xl font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0"
            :class="[
              maxClusters === limit
                ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-2xs'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            ]"
            :title="`Show top ${limit} clusters`"
          >
            {{ limit }}
          </button>
        </div>

        <!-- Collapse/Expand Toggle -->
        <button
          type="button"
          @click="isCollapsed = !isCollapsed"
          class="h-8 w-8 rounded-xl bg-white hover:bg-gray-100 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-500 dark:text-gray-400 border border-gray-200/80 dark:border-gray-700/70 flex items-center justify-center cursor-pointer transition-colors shrink-0"
          :title="isCollapsed ? (t('listen.hots.heatmapExpand') || 'Expand Heat Map') : (t('listen.hots.heatmapCollapse') || 'Collapse Heat Map')"
          :aria-expanded="!isCollapsed"
        >
          <ChevronDown v-if="isCollapsed" class="h-4 w-4" />
          <ChevronUp v-else class="h-4 w-4" />
        </button>
      </div>
    </div>

    <!-- Summary Telemetry & Thermal Scale Strip (Unboxed Tabular Typography) -->
    <div
      v-if="!isCollapsed"
      class="px-4 sm:px-5 py-2.5 bg-gray-50/70 dark:bg-gray-900/30 border-b border-gray-100 dark:border-gray-700/60 flex items-center justify-between gap-4 text-xs font-mono tabular-nums flex-wrap"
    >
      <div class="flex items-center gap-3 sm:gap-5 flex-wrap min-w-0">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="text-gray-400 dark:text-gray-500">{{ t('listen.hots.heatmapPeakBurst') || 'Peak Burst:' }}</span>
          <span v-if="matrix.peakCell" class="font-bold text-gray-900 dark:text-white truncate">
            {{ formatPeakMetricLabel() }}
            <span class="text-amber-600 dark:text-amber-400 font-semibold">@ {{ matrix.peakCell.timeLabel }}</span>
          </span>
          <span v-else class="text-gray-500">—</span>
        </div>

        <span aria-hidden="true" class="text-gray-300 dark:text-gray-700 hidden sm:inline">·</span>

        <div class="flex items-center gap-1.5">
          <span class="text-gray-400 dark:text-gray-500">{{ t('listen.hots.heatmapActiveCells') || 'Active Slots:' }}</span>
          <span class="font-bold text-gray-800 dark:text-gray-200">{{ matrix.totalActiveCells }}</span>
        </div>

        <span aria-hidden="true" class="text-gray-300 dark:text-gray-700 hidden md:inline">·</span>

        <span class="text-gray-500 dark:text-gray-400 hidden md:inline">
          {{ t('listen.hots.heatmapClickHint') || 'Click any cluster or hot cell to inspect posts' }}
        </span>
      </div>

      <!-- 5-Step Thermal Scale Legend -->
      <div class="flex items-center gap-1.5 shrink-0 text-[11px] text-gray-500 dark:text-gray-400">
        <span>{{ t('listen.hots.heatmapLess') || 'Less' }}</span>
        <span class="h-3 w-3 rounded-[3px] bg-gray-100 dark:bg-gray-900/70 border border-gray-200/80 dark:border-gray-700/80" title="0"></span>
        <span class="h-3 w-3 rounded-[3px] bg-teal-100 dark:bg-teal-950/90 border border-teal-200/70 dark:border-teal-800/70" title="Low"></span>
        <span class="h-3 w-3 rounded-[3px] bg-teal-400/85 dark:bg-teal-600/85" title="Moderate"></span>
        <span class="h-3 w-3 rounded-[3px] bg-amber-400 dark:bg-amber-500/90" title="High"></span>
        <span class="h-3 w-3 rounded-[3px] bg-orange-600 dark:bg-orange-500" title="Peak"></span>
        <span>{{ t('listen.hots.heatmapMore') || 'More' }}</span>
      </div>
    </div>

    <!-- Main Heat Map Canvas -->
    <div v-show="!isCollapsed" class="p-4 sm:p-5">
      <!-- Loading Skeleton when topics are still clustering -->
      <div v-if="isComputing && topics.length === 0" class="space-y-2.5 animate-pulse py-1">
        <div class="flex items-center gap-3">
          <div class="w-44 sm:w-56 h-3.5 bg-gray-100 dark:bg-gray-700/60 rounded"></div>
          <div class="flex-1 grid grid-cols-12 gap-1">
            <div v-for="c in 12" :key="c" class="h-3 bg-gray-100 dark:bg-gray-700/50 rounded"></div>
          </div>
        </div>
        <div v-for="r in 6" :key="r" class="flex items-center gap-3">
          <div class="w-44 sm:w-56 h-6 bg-gray-100 dark:bg-gray-700/50 rounded-md"></div>
          <div
            class="flex-1 grid gap-1"
            :style="{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }"
          >
            <div
              v-for="c in 24"
              :key="c"
              class="h-6 rounded-[4px] bg-gray-100/90 dark:bg-gray-800/80"
            ></div>
          </div>
        </div>
      </div>

      <!-- Empty State -->
      <div
        v-else-if="matrix.rows.length === 0"
        class="py-10 px-4 text-center flex flex-col items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400"
      >
        <Flame class="h-7 w-7 text-gray-300 dark:text-gray-600 stroke-1.5" />
        <p class="font-semibold text-gray-700 dark:text-gray-300">
          {{
            windowMode === '24h' && topics.length > 0
              ? (t('listen.hots.heatmapEmpty24h') || 'No cluster activity recorded in the last 24 hours.')
              : (t('listen.hots.heatmapEmpty') || 'No topic clusters available to plot in this date range.')
          }}
        </p>
        <button
          v-if="windowMode === '24h' && topics.length > 0"
          type="button"
          @click="windowMode = 'range'"
          class="mt-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white cursor-pointer transition-colors whitespace-nowrap"
        >
          {{ t('listen.hots.heatmapSwitchToRange') || `Switch to ${activeRangeButtonLabel}` }}
        </button>
      </div>

      <!-- Populated 2D Cluster × Time Heat Map Matrix -->
      <div v-else class="overflow-x-auto pb-1">
        <div
          class="min-w-[760px]"
          @mouseleave="handleCellLeave"
        >
          <!-- Optional Multi-Day Group Header Row -->
          <div v-if="showDayGroupHeader" class="flex items-end mb-1">
            <div class="w-[215px] sm:w-[255px] shrink-0 sticky left-0 bg-white dark:bg-gray-800 z-10 pr-3"></div>
            <div
              class="flex-1 grid gap-1"
              :style="{ gridTemplateColumns: `repeat(${matrix.buckets.length}, minmax(0, 1fr))` }"
            >
              <div
                v-for="grp in matrix.dayGroups"
                :key="`${grp.label}-${grp.startIndex}`"
                :style="{ gridColumn: `span ${grp.span} / span ${grp.span}` }"
                class="text-[10px] font-mono font-bold text-gray-500 dark:text-gray-400 border-b border-gray-200/70 dark:border-gray-700/70 pb-1 truncate"
                :class="grp.startIndex > 0 ? 'pl-1.5 border-l border-gray-200/70 dark:border-gray-700/70' : ''"
              >
                {{ grp.label }}
              </div>
            </div>
            <div class="w-14 shrink-0"></div>
          </div>

          <!-- Time Axis Column Labels -->
          <div class="flex items-center mb-1.5">
            <div
              class="w-[215px] sm:w-[255px] shrink-0 sticky left-0 bg-white dark:bg-gray-800 z-10 pr-3 text-[11px] font-bold text-gray-400 dark:text-gray-500"
            >
              {{ t('listen.hots.heatmapClusterColumn') || 'Topic Cluster' }}
            </div>
            <div
              class="flex-1 grid gap-1"
              :style="{ gridTemplateColumns: `repeat(${matrix.buckets.length}, minmax(0, 1fr))` }"
            >
              <div
                v-for="bucket in matrix.buckets"
                :key="bucket.index"
                class="text-center font-mono text-[10px] tabular-nums select-none transition-colors leading-tight"
                :class="[
                  hoveredColIdx === bucket.index
                    ? 'text-teal-700 dark:text-teal-300 font-black'
                    : bucket.isCurrent
                      ? 'text-amber-600 dark:text-amber-400 font-bold'
                      : 'text-gray-400 dark:text-gray-500'
                ]"
                :title="bucket.fullLabel"
              >
                {{ bucket.shortLabel || '·' }}
              </div>
            </div>
            <div
              class="w-14 shrink-0 text-right pl-2 text-[10px] font-mono font-bold text-gray-400 dark:text-gray-500 tabular-nums"
            >
              {{ t('listen.hots.heatmapTotalColumn') || 'Total' }}
            </div>
          </div>

          <!-- Cluster Rows -->
          <div class="space-y-1">
            <div
              v-for="row in matrix.rows"
              :key="row.topicId"
              class="flex items-center group/row rounded-lg transition-colors"
              :class="hoveredRowId === row.topicId ? 'bg-gray-50/90 dark:bg-gray-700/40' : ''"
            >
              <!-- Sticky Left Cluster Label -->
              <button
                type="button"
                @click="handleCellClick(row)"
                @mouseenter="hoveredRowId = row.topicId"
                class="w-[215px] sm:w-[255px] shrink-0 sticky left-0 z-10 pr-3 py-1 text-left flex items-center gap-2 cursor-pointer transition-colors rounded-l-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                :class="
                  hoveredRowId === row.topicId
                    ? 'bg-gray-50 dark:bg-gray-800 text-teal-700 dark:text-teal-300'
                    : 'bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200 hover:text-teal-700 dark:hover:text-teal-300'
                "
                :title="row.titleZh ? `${row.title}\n${row.titleZh}` : row.title"
              >
                <span class="text-[10px] font-mono font-black text-amber-600 dark:text-amber-400 tabular-nums w-5 shrink-0">
                  #{{ row.rank }}
                </span>
                <span class="text-xs font-semibold truncate flex-1 leading-snug">
                  {{ row.title }}
                </span>
              </button>

              <!-- 24–28 Heat Map Cells -->
              <div
                class="flex-1 grid gap-1"
                :style="{ gridTemplateColumns: `repeat(${matrix.buckets.length}, minmax(0, 1fr))` }"
              >
                <button
                  v-for="cell in row.cells"
                  :key="cell.bucketIndex"
                  type="button"
                  @mouseenter="handleCellEnter(row, cell, $event)"
                  @focus="handleCellEnter(row, cell, $event)"
                  @blur="handleCellLeave"
                  @click="handleCellClick(row)"
                  class="h-7 rounded-[4px] flex items-center justify-center font-mono text-[9px] font-bold tabular-nums cursor-pointer transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                  :class="[
                    getCellColorClass(cell.level),
                    hoveredColIdx === cell.bucketIndex && hoveredRowId === row.topicId
                      ? 'ring-2 ring-gray-900/75 dark:ring-white/85 scale-[1.08] z-10'
                      : hoveredColIdx === cell.bucketIndex
                        ? 'ring-1 ring-teal-500/40'
                        : matrix.buckets[cell.bucketIndex]?.isCurrent && cell.level === 0
                          ? 'ring-1 ring-inset ring-amber-400/50 dark:ring-amber-500/40'
                          : ''
                  ]"
                  :aria-label="`${row.title}, ${matrix.buckets[cell.bucketIndex]?.fullLabel}, ${cell.postCount} posts`"
                >
                  <span class="truncate px-0.5 leading-none select-none">
                    {{ getCellDisplayText(cell) }}
                  </span>
                </button>
              </div>

              <!-- Row Aggregate Total -->
              <div class="w-14 shrink-0 text-right pl-2 font-mono text-[11px] font-bold tabular-nums text-gray-600 dark:text-gray-300">
                <template v-if="activeMetric === 'views'">
                  {{ formatCompact(row.totalViews) }}
                </template>
                <template v-else-if="activeMetric === 'channels'">
                  {{ row.totalChannels }}
                </template>
                <template v-else>
                  {{ row.totalPosts }}
                </template>
              </div>
            </div>
          </div>

          <!-- Bottom Aggregate Density Silhouette Strip -->
          <div class="flex items-end mt-2.5 pt-2.5 border-t border-gray-100 dark:border-gray-700/70">
            <div
              class="w-[215px] sm:w-[255px] shrink-0 sticky left-0 bg-white dark:bg-gray-800 z-10 pr-3 text-[10px] font-mono text-gray-400 dark:text-gray-500"
            >
              {{ t('listen.hots.heatmapAllClustersPulse') || 'Combined Pulse' }}
            </div>
            <div
              class="flex-1 grid gap-1 items-end h-7"
              :style="{ gridTemplateColumns: `repeat(${matrix.buckets.length}, minmax(0, 1fr))` }"
            >
              <div
                v-for="col in matrix.columnSummaries"
                :key="col.bucketIndex"
                class="h-full flex items-end"
                :title="`${matrix.buckets[col.bucketIndex]?.fullLabel}: ${col.totalPosts} posts across ${col.activeClustersCount} clusters`"
              >
                <div
                  class="w-full rounded-t-[3px] transition-opacity duration-150"
                  :class="[
                    col.totalPosts > 0
                      ? hoveredColIdx === col.bucketIndex
                        ? 'bg-orange-500 dark:bg-orange-400 opacity-100'
                        : 'bg-teal-500/70 dark:bg-teal-400/65 opacity-85'
                      : 'bg-gray-100 dark:bg-gray-900/60'
                  ]"
                  :style="{
                    height: col.totalPosts > 0 ? `${Math.round(col.normalizedHeight * 100)}%` : '3px'
                  }"
                ></div>
              </div>
            </div>
            <div class="w-14 shrink-0 text-right pl-2 font-mono text-[10px] font-bold tabular-nums text-teal-700 dark:text-teal-300">
              {{ formatFull(matrix.totalPostsPlotted) }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Floating Viewport-Clamped Cell Tooltip -->
    <Teleport to="body">
      <div
        v-if="activeTooltip"
        ref="tooltipElRef"
        class="fixed z-[120] w-[368px] max-w-[calc(100vw-24px)] pointer-events-none rounded-2xl bg-gray-950/96 dark:bg-gray-900/98 text-white border border-gray-800 shadow-2xl p-3.5 text-xs space-y-2.5"
        :style="{ left: `${tooltipPos.x}px`, top: `${tooltipPos.y}px` }"
        role="tooltip"
      >
        <div class="space-y-0.5">
          <div class="font-mono text-[10px] text-teal-400 tabular-nums">
            {{ matrix.buckets[activeTooltip.cell.bucketIndex]?.fullLabel }}
          </div>
          <div class="font-bold text-white leading-snug line-clamp-2">
            #{{ activeTooltip.row.rank }} {{ activeTooltip.row.title }}
          </div>
          <div
            v-if="activeTooltip.row.titleZh"
            class="text-[11px] text-gray-300 leading-snug line-clamp-1"
          >
            {{ activeTooltip.row.titleZh }}
          </div>
        </div>

        <div class="grid grid-cols-3 gap-2 pt-2 border-t border-gray-800 font-mono tabular-nums">
          <div>
            <div class="text-[10px] text-gray-400">{{ t('listen.hots.heatmapMetricPosts') || 'Posts' }}</div>
            <div class="text-sm font-black text-white">{{ activeTooltip.cell.postCount }}</div>
          </div>
          <div>
            <div class="text-[10px] text-gray-400">{{ t('listen.hots.heatmapMetricViews') || 'Views' }}</div>
            <div class="text-sm font-black text-amber-400">{{ formatCompact(activeTooltip.cell.views) }}</div>
          </div>
          <div>
            <div class="text-[10px] text-gray-400">{{ t('listen.hots.heatmapMetricChannels') || 'Channels' }}</div>
            <div class="text-sm font-black text-teal-400">{{ activeTooltip.cell.channelCount }}</div>
          </div>
        </div>

        <!-- Real Summarized Posts in This Specific Time Slot (at most 3) -->
        <div
          v-if="activeTooltip.cell.postCount > 0"
          class="pt-2 border-t border-gray-800 space-y-2"
        >
          <div class="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums">
            <span class="text-gray-400 uppercase tracking-wider font-semibold">
              {{ t('listen.hots.heatmapSlotPostsTitle') || 'Posts in this slot' }}
            </span>
            <span class="flex items-center gap-1.5 text-gray-400">
              <Loader2
                v-if="
                  activeTooltip.isLoadingPosts ||
                  (isRemote &&
                    activeTooltip.cell.isIncomplete &&
                    !activeTooltip.hasFetchedPosts &&
                    !activeTooltip.hasFetchError &&
                    activeTooltip.row.topic.remoteClusterId != null)
                "
                class="h-3 w-3 animate-spin text-teal-400 shrink-0"
              />
              <span v-if="activeTooltip.cell.samplePosts.length > 0">
                {{ activeTooltip.cell.samplePosts.length }} / {{ activeTooltip.cell.postCount }}
              </span>
            </span>
          </div>

          <!-- Post Summaries List (up to 3) -->
          <div
            v-if="activeTooltip.cell.samplePosts.length > 0"
            class="space-y-2"
          >
            <div
              v-for="sp in activeTooltip.cell.samplePosts.slice(0, 3)"
              :key="sp.id"
              class="space-y-0.5 border-l-2 border-teal-500/50 pl-2"
            >
              <div class="flex items-center justify-between gap-2 text-[10px] leading-none">
                <span class="font-semibold text-teal-300 truncate">{{ sp.channelName }}</span>
                <span class="flex items-center gap-1.5 font-mono tabular-nums text-gray-400 shrink-0">
                  <span v-if="sp.timeLabel">{{ sp.timeLabel }}</span>
                  <span v-if="sp.views > 0" class="text-amber-300/90">{{ formatCompact(sp.views) }}</span>
                  <span
                    v-if="sp.reactionsCount && sp.reactionsCount > 0"
                    class="text-rose-300/85"
                  >♥{{ formatCompact(sp.reactionsCount) }}</span>
                </span>
              </div>
              <p class="text-[11px] leading-snug text-gray-100 line-clamp-2">
                {{ sp.snippet }}
              </p>
            </div>
          </div>

          <!-- Loading Skeleton when fallback bucket fetch is in flight -->
          <div
            v-else-if="
              activeTooltip.isLoadingPosts ||
              (isRemote &&
                activeTooltip.cell.isIncomplete &&
                !activeTooltip.hasFetchedPosts &&
                !activeTooltip.hasFetchError &&
                activeTooltip.row.topic.remoteClusterId != null)
            "
            class="space-y-1.5 py-0.5 animate-pulse"
          >
            <div class="flex items-center gap-1.5 text-[11px] text-teal-300/90">
              <span>{{ t('listen.hots.heatmapSlotPostsLoading') || 'Loading posts for this time slot…' }}</span>
            </div>
            <div class="h-2.5 w-4/5 rounded bg-gray-800"></div>
            <div class="h-2.5 w-3/5 rounded bg-gray-800/80"></div>
          </div>

          <!-- +N more cue when slot has > 3 posts -->
          <div
            v-if="
              !activeTooltip.cell.isIncomplete &&
              activeTooltip.cell.postCount > activeTooltip.cell.samplePosts.length
            "
            class="text-[10px] font-mono tabular-nums text-gray-400 pt-0.5"
          >
            +{{ activeTooltip.cell.postCount - activeTooltip.cell.samplePosts.length }}
            {{ t('listen.hots.heatmapSlotMorePosts') || 'more in this slot · Click to inspect cluster' }}
          </div>

          <!-- Transparent partial/unavailable coverage notice only if fallback fetch still returned fewer posts -->
          <div
            v-if="
              !activeTooltip.isLoadingPosts &&
              activeTooltip.cell.isIncomplete &&
              (activeTooltip.hasFetchedPosts || activeTooltip.hasFetchError)
            "
            class="text-[10px] leading-snug text-amber-300/85 pt-0.5"
          >
            {{
              activeTooltip.hasFetchError
                ? (t('listen.hots.heatmapSlotPostsError') || 'Could not load full posts for this slot · Click to inspect cluster')
                : (t('listen.hots.heatmapSlotPostsPartial') || 'Some posts in this slot were not returned by the remote endpoint.')
            }}
          </div>
        </div>

        <div v-else class="pt-1.5 border-t border-gray-800 text-[11px] text-gray-400">
          {{ t('listen.hots.heatmapNoSlotActivity') || 'No posts in this time slot · Click to inspect cluster' }}
        </div>
      </div>
    </Teleport>
  </section>
</template>
