<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "../../i18n";
import {
  AlertCircle,
  AtSign,
  CopyCheck,
  ExternalLink,
  Hash,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  RefreshCw,
  ScanSearch,
  Search,
  Type,
  Upload,
  User,
  X,
  ZoomIn,
} from "lucide-vue-next";
import MemoryQuickToggle from "../memory/MemoryQuickToggle.vue";
import {
  PROFILE_VISUAL_REGIONS,
  PROFILE_VISUAL_TOPICS,
  fetchVisualProfileIndexStatus,
  formatVisualRegionLabel,
  formatVisualTopicLabel,
  normalizeChannelQueryKey,
  searchVisualProfilesByChannel,
  searchVisualProfilesByText,
  searchVisualProfilesByUpload,
  validateUploadImageFile,
  type ProfileEntityType,
  type ProfileIndexStats,
  type ProfileNameSearchScope,
  type ProfilePublicStatusResponse,
  type ProfileSearchScope,
  type ProfileSimilarityHit,
  type ProfileVisualSearchMode,
} from "../../utils/remoteProfileVisualSearch";

const emit = defineEmits<{
  (e: "open-explorer", payload: { handle: string; channel: any }): void;
  (e: "inspect-profile", handle: string): void;
}>();

const { t } = useI18n();

const rootRef = ref<HTMLElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);

// Search mode & inputs
const searchMode = ref<ProfileVisualSearchMode>("channel");
const channelInput = ref("");
const textPromptInput = ref("");
const uploadedFile = ref<File | null>(null);
const uploadedPreviewUrl = ref<string | null>(null);
const isDraggingFile = ref(false);

// Separated scopes per OpenAPI contract:
// - Name-based search supports auto | channel | user | all (default: auto)
// - Text & Upload search support channel | user | all (default: channel)
const nameScope = ref<ProfileNameSearchScope>("auto");
const mediaScope = ref<ProfileSearchScope>("channel");

// Filters & view state
const selectedTopic = ref("");
const selectedRegion = ref("");
const minSimilarityPercent = ref(0);
const topK = ref(24);
const viewMode = ref<"card" | "list">("card");
const topKOptions = [12, 24, 48, 100];

const sampleTextPrompts = [
  "military emblem badge",
  "national flag",
  "bitcoin crypto logo",
  "breaking news broadcast",
  "cute cat",
];

// Index status (lazy fetched on mount)
const indexStatus = ref<ProfilePublicStatusResponse | null>(null);
const isLoadingStatus = ref(false);
let statusAbortController: AbortController | null = null;

// Active query & search result state
interface ActiveQuerySummary {
  mode: ProfileVisualSearchMode;
  label: string;
  sublabel?: string;
  previewUrl?: string;
  entityType?: ProfileEntityType;
  resolvedScope?: ProfileSearchScope;
  requestedScope?: ProfileNameSearchScope;
  onTheFly?: boolean;
  totalMs?: number;
  encodeMs?: number;
  searchMs?: number;
  indexedCount?: number;
}

const isSearching = ref(false);
const hasSearched = ref(false);
const queryError = ref<string | null>(null);
const results = ref<ProfileSimilarityHit[]>([]);
const activeQuery = ref<ActiveQuerySummary | null>(null);
const lastExecutedMode = ref<ProfileVisualSearchMode | null>(null);
const lastChannelKey = ref("");
const lastTextQuery = ref("");
const queryImageFailed = ref(false);
const failedImageKeys = ref<Record<string, boolean>>({});

let searchAbortController: AbortController | null = null;
let searchRequestSeq = 0;
let filterRerunTimer: ReturnType<typeof setTimeout> | null = null;

const activeScope = computed<ProfileNameSearchScope>({
  get() {
    return searchMode.value === "channel" ? nameScope.value : mediaScope.value;
  },
  set(val: ProfileNameSearchScope) {
    if (searchMode.value === "channel") {
      nameScope.value = val;
    } else if (val === "channel" || val === "user" || val === "all") {
      mediaScope.value = val;
    } else {
      mediaScope.value = "channel";
    }
  },
});

const scopeOptions = computed<Array<{ value: ProfileNameSearchScope; label: string }>>(() => {
  const base: Array<{ value: ProfileNameSearchScope; label: string }> = [
    { value: "channel", label: t("channels.channels") },
    { value: "user", label: t("channels.users") },
    { value: "all", label: t("channels.visualScopeAll") },
  ];
  if (searchMode.value === "channel") {
    return [{ value: "auto", label: t("channels.visualScopeAuto") }, ...base];
  }
  return base;
});

const isUserOnlyScope = computed(() => activeScope.value === "user");

const sliderMaxPercent = computed(() => (searchMode.value === "text" ? 40 : 95));

const indexedChannelsCount = computed(() => {
  return indexStatus.value?.index?.indexed_count ?? indexStatus.value?.counts?.embedded ?? 0;
});

const catalogChannelsTotal = computed(() => {
  return typeof indexStatus.value?.counts?.total === "number" ? indexStatus.value.counts.total : 0;
});

const indexedUsersCount = computed(() => {
  return (
    indexStatus.value?.users?.index?.indexed_count ??
    indexStatus.value?.users?.counts?.embedded ??
    0
  );
});

const catalogUsersTotal = computed(() => {
  return typeof indexStatus.value?.users?.counts?.total === "number"
    ? indexStatus.value.users.counts.total
    : 0;
});

const statusTooltip = computed(() => {
  const parts: string[] = [];
  if (catalogChannelsTotal.value > 0) {
    parts.push(
      `${t("channels.channels")}: ${indexedChannelsCount.value.toLocaleString()} / ${catalogChannelsTotal.value.toLocaleString()}`
    );
  }
  if (catalogUsersTotal.value > 0) {
    parts.push(
      `${t("channels.users")}: ${indexedUsersCount.value.toLocaleString()} / ${catalogUsersTotal.value.toLocaleString()}`
    );
  }
  return parts.join(" · ");
});

const hasActiveFilters = computed(() => {
  const hasChannelFilters =
    !isUserOnlyScope.value && Boolean(selectedTopic.value || selectedRegion.value);
  return hasChannelFilters || minSimilarityPercent.value > 0;
});

function setUploadedPreview(file: File | null) {
  if (uploadedPreviewUrl.value) {
    URL.revokeObjectURL(uploadedPreviewUrl.value);
    uploadedPreviewUrl.value = null;
  }
  uploadedFile.value = file;
  if (file) {
    uploadedPreviewUrl.value = URL.createObjectURL(file);
  }
}

function switchMode(mode: ProfileVisualSearchMode) {
  if (searchMode.value === mode) return;
  searchMode.value = mode;
  queryError.value = null;
  if (mode === "text" && minSimilarityPercent.value > 40) {
    minSimilarityPercent.value = 0;
  }
}

function selectScope(val: ProfileNameSearchScope) {
  activeScope.value = val;
}

function updateStatsFromSearchIndex(
  scope: ProfileSearchScope | undefined,
  index?: ProfileIndexStats
) {
  if (!index) return;
  if (scope === "user") {
    if (indexStatus.value) {
      indexStatus.value = {
        ...indexStatus.value,
        users: {
          ...(indexStatus.value.users || {}),
          index,
        },
      };
    }
    return;
  }
  if (scope === "channel") {
    if (indexStatus.value) {
      indexStatus.value = {
        ...indexStatus.value,
        index,
      };
    } else {
      indexStatus.value = { index };
    }
  }
}

async function loadIndexStatus() {
  if (statusAbortController) {
    statusAbortController.abort();
  }
  const controller = new AbortController();
  statusAbortController = controller;
  isLoadingStatus.value = true;
  try {
    const status = await fetchVisualProfileIndexStatus(controller.signal);
    if (!controller.signal.aborted) {
      indexStatus.value = status;
    }
  } catch (err: any) {
    if (err?.name !== "AbortError") {
      console.warn("[VisualSearch] Status check skipped:", err?.message || err);
    }
  } finally {
    if (statusAbortController === controller) {
      isLoadingStatus.value = false;
      statusAbortController = null;
    }
  }
}

function buildSearchOptions(signal: AbortSignal, scopeOverride?: ProfileNameSearchScope) {
  const scope = scopeOverride ?? activeScope.value;
  const minScore = minSimilarityPercent.value > 0 ? minSimilarityPercent.value / 100 : -1;
  return {
    scope,
    topK: topK.value,
    minScore,
    topic: scope !== "user" && selectedTopic.value ? selectedTopic.value : undefined,
    region: scope !== "user" && selectedRegion.value ? selectedRegion.value : undefined,
    signal,
  };
}

function beginSearch(): { seq: number; controller: AbortController } {
  if (searchAbortController) {
    searchAbortController.abort();
  }
  const controller = new AbortController();
  searchAbortController = controller;
  searchRequestSeq += 1;
  isSearching.value = true;
  queryError.value = null;
  queryImageFailed.value = false;
  failedImageKeys.value = {};
  return { seq: searchRequestSeq, controller };
}

function formatScopeLabel(scope?: ProfileSearchScope): string {
  if (scope === "user") return t("channels.users");
  if (scope === "all") return t("channels.visualScopeAllProfiles");
  return t("channels.channels");
}

function formatEntityTypeLabel(entityType?: ProfileEntityType): string {
  return entityType === "user" ? t("channels.user") : t("channels.visualTypeChannel");
}

async function runChannelSearch(rawInput?: string, scopeOverride?: ProfileNameSearchScope) {
  const source = typeof rawInput === "string" ? rawInput : channelInput.value;
  const normalized = normalizeChannelQueryKey(source);
  if (!normalized) return;

  searchMode.value = "channel";
  if (scopeOverride) {
    nameScope.value = scopeOverride;
  }
  const requestedScope = nameScope.value;

  channelInput.value = normalized;
  lastChannelKey.value = normalized;
  lastExecutedMode.value = "channel";

  const { seq, controller } = beginSearch();
  activeQuery.value = {
    mode: "channel",
    label: `@${normalized}`,
    sublabel: t("channels.visualModeChannel"),
    requestedScope,
    previewUrl: `https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(normalized)}`,
  };

  try {
    const res = await searchVisualProfilesByChannel(normalized, {
      ...buildSearchOptions(controller.signal, requestedScope),
      fetchIfMissing: true,
    });
    if (seq !== searchRequestSeq || controller.signal.aborted) return;

    const resolvedScope: ProfileSearchScope = res.scope || "channel";
    updateStatsFromSearchIndex(resolvedScope, res.index);
    results.value = Array.isArray(res.results) ? res.results : [];
    hasSearched.value = true;

    const q = res.query;
    const detectedType: ProfileEntityType =
      q?.entity_type === "user" ? "user" : "channel";
    const refTitle = q?.display_name?.trim() || `@${q?.channel_key || normalized}`;
    const subParts: string[] = [];
    if (q?.display_name && q?.channel_key) {
      subParts.push(`@${q.channel_key}`);
    }
    subParts.push(formatEntityTypeLabel(detectedType));
    if (q?.topic) {
      subParts.push(formatVisualTopicLabel(q.topic));
    }
    if (q?.target_country) {
      subParts.push(formatVisualRegionLabel(q.target_country));
    }

    activeQuery.value = {
      mode: "channel",
      label: refTitle,
      sublabel: subParts.join(" · "),
      previewUrl:
        q?.image_url ||
        `https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(q?.channel_key || normalized)}`,
      entityType: detectedType,
      resolvedScope,
      requestedScope: res.scope_requested || requestedScope,
      onTheFly: Boolean(res.on_the_fly),
      totalMs: res.total_ms,
      searchMs: res.search_ms,
      indexedCount: res.index?.indexed_count,
    };
  } catch (err: any) {
    if (seq !== searchRequestSeq || err?.name === "AbortError") return;
    results.value = [];
    hasSearched.value = true;
    queryError.value = err?.message || t("channels.visualSearchErrorTitle");
  } finally {
    if (seq === searchRequestSeq) {
      isSearching.value = false;
      searchAbortController = null;
    }
  }
}

async function runTextSearch(rawPrompt?: string) {
  const prompt = (typeof rawPrompt === "string" ? rawPrompt : textPromptInput.value).trim();
  if (!prompt) return;

  searchMode.value = "text";
  const requestedScope = mediaScope.value;
  textPromptInput.value = prompt;
  lastTextQuery.value = prompt;
  lastExecutedMode.value = "text";

  const { seq, controller } = beginSearch();
  activeQuery.value = {
    mode: "text",
    label: `“${prompt}”`,
    sublabel: t("channels.visualModeText"),
    resolvedScope: requestedScope,
  };

  try {
    const res = await searchVisualProfilesByText(
      prompt,
      buildSearchOptions(controller.signal, requestedScope)
    );
    if (seq !== searchRequestSeq || controller.signal.aborted) return;

    const resolvedScope: ProfileSearchScope = res.scope || requestedScope;
    updateStatsFromSearchIndex(resolvedScope, res.index);
    results.value = Array.isArray(res.results) ? res.results : [];
    hasSearched.value = true;
    activeQuery.value = {
      mode: "text",
      label: `“${res.query?.text || prompt}”`,
      sublabel: t("channels.visualModeText"),
      resolvedScope,
      totalMs: res.total_ms,
      encodeMs: res.encode_ms,
      searchMs: res.search_ms,
      indexedCount: res.index?.indexed_count,
    };
  } catch (err: any) {
    if (seq !== searchRequestSeq || err?.name === "AbortError") return;
    results.value = [];
    hasSearched.value = true;
    queryError.value = err?.message || t("channels.visualSearchErrorTitle");
  } finally {
    if (seq === searchRequestSeq) {
      isSearching.value = false;
      searchAbortController = null;
    }
  }
}

async function runUploadSearch(fileOverride?: File | null) {
  const file = fileOverride ?? uploadedFile.value;
  if (!file) return;

  const validationErr = validateUploadImageFile(file);
  if (validationErr) {
    searchMode.value = "upload";
    queryError.value = validationErr;
    return;
  }

  if (file !== uploadedFile.value) {
    setUploadedPreview(file);
  }

  searchMode.value = "upload";
  const requestedScope = mediaScope.value;
  lastExecutedMode.value = "upload";

  const { seq, controller } = beginSearch();
  activeQuery.value = {
    mode: "upload",
    label: file.name || t("channels.visualUploadedImage"),
    sublabel: formatFileSize(file.size),
    previewUrl: uploadedPreviewUrl.value || undefined,
    resolvedScope: requestedScope,
  };

  try {
    const res = await searchVisualProfilesByUpload(
      file,
      buildSearchOptions(controller.signal, requestedScope)
    );
    if (seq !== searchRequestSeq || controller.signal.aborted) return;

    const resolvedScope: ProfileSearchScope = res.scope || requestedScope;
    updateStatsFromSearchIndex(resolvedScope, res.index);
    results.value = Array.isArray(res.results) ? res.results : [];
    hasSearched.value = true;
    const dims =
      res.query?.width && res.query?.height ? `${res.query.width}×${res.query.height}` : "";
    const subParts = [formatFileSize(file.size), dims].filter(Boolean);
    activeQuery.value = {
      mode: "upload",
      label: res.query?.filename || file.name || t("channels.visualUploadedImage"),
      sublabel: subParts.join(" · "),
      previewUrl: uploadedPreviewUrl.value || undefined,
      resolvedScope,
      totalMs: res.total_ms,
      encodeMs: res.encode_ms,
      searchMs: res.search_ms,
      indexedCount: res.index?.indexed_count,
    };
  } catch (err: any) {
    if (seq !== searchRequestSeq || err?.name === "AbortError") return;
    results.value = [];
    hasSearched.value = true;
    queryError.value = err?.message || t("channels.visualSearchErrorTitle");
  } finally {
    if (seq === searchRequestSeq) {
      isSearching.value = false;
      searchAbortController = null;
    }
  }
}

function rerunActiveSearch() {
  if (!hasSearched.value || !lastExecutedMode.value) return;
  if (lastExecutedMode.value === "channel" && lastChannelKey.value) {
    void runChannelSearch(lastChannelKey.value);
  } else if (lastExecutedMode.value === "text" && lastTextQuery.value) {
    void runTextSearch(lastTextQuery.value);
  } else if (lastExecutedMode.value === "upload" && uploadedFile.value) {
    void runUploadSearch(uploadedFile.value);
  }
}

watch([nameScope, mediaScope, selectedTopic, selectedRegion, topK, minSimilarityPercent], () => {
  if (!hasSearched.value || !lastExecutedMode.value) return;
  // Avoid rerunning a previous text/upload query when only nameScope changed, and vice versa
  if (filterRerunTimer) clearTimeout(filterRerunTimer);
  filterRerunTimer = setTimeout(() => {
    filterRerunTimer = null;
    rerunActiveSearch();
  }, 220);
});

function clearSearch() {
  if (searchAbortController) {
    searchAbortController.abort();
    searchAbortController = null;
  }
  searchRequestSeq += 1;
  isSearching.value = false;
  hasSearched.value = false;
  queryError.value = null;
  results.value = [];
  activeQuery.value = null;
  lastExecutedMode.value = null;
  failedImageKeys.value = {};
  queryImageFailed.value = false;
}

function resetFilters() {
  selectedTopic.value = "";
  selectedRegion.value = "";
  minSimilarityPercent.value = 0;
}

function triggerFileDialog() {
  fileInputRef.value?.click();
}

function handleFileSelected(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  void runUploadSearch(file);
}

function handleDrop(ev: DragEvent) {
  isDraggingFile.value = false;
  const file = ev.dataTransfer?.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  void runUploadSearch(file);
}

function handlePaste(ev: ClipboardEvent) {
  const items = ev.clipboardData?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        ev.preventDefault();
        void runUploadSearch(file);
        return;
      }
    }
  }
}

async function triggerFindSimilarForProfile(rawProfile: any, entityType?: "channel" | "user") {
  const handle =
    rawProfile?.username ||
    rawProfile?.channel_key ||
    rawProfile?.name ||
    rawProfile?.key ||
    rawProfile?.id ||
    "";
  const normalized = normalizeChannelQueryKey(String(handle));
  if (!normalized) return;
  searchMode.value = "channel";
  channelInput.value = normalized;
  const targetScope: ProfileNameSearchScope =
    entityType === "user" ? "user" : entityType === "channel" ? "channel" : "auto";
  rootRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  await runChannelSearch(normalized, targetScope);
}

function isUserHit(hit: ProfileSimilarityHit): boolean {
  return hit.entity_type === "user";
}

function getHitKey(hit: ProfileSimilarityHit): string {
  return `${hit.entity_type || "channel"}:${hit.channel_key_lower || hit.channel_key}`;
}

function handleOpenExplorer(hit: ProfileSimilarityHit) {
  const handle = hit.channel_key;
  if (!handle) return;
  emit("open-explorer", {
    handle,
    channel: {
      username: hit.channel_key,
      key: hit.channel_key,
      name: hit.channel_key,
      title: hit.display_name || hit.channel_key,
      photo:
        hit.image_url ||
        `https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(hit.channel_key)}`,
    },
  });
}

function handleInspectProfile(hit: ProfileSimilarityHit) {
  if (!hit.channel_key) return;
  emit("inspect-profile", hit.channel_key);
}

function handleFindSimilarFromHit(hit: ProfileSimilarityHit) {
  if (!hit.channel_key) return;
  // Preserve "all" if user was searching across both indexes; otherwise follow hit type or auto
  const nextScope: ProfileNameSearchScope =
    activeQuery.value?.resolvedScope === "all"
      ? "all"
      : hit.entity_type === "user"
        ? "user"
        : "auto";
  void runChannelSearch(hit.channel_key, nextScope);
}

function buildMemoryChannelPayload(hit: ProfileSimilarityHit) {
  return {
    username: hit.channel_key,
    key: hit.channel_key,
    name: hit.channel_key,
    title: hit.display_name || hit.channel_key,
    photo:
      hit.image_url ||
      `https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(hit.channel_key)}`,
    topic: hit.topic || undefined,
    target_country: hit.target_country || undefined,
  };
}

function getHitTitle(hit: ProfileSimilarityHit): string {
  return (hit.display_name || "").trim() || hit.channel_key;
}

function getHitAvatarUrl(hit: ProfileSimilarityHit): string {
  if (hit.image_url && hit.image_url.trim()) return hit.image_url.trim();
  return `https://i.gogingko.net/api/v1/v/telegram-profile/${encodeURIComponent(hit.channel_key)}`;
}

function getDisplayInitial(label: string): string {
  const clean = (label || "").replace(/^@/, "").trim();
  return clean ? clean.charAt(0).toUpperCase() : "?";
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatLatency(ms?: number): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

function formatScorePercent(score?: number | null): string {
  if (score == null || !Number.isFinite(score)) return "—";
  return `${(Math.max(0, Math.min(1, score)) * 100).toFixed(1)}%`;
}

function scoreBarWidth(score?: number | null): string {
  if (score == null || !Number.isFinite(score)) return "0%";
  const clamped = Math.max(0, Math.min(1, score));
  const visualRatio =
    activeQuery.value?.mode === "text" ? Math.min(1, clamped / 0.25) : clamped;
  return `${Math.max(4, Math.min(100, Math.round(visualRatio * 100)))}%`;
}

function scoreTextClass(score?: number | null): string {
  if (score == null || !Number.isFinite(score)) return "text-gray-500 dark:text-gray-400";
  if (activeQuery.value?.mode === "text") {
    if (score >= 0.14) return "text-emerald-700 dark:text-emerald-400";
    if (score >= 0.09) return "text-teal-700 dark:text-teal-400";
    return "text-gray-700 dark:text-gray-300";
  }
  if (score >= 0.8) return "text-emerald-700 dark:text-emerald-400";
  if (score >= 0.65) return "text-teal-700 dark:text-teal-400";
  return "text-gray-700 dark:text-gray-300";
}

function scoreBarClass(score?: number | null): string {
  if (score == null || !Number.isFinite(score)) return "bg-gray-300 dark:bg-gray-600";
  if (activeQuery.value?.mode === "text") {
    if (score >= 0.14) return "bg-emerald-600 dark:bg-emerald-400";
    if (score >= 0.09) return "bg-teal-600 dark:bg-teal-400";
    return "bg-slate-400 dark:bg-slate-500";
  }
  if (score >= 0.8) return "bg-emerald-600 dark:bg-emerald-400";
  if (score >= 0.65) return "bg-teal-600 dark:bg-teal-400";
  return "bg-slate-400 dark:bg-slate-500";
}

function buildHitMetadataSegments(hit: ProfileSimilarityHit): string[] {
  const segs: string[] = [];
  if (hit.channel_id) {
    segs.push(`ID ${hit.channel_id}`);
  }
  if (hit.topic) {
    segs.push(formatVisualTopicLabel(hit.topic));
  }
  if (hit.target_country && hit.target_country !== "none") {
    segs.push(formatVisualRegionLabel(hit.target_country));
  }
  if (hit.listen_folder_path) {
    segs.push(hit.listen_folder_path);
  } else if (hit.in_listen) {
    segs.push(t("channels.visualMonitored"));
  }
  if (hit.has_linked_group) {
    segs.push(hit.group_title ? hit.group_title : t("channels.visualLinkedGroup"));
  }
  if (typeof hit.read_value_score === "number" && Number.isFinite(hit.read_value_score)) {
    segs.push(`${t("channels.visualReadValue")} ${hit.read_value_score.toFixed(1)}`);
  }
  return segs;
}

function tryToggleNumericProfileUrl(img: HTMLImageElement): boolean {
  if (!img?.src || !img.src.includes("/telegram-profile/") || img.dataset.retried) {
    return false;
  }
  img.dataset.retried = "true";
  const parts = img.src.split("/telegram-profile/");
  if (parts.length < 2) return false;
  const rawIdent = decodeURIComponent(parts[1].split(/[?#]/)[0] || "").trim();
  if (!/^-?\d+$/.test(rawIdent)) return false;
  const toggled = rawIdent.startsWith("-100") ? rawIdent.slice(4) : `-100${rawIdent}`;
  img.src = `${parts[0]}/telegram-profile/${encodeURIComponent(toggled)}`;
  return true;
}

function handleQueryImageError(ev: Event) {
  const target = ev.target as HTMLImageElement | null;
  if (target && tryToggleNumericProfileUrl(target)) return;
  queryImageFailed.value = true;
}

function handleMatchImageError(ev: Event, key: string) {
  const target = ev.target as HTMLImageElement | null;
  if (target && tryToggleNumericProfileUrl(target)) return;
  failedImageKeys.value = { ...failedImageKeys.value, [key]: true };
}

const activeScopeSummaryLabel = computed(() => {
  const q = activeQuery.value;
  if (!q?.resolvedScope) return "";
  const resolvedLabel = formatScopeLabel(q.resolvedScope);
  if (q.mode === "channel" && q.requestedScope === "auto") {
    return `${t("channels.visualScopeAuto")} → ${resolvedLabel}`;
  }
  return resolvedLabel;
});

const activeScannedFallback = computed(() => {
  const scope = activeQuery.value?.resolvedScope;
  if (scope === "user") return indexedUsersCount.value;
  if (scope === "all") return indexedChannelsCount.value + indexedUsersCount.value;
  return indexedChannelsCount.value;
});

const previewHit = ref<ProfileSimilarityHit | null>(null);

function openAvatarPreview(hit: ProfileSimilarityHit) {
  if (failedImageKeys.value[getHitKey(hit)]) return;
  previewHit.value = hit;
}

function closeAvatarPreview() {
  previewHit.value = null;
}

function handleLightboxKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && previewHit.value) {
    closeAvatarPreview();
  }
}

onMounted(() => {
  void loadIndexStatus();
  window.addEventListener("keydown", handleLightboxKeydown);
});

onUnmounted(() => {
  window.removeEventListener("keydown", handleLightboxKeydown);
  if (searchAbortController) searchAbortController.abort();
  if (statusAbortController) statusAbortController.abort();
  if (filterRerunTimer) clearTimeout(filterRerunTimer);
  if (uploadedPreviewUrl.value) {
    URL.revokeObjectURL(uploadedPreviewUrl.value);
  }
});

defineExpose({
  triggerFindSimilarForProfile,
});
</script>

<template>
  <section
    ref="rootRef"
    @dragover.prevent="isDraggingFile = true"
    @dragleave.self="isDraggingFile = false"
    @drop.prevent="handleDrop"
    @paste="handlePaste"
    :class="[
      'bg-white dark:bg-gray-800 border rounded-3xl p-6 shadow-sm transition-colors duration-200 space-y-5',
      isDraggingFile
        ? 'border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/30 dark:bg-teal-950/20'
        : 'border-gray-200/80 dark:border-gray-700',
    ]"
  >
    <!-- Header Row -->
    <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
      <div class="space-y-1 min-w-0">
        <h3 class="text-sm font-semibold text-gray-900 dark:text-white tracking-tight">
          {{ t("channels.visualSearchTitle") }}
        </h3>
        <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
          {{ t("channels.visualSearchSubtitle") }}
        </p>
      </div>

      <!-- Quiet Unboxed Live Separated Channel & User Index Metadata -->
      <div
        class="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400 tabular-nums shrink-0"
        :title="statusTooltip"
      >
        <template v-if="indexedChannelsCount > 0 || indexedUsersCount > 0">
          <span class="font-semibold font-mono text-gray-900 dark:text-gray-100">
            {{ indexedChannelsCount.toLocaleString() }}
          </span>
          <span>{{ t("channels.channels") }}</span>
          <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
          <span class="font-semibold font-mono text-gray-900 dark:text-gray-100">
            {{ indexedUsersCount.toLocaleString() }}
          </span>
          <span>{{ t("channels.users") }}</span>
          <span class="text-gray-400 dark:text-gray-500">{{ t("channels.visualIndexedLabel") }}</span>
        </template>
        <span v-else-if="isLoadingStatus" class="inline-flex items-center gap-1.5">
          <Loader2 class="w-3.5 h-3.5 animate-spin text-teal-600 dark:text-teal-400" />
          <span>{{ t("channels.visualLoadingStatus") }}</span>
        </span>
        <button
          type="button"
          @click="loadIndexStatus"
          :disabled="isLoadingStatus"
          class="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors cursor-pointer disabled:opacity-40"
          :title="t('channels.visualRefreshStatus')"
          :aria-label="t('channels.visualRefreshStatus')"
        >
          <RefreshCw :class="['w-3.5 h-3.5', isLoadingStatus ? 'animate-spin' : '']" />
        </button>
      </div>
    </div>

    <!-- 3-Method Search Mode Switcher & Scope Selector Row -->
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <!-- Search Method Switcher -->
        <div
          role="tablist"
          :aria-label="t('channels.visualSearchTitle')"
          class="inline-flex flex-wrap items-center gap-1 bg-gray-100/90 dark:bg-gray-900 p-1 rounded-xl border border-gray-200/70 dark:border-gray-700"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="searchMode === 'channel'"
            @click="switchMode('channel')"
            :class="[
              'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0',
              searchMode === 'channel'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-400 shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200',
            ]"
          >
            <AtSign class="w-3.5 h-3.5 shrink-0" />
            <span>{{ t("channels.visualModeChannel") }}</span>
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="searchMode === 'text'"
            @click="switchMode('text')"
            :class="[
              'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0',
              searchMode === 'text'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-400 shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200',
            ]"
          >
            <Type class="w-3.5 h-3.5 shrink-0" />
            <span>{{ t("channels.visualModeText") }}</span>
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="searchMode === 'upload'"
            @click="switchMode('upload')"
            :class="[
              'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0',
              searchMode === 'upload'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-400 shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200',
            ]"
          >
            <Upload class="w-3.5 h-3.5 shrink-0" />
            <span>{{ t("channels.visualModeUpload") }}</span>
          </button>
        </div>

        <!-- Scoped Index Selector (Auto | Channels | Users | All for name search; Channels | Users | All for text/upload) -->
        <div class="flex items-center gap-2 shrink-0">
          <span class="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap shrink-0">
            {{ t("channels.visualScopeLabel") }}
          </span>
          <div
            role="radiogroup"
            :aria-label="t('channels.visualScopeLabel')"
            class="inline-flex items-center gap-1 bg-gray-100/90 dark:bg-gray-900 p-1 rounded-xl border border-gray-200/70 dark:border-gray-700"
          >
            <button
              v-for="opt in scopeOptions"
              :key="opt.value"
              type="button"
              role="radio"
              :aria-checked="activeScope === opt.value"
              @click="selectScope(opt.value)"
              :class="[
                'px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0',
                activeScope === opt.value
                  ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200',
              ]"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
      </div>

      <!-- Mode 1: Search by Channel or User Username -->
      <div
        v-if="searchMode === 'channel'"
        class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
      >
        <div class="relative flex items-center bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-2.5 focus-within:ring-2 focus-within:ring-teal-500/20 focus-within:border-teal-500 transition-colors flex-1 min-w-0">
          <ScanSearch class="w-4 h-4 text-teal-600 dark:text-teal-400 mr-2.5 shrink-0" />
          <input
            v-model="channelInput"
            type="text"
            @keyup.enter="runChannelSearch()"
            :placeholder="t('channels.visualChannelPlaceholder')"
            class="bg-transparent text-xs font-medium outline-none text-gray-900 dark:text-white placeholder-gray-400 w-full pr-2"
          />
          <button
            v-if="channelInput"
            type="button"
            @click="channelInput = ''"
            class="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg transition-colors cursor-pointer shrink-0"
            :title="t('channels.clearSearch')"
            :aria-label="t('channels.clearSearch')"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          @click="runChannelSearch()"
          :disabled="isSearching || !channelInput.trim()"
          class="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-2xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Loader2 v-if="isSearching" class="w-3.5 h-3.5 animate-spin shrink-0" />
          <Search v-else class="w-3.5 h-3.5 shrink-0" />
          <span>{{ t("channels.visualFindSimilarBtn") }}</span>
        </button>
      </div>

      <!-- Mode 2: Search by Text Prompt -->
      <div v-else-if="searchMode === 'text'" class="space-y-2.5">
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div class="relative flex items-center bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-2.5 focus-within:ring-2 focus-within:ring-teal-500/20 focus-within:border-teal-500 transition-colors flex-1 min-w-0">
            <Type class="w-4 h-4 text-teal-600 dark:text-teal-400 mr-2.5 shrink-0" />
            <input
              v-model="textPromptInput"
              type="text"
              @keyup.enter="runTextSearch()"
              :placeholder="t('channels.visualTextPlaceholder')"
              class="bg-transparent text-xs font-medium outline-none text-gray-900 dark:text-white placeholder-gray-400 w-full pr-2"
            />
            <button
              v-if="textPromptInput"
              type="button"
              @click="textPromptInput = ''"
              class="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg transition-colors cursor-pointer shrink-0"
              :title="t('channels.clearSearch')"
              :aria-label="t('channels.clearSearch')"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            @click="runTextSearch()"
            :disabled="isSearching || !textPromptInput.trim()"
            class="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-2xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Loader2 v-if="isSearching" class="w-3.5 h-3.5 animate-spin shrink-0" />
            <Search v-else class="w-3.5 h-3.5 shrink-0" />
            <span>{{ t("channels.visualSearchTextBtn") }}</span>
          </button>
        </div>

        <!-- Subtle Clickable Example Prompts -->
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
          <span>{{ t("channels.visualTryExamples") }}</span>
          <button
            v-for="example in sampleTextPrompts"
            :key="example"
            type="button"
            @click="runTextSearch(example)"
            :disabled="isSearching"
            class="text-teal-700 dark:text-teal-400 hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {{ example }}
          </button>
        </div>
      </div>

      <!-- Mode 3: Search by Uploading an Image File -->
      <div v-else class="space-y-2">
        <div
          @click="triggerFileDialog"
          role="button"
          tabindex="0"
          @keydown.enter.prevent="triggerFileDialog"
          @keydown.space.prevent="triggerFileDialog"
          :class="[
            'flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-4 py-3.5 rounded-2xl border border-dashed transition-colors cursor-pointer',
            isDraggingFile
              ? 'border-teal-500 bg-teal-50/50 dark:bg-teal-950/30'
              : 'border-gray-300 dark:border-gray-600 bg-gray-50/70 dark:bg-gray-900/60 hover:border-teal-500/70',
          ]"
        >
          <div class="flex items-center gap-3.5 min-w-0">
            <div class="w-12 h-12 rounded-xl overflow-hidden border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shrink-0 flex items-center justify-center">
              <img
                v-if="uploadedPreviewUrl"
                :src="uploadedPreviewUrl"
                :alt="uploadedFile?.name || t('channels.visualUploadedImage')"
                class="w-full h-full object-cover"
              />
              <Upload v-else class="w-5 h-5 text-teal-600 dark:text-teal-400" />
            </div>
            <div class="min-w-0">
              <p class="text-xs font-semibold text-gray-900 dark:text-white truncate">
                {{ uploadedFile ? uploadedFile.name : t("channels.visualUploadDropTitle") }}
              </p>
              <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                <template v-if="uploadedFile">
                  {{ formatFileSize(uploadedFile.size) }} · {{ t("channels.visualUploadReplaceHint") }}
                </template>
                <template v-else>
                  {{ t("channels.visualUploadDropSubtitle") }}
                </template>
              </p>
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0" @click.stop>
            <button
              type="button"
              @click="triggerFileDialog"
              :disabled="isSearching"
              class="px-3.5 py-2 rounded-xl text-xs font-medium bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {{ uploadedFile ? t("channels.visualChangeImage") : t("channels.visualUploadPhoto") }}
            </button>
            <button
              v-if="uploadedFile"
              type="button"
              @click="runUploadSearch()"
              :disabled="isSearching"
              class="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Loader2 v-if="isSearching" class="w-3.5 h-3.5 animate-spin shrink-0" />
              <Search v-else class="w-3.5 h-3.5 shrink-0" />
              <span>{{ t("channels.visualFindSimilarBtn") }}</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Hidden File Input -->
      <input
        ref="fileInputRef"
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        class="hidden"
        @change="handleFileSelected"
      />
    </div>

    <!-- Filter & View Controls Bar -->
    <div class="flex flex-wrap items-center justify-between gap-4 border-t border-gray-100 dark:border-gray-700/70 pt-4">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <!-- Channel-only SystemOne Topic Filter (hidden when explicitly searching Users only) -->
        <label
          v-if="!isUserOnlyScope"
          class="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300"
        >
          <span class="whitespace-nowrap shrink-0">{{ t("channels.visualTopicFilter") }}</span>
          <select
            v-model="selectedTopic"
            class="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1 text-xs font-medium text-gray-900 dark:text-white outline-none focus:border-teal-500 cursor-pointer"
          >
            <option value="">{{ t("channels.visualAllTopics") }}</option>
            <option v-for="topic in PROFILE_VISUAL_TOPICS" :key="topic" :value="topic">
              {{ formatVisualTopicLabel(topic) }}
            </option>
          </select>
        </label>

        <!-- Channel-only SystemOne Region Filter -->
        <label
          v-if="!isUserOnlyScope"
          class="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300"
        >
          <span class="whitespace-nowrap shrink-0">{{ t("channels.visualRegionFilter") }}</span>
          <select
            v-model="selectedRegion"
            class="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1 text-xs font-medium text-gray-900 dark:text-white outline-none focus:border-teal-500 cursor-pointer"
          >
            <option value="">{{ t("channels.visualAllRegions") }}</option>
            <option v-for="region in PROFILE_VISUAL_REGIONS" :key="region" :value="region">
              {{ formatVisualRegionLabel(region) }}
            </option>
          </select>
        </label>

        <!-- Min Similarity Threshold Slider -->
        <label class="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300 select-none">
          <span class="whitespace-nowrap shrink-0">{{ t("channels.visualThreshold") }}</span>
          <input
            v-model.number="minSimilarityPercent"
            type="range"
            min="0"
            :max="sliderMaxPercent"
            step="1"
            class="w-24 sm:w-28 accent-teal-600 cursor-pointer"
          />
          <span class="font-mono font-semibold text-gray-900 dark:text-white tabular-nums w-10 text-right shrink-0">
            {{ minSimilarityPercent === 0 ? t("channels.visualThresholdAny") : `${minSimilarityPercent}%` }}
          </span>
        </label>

        <!-- Top-K Selector -->
        <label class="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
          <span class="whitespace-nowrap shrink-0">{{ t("channels.visualTopK") }}</span>
          <select
            v-model.number="topK"
            class="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1 text-xs font-mono font-semibold text-gray-900 dark:text-white outline-none focus:border-teal-500 cursor-pointer tabular-nums"
          >
            <option v-for="k in topKOptions" :key="k" :value="k">{{ k }}</option>
          </select>
        </label>

        <button
          v-if="hasActiveFilters"
          type="button"
          @click="resetFilters"
          class="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
        >
          {{ t("channels.visualResetFilters") }}
        </button>
      </div>

      <!-- Card / List View Switcher -->
      <div class="inline-flex items-center gap-1 bg-gray-100/90 dark:bg-gray-900 p-1 rounded-xl border border-gray-200/70 dark:border-gray-700 shrink-0">
        <button
          type="button"
          @click="viewMode = 'card'"
          :class="[
            'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0',
            viewMode === 'card'
              ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-400 shadow-xs'
              : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200',
          ]"
          :title="t('channels.visualCardView')"
        >
          <LayoutGrid class="w-3.5 h-3.5 shrink-0" />
          <span>{{ t("channels.visualCardView") }}</span>
        </button>
        <button
          type="button"
          @click="viewMode = 'list'"
          :class="[
            'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0',
            viewMode === 'list'
              ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-400 shadow-xs'
              : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200',
          ]"
          :title="t('channels.listView')"
        >
          <List class="w-3.5 h-3.5 shrink-0" />
          <span>{{ t("channels.list") }}</span>
        </button>
      </div>
    </div>

    <!-- Active Query Subject Summary Strip -->
    <div
      v-if="activeQuery"
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-gray-100 dark:border-gray-700/70"
    >
      <div class="flex items-center gap-3.5 min-w-0">
        <div
          v-if="activeQuery.mode !== 'text'"
          class="w-12 h-12 rounded-2xl overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-900 shrink-0 flex items-center justify-center"
        >
          <img
            v-if="activeQuery.previewUrl && !queryImageFailed"
            :src="activeQuery.previewUrl"
            :alt="activeQuery.label"
            referrerPolicy="no-referrer"
            @error="handleQueryImageError($event)"
            class="w-full h-full object-cover"
          />
          <ImageIcon v-else class="w-5 h-5 text-gray-400" />
        </div>
        <div
          v-else
          class="w-10 h-10 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 shrink-0 flex items-center justify-center"
        >
          <Type class="w-4 h-4 text-teal-600 dark:text-teal-400" />
        </div>

        <div class="min-w-0">
          <div class="text-xs font-semibold text-gray-900 dark:text-white truncate">
            {{ activeQuery.label }}
          </div>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400 tabular-nums mt-0.5">
            <span v-if="activeQuery.sublabel" class="truncate">
              {{ activeQuery.sublabel }}
            </span>
            <template v-if="activeScopeSummaryLabel">
              <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
              <span class="font-medium text-gray-700 dark:text-gray-300">
                {{ activeScopeSummaryLabel }}
              </span>
            </template>
            <template v-if="activeQuery.onTheFly">
              <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
              <span class="text-teal-700 dark:text-teal-400 font-medium">
                {{ t("channels.visualIndexedOnTheFly") }}
              </span>
            </template>
            <template v-if="hasSearched && !isSearching && !queryError">
              <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
              <span>
                {{
                  t("channels.visualMatchesSummary", {
                    matches: results.length.toLocaleString(),
                    scanned: (activeQuery.indexedCount ?? activeScannedFallback).toLocaleString(),
                  })
                }}
              </span>
              <template v-if="activeQuery.totalMs != null">
                <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
                <span class="font-mono">{{ formatLatency(activeQuery.totalMs) }}</span>
              </template>
            </template>
          </div>
        </div>
      </div>

      <button
        type="button"
        @click="clearSearch"
        class="self-start sm:self-center inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <X class="w-3.5 h-3.5 shrink-0" />
        <span>{{ t("channels.visualClearQuery") }}</span>
      </button>
    </div>

    <!-- Loading Skeleton State -->
    <div v-if="isSearching" class="space-y-3 pt-2">
      <div class="flex items-center gap-2 text-xs text-teal-700 dark:text-teal-400 font-medium">
        <Loader2 class="w-4 h-4 animate-spin shrink-0" />
        <span>{{ t("channels.visualComputingQuery") }}</span>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-2.5 sm:gap-3">
        <div
          v-for="n in 8"
          :key="n"
          class="rounded-xl border border-gray-200/70 dark:border-gray-700/70 overflow-hidden animate-pulse"
        >
          <div class="w-full aspect-square bg-gray-200 dark:bg-gray-700"></div>
          <div class="p-2.5 space-y-2">
            <div class="h-3 bg-gray-200 dark:bg-gray-700 rounded w-3/4"></div>
            <div class="h-2 bg-gray-100 dark:bg-gray-700/60 rounded w-1/2"></div>
            <div class="h-1.5 bg-gray-100 dark:bg-gray-700/60 rounded w-full"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- Query Error State -->
    <div
      v-else-if="queryError"
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200/70 dark:border-rose-900/50 text-xs text-rose-700 dark:text-rose-300"
    >
      <div class="flex items-start gap-2.5 min-w-0">
        <AlertCircle class="w-4 h-4 shrink-0 mt-0.5" />
        <div class="space-y-0.5 min-w-0">
          <p class="font-semibold">{{ t("channels.visualSearchErrorTitle") }}</p>
          <p class="text-rose-600/90 dark:text-rose-300/90 leading-relaxed break-words">
            {{ queryError }}
          </p>
        </div>
      </div>
      <button
        type="button"
        @click="rerunActiveSearch"
        class="self-start sm:self-center px-3 py-1.5 rounded-xl text-xs font-medium bg-white dark:bg-gray-800 hover:bg-rose-100/70 dark:hover:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        {{ t("channels.visualRetry") }}
      </button>
    </div>

    <!-- No Matches State -->
    <div
      v-else-if="hasSearched && results.length === 0"
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5 px-4 rounded-2xl bg-gray-50/80 dark:bg-gray-900/50 border border-gray-200/70 dark:border-gray-700/70"
    >
      <div class="space-y-0.5">
        <p class="text-xs font-semibold text-gray-800 dark:text-gray-200">
          {{ t("channels.visualNoMatchesTitle") }}
        </p>
        <p class="text-xs text-gray-500 dark:text-gray-400">
          {{
            hasActiveFilters
              ? t("channels.visualNoMatchesFiltered")
              : t("channels.visualNoMatchesGeneric")
          }}
        </p>
      </div>
      <button
        v-if="hasActiveFilters"
        type="button"
        @click="resetFilters"
        class="self-start sm:self-center px-3.5 py-2 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-800 dark:text-gray-200 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        {{ t("channels.visualResetFilters") }}
      </button>
    </div>

    <!-- Populated Results: Card View -->
    <div
      v-else-if="results.length > 0 && viewMode === 'card'"
      class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-2.5 sm:gap-3 pt-1"
    >
      <article
        v-for="hit in results"
        :key="getHitKey(hit)"
        class="group relative flex flex-col justify-between overflow-hidden rounded-xl border border-gray-200/80 dark:border-gray-700/80 bg-gray-50/40 dark:bg-gray-900/35 hover:border-teal-500/40 transition-colors"
      >
        <MemoryQuickToggle
          v-if="!isUserHit(hit)"
          item-type="channel"
          :channel="buildMemoryChannelPayload(hit)"
          source-tab="explorer"
          offset-class="top-1.5 right-1.5 z-10"
        />

        <!-- Compact Square Avatar Showcase -->
        <div
          @click="openAvatarPreview(hit)"
          :class="[
            'relative w-full aspect-square overflow-hidden bg-gray-100 dark:bg-gray-900 border-b border-gray-200/70 dark:border-gray-700/70 flex items-center justify-center',
            !failedImageKeys[getHitKey(hit)] ? 'cursor-zoom-in' : '',
          ]"
        >
          <img
            v-if="!failedImageKeys[getHitKey(hit)]"
            :src="getHitAvatarUrl(hit)"
            :alt="getHitTitle(hit)"
            referrerPolicy="no-referrer"
            @error="handleMatchImageError($event, getHitKey(hit))"
            class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
          <span
            v-else
            class="text-2xl font-bold text-gray-400 dark:text-gray-500 select-none"
          >
            {{ getDisplayInitial(getHitTitle(hit)) }}
          </span>

          <span
            v-if="!failedImageKeys[getHitKey(hit)]"
            class="pointer-events-none absolute bottom-1.5 right-1.5 inline-flex items-center justify-center w-6 h-6 rounded-md bg-black/50 text-white backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity duration-200"
            aria-hidden="true"
          >
            <ZoomIn class="w-3 h-3" />
          </span>
        </div>

        <div class="p-2.5 flex-1 flex flex-col justify-between">
          <div class="space-y-2">
            <!-- Identity Header -->
            <div class="min-w-0">
              <h4
                class="text-[11px] font-semibold text-gray-900 dark:text-white truncate leading-tight"
                :title="getHitTitle(hit)"
              >
                {{ getHitTitle(hit) }}
              </h4>
              <div class="flex items-center gap-1 text-[10px] text-gray-500 dark:text-gray-400 mt-0.5 min-w-0">
                <User v-if="isUserHit(hit)" class="w-2.5 h-2.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <Hash v-else class="w-2.5 h-2.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span class="truncate" :title="`@${hit.channel_key}`">@{{ hit.channel_key }}</span>
                <CopyCheck
                  v-if="hit.exact_clone"
                  class="w-2.5 h-2.5 text-amber-600 dark:text-amber-400 shrink-0 ml-auto"
                  :title="t('channels.visualExactClone')"
                />
              </div>
            </div>

            <!-- Cosine Similarity Score Row (Tabular Numerals + Bar) -->
            <div class="space-y-1">
              <div class="flex items-center justify-between gap-1 text-[10px] tabular-nums">
                <span
                  :class="[
                    'truncate',
                    isUserHit(hit)
                      ? 'text-indigo-700 dark:text-indigo-400 font-medium'
                      : 'text-gray-500 dark:text-gray-400',
                  ]"
                >
                  {{ formatEntityTypeLabel(hit.entity_type) }}
                </span>
                <span :class="['font-mono font-semibold shrink-0', scoreTextClass(hit.similarity)]">
                  {{ formatScorePercent(hit.similarity) }}
                </span>
              </div>
              <div class="w-full h-1 bg-gray-200/80 dark:bg-gray-700/80 rounded-full overflow-hidden">
                <div
                  :class="['h-full rounded-full', scoreBarClass(hit.similarity)]"
                  :style="{ width: scoreBarWidth(hit.similarity) }"
                ></div>
              </div>
            </div>

            <!-- Clean Unboxed Metadata Line -->
            <div
              v-if="buildHitMetadataSegments(hit).length > 0"
              class="text-[10px] text-gray-500 dark:text-gray-400 tabular-nums leading-snug line-clamp-2"
              :title="buildHitMetadataSegments(hit).join(' · ')"
            >
              {{ buildHitMetadataSegments(hit).join(" · ") }}
            </div>
          </div>

          <!-- Compact Card Actions (Fits cleanly in 8-col grid) -->
          <div class="flex items-center gap-1 mt-2.5 pt-2 border-t border-gray-200/70 dark:border-gray-700/60">
            <template v-if="!isUserHit(hit)">
              <button
                type="button"
                @click="handleOpenExplorer(hit)"
                class="flex-1 min-w-0 inline-flex items-center justify-center gap-0.5 px-1.5 py-1 rounded-lg text-[10px] font-medium bg-white dark:bg-gray-800 hover:bg-teal-600 text-teal-700 dark:text-teal-400 hover:text-white border border-gray-200 dark:border-gray-700 hover:border-transparent transition-colors cursor-pointer"
                :title="t('channels.archive')"
              >
                <span class="truncate">{{ t("channels.archive") }}</span>
                <ExternalLink class="w-2.5 h-2.5 shrink-0" />
              </button>

              <button
                type="button"
                @click="handleInspectProfile(hit)"
                class="flex-1 min-w-0 inline-flex items-center justify-center px-1.5 py-1 rounded-lg text-[10px] font-medium bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700 transition-colors cursor-pointer"
                :title="t('channels.visualInspect')"
              >
                <span class="truncate">{{ t("channels.visualInspect") }}</span>
              </button>
            </template>
            <template v-else>
              <button
                type="button"
                @click="handleInspectProfile(hit)"
                class="flex-1 min-w-0 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium bg-white dark:bg-gray-800 hover:bg-teal-600 text-teal-700 dark:text-teal-400 hover:text-white border border-gray-200 dark:border-gray-700 hover:border-transparent transition-colors cursor-pointer"
                :title="t('channels.visualInspect')"
              >
                <User class="w-2.5 h-2.5 shrink-0" />
                <span class="truncate">{{ t("channels.visualInspect") }}</span>
              </button>
            </template>

            <button
              type="button"
              @click="handleFindSimilarFromHit(hit)"
              class="inline-flex items-center justify-center p-1 rounded-lg text-[10px] font-medium bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700 transition-colors cursor-pointer shrink-0"
              :title="t('channels.visualFindSimilarAction')"
              :aria-label="t('channels.visualFindSimilarAction')"
            >
              <ScanSearch class="w-3 h-3 text-teal-600 dark:text-teal-400 shrink-0" />
            </button>
          </div>
        </div>
      </article>
    </div>

    <!-- Populated Results: List View -->
    <div
      v-else-if="results.length > 0 && viewMode === 'list'"
      class="border border-gray-200/80 dark:border-gray-700/80 rounded-2xl divide-y divide-gray-100 dark:divide-gray-700/70 overflow-hidden"
    >
      <div
        v-for="hit in results"
        :key="getHitKey(hit)"
        class="group relative flex flex-col md:flex-row md:items-center justify-between gap-4 px-4 py-3.5 bg-white dark:bg-gray-800 hover:bg-gray-50/80 dark:hover:bg-gray-750/60 transition-colors"
      >
        <!-- Left: Large Avatar + Identity -->
        <div class="flex items-center gap-4 min-w-[260px] md:w-80 shrink-0">
          <div
            @click="openAvatarPreview(hit)"
            :class="[
              'relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-900 shrink-0 flex items-center justify-center shadow-xs',
              !failedImageKeys[getHitKey(hit)] ? 'cursor-zoom-in' : '',
            ]"
          >
            <img
              v-if="!failedImageKeys[getHitKey(hit)]"
              :src="getHitAvatarUrl(hit)"
              :alt="getHitTitle(hit)"
              referrerPolicy="no-referrer"
              @error="handleMatchImageError($event, getHitKey(hit))"
              class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
            />
            <span v-else class="text-lg font-semibold text-gray-500 dark:text-gray-400 select-none">
              {{ getDisplayInitial(getHitTitle(hit)) }}
            </span>
            <span
              v-if="!failedImageKeys[getHitKey(hit)]"
              class="pointer-events-none absolute bottom-1.5 right-1.5 inline-flex items-center justify-center w-6 h-6 rounded-md bg-black/50 text-white backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity duration-200"
              aria-hidden="true"
            >
              <ZoomIn class="w-3 h-3" />
            </span>
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-sm font-semibold text-gray-900 dark:text-white truncate" :title="getHitTitle(hit)">
              {{ getHitTitle(hit) }}
            </div>
            <div class="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5">
              <User v-if="isUserHit(hit)" class="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <Hash v-else class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
              <span class="truncate">@{{ hit.channel_key }}</span>
            </div>
          </div>
        </div>

        <!-- Middle: Clean Unboxed Metadata -->
        <div class="flex-1 min-w-0">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-gray-500 dark:text-gray-400 tabular-nums">
            <span
              :class="isUserHit(hit) ? 'text-indigo-700 dark:text-indigo-400 font-medium' : ''"
            >
              {{ formatEntityTypeLabel(hit.entity_type) }}
            </span>
            <template v-if="hit.exact_clone">
              <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
              <span class="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400 whitespace-nowrap">
                <CopyCheck class="w-3 h-3 shrink-0" />
                <span>{{ t("channels.visualExactClone") }}</span>
              </span>
            </template>
            <template v-for="(seg, idx) in buildHitMetadataSegments(hit)" :key="`${getHitKey(hit)}-list-seg-${idx}`">
              <span aria-hidden="true" class="text-gray-300 dark:text-gray-600">·</span>
              <span class="truncate max-w-full">{{ seg }}</span>
            </template>
          </div>
        </div>

        <!-- Right: Tabular Match Score + Actions -->
        <div class="flex items-center justify-between md:justify-end gap-3 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-gray-100 dark:border-gray-700/60">
          <div class="w-24 space-y-1 shrink-0">
            <div :class="['text-xs font-mono font-semibold text-right tabular-nums', scoreTextClass(hit.similarity)]">
              {{ formatScorePercent(hit.similarity) }}
            </div>
            <div class="w-full h-1 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
              <div
                :class="['h-full rounded-full', scoreBarClass(hit.similarity)]"
                :style="{ width: scoreBarWidth(hit.similarity) }"
              ></div>
            </div>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <button
              v-if="!isUserHit(hit)"
              type="button"
              @click="handleOpenExplorer(hit)"
              class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium bg-gray-50 dark:bg-gray-900 hover:bg-teal-600 text-teal-700 dark:text-teal-400 hover:text-white border border-gray-200 dark:border-gray-700 hover:border-transparent transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>{{ t("channels.archive") }}</span>
              <ExternalLink class="w-3 h-3 shrink-0" />
            </button>
            <button
              type="button"
              @click="handleInspectProfile(hit)"
              :class="[
                'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap',
                isUserHit(hit)
                  ? 'bg-gray-50 dark:bg-gray-900 hover:bg-teal-600 text-teal-700 dark:text-teal-400 hover:text-white border border-gray-200 dark:border-gray-700 hover:border-transparent'
                  : 'bg-gray-50 dark:bg-gray-900 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-gray-700',
              ]"
            >
              <User v-if="isUserHit(hit)" class="w-3 h-3 shrink-0" />
              <span>{{ t("channels.visualInspect") }}</span>
            </button>
            <button
              type="button"
              @click="handleFindSimilarFromHit(hit)"
              class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium bg-gray-50 dark:bg-gray-900 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700 transition-colors cursor-pointer whitespace-nowrap"
              :title="t('channels.visualFindSimilarAction')"
            >
              <ScanSearch class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
              <span>{{ t("channels.visualSimilarShort") }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Full-Resolution Avatar Preview Lightbox -->
    <Teleport to="body">
      <div
        v-if="previewHit"
        @click.self="closeAvatarPreview"
        class="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      >
        <div class="relative w-full max-w-lg rounded-3xl overflow-hidden bg-white dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700/80 shadow-2xl">
          <div class="relative w-full aspect-square bg-gray-100 dark:bg-gray-950 flex items-center justify-center">
            <img
              :src="getHitAvatarUrl(previewHit)"
              :alt="getHitTitle(previewHit)"
              referrerPolicy="no-referrer"
              class="w-full h-full object-contain"
            />
            <button
              type="button"
              @click="closeAvatarPreview"
              class="absolute top-3 right-3 p-2 rounded-xl bg-black/60 hover:bg-black/80 text-white backdrop-blur-md transition-colors cursor-pointer"
              :aria-label="t('common.close') || 'Close'"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
          <div class="flex items-center justify-between gap-3 px-5 py-3.5 bg-white dark:bg-gray-900 border-t border-gray-200/70 dark:border-gray-800">
            <div class="min-w-0">
              <div class="text-sm font-semibold text-gray-900 dark:text-white truncate">
                {{ getHitTitle(previewHit) }}
              </div>
              <div class="text-xs text-gray-500 dark:text-gray-400 truncate">
                @{{ previewHit.channel_key }} · {{ formatEntityTypeLabel(previewHit.entity_type) }}
              </div>
            </div>
            <span :class="['text-xs font-mono font-semibold tabular-nums shrink-0', scoreTextClass(previewHit.similarity)]">
              {{ formatScorePercent(previewHit.similarity) }}
            </span>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>
