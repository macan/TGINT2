<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="open"
        class="fixed inset-0 z-[120] bg-slate-950/40 backdrop-blur-[2px]"
        @click="emit('close')"
      />
    </Transition>

    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="translate-x-full"
      enter-to-class="translate-x-0"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="translate-x-0"
      leave-to-class="translate-x-full"
    >
      <aside
        v-if="open"
        role="dialog"
        aria-modal="true"
        :aria-label="t('computeManager.title')"
        class="fixed top-0 right-0 bottom-0 z-[121] w-full max-w-md bg-white dark:bg-gray-900 border-l border-gray-200 dark:border-gray-800 shadow-2xl flex flex-col text-gray-900 dark:text-gray-100"
      >
        <!-- Drawer Header -->
        <div class="px-5 py-4 border-b border-gray-200 dark:border-gray-800 flex items-start justify-between gap-3 shrink-0">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <Cpu class="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
              <h2 class="text-base font-bold tracking-tight text-gray-900 dark:text-white truncate">
                {{ t('computeManager.title') }}
              </h2>
            </div>
            <p class="mt-1 text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
              {{ t('computeManager.subtitle') }}
            </p>
          </div>
          <button
            type="button"
            @click="emit('close')"
            class="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer shrink-0"
            :aria-label="t('common.close') || 'Close'"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- Real-Time Summary Metrics Strip (Unboxed Tabular Figures) -->
        <div class="grid grid-cols-3 divide-x divide-gray-200 dark:divide-gray-800 border-b border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-950/40 shrink-0">
          <div class="px-4 py-3">
            <div class="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              {{ t('computeManager.activeWorkers') }}
            </div>
            <div class="mt-0.5 text-lg font-bold font-mono tabular-nums text-gray-900 dark:text-white">
              {{ activeWorkerCount }}<span class="text-xs font-normal text-gray-400 dark:text-gray-500"> / {{ workersList.length }}</span>
            </div>
          </div>
          <div class="px-4 py-3">
            <div class="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              {{ t('computeManager.busyNow') }}
            </div>
            <div
              class="mt-0.5 text-lg font-bold font-mono tabular-nums"
              :class="busyWorkerCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'"
            >
              {{ busyWorkerCount }}
            </div>
          </div>
          <div class="px-4 py-3">
            <div class="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              {{ t('computeManager.heavyActive') }}
            </div>
            <div
              class="mt-0.5 text-lg font-bold font-mono tabular-nums"
              :class="heavyActiveCount > 0 ? 'text-teal-600 dark:text-teal-400' : 'text-gray-900 dark:text-white'"
            >
              {{ heavyActiveCount }}
            </div>
          </div>
        </div>

        <!-- Global Quick Controls -->
        <div class="px-5 py-3 border-b border-gray-200 dark:border-gray-800 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            @click="setComputeEcoMode(!isEcoMode)"
            :class="[
              'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0',
              isEcoMode
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/80'
                : 'bg-white dark:bg-gray-800/80 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800'
            ]"
            :title="t('computeManager.ecoModeHint')"
          >
            <Zap class="w-3.5 h-3.5 shrink-0" />
            <span>{{ isEcoMode ? t('computeManager.ecoModeOn') : t('computeManager.ecoModeOff') }}</span>
          </button>

          <button
            type="button"
            @click="stopAllComputeWorkers()"
            :disabled="activeWorkerCount === 0 && busyWorkerCount === 0"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Power class="w-3.5 h-3.5 shrink-0" />
            <span>{{ t('computeManager.unloadAll') }}</span>
          </button>
        </div>

        <!-- Tab Filter Segmented Bar -->
        <div class="px-5 py-2.5 border-b border-gray-200 dark:border-gray-800 shrink-0">
          <div class="flex items-center gap-1 p-1 bg-gray-100 dark:bg-gray-800/80 rounded-lg overflow-x-auto [scrollbar-width:none]">
            <button
              v-for="tabOpt in tabFilterOptions"
              :key="tabOpt.id"
              type="button"
              @click="selectedTabFilter = tabOpt.id"
              :class="[
                'flex-1 px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5',
                selectedTabFilter === tabOpt.id
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
              ]"
            >
              <span>{{ tabOpt.label }}</span>
              <span
                v-if="tabOpt.activeCount > 0"
                class="font-mono tabular-nums text-[10px] font-bold text-teal-600 dark:text-teal-400"
              >
                {{ tabOpt.activeCount }}
              </span>
            </button>
          </div>
        </div>

        <!-- Workers List -->
        <div class="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800/80">
          <div
            v-for="worker in filteredWorkers"
            :key="worker.id"
            class="px-5 py-4 hover:bg-gray-50/70 dark:hover:bg-gray-800/30 transition-colors"
          >
            <!-- Row Header: Name + Live Status -->
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 min-w-0">
                  <h3 class="text-sm font-semibold text-gray-900 dark:text-white truncate">
                    {{ worker.name }}
                  </h3>
                </div>
                <!-- Unboxed Metadata Line -->
                <div class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400">
                  <span>{{ formatTabsLabel(worker.tabs) }}</span>
                  <span aria-hidden="true">·</span>
                  <span class="font-mono text-[11px]">{{ worker.engineLabel }}</span>
                  <span aria-hidden="true">·</span>
                  <span :class="resourceTierClass(worker.resourceTier)">
                    {{ resourceTierLabel(worker.resourceTier) }} ({{ worker.memoryFootprintHint }})
                  </span>
                </div>
              </div>

              <!-- Live Status Indicator (Text + Semantic Color) -->
              <div class="shrink-0 text-right">
                <div
                  class="text-xs font-semibold whitespace-nowrap"
                  :class="statusTextClass(worker)"
                >
                  {{ statusLabel(worker) }}
                </div>
                <div
                  v-if="worker.provider"
                  class="text-[10px] font-mono uppercase text-gray-400 dark:text-gray-500 mt-0.5"
                >
                  {{ worker.provider }}
                </div>
              </div>
            </div>

            <!-- Description & Live Detail -->
            <p class="mt-1.5 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
              {{ worker.description }}
            </p>
            <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span class="font-mono text-gray-500 dark:text-gray-400 truncate max-w-[60%]">
                {{ worker.detail }}
              </span>

              <!-- Controls -->
              <div class="flex items-center gap-2 shrink-0">
                <!-- Auto-start Toggle -->
                <button
                  type="button"
                  @click="setWorkerAutoStart(worker.id, !worker.autoStartEnabled)"
                  :class="[
                    'px-2 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap',
                    worker.autoStartEnabled
                      ? 'bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700'
                      : 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
                  ]"
                  :title="t('computeManager.autoStartTooltip')"
                >
                  {{ worker.autoStartEnabled ? t('computeManager.autoOn') : t('computeManager.autoOff') }}
                </button>

                <!-- Pause / Resume (for queue/ML workers) -->
                <button
                  v-if="worker.canPause"
                  type="button"
                  @click="worker.status === 'paused' ? resumeComputeWorker(worker.id) : pauseComputeWorker(worker.id)"
                  class="px-2 py-1 rounded-md text-[11px] font-semibold border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap"
                >
                  <Play v-if="worker.status === 'paused'" class="w-3 h-3" />
                  <Pause v-else class="w-3 h-3" />
                  <span>{{ worker.status === 'paused' ? t('computeManager.resume') : t('computeManager.pause') }}</span>
                </button>

                <!-- Stop / Unload Worker Thread -->
                <button
                  type="button"
                  @click="stopComputeWorker(worker.id)"
                  :disabled="!worker.workerAlive && worker.status !== 'running' && worker.status !== 'loading'"
                  class="px-2 py-1 rounded-md text-[11px] font-semibold border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 bg-rose-50/60 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-900/50 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap"
                  :title="t('computeManager.unloadTooltip')"
                >
                  <Square class="w-2.5 h-2.5 fill-current" />
                  <span>{{ t('computeManager.unload') }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Subtle Footer Note -->
        <div class="px-5 py-3 border-t border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-950/40 text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed shrink-0">
          {{ t('computeManager.lazyInitNote') }}
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { Cpu, Pause, Play, Power, Square, X, Zap } from "lucide-vue-next";
import { useI18n } from "../i18n";
import {
  useComputeWorkers,
  type ComputeResourceTier,
  type ComputeWorkerEntry,
  type ComputeWorkerTab,
} from "../utils/computeWorkerRegistry";

const props = defineProps<{
  open: boolean;
  currentTab?: string;
}>();

const emit = defineEmits<{
  (e: "close"): void;
}>();

const { t } = useI18n();

const {
  workersList,
  activeWorkerCount,
  busyWorkerCount,
  heavyActiveCount,
  isEcoMode,
  stopComputeWorker,
  pauseComputeWorker,
  resumeComputeWorker,
  stopAllComputeWorkers,
  setWorkerAutoStart,
  setComputeEcoMode,
} = useComputeWorkers();

const selectedTabFilter = ref<"all" | ComputeWorkerTab>("all");

const countActiveForTab = (tab: ComputeWorkerTab) =>
  workersList.value.filter((w) => w.tabs.includes(tab) && w.workerAlive).length;

const tabFilterOptions = computed<
  Array<{ id: "all" | ComputeWorkerTab; label: string; activeCount: number }>
>(() => [
  { id: "all", label: t("computeManager.tabAll"), activeCount: activeWorkerCount.value },
  { id: "channel", label: t("nav.channel"), activeCount: countActiveForTab("channel") },
  { id: "explorer", label: t("nav.explorer"), activeCount: countActiveForTab("explorer") },
  { id: "listen", label: t("nav.listen"), activeCount: countActiveForTab("listen") },
  { id: "types", label: t("nav.types"), activeCount: countActiveForTab("types") },
]);

const filteredWorkers = computed(() => {
  if (selectedTabFilter.value === "all") return workersList.value;
  return workersList.value.filter((w) => w.tabs.includes(selectedTabFilter.value as ComputeWorkerTab));
});

const formatTabsLabel = (tabs: ComputeWorkerTab[]): string => {
  const labels: Record<ComputeWorkerTab, string> = {
    channel: t("nav.channel"),
    explorer: t("nav.explorer"),
    listen: t("nav.listen"),
    types: t("nav.types"),
  };
  return tabs.map((tab) => labels[tab]).join(" / ");
};

const resourceTierLabel = (tier: ComputeResourceTier): string => {
  if (tier === "very-high") return t("computeManager.tierVeryHigh");
  if (tier === "high") return t("computeManager.tierHigh");
  return t("computeManager.tierMedium");
};

const resourceTierClass = (tier: ComputeResourceTier): string => {
  if (tier === "very-high") return "text-rose-600 dark:text-rose-400 font-medium";
  if (tier === "high") return "text-amber-600 dark:text-amber-400 font-medium";
  return "text-gray-500 dark:text-gray-400";
};

const statusLabel = (worker: ComputeWorkerEntry): string => {
  if (worker.status === "running") return t("computeManager.statusRunning");
  if (worker.status === "loading") return t("computeManager.statusLoading");
  if (worker.status === "paused") return t("computeManager.statusPaused");
  if (worker.status === "error") return t("computeManager.statusError");
  if (worker.workerAlive || worker.status === "idle") return t("computeManager.statusReady");
  return t("computeManager.statusStopped");
};

const statusTextClass = (worker: ComputeWorkerEntry): string => {
  if (worker.status === "running" || worker.status === "loading") {
    return "text-amber-600 dark:text-amber-400";
  }
  if (worker.status === "error") return "text-rose-600 dark:text-rose-400";
  if (worker.status === "paused") return "text-amber-600 dark:text-amber-400";
  if (worker.workerAlive || worker.status === "idle") {
    return "text-emerald-600 dark:text-emerald-400";
  }
  return "text-gray-400 dark:text-gray-500";
};

const onKeyDown = (ev: KeyboardEvent) => {
  if (ev.key === "Escape" && props.open) {
    emit("close");
  }
};

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen && props.currentTab) {
      if (
        props.currentTab === "channel" ||
        props.currentTab === "explorer" ||
        props.currentTab === "listen" ||
        props.currentTab === "types"
      ) {
        selectedTabFilter.value = "all";
      }
    }
  }
);

onMounted(() => {
  window.addEventListener("keydown", onKeyDown);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeyDown);
});
</script>
