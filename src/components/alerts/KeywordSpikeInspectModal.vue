<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted } from "vue";
import {
  X,
  Flame,
  TrendingUp,
  ExternalLink,
  Loader2,
  Radio,
  Eye,
} from "lucide-vue-next";
import { useI18n } from "../../i18n";
import { getAllCachedPostsIndexedDB } from "../../utils/indexedDbPosts";
import {
  extractRawPostText,
  extractRawPostStableKey,
  extractRawPostChannelInfo,
  normalizePostTimestampMs,
  type TrendingSpikeAlert,
} from "../../utils/trendingSpikeEngine";

interface MatchedSpikePost {
  key: string;
  channelName: string;
  channelUsername?: string;
  text: string;
  timestamp: number;
  views?: number;
  url?: string;
}

const props = defineProps<{
  alert: TrendingSpikeAlert | null;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-hots"): void;
  (e: "select-channel", channel: string): void;
}>();

const { t } = useI18n();
const isLoading = ref(false);
const matchedPosts = ref<MatchedSpikePost[]>([]);

function formatWindowLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

function formatCompact(num?: number): string {
  if (!num) return "0";
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

async function loadMatchedPosts(alert: TrendingSpikeAlert) {
  isLoading.value = true;
  matchedPosts.value = [];
  try {
    const windowMs = alert.activeWindowMinutes * 60 * 1000;
    const endTs = alert.triggeredAt + 10 * 60 * 1000;
    const startTs = alert.triggeredAt - windowMs - 15 * 60 * 1000;
    const buckets = await getAllCachedPostsIndexedDB({
      dateRangeStart: startTs,
      dateRangeEnd: endTs,
    });

    const targetKeys = new Set<string>(alert.matchedPostKeys || []);
    const lowerTerms = (alert.keywordTerms || []).map((k) => k.trim().toLowerCase()).filter(Boolean);
    const seen = new Set<string>();
    const found: MatchedSpikePost[] = [];

    for (const bucket of buckets) {
      for (const post of bucket.posts || []) {
        const key = extractRawPostStableKey(post, bucket.nodeId);
        if (key && seen.has(key)) continue;

        const text = extractRawPostText(post);
        if (!text) continue;

        const matchesKey = targetKeys.size > 0 && key && targetKeys.has(key);
        const matchesTerm =
          !matchesKey &&
          lowerTerms.length > 0 &&
          lowerTerms.some((term) => text.toLowerCase().includes(term));

        if (!matchesKey && !matchesTerm) continue;
        if (key) seen.add(key);

        const ch = extractRawPostChannelInfo(post, bucket.nodeId);
        found.push({
          key: key || `${ch.key}-${found.length}`,
          channelName: ch.display,
          channelUsername: ch.username,
          text,
          timestamp: normalizePostTimestampMs(post),
          views:
            typeof post.views === "number"
              ? post.views
              : typeof post.data?.views === "number"
                ? post.data.views
                : undefined,
          url: post.url || post.data?.url,
        });
      }
    }

    if (found.length > 0) {
      found.sort((a, b) => b.timestamp - a.timestamp);
      matchedPosts.value = found.slice(0, 80);
    } else if (alert.samplePosts?.length) {
      // Fallback to captured sample posts if original posts were pruned from IndexedDB
      matchedPosts.value = alert.samplePosts.map((sp) => ({
        key: sp.key,
        channelName: sp.channelName,
        channelUsername: sp.channelUsername,
        text: sp.snippet,
        timestamp: sp.timestamp,
        views: sp.views,
        url: sp.url,
      }));
    }
  } catch (err) {
    console.warn("[TrendingAlerts] Failed to load matched posts:", err);
  } finally {
    isLoading.value = false;
  }
}

watch(
  () => props.alert,
  (next) => {
    if (next) {
      void loadMatchedPosts(next);
    } else {
      matchedPosts.value = [];
    }
  },
  { immediate: true }
);

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Escape" && props.alert) {
    emit("close");
  }
}

onMounted(() => window.addEventListener("keydown", handleKeydown));
onUnmounted(() => window.removeEventListener("keydown", handleKeydown));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="alert"
      class="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs"
      @click.self="emit('close')"
    >
      <div
        role="dialog"
        aria-modal="true"
        class="w-full max-w-3xl max-h-[85vh] bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-800 shadow-2xl flex flex-col overflow-hidden"
      >
        <!-- Header -->
        <div class="px-5 py-4 border-b border-gray-200 dark:border-gray-800 flex items-start justify-between gap-4 shrink-0">
          <div class="min-w-0 space-y-1">
            <div class="flex items-center gap-2 text-xs font-mono tabular-nums">
              <Flame
                v-if="alert.severity === 'surge' || alert.escalated"
                class="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0"
              />
              <TrendingUp
                v-else
                class="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0"
              />
              <span
                class="font-bold"
                :class="
                  alert.severity === 'surge' || alert.escalated
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-amber-700 dark:text-amber-400'
                "
              >
                {{ alert.spikeRatio }}× {{ t('trendingAlerts.spikeLabel') || 'Spike' }}
              </span>
              <span aria-hidden="true" class="text-gray-300 dark:text-gray-700">·</span>
              <span class="font-sans text-gray-500 dark:text-gray-400">
                {{
                  alert.kind === 'keyword'
                    ? (t('trendingAlerts.kindKeyword') || 'Watched Keyword')
                    : (t('trendingAlerts.kindCluster') || 'Hot Cluster')
                }}
              </span>
            </div>

            <h3 class="text-base font-bold text-gray-900 dark:text-white leading-snug">
              {{ alert.title }}
            </h3>

            <div class="text-xs font-mono tabular-nums text-gray-500 dark:text-gray-400 flex items-center flex-wrap gap-x-2 gap-y-0.5">
              <span>{{ alert.recentPosts }} posts / {{ formatWindowLabel(alert.activeWindowMinutes) }}</span>
              <span aria-hidden="true">·</span>
              <span>{{ alert.baselineRate }} baseline</span>
              <span aria-hidden="true">·</span>
              <span>{{ alert.distinctChannels }} {{ alert.distinctChannels === 1 ? 'channel' : 'channels' }}</span>
              <template v-if="alert.keywordTerms?.length">
                <span aria-hidden="true">·</span>
                <span class="font-sans">{{ alert.keywordTerms.join(', ') }}</span>
              </template>
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              @click="emit('open-hots')"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-xs font-semibold text-teal-700 dark:text-teal-300 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Flame class="w-3.5 h-3.5" />
              <span>{{ t('trendingAlerts.openHots') || 'Open Hots' }}</span>
            </button>

            <button
              type="button"
              @click="emit('close')"
              class="p-2 rounded-lg text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer"
              :aria-label="t('common.close') || 'Close'"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- Body: Matched Posts List -->
        <div class="flex-1 overflow-y-auto divide-y divide-gray-200/80 dark:divide-gray-800">
          <div v-if="isLoading" class="py-12 flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400">
            <Loader2 class="w-4 h-4 animate-spin text-teal-600 dark:text-teal-400" />
            <span>{{ t('trendingAlerts.loadingMatchedPosts') || 'Loading matching posts...' }}</span>
          </div>

          <div v-else-if="matchedPosts.length === 0" class="py-12 text-center text-xs text-gray-500 dark:text-gray-400">
            {{ t('trendingAlerts.noMatchedPosts') || 'No matching posts found in the local cache for this alert window.' }}
          </div>

          <div
            v-for="post in matchedPosts"
            :key="post.key"
            class="px-5 py-3.5 space-y-1.5 hover:bg-gray-50/80 dark:hover:bg-gray-800/40 transition-colors"
          >
            <div class="flex items-center justify-between gap-3 text-xs">
              <button
                type="button"
                @click="emit('select-channel', post.channelUsername || post.channelName)"
                class="inline-flex items-center gap-1.5 font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer truncate"
              >
                <Radio class="w-3.5 h-3.5 shrink-0" />
                <span class="truncate">{{ post.channelName }}</span>
              </button>

              <div class="flex items-center gap-2.5 text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400 shrink-0">
                <span v-if="post.views" class="inline-flex items-center gap-1">
                  <Eye class="w-3 h-3" />
                  {{ formatCompact(post.views) }}
                </span>
                <span v-if="post.timestamp">{{ new Date(post.timestamp).toLocaleString() }}</span>
                <a
                  v-if="post.url"
                  :href="post.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-gray-400 hover:text-teal-600 dark:hover:text-teal-400"
                >
                  <ExternalLink class="w-3.5 h-3.5" />
                </a>
              </div>
            </div>

            <p class="text-xs sm:text-sm text-gray-800 dark:text-gray-200 leading-relaxed whitespace-pre-wrap break-words line-clamp-5">
              {{ post.text }}
            </p>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
