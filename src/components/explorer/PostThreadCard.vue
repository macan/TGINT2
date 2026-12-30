<template>
  <section
    class="mt-3 rounded-xl border border-slate-200/85 dark:border-slate-700/70 bg-slate-50/75 dark:bg-slate-900/45 overflow-hidden transition-colors"
    :aria-label="t('explorer.threads.ariaLabel')"
  >
    <!-- Collapsible Header -->
    <div
      class="flex items-center justify-between gap-2 px-3.5 py-2.5 select-none"
      :class="isExpanded ? 'border-b border-slate-200/75 dark:border-slate-700/60 bg-white/60 dark:bg-slate-900/60' : ''"
    >
      <button
        type="button"
        @click="toggleExpand"
        :aria-expanded="isExpanded"
        class="flex-1 min-w-0 flex items-center gap-2.5 text-left group cursor-pointer focus:outline-none"
      >
        <span
          class="flex items-center justify-center w-6 h-6 rounded-lg bg-sky-500/10 dark:bg-sky-400/10 text-sky-600 dark:text-sky-400 shrink-0 transition-colors group-hover:bg-sky-500/15"
        >
          <MessageSquare class="w-3.5 h-3.5" />
        </span>

        <div class="min-w-0 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs">
          <span class="font-semibold text-slate-800 dark:text-slate-100 font-mono tabular-nums">
            {{ totalCommentCount }}
            <span class="font-sans font-medium text-slate-600 dark:text-slate-300">
              {{ totalCommentCount === 1 ? t('explorer.threads.commentSingular') : t('explorer.threads.commentPlural') }}
            </span>
          </span>

          <span v-if="groupDisplayLabel" class="text-slate-300 dark:text-slate-600">·</span>

          <span
            v-if="groupDisplayLabel"
            class="truncate max-w-[200px] sm:max-w-[280px] text-slate-500 dark:text-slate-400 font-medium"
            :title="groupDisplayLabel"
          >
            {{ groupDisplayLabel }}
          </span>

          <span
            v-if="isLoadingInitial"
            class="inline-flex items-center gap-1 text-[11px] text-sky-600 dark:text-sky-400 font-medium"
          >
            <Loader2 class="w-3 h-3 animate-spin" />
            <span>{{ t('explorer.threads.loading') }}</span>
          </span>
        </div>
      </button>

      <div class="flex items-center gap-1.5 shrink-0">
        <a
          v-if="discussionUrl"
          :href="discussionUrl"
          target="_blank"
          rel="noopener noreferrer"
          @click.stop
          class="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 dark:text-slate-500 dark:hover:text-sky-400 hover:bg-slate-200/50 dark:hover:bg-slate-800/70 transition-colors"
          :title="t('explorer.threads.openOnTelegram')"
        >
          <ExternalLink class="w-3.5 h-3.5" />
        </a>

        <button
          type="button"
          @click="toggleExpand"
          :aria-expanded="isExpanded"
          class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
        >
          <span class="hidden sm:inline">
            {{ isExpanded ? t('explorer.threads.collapse') : t('explorer.threads.expand') }}
          </span>
          <ChevronDown
            class="w-3.5 h-3.5 transition-transform duration-200"
            :class="isExpanded ? 'rotate-180' : ''"
          />
        </button>
      </div>
    </div>

    <!-- Collapsible Body -->
    <div v-if="isExpanded" class="bg-white/50 dark:bg-slate-950/25">
      <!-- Compact Context Toolbar -->
      <div
        class="px-3.5 py-2 border-b border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2 flex-wrap text-[11px] text-slate-500 dark:text-slate-400"
      >
        <div class="flex items-center gap-2 min-w-0 flex-wrap">
          <button
            v-if="effectiveGroupUsername"
            type="button"
            @click="emit('explore-target', effectiveGroupUsername)"
            class="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 transition-colors cursor-pointer truncate"
            :title="t('explorer.threads.exploreGroupTitle', { group: effectiveGroupUsername })"
          >
            <Users class="w-3 h-3 shrink-0 text-slate-400 dark:text-slate-500" />
            <span class="font-mono">@{{ effectiveGroupUsername }}</span>
          </button>
          <span v-else-if="thread.group_title" class="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300 truncate">
            <Users class="w-3 h-3 shrink-0 text-slate-400 dark:text-slate-500" />
            <span>{{ thread.group_title }}</span>
          </span>

          <span
            v-if="loadedComments.length > 0 && orderedCommentIds.length > 0"
            class="text-slate-300 dark:text-slate-700"
          >·</span>
          <span
            v-if="loadedComments.length > 0 && orderedCommentIds.length > 0"
            class="font-mono tabular-nums text-[11px] text-slate-400 dark:text-slate-500"
          >
            {{ t('explorer.threads.loadedSummary', { loaded: loadedComments.length, total: orderedCommentIds.length }) }}
          </span>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button
            v-if="effectiveGroupUsername && hasFetchedOnce && !isLoadingInitial && !isLoadingMore"
            type="button"
            @click="retryUnavailableOrRefresh"
            class="inline-flex items-center gap-1 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200 transition-colors cursor-pointer"
            :title="t('explorer.threads.refresh')"
          >
            <RefreshCw class="w-3 h-3" />
            <span class="hidden sm:inline">{{ t('explorer.threads.refresh') }}</span>
          </button>

          <a
            v-if="discussionUrl"
            :href="discussionUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 font-medium text-sky-600 dark:text-sky-400 hover:underline"
          >
            <span>{{ t('explorer.threads.viewDiscussion') }}</span>
            <ExternalLink class="w-3 h-3" />
          </a>
        </div>
      </div>

      <!-- Private group (no public username to fetch archived posts) -->
      <div
        v-if="!effectiveGroupUsername"
        class="px-4 py-4 flex items-start gap-2.5 text-xs text-slate-500 dark:text-slate-400"
      >
        <Lock class="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" />
        <div class="space-y-1">
          <p class="text-slate-600 dark:text-slate-300 font-medium">
            {{ t('explorer.threads.privateGroupNotice') }}
          </p>
          <a
            v-if="discussionUrl"
            :href="discussionUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 hover:underline font-medium"
          >
            <span>{{ t('explorer.threads.openOnTelegram') }}</span>
            <ExternalLink class="w-3 h-3" />
          </a>
        </div>
      </div>

      <!-- Initial Loading Skeleton -->
      <div
        v-else-if="isLoadingInitial"
        class="divide-y divide-slate-200/60 dark:divide-slate-800/70"
      >
        <div v-for="n in Math.min(3, Math.max(1, orderedCommentIds.length))" :key="n" class="px-3.5 py-3 flex items-start gap-2.5 animate-pulse">
          <div class="w-7 h-7 rounded-full bg-slate-200 dark:bg-slate-800 shrink-0"></div>
          <div class="flex-1 min-w-0 space-y-2 pt-0.5">
            <div class="flex items-center gap-2">
              <div class="h-3 w-24 rounded bg-slate-200 dark:bg-slate-800"></div>
              <div class="h-2.5 w-16 rounded bg-slate-200/70 dark:bg-slate-800/70"></div>
            </div>
            <div class="h-3 w-11/12 rounded bg-slate-200/80 dark:bg-slate-800/80"></div>
            <div class="h-3 w-2/3 rounded bg-slate-200/60 dark:bg-slate-800/60"></div>
          </div>
        </div>
      </div>

      <!-- Loaded Comments List -->
      <div v-else>
        <div
          v-if="loadedComments.length > 0"
          class="divide-y divide-slate-200/65 dark:divide-slate-800/75"
        >
          <article
            v-for="comment in loadedComments"
            :key="comment.postKey"
            :id="`thread-comment-${comment.postKey}`"
            class="px-3.5 py-3 transition-colors duration-300"
            :class="
              highlightedCommentId === comment.commentId
                ? 'bg-sky-50/80 dark:bg-sky-950/30'
                : 'hover:bg-slate-50/80 dark:hover:bg-slate-900/35'
            "
          >
            <div class="flex items-start gap-2.5">
              <!-- Initials Avatar -->
              <div
                class="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 select-none mt-0.5"
                :class="getAvatarClasses(comment.author || String(comment.commentId))"
              >
                {{ getInitials(comment.author) }}
              </div>

              <div class="flex-1 min-w-0">
                <!-- Author & Timestamp Meta Row -->
                <div class="flex items-baseline justify-between gap-2 flex-wrap">
                  <div class="flex items-baseline gap-1.5 min-w-0 flex-wrap">
                    <span class="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate max-w-[200px]">
                      {{ comment.author }}
                    </span>
                    <a
                      v-if="comment.authorHandle && comment.authorUrl"
                      :href="comment.authorUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="text-[11px] font-mono text-slate-400 hover:text-sky-600 dark:text-slate-500 dark:hover:text-sky-400 truncate max-w-[140px]"
                    >
                      @{{ comment.authorHandle }}
                    </a>
                    <span v-if="comment.date" class="text-slate-300 dark:text-slate-700 text-[10px]">·</span>
                    <time
                      v-if="comment.date"
                      :datetime="comment.date"
                      class="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums"
                      :title="comment.date"
                    >
                      {{ formatCommentDate(comment.date) }}
                    </time>
                  </div>

                  <a
                    :href="comment.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-mono text-[10px] tabular-nums text-slate-400 hover:text-sky-600 dark:text-slate-500 dark:hover:text-sky-400 shrink-0 transition-colors"
                    :title="t('explorer.threads.openCommentOnTelegram', { id: comment.commentId })"
                  >
                    #{{ comment.commentId }}
                  </a>
                </div>

                <!-- Nested Reply Reference (only when replying to another comment in thread, not the root top_msg_id) -->
                <button
                  v-if="isNestedThreadReply(comment)"
                  type="button"
                  @click="scrollToReplyTarget(comment.replyTargetId!)"
                  class="mt-1.5 mb-1.5 w-full text-left flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100/80 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 text-[11px] text-slate-500 dark:text-slate-400 hover:border-slate-300 dark:hover:border-slate-600 transition-colors cursor-pointer"
                >
                  <CornerDownRight class="w-3 h-3 shrink-0 mt-0.5 text-slate-400 dark:text-slate-500" />
                  <div class="min-w-0 flex-1">
                    <span class="font-medium text-slate-600 dark:text-slate-300">
                      {{ getReplyTargetLabel(comment.replyTargetId!) }}
                    </span>
                    <span
                      v-if="comment.replyPreviewText"
                      class="ml-1.5 text-slate-500 dark:text-slate-400 line-clamp-1"
                    >
                      {{ comment.replyPreviewText }}
                    </span>
                  </div>
                </button>

                <!-- Comment Text Content -->
                <p
                  v-if="comment.content"
                  class="mt-1 text-[13px] leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words"
                >
                  {{ comment.content }}
                </p>

                <!-- Comment Photos -->
                <div
                  v-if="getVisiblePhotos(comment).length > 0"
                  class="mt-2 grid gap-2"
                  :class="getVisiblePhotos(comment).length === 1 ? 'grid-cols-1 max-w-xs' : 'grid-cols-2 max-w-md'"
                >
                  <button
                    v-for="photo in getVisiblePhotos(comment)"
                    :key="photo.url"
                    type="button"
                    @click="emit('open-lightbox', photo.url)"
                    class="relative overflow-hidden rounded-lg border border-slate-200/80 dark:border-slate-700/70 bg-slate-100 dark:bg-slate-900 cursor-zoom-in group/img focus:outline-none"
                  >
                    <img
                      :src="photo.url"
                      alt=""
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      @error="markPhotoFailed(photo.url)"
                      class="w-full max-h-52 object-cover transition-transform duration-300 group-hover/img:scale-[1.02]"
                    />
                  </button>
                </div>

                <!-- Comment Videos (compact, size-limited player) -->
                <div
                  v-if="getVisibleVideos(comment).length > 0"
                  class="mt-2 grid gap-2"
                  :class="getVisibleVideos(comment).length === 1 ? 'grid-cols-1 max-w-xs' : 'grid-cols-2 max-w-md'"
                >
                  <div
                    v-for="video in getVisibleVideos(comment)"
                    :key="video.url"
                    class="relative overflow-hidden rounded-lg border border-slate-200/80 dark:border-slate-700/70 bg-black flex items-center justify-center"
                  >
                    <video
                      controls
                      preload="metadata"
                      playsinline
                      class="w-full object-contain block"
                      :class="getVisibleVideos(comment).length === 1 ? 'max-h-52' : 'max-h-44'"
                    >
                      <source
                        :src="video.url"
                        :type="video.mimeType || 'video/mp4'"
                        @error="handleCommentVideoPrimaryError(comment.postKey, video)"
                      />
                      <source
                        v-if="video.fallbackUrl"
                        :src="video.fallbackUrl"
                        type="video/mp4"
                        @error="markVideoFailed(video.url)"
                      />
                    </video>
                  </div>
                </div>

                <!-- Media / Document Indicators (unboxed, clean) -->
                <div
                  v-if="getFailedVideoCount(comment) > 0 || comment.documentCount > 0 || (!comment.content && comment.photos.length === 0 && comment.videos.length === 0)"
                  class="mt-1.5 flex items-center flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400"
                >
                  <a
                    v-if="getFailedVideoCount(comment) > 0"
                    :href="comment.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex items-center gap-1 hover:text-sky-600 dark:hover:text-sky-400 transition-colors"
                  >
                    <Video class="w-3 h-3 text-slate-400 dark:text-slate-500" />
                    <span>{{ t('explorer.threads.videoAttachment', { count: getFailedVideoCount(comment) }) }}</span>
                  </a>
                  <span v-if="comment.documentCount > 0" class="inline-flex items-center gap-1">
                    <FileText class="w-3 h-3 text-slate-400 dark:text-slate-500" />
                    <span class="truncate max-w-[240px]">
                      {{
                        comment.documentNames.length > 0
                          ? comment.documentNames.join(', ')
                          : t('explorer.threads.documentAttachment', { count: comment.documentCount })
                      }}
                    </span>
                  </span>
                  <span
                    v-if="!comment.content && comment.photos.length === 0 && comment.videos.length === 0 && comment.documentCount === 0"
                    class="italic text-slate-400 dark:text-slate-500"
                  >
                    {{ t('explorer.threads.mediaOrStickerOnly') }}
                  </span>
                </div>

                <!-- Compact Link Preview -->
                <a
                  v-if="comment.linkPreview && (comment.linkPreview.title || comment.linkPreview.url)"
                  :href="comment.linkPreview.url || comment.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="mt-2 block rounded-lg border border-slate-200/80 dark:border-slate-700/70 bg-white/80 dark:bg-slate-900/60 px-2.5 py-2 hover:border-slate-300 dark:hover:border-slate-600 transition-colors"
                >
                  <div v-if="comment.linkPreview.siteName" class="text-[10px] font-medium text-sky-600 dark:text-sky-400 truncate">
                    {{ comment.linkPreview.siteName }}
                  </div>
                  <div v-if="comment.linkPreview.title" class="text-xs font-medium text-slate-800 dark:text-slate-200 line-clamp-1">
                    {{ comment.linkPreview.title }}
                  </div>
                  <div v-if="comment.linkPreview.description" class="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                    {{ comment.linkPreview.description }}
                  </div>
                </a>

                <!-- Subtle Reactions Row -->
                <div
                  v-if="comment.reactions.length > 0"
                  class="mt-1.5 flex items-center flex-wrap gap-2 text-[11px] text-slate-500 dark:text-slate-400"
                >
                  <span
                    v-for="rx in comment.reactions"
                    :key="rx.emoji"
                    class="inline-flex items-center gap-1 font-mono tabular-nums"
                  >
                    <span>{{ rx.emoji }}</span>
                    <span>{{ rx.count }}</span>
                  </span>
                </div>
              </div>
            </div>
          </article>
        </div>

        <!-- Empty / Unarchived Comments Notice -->
        <div
          v-if="unavailableComments.length > 0"
          class="px-3.5 py-2.5 border-t border-slate-200/60 dark:border-slate-800/70 bg-slate-50/70 dark:bg-slate-900/35 text-[11px] text-slate-500 dark:text-slate-400"
        >
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-1.5 min-w-0">
              <Info class="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
              <span>
                {{
                  loadedComments.length === 0
                    ? t('explorer.threads.noneArchivedYet', { count: unavailableComments.length })
                    : t('explorer.threads.someNotArchived', { count: unavailableComments.length })
                }}
              </span>
            </div>

            <div class="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                @click="showUnavailableIds = !showUnavailableIds"
                class="text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 underline decoration-slate-300 dark:decoration-slate-600 underline-offset-2 cursor-pointer"
              >
                {{ showUnavailableIds ? t('explorer.threads.hideIds') : t('explorer.threads.showIds') }}
              </button>

              <a
                v-if="discussionUrl"
                :href="discussionUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 font-medium text-sky-600 dark:text-sky-400 hover:underline"
              >
                <span>{{ t('explorer.threads.openOnTelegram') }}</span>
                <ExternalLink class="w-3 h-3" />
              </a>
            </div>
          </div>

          <div v-if="showUnavailableIds" class="mt-2 flex items-center flex-wrap gap-x-2.5 gap-y-1 font-mono tabular-nums text-[11px]">
            <a
              v-for="item in unavailableComments"
              :key="item.commentId"
              :href="item.url"
              target="_blank"
              rel="noopener noreferrer"
              class="text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 hover:underline"
            >
              #{{ item.commentId }}
            </a>
          </div>
        </div>

        <!-- Pagination Footer -->
        <div
          v-if="remainingCommentCount > 0"
          class="px-3.5 py-2.5 border-t border-slate-200/70 dark:border-slate-800/75 flex items-center justify-between gap-2 bg-white/60 dark:bg-slate-900/40"
        >
          <button
            type="button"
            :disabled="isLoadingMore"
            @click="loadNextPage"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-sky-700 dark:text-sky-300 bg-sky-50/80 dark:bg-sky-950/40 border border-sky-200/70 dark:border-sky-800/60 hover:bg-sky-100/80 dark:hover:bg-sky-900/50 transition-colors disabled:opacity-60 cursor-pointer"
          >
            <Loader2 v-if="isLoadingMore" class="w-3.5 h-3.5 animate-spin" />
            <ChevronDown v-else class="w-3.5 h-3.5" />
            <span>
              {{
                isLoadingMore
                  ? t('explorer.threads.loadingMore')
                  : t('explorer.threads.loadMoreComments', { count: Math.min(PAGE_SIZE, remainingCommentCount), remaining: remainingCommentCount })
              }}
            </span>
          </button>

          <span class="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
            {{ fetchedSliceCount }} / {{ orderedCommentIds.length }}
          </span>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../../i18n";
import {
  ChevronDown,
  CornerDownRight,
  ExternalLink,
  FileText,
  Info,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  Users,
  Video,
} from "lucide-vue-next";
import { markTelegramDocFallbackToVideo } from "../../utils/telegramMedia";
import {
  fetchThreadCommentPosts,
  resolveThreadGroupUsername,
  type FetchedCommentPost,
  type PostThreadRecord,
} from "../../utils/remotePostThreads";

const PAGE_SIZE = 10;

const props = defineProps<{
  thread: PostThreadRecord;
  fallbackGroupUsername?: string;
}>();

const emit = defineEmits<{
  (e: "open-lightbox", url: string): void;
  (e: "explore-target", target: string): void;
}>();

const { t, locale } = useI18n();

const isExpanded = ref(false);
const hasFetchedOnce = ref(false);
const isLoadingInitial = ref(false);
const isLoadingMore = ref(false);
const fetchedSliceCount = ref(0);
const fetchedComments = ref<FetchedCommentPost[]>([]);
const showUnavailableIds = ref(false);
const failedPhotoUrls = ref<Record<string, true>>({});
const failedVideoUrls = ref<Record<string, true>>({});
const highlightedCommentId = ref<number | null>(null);

let activeAbortController: AbortController | null = null;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;

const effectiveGroupUsername = computed(() =>
  resolveThreadGroupUsername(props.thread, props.fallbackGroupUsername)
);

const orderedCommentIds = computed<number[]>(() => {
  const rawIds = Array.isArray(props.thread.comment_ids) ? props.thread.comment_ids : [];
  const deduped: number[] = [];
  const seen = new Set<number>();
  for (const id of rawIds) {
    const n = Number(id);
    if (Number.isSafeInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      deduped.push(n);
    }
  }
  return deduped;
});

const totalCommentCount = computed(() => {
  const reported = Number(props.thread.comments_cnt || 0);
  return Math.max(reported, orderedCommentIds.value.length);
});

const discussionUrl = computed(() => {
  if (props.thread.discussion_url && /^https?:\/\//i.test(props.thread.discussion_url)) {
    return props.thread.discussion_url;
  }
  if (effectiveGroupUsername.value && props.thread.top_msg_id) {
    return `https://t.me/${effectiveGroupUsername.value}/${props.thread.top_msg_id}`;
  }
  if (props.thread.group_url && /^https?:\/\//i.test(props.thread.group_url)) {
    return props.thread.group_url;
  }
  return "";
});

const groupDisplayLabel = computed(() => {
  if (props.thread.group_title) return props.thread.group_title;
  if (effectiveGroupUsername.value) return `@${effectiveGroupUsername.value}`;
  return "";
});

const loadedComments = computed(() =>
  fetchedComments.value.filter((item) => item.status === "loaded")
);

const unavailableComments = computed(() =>
  fetchedComments.value.filter((item) => item.status !== "loaded")
);

const loadedById = computed(() => {
  const map = new Map<number, FetchedCommentPost>();
  for (const item of loadedComments.value) {
    map.set(item.commentId, item);
  }
  return map;
});

const remainingCommentCount = computed(() =>
  Math.max(0, orderedCommentIds.value.length - fetchedSliceCount.value)
);

const threadSignature = computed(
  () => `${props.thread.input_post_id}:${effectiveGroupUsername.value}:${orderedCommentIds.value.join(",")}`
);

watch(threadSignature, () => {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  isExpanded.value = false;
  hasFetchedOnce.value = false;
  isLoadingInitial.value = false;
  isLoadingMore.value = false;
  fetchedSliceCount.value = 0;
  fetchedComments.value = [];
  showUnavailableIds.value = false;
  failedPhotoUrls.value = {};
  failedVideoUrls.value = {};
});

onBeforeUnmount(() => {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
});

const fetchSlice = async (start: number, count: number, forceRefresh = false) => {
  const group = effectiveGroupUsername.value;
  if (!group) return;
  const ids = orderedCommentIds.value.slice(start, start + count);
  if (ids.length === 0) return;

  if (activeAbortController) {
    activeAbortController.abort();
  }
  const controller = new AbortController();
  activeAbortController = controller;

  const isFirst = start === 0 && !forceRefresh;
  if (isFirst) {
    isLoadingInitial.value = true;
  } else {
    isLoadingMore.value = true;
  }

  try {
    const batch = await fetchThreadCommentPosts(group, ids, {
      signal: controller.signal,
      concurrency: 4,
      forceRefresh,
    });
    if (controller.signal.aborted) return;

    if (forceRefresh) {
      fetchedComments.value = batch;
      fetchedSliceCount.value = batch.length;
    } else {
      const existingIds = new Set(fetchedComments.value.map((c) => c.commentId));
      const next = [...fetchedComments.value];
      for (const item of batch) {
        if (!existingIds.has(item.commentId)) {
          next.push(item);
        }
      }
      fetchedComments.value = next;
      fetchedSliceCount.value = Math.min(
        orderedCommentIds.value.length,
        Math.max(fetchedSliceCount.value, start + ids.length)
      );
    }
    hasFetchedOnce.value = true;
  } catch (err: any) {
    if (err?.name !== "AbortError") {
      hasFetchedOnce.value = true;
    }
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    isLoadingInitial.value = false;
    isLoadingMore.value = false;
  }
};

const toggleExpand = () => {
  isExpanded.value = !isExpanded.value;
  if (
    isExpanded.value &&
    !hasFetchedOnce.value &&
    !isLoadingInitial.value &&
    effectiveGroupUsername.value &&
    orderedCommentIds.value.length > 0
  ) {
    void fetchSlice(0, PAGE_SIZE);
  }
};

const loadNextPage = () => {
  if (isLoadingMore.value || remainingCommentCount.value <= 0) return;
  void fetchSlice(fetchedSliceCount.value, PAGE_SIZE);
};

const retryUnavailableOrRefresh = () => {
  const count = Math.max(PAGE_SIZE, fetchedSliceCount.value);
  void fetchSlice(0, count, true);
};

const isNestedThreadReply = (comment: FetchedCommentPost): boolean => {
  if (!comment.replyTargetId) return false;
  if (props.thread.top_msg_id && comment.replyTargetId === props.thread.top_msg_id) {
    return false;
  }
  return true;
};

const getReplyTargetLabel = (targetId: number): string => {
  const target = loadedById.value.get(targetId);
  if (target?.author) {
    return `${t("explorer.threads.replyTo")} ${target.author} (#${targetId})`;
  }
  return `${t("explorer.threads.replyTo")} #${targetId}`;
};

const scrollToReplyTarget = (targetId: number) => {
  const group = effectiveGroupUsername.value;
  if (!group) return;
  const el = document.getElementById(`thread-comment-${group}.${targetId}`);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    highlightedCommentId.value = targetId;
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      highlightedCommentId.value = null;
    }, 1800);
  }
};

const getVisiblePhotos = (comment: FetchedCommentPost) =>
  comment.photos.filter((p) => !failedPhotoUrls.value[p.url]);

const markPhotoFailed = (url: string) => {
  failedPhotoUrls.value = { ...failedPhotoUrls.value, [url]: true };
};

const getVisibleVideos = (comment: FetchedCommentPost) =>
  comment.videos.filter((v) => !failedVideoUrls.value[v.url]);

const getFailedVideoCount = (comment: FetchedCommentPost): number => {
  const failedEmbedded = comment.videos.filter((v) => Boolean(failedVideoUrls.value[v.url])).length;
  const unembedded = Math.max(0, comment.videoCount - comment.videos.length);
  return failedEmbedded + unembedded;
};

const markVideoFailed = (url: string) => {
  failedVideoUrls.value = { ...failedVideoUrls.value, [url]: true };
};

const handleCommentVideoPrimaryError = (
  postKey: string,
  video: { url: string; fallbackUrl?: string }
) => {
  if (video.fallbackUrl) {
    if (video.url.includes("/telegram-doc/")) {
      markTelegramDocFallbackToVideo(postKey);
    }
    return;
  }
  markVideoFailed(video.url);
};

const AVATAR_PALETTE = [
  "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300",
  "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300",
  "bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300",
  "bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300",
  "bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300",
  "bg-teal-100 text-teal-700 dark:bg-teal-900/50 dark:text-teal-300",
];

const getAvatarClasses = (seed: string): string => {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
};

const getInitials = (name: string): string => {
  const cleaned = String(name || "").trim().replace(/^@+/, "");
  if (!cleaned) return "?";
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${Array.from(parts[0])[0] || ""}${Array.from(parts[1])[0] || ""}`.toUpperCase();
  }
  return Array.from(cleaned).slice(0, 2).join("").toUpperCase();
};

const formatCommentDate = (iso: string): string => {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale.value || undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(dt);
  } catch {
    return dt.toLocaleString();
  }
};
</script>
