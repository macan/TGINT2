<template>
  <section
    v-if="posts.length > 0 && currentChannelName"
    class="relative z-10 bg-white/85 dark:bg-gray-800/85 backdrop-blur-xl rounded-2xl border border-[#cfd5df] dark:border-gray-700 p-4 sm:p-6 shadow-sm mb-8 w-full max-w-full"
    :aria-label="t('explorer.briefing.title')"
  >
    <!-- Header Row -->
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <Sparkles class="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0" />
          <h4 class="text-sm font-bold text-gray-900 dark:text-white tracking-tight truncate">
            {{ t('explorer.briefing.title') }}
          </h4>
        </div>

        <!-- Clean Unboxed Metadata Line (Zero Pills, Tabular Numerals) -->
        <div
          class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400"
        >
          <span class="font-mono tabular-nums">
            {{ t('explorer.briefing.postsAnalyzed', { count: briefing?.postsAnalyzed ?? Math.min(posts.length, 45) }) }}
          </span>
          <span aria-hidden="true">·</span>
          <span>{{ activeEngineLabel }}</span>
          <template v-if="briefing?.tone">
            <span aria-hidden="true">·</span>
            <span>{{ briefing.tone }}</span>
          </template>
          <template v-if="hasUnanalyzedNewPosts && !isLoading">
            <span aria-hidden="true">·</span>
            <button
              type="button"
              @click="triggerBriefing(true)"
              class="text-teal-600 dark:text-teal-400 hover:underline font-semibold cursor-pointer whitespace-nowrap"
            >
              {{ t('explorer.briefing.updateWithNew', { count: unanalyzedDelta }) }}
            </button>
          </template>
        </div>
      </div>

      <!-- Right Controls: Segmented Engine Switcher + Utility Actions -->
      <div class="flex items-center gap-1.5 shrink-0">
        <!-- Segmented Engine Selector (shown when Gemini is available via user key or server key) -->
        <div
          v-if="canUseGemini"
          class="inline-flex items-center p-0.5 bg-gray-100 dark:bg-gray-900/70 rounded-lg border border-gray-200/70 dark:border-gray-700/70"
          role="group"
          :aria-label="t('explorer.briefing.engineSelector')"
        >
          <button
            type="button"
            @click="selectEngine('local')"
            class="px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            :class="
              effectiveEngine === 'local'
                ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
            :title="t('explorer.briefing.engineLocalHint')"
          >
            {{ t('explorer.briefing.engineLocalShort') }}
          </button>
          <button
            type="button"
            @click="selectEngine('gemini')"
            class="px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            :class="
              effectiveEngine === 'gemini'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-300 shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
            :title="t('explorer.briefing.engineGeminiHint')"
          >
            Gemini 3.1 Lite
          </button>
        </div>

        <button
          type="button"
          @click="handleManualRegenerate"
          class="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-teal-600 dark:hover:text-teal-400 hover:bg-gray-100 dark:hover:bg-gray-700/70 transition-colors cursor-pointer shrink-0"
          :title="t('explorer.briefing.refresh')"
        >
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isLoading }" />
        </button>

        <button
          v-if="briefing && briefing.overview"
          type="button"
          @click="copyBriefingText"
          class="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-teal-600 dark:hover:text-teal-400 hover:bg-gray-100 dark:hover:bg-gray-700/70 transition-colors cursor-pointer shrink-0"
          :title="copied ? t('explorer.briefing.copied') : t('explorer.briefing.copy')"
        >
          <Check v-if="copied" class="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
          <Copy v-else class="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          @click="toggleCollapsed"
          class="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700/70 transition-colors cursor-pointer shrink-0"
          :title="isCollapsed ? t('explorer.briefing.expand') : t('explorer.briefing.collapse')"
        >
          <ChevronDown v-if="isCollapsed" class="h-4 w-4" />
          <ChevronUp v-else class="h-4 w-4" />
        </button>
      </div>
    </div>

    <!-- Collapsible Body -->
    <div v-if="!isCollapsed" class="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700/70">
      <!-- Error State (Explicit, never masked with fake text) -->
      <div
        v-if="errorMessage && !isLoading"
        class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-2 text-xs text-rose-700 dark:text-rose-300"
      >
        <div class="flex items-start gap-2 min-w-0">
          <AlertCircle class="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
          <span class="leading-relaxed break-words">{{ errorMessage }}</span>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            @click="triggerBriefing(true)"
            class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-100 transition-colors cursor-pointer whitespace-nowrap"
          >
            {{ t('explorer.briefing.retry') }}
          </button>
          <button
            v-if="effectiveEngine === 'gemini'"
            type="button"
            @click="selectEngine('local')"
            class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            {{ t('explorer.briefing.switchToLocal') }}
          </button>
        </div>
      </div>

      <!-- Loading Skeleton (when no briefing is rendered yet for this channel) -->
      <div v-else-if="isLoading && !briefing" class="space-y-3" aria-busy="true">
        <div class="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          <Loader2 class="h-3.5 w-3.5 animate-spin text-teal-600 dark:text-teal-400 shrink-0" />
          <span>{{ loadingStageMessage }}</span>
        </div>
        <div class="space-y-2 animate-pulse">
          <div class="h-4 w-3/4 rounded bg-gray-100 dark:bg-gray-700/80"></div>
          <div class="h-3 w-full rounded bg-gray-100 dark:bg-gray-700/60"></div>
          <div class="h-3 w-5/6 rounded bg-gray-100 dark:bg-gray-700/60"></div>
        </div>
        <div class="pt-2 space-y-2 animate-pulse">
          <div class="h-3 w-11/12 rounded bg-gray-100 dark:bg-gray-700/50"></div>
          <div class="h-3 w-4/5 rounded bg-gray-100 dark:bg-gray-700/50"></div>
          <div class="h-3 w-3/4 rounded bg-gray-100 dark:bg-gray-700/50"></div>
        </div>
      </div>

      <!-- Empty / Media-Only Feed State -->
      <div
        v-else-if="briefing && briefing.substantivePostsCount === 0"
        class="text-xs text-gray-500 dark:text-gray-400 py-1"
      >
        {{ t('explorer.briefing.noTextContent') }}
      </div>

      <!-- Populated Briefing Content -->
      <div
        v-else-if="briefing"
        class="transition-opacity duration-200"
        :class="{ 'opacity-60': isLoading }"
      >
        <!-- Headline + Executive Overview -->
        <h5
          v-if="briefing.headline"
          class="text-sm sm:text-[15px] font-bold text-gray-900 dark:text-white leading-snug text-balance"
        >
          {{ briefing.headline }}
        </h5>
        <p
          v-if="shouldDisplayChineseTranslation(briefing.headline, briefing.headlineZh)"
          class="mt-1 text-xs sm:text-[13px] font-medium text-gray-500 dark:text-gray-400 leading-snug"
        >
          {{ briefing.headlineZh }}
        </p>

        <p
          v-if="briefing.overview && briefing.overview !== briefing.headline"
          class="mt-2 text-xs sm:text-[13px] text-gray-600 dark:text-gray-300 leading-relaxed"
        >
          {{ briefing.overview }}
        </p>
        <p
          v-if="
            briefing.overview &&
            briefing.overview !== briefing.headline &&
            shouldDisplayChineseTranslation(briefing.overview, briefing.overviewZh)
          "
          class="mt-1 text-xs text-gray-500 dark:text-gray-400 leading-relaxed"
        >
          {{ briefing.overviewZh }}
        </p>

        <!-- Key Takeaways List (Clean Editorial Numbering, Clickable Source Citations) -->
        <ol
          v-if="briefing.keyTakeaways.length > 0"
          class="mt-4 pt-3.5 border-t border-gray-100 dark:border-gray-700/60 space-y-3"
        >
          <li
            v-for="(item, idx) in briefing.keyTakeaways"
            :key="idx"
            class="flex items-start gap-2.5 text-xs sm:text-[13px] leading-relaxed"
          >
            <span
              class="font-mono tabular-nums text-[11px] font-semibold text-teal-600 dark:text-teal-400 pt-0.5 shrink-0 select-none"
            >
              {{ String(idx + 1).padStart(2, '0') }}.
            </span>
            <div class="min-w-0 flex-1">
              <div class="text-gray-700 dark:text-gray-200">
                <span
                  v-if="item.topic"
                  class="font-semibold text-gray-900 dark:text-white mr-1.5"
                >
                  {{ item.topic }}:
                </span>
                <span>{{ item.point }}</span>
                <span
                  v-if="item.postKeys.length > 0"
                  class="inline-flex items-center gap-1.5 ml-2 align-baseline"
                >
                  <button
                    v-for="(pKey, pIdx) in item.postKeys"
                    :key="pKey"
                    type="button"
                    @click="$emit('jump-to-post', pKey)"
                    class="font-mono tabular-nums text-[11px] font-semibold text-teal-600 dark:text-teal-400 hover:text-teal-700 dark:hover:text-teal-300 hover:underline cursor-pointer"
                    :title="t('explorer.briefing.jumpToPostHint', { num: item.postNumbers[pIdx] })"
                  >
                    #{{ item.postNumbers[pIdx] }}
                  </button>
                </span>
              </div>
              <p
                v-if="shouldDisplayChineseTranslation(item.point, item.pointZh)"
                class="mt-1 text-xs text-gray-500 dark:text-gray-400 leading-relaxed"
              >
                <span
                  v-if="shouldDisplayChineseTranslation(item.topic, item.topicZh)"
                  class="font-medium text-gray-600 dark:text-gray-300 mr-1"
                >
                  {{ item.topicZh }}：
                </span>
                <span>{{ item.pointZh }}</span>
              </p>
            </div>
          </li>
        </ol>

        <!-- Bottom Metadata Line: Themes & Optional Local Neural Model Cache Action -->
        <div
          v-if="briefing.dominantThemes.length > 0 || showModelWarmupOffer || isLoading || isTranslatingZh"
          class="mt-4 pt-3 border-t border-gray-100 dark:border-gray-700/60 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11px] text-gray-500 dark:text-gray-400"
        >
          <!-- Dominant Themes as Unboxed Text with · Separators -->
          <div v-if="briefing.dominantThemes.length > 0" class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
            <span class="font-semibold text-gray-600 dark:text-gray-300">
              {{ t('explorer.briefing.themesLabel') }}:
            </span>
            <template v-for="(theme, tIdx) in briefing.dominantThemes" :key="theme">
              <span v-if="tIdx > 0" aria-hidden="true">·</span>
              <span>{{ theme }}</span>
            </template>
          </div>

          <!-- Inline Refreshing Status, Chinese Translation Progress, or Optional Local Neural Cache Trigger -->
          <div class="flex items-center gap-2 shrink-0 ml-auto">
            <span
              v-if="isLoading"
              class="inline-flex items-center gap-1.5 text-teal-600 dark:text-teal-400"
            >
              <Loader2 class="h-3 w-3 animate-spin" />
              <span>{{ loadingStageMessage }}</span>
            </span>

            <span
              v-else-if="isTranslatingZh"
              class="inline-flex items-center gap-1.5 text-gray-500 dark:text-gray-400"
            >
              <Loader2 class="h-3 w-3 animate-spin text-teal-600 dark:text-teal-400" />
              <span>{{ t('explorer.briefing.translatingZh') }}</span>
            </span>

            <template v-else-if="isDownloadingModel">
              <span class="font-mono tabular-nums text-teal-600 dark:text-teal-400">
                {{ t('explorer.briefing.downloadingNeural', { percent: modelDownloadPercent }) }}
              </span>
              <button
                type="button"
                @click="cancelModelDownload"
                class="text-rose-600 dark:text-rose-400 hover:underline font-semibold cursor-pointer whitespace-nowrap"
              >
                {{ t('explorer.briefing.cancel') }}
              </button>
            </template>

            <button
              v-else-if="showModelWarmupOffer"
              type="button"
              @click="downloadAndUpgradeLocalNeural"
              class="text-teal-600 dark:text-teal-400 hover:underline font-semibold cursor-pointer whitespace-nowrap"
              :title="t('explorer.briefing.cacheLocalNeuralHint')"
            >
              {{ t('explorer.briefing.cacheLocalNeural') }}
            </button>
          </div>
        </div>
      </div>

      <!-- Idle / Paused State (Eco Mode or Auto-Start Off / Unloaded) -->
      <div
        v-else
        class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-1 text-xs text-gray-500 dark:text-gray-400"
      >
        <span class="leading-relaxed">
          {{ isEcoMode ? t('explorer.briefing.autoPausedEco') : t('explorer.briefing.autoPausedManual') }}
        </span>
        <button
          type="button"
          @click="handleManualRegenerate"
          class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          {{ t('explorer.briefing.generateNow') }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-vue-next";
import { useI18n } from "../../i18n";
import {
  abortBriefingModelDownload,
  briefingNeedsChineseTranslation,
  computePostsBriefingFingerprint,
  generateExplorerBriefing,
  getBriefingEngineCapabilities,
  getStoredUserGeminiKey,
  shouldDisplayChineseTranslation,
  translateBriefingToChineseIfNeeded,
  warmupBriefingLocalNeuralModel,
  type BriefingEngineChoice,
  type ExplorerBriefingData,
} from "../../utils/explorerBriefing";
import {
  isWorkerAutoStartAllowed,
  useComputeWorkers,
} from "../../utils/computeWorkerRegistry";

const props = defineProps<{
  posts: any[];
  currentChannelName: string;
  channelTitle?: string;
}>();

defineEmits<{
  (e: "jump-to-post", postKey: string): void;
}>();

const { t, locale } = useI18n();
const { workersMap, isEcoMode } = useComputeWorkers();

const COLLAPSE_STORAGE_KEY = "explorer_briefing_collapsed_v1";

const isCollapsed = ref<boolean>(
  typeof localStorage !== "undefined" && localStorage.getItem(COLLAPSE_STORAGE_KEY) === "1"
);
const engineChoice = ref<BriefingEngineChoice>("auto");
const userHasGeminiKey = ref<boolean>(getStoredUserGeminiKey().length > 0);
const serverHasGeminiKey = ref<boolean>(false);
const localNeuralCached = ref<boolean>(false);

const briefing = ref<ExplorerBriefingData | null>(null);
const isLoading = ref<boolean>(false);
const isTranslatingZh = ref<boolean>(false);
const loadingStage = ref<"idle-wait" | "embedding" | "synthesizing" | "gemini">("idle-wait");
const errorMessage = ref<string>("");
const copied = ref<boolean>(false);

const isDownloadingModel = ref<boolean>(false);
const modelDownloadPercent = ref<number>(0);

let activeAbortController: AbortController | null = null;
let translationAbortController: AbortController | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastGeneratedChannel = "";
let lastGeneratedPostCount = 0;

const canUseGemini = computed(() => userHasGeminiKey.value || serverHasGeminiKey.value);

const effectiveEngine = computed<"local" | "gemini">(() => {
  if (engineChoice.value === "gemini") return "gemini";
  if (engineChoice.value === "local") return "local";
  return userHasGeminiKey.value ? "gemini" : "local";
});

const activeEngineLabel = computed(() => {
  if (briefing.value) {
    if (briefing.value.engineUsed === "gemini-3.1-flash-lite") {
      return "Gemini 3.1 Flash Lite";
    }
    if (briefing.value.engineUsed === "local-neural") {
      const hw = briefing.value.provider === "webgpu" ? "WebGPU" : "WASM";
      return `${t("explorer.briefing.engineLocalNeural")} (${hw})`;
    }
    return t("explorer.briefing.engineLocalFast");
  }
  return effectiveEngine.value === "gemini"
    ? "Gemini 3.1 Flash Lite"
    : localNeuralCached.value
      ? t("explorer.briefing.engineLocalNeural")
      : t("explorer.briefing.engineLocalFast");
});

const loadingStageMessage = computed(() => {
  if (loadingStage.value === "gemini") {
    return t("explorer.briefing.loadingGemini");
  }
  if (loadingStage.value === "embedding") {
    return t("explorer.briefing.loadingNeural");
  }
  return t("explorer.briefing.loadingFast");
});

const showModelWarmupOffer = computed(() => {
  return (
    effectiveEngine.value === "local" &&
    !localNeuralCached.value &&
    briefing.value?.engineUsed === "local-fast"
  );
});

const unanalyzedDelta = computed(() => {
  if (!briefing.value) return 0;
  const currentCap = Math.min(props.posts.length, 45);
  return Math.max(0, currentCap - briefing.value.postsAnalyzed);
});

const hasUnanalyzedNewPosts = computed(() => unanalyzedDelta.value > 0);

const toggleCollapsed = () => {
  isCollapsed.value = !isCollapsed.value;
  try {
    localStorage.setItem(COLLAPSE_STORAGE_KEY, isCollapsed.value ? "1" : "0");
  } catch {
    // ignore storage errors
  }
  if (
    !isCollapsed.value &&
    !briefing.value &&
    props.posts.length > 0 &&
    isWorkerAutoStartAllowed("explorer-briefing")
  ) {
    scheduleBriefing(false, 80);
  }
};

const handleManualRegenerate = () => {
  if (isCollapsed.value) {
    isCollapsed.value = false;
    try {
      localStorage.setItem(COLLAPSE_STORAGE_KEY, "0");
    } catch {
      // ignore storage errors
    }
  }
  void triggerBriefing(true);
};

const selectEngine = (choice: "local" | "gemini") => {
  if (effectiveEngine.value === choice && briefing.value && !errorMessage.value) return;
  engineChoice.value = choice;
  errorMessage.value = "";
  if (isCollapsed.value) {
    isCollapsed.value = false;
  }
  triggerBriefing(false);
};

const copyBriefingText = async () => {
  if (!briefing.value) return;
  const lines: string[] = [];
  if (briefing.value.headline) {
    lines.push(briefing.value.headline);
    if (shouldDisplayChineseTranslation(briefing.value.headline, briefing.value.headlineZh)) {
      lines.push(briefing.value.headlineZh!);
    }
  }
  if (briefing.value.overview && briefing.value.overview !== briefing.value.headline) {
    lines.push("", briefing.value.overview);
    if (shouldDisplayChineseTranslation(briefing.value.overview, briefing.value.overviewZh)) {
      lines.push(briefing.value.overviewZh!);
    }
  }
  if (briefing.value.keyTakeaways.length > 0) {
    lines.push("");
    briefing.value.keyTakeaways.forEach((item, i) => {
      const prefix = item.topic ? `${item.topic}: ` : "";
      lines.push(`${i + 1}. ${prefix}${item.point}`);
      if (shouldDisplayChineseTranslation(item.point, item.pointZh)) {
        const zhPrefix = shouldDisplayChineseTranslation(item.topic, item.topicZh)
          ? `${item.topicZh}：`
          : "";
        lines.push(`   ${zhPrefix}${item.pointZh}`);
      }
    });
  }
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1800);
  } catch {
    // ignore clipboard failure
  }
};

const cancelActiveRun = () => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  if (translationAbortController) {
    translationAbortController.abort();
    translationAbortController = null;
  }
  isTranslatingZh.value = false;
};

const runNonBlockingChineseTranslation = async (data: ExplorerBriefingData) => {
  if (!briefingNeedsChineseTranslation(data)) return;
  if (translationAbortController) {
    translationAbortController.abort();
  }
  const tController = new AbortController();
  translationAbortController = tController;
  isTranslatingZh.value = true;
  try {
    const translated = await translateBriefingToChineseIfNeeded(data, tController.signal);
    if (tController.signal.aborted) return;
    // Ensure we are still displaying the same briefing before applying translation
    if (briefing.value && briefing.value.fingerprint === translated.fingerprint) {
      briefing.value = translated;
    }
  } catch (err: any) {
    if (tController.signal.aborted || err?.name === "AbortError") return;
    console.warn("[ExplorerBriefing] Background Chinese translation skipped:", err);
  } finally {
    if (translationAbortController === tController) {
      isTranslatingZh.value = false;
      translationAbortController = null;
    }
  }
};

const triggerBriefing = async (forceRefresh = false) => {
  cancelActiveRun();

  const ch = props.currentChannelName?.trim();
  if (!ch || !Array.isArray(props.posts) || props.posts.length === 0) {
    briefing.value = null;
    errorMessage.value = "";
    isLoading.value = false;
    return;
  }

  // Re-check stored user Gemini key dynamically (in case user updated it in Hots tab)
  userHasGeminiKey.value = getStoredUserGeminiKey().length > 0;

  const controller = new AbortController();
  activeAbortController = controller;
  isLoading.value = true;
  errorMessage.value = "";

  try {
    const res = await generateExplorerBriefing({
      channelName: ch,
      channelTitle: props.channelTitle || ch,
      posts: props.posts,
      locale: locale.value || "en",
      engineChoice: engineChoice.value,
      forceRefresh,
      signal: controller.signal,
      onStageChange: (stage) => {
        if (!controller.signal.aborted) {
          loadingStage.value = stage;
        }
      },
    });

    if (controller.signal.aborted) return;
    briefing.value = res;
    localNeuralCached.value = res.localNeuralCached;
    lastGeneratedChannel = ch;
    lastGeneratedPostCount = props.posts.length;

    // Non-blocking pass: if generated briefing content is non-Chinese, translate below original text
    if (briefingNeedsChineseTranslation(res)) {
      void runNonBlockingChineseTranslation(res);
    }
  } catch (err: any) {
    if (controller.signal.aborted || err?.name === "AbortError") {
      return;
    }
    errorMessage.value =
      err instanceof Error ? err.message : String(err || "Failed to generate briefing");
  } finally {
    if (activeAbortController === controller) {
      isLoading.value = false;
      activeAbortController = null;
    }
  }
};

const scheduleBriefing = (forceRefresh = false, delayMs = 260) => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    triggerBriefing(forceRefresh);
  }, delayMs);
};

const downloadAndUpgradeLocalNeural = async () => {
  if (isDownloadingModel.value) return;
  isDownloadingModel.value = true;
  modelDownloadPercent.value = 0;
  try {
    await warmupBriefingLocalNeuralModel((pct) => {
      modelDownloadPercent.value = pct;
    });
    localNeuralCached.value = true;
    isDownloadingModel.value = false;
    // Automatically upgrade the current briefing using the freshly cached local neural model
    triggerBriefing(true);
  } catch {
    isDownloadingModel.value = false;
  }
};

const cancelModelDownload = () => {
  abortBriefingModelDownload();
  isDownloadingModel.value = false;
};

const refreshCapabilities = async () => {
  const caps = await getBriefingEngineCapabilities();
  userHasGeminiKey.value = caps.userHasGeminiKey;
  serverHasGeminiKey.value = caps.serverHasGeminiKey;
  localNeuralCached.value = caps.localNeuralCached;
};

// Watch channel switches and post arrivals without blocking main render
watch(
  () => [
    props.currentChannelName,
    computePostsBriefingFingerprint(props.currentChannelName, props.posts.slice(0, 45)),
  ] as const,
  ([newChannel]) => {
    const ch = (newChannel || "").trim();
    if (!ch || props.posts.length === 0) {
      cancelActiveRun();
      briefing.value = null;
      errorMessage.value = "";
      isLoading.value = false;
      lastGeneratedChannel = "";
      lastGeneratedPostCount = 0;
      return;
    }

    const isChannelSwitch = ch !== lastGeneratedChannel;
    if (isChannelSwitch) {
      briefing.value = null;
      errorMessage.value = "";
      // Reset to auto-default on channel switch so user-provided key vs local neural works predictably
      engineChoice.value = "auto";
      userHasGeminiKey.value = getStoredUserGeminiKey().length > 0;
    }

    if (isCollapsed.value) {
      return;
    }

    if (!isWorkerAutoStartAllowed("explorer-briefing")) {
      return;
    }

    // On initial load of a channel: auto-summarize after idle debounce.
    // On infinite scroll (more posts loaded for the same channel):
    // - Local engine: silently refresh after a gentle debounce.
    // - Gemini engine: avoid burning API quota on every scroll page; show inline "Update (+N new)" link instead.
    if (isChannelSwitch || !briefing.value) {
      scheduleBriefing(false, 240);
    } else if (
      effectiveEngine.value === "local" &&
      props.posts.length > lastGeneratedPostCount &&
      lastGeneratedPostCount < 45
    ) {
      scheduleBriefing(false, 650);
    }
  },
  { immediate: true }
);

// Automatically resume synthesis when Eco Mode is turned off or briefing auto-start is re-enabled
watch(
  () => [
    isEcoMode.value,
    workersMap["explorer-briefing"].autoStartEnabled,
    workersMap["hots-embed"].autoStartEnabled,
  ] as const,
  ([eco, briefingAuto, embedAuto], [prevEco, prevBriefingAuto, prevEmbedAuto]) => {
    if (isCollapsed.value || !props.currentChannelName?.trim() || props.posts.length === 0) {
      return;
    }

    const reEnabledBriefing =
      (briefingAuto && prevBriefingAuto === false) || (eco === false && prevEco === true);
    if (reEnabledBriefing && !briefing.value && !isLoading.value) {
      scheduleBriefing(true, 120);
      return;
    }

    const reEnabledNeural =
      ((embedAuto && prevEmbedAuto === false) || (eco === false && prevEco === true)) &&
      effectiveEngine.value === "local" &&
      localNeuralCached.value &&
      briefing.value?.engineUsed === "local-fast" &&
      !isLoading.value;
    if (reEnabledNeural) {
      scheduleBriefing(true, 180);
    }
  }
);

// Refresh briefing language when UI locale changes (only if expanded & populated)
watch(locale, () => {
  if (!isCollapsed.value && briefing.value && props.posts.length > 0) {
    scheduleBriefing(false, 180);
  }
});

// Listen for storage events (e.g., Gemini API key saved in another tab)
const handleStorageChange = (ev: StorageEvent) => {
  if (ev.key === "gemini_api_key") {
    userHasGeminiKey.value = getStoredUserGeminiKey().length > 0;
    if (engineChoice.value === "auto" && !isCollapsed.value && props.posts.length > 0) {
      scheduleBriefing(false, 200);
    }
  }
};

onMounted(() => {
  refreshCapabilities();
  if (typeof window !== "undefined") {
    window.addEventListener("storage", handleStorageChange);
  }
});

onUnmounted(() => {
  cancelActiveRun();
  if (typeof window !== "undefined") {
    window.removeEventListener("storage", handleStorageChange);
  }
});
</script>
