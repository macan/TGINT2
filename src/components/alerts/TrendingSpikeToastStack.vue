<script setup lang="ts">
import { Flame, TrendingUp, ArrowUpRight, X } from "lucide-vue-next";
import { useI18n } from "../../i18n";
import { useTrendingAlerts } from "../../composables/useTrendingAlerts";

const { t } = useI18n();
const {
  visibleToasts,
  inspectAlert,
  dismissToast,
  pauseToastTimer,
  resumeToastTimer,
} = useTrendingAlerts();

function formatWindowLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visibleToasts.length > 0"
      aria-live="polite"
      class="fixed top-16 right-4 sm:right-6 z-[115] w-[calc(100vw-2rem)] max-w-sm space-y-2.5 pointer-events-none"
    >
      <TransitionGroup
        enter-active-class="transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
        enter-from-class="opacity-0 translate-x-4 scale-95"
        enter-to-class="opacity-100 translate-x-0 scale-100"
        leave-active-class="transition-[opacity,transform] duration-150 ease-in"
        leave-from-class="opacity-100 translate-x-0 scale-100"
        leave-to-class="opacity-0 translate-x-4 scale-95"
      >
        <div
          v-for="toast in visibleToasts"
          :key="toast.id"
          role="status"
          @mouseenter="pauseToastTimer(toast.id)"
          @mouseleave="resumeToastTimer(toast.id)"
          class="pointer-events-auto rounded-2xl border bg-white/97 dark:bg-gray-900/97 backdrop-blur-md shadow-xl p-3.5 space-y-2"
          :class="
            toast.severity === 'surge' || toast.escalated
              ? 'border-rose-300/90 dark:border-rose-800/80'
              : 'border-amber-300/90 dark:border-amber-800/80'
          "
        >
          <!-- Header row -->
          <div class="flex items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-1.5 min-w-0 font-mono tabular-nums">
              <Flame
                v-if="toast.severity === 'surge' || toast.escalated"
                class="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0"
              />
              <TrendingUp
                v-else
                class="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0"
              />
              <span
                class="font-bold whitespace-nowrap"
                :class="
                  toast.severity === 'surge' || toast.escalated
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-amber-700 dark:text-amber-400'
                "
              >
                {{
                  toast.escalated
                    ? (t('trendingAlerts.escalatedLabel') || 'Escalated')
                    : toast.severity === 'surge'
                      ? (t('trendingAlerts.surgeLabel') || 'Surge')
                      : (t('trendingAlerts.spikeLabel') || 'Spike')
                }}
                {{ toast.spikeRatio }}×
              </span>
              <span aria-hidden="true" class="text-gray-300 dark:text-gray-700">·</span>
              <span class="font-sans text-gray-500 dark:text-gray-400 truncate">
                {{
                  toast.kind === 'keyword'
                    ? (t('trendingAlerts.kindKeyword') || 'Watched Keyword')
                    : (t('trendingAlerts.kindCluster') || 'Hot Cluster')
                }}
              </span>
            </div>

            <button
              type="button"
              @click="dismissToast(toast.id)"
              class="p-1 rounded-md text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors cursor-pointer shrink-0"
              :aria-label="t('common.close') || 'Dismiss'"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <!-- Subject title -->
          <div class="text-xs sm:text-sm font-bold text-gray-900 dark:text-gray-50 leading-snug line-clamp-2">
            {{ toast.title }}
          </div>

          <!-- Metrics + Actions -->
          <div class="flex items-center justify-between gap-2 pt-0.5">
            <div class="text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400 truncate">
              {{ toast.recentPosts }} / {{ formatWindowLabel(toast.activeWindowMinutes) }} · {{ toast.distinctChannels }} ch
            </div>

            <button
              type="button"
              @click="inspectAlert(toast)"
              class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>{{ t('trendingAlerts.inspect') || 'Inspect' }}</span>
              <ArrowUpRight class="w-3 h-3" />
            </button>
          </div>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
