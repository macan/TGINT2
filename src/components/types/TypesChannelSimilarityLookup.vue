<template>
  <section
    ref="rootSectionRef"
    class="scroll-mt-24 bg-white dark:bg-gray-800/90 rounded-2xl border border-gray-200/80 dark:border-gray-700/80 shadow-xs overflow-hidden"
  >
    <!-- Header Bar -->
    <div
      class="px-5 py-3.5 border-b border-gray-100 dark:border-gray-700/70 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
    >
      <div class="flex items-start gap-3 min-w-0">
        <div
          class="w-8 h-8 rounded-lg bg-teal-50 dark:bg-teal-950/60 border border-teal-200/70 dark:border-teal-800/60 flex items-center justify-center text-teal-600 dark:text-teal-400 shrink-0 mt-0.5"
        >
          <Compass class="w-4 h-4" />
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <h3 class="text-sm font-bold text-gray-900 dark:text-white tracking-tight">
              {{ t("types.similarityLookup.title") }}
            </h3>
            <span
              v-if="indexStatus"
              class="text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400"
            >
              · {{ indexStatus.indexed_count.toLocaleString() }} {{ t("types.similarityLookup.indexedShort") }}
            </span>
          </div>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5 leading-snug">
            {{ t("types.similarityLookup.subtitle") }}
          </p>
        </div>
      </div>

      <!-- Right: Live Server Index Coverage + Mode Switch + Collapse -->
      <div class="flex items-center gap-2.5 flex-wrap shrink-0">
        <!-- Unboxed tabular coverage telemetry -->
        <div
          v-if="indexStatus"
          class="hidden xl:flex items-center gap-2 text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400 pr-2 border-r border-gray-200 dark:border-gray-700"
          :title="`${indexStatus.backend} (${indexStatus.dim}d)`"
        >
          <span>{{ indexStatus.with_read_value_count.toLocaleString() }} RV</span>
          <span class="text-gray-300 dark:text-gray-600">·</span>
          <span>{{ indexStatus.has_linked_group_count.toLocaleString() }} {{ t("types.similarityLookup.groupsShort") }}</span>
          <span class="text-gray-300 dark:text-gray-600">·</span>
          <span>{{ indexStatus.in_listen_count.toLocaleString() }} {{ t("types.similarityLookup.inListenShort") }}</span>
        </div>

        <!-- Mode Segmented Control -->
        <div
          class="inline-flex items-center p-0.5 rounded-lg bg-gray-100 dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="mode === 'channel'"
            @click="mode = 'channel'"
            class="px-2.5 py-1 text-xs font-semibold rounded-md transition cursor-pointer flex items-center gap-1.5"
            :class="
              mode === 'channel'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-300 shadow-2xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
          >
            <Search class="w-3.5 h-3.5" />
            <span>{{ t("types.similarityLookup.modeChannel") }}</span>
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="mode === 'profile'"
            @click="mode = 'profile'"
            class="px-2.5 py-1 text-xs font-semibold rounded-md transition cursor-pointer flex items-center gap-1.5"
            :class="
              mode === 'profile'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-300 shadow-2xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
          >
            <SlidersHorizontal class="w-3.5 h-3.5" />
            <span>{{ t("types.similarityLookup.modeProfile") }}</span>
          </button>
        </div>

        <button
          type="button"
          @click="loadIndexStatus(true)"
          :disabled="isLoadingStatus"
          class="p-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition cursor-pointer disabled:opacity-50"
          :title="t('types.similarityLookup.refreshStatus')"
        >
          <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isLoadingStatus }" />
        </button>

        <button
          type="button"
          @click="isExpanded = !isExpanded"
          class="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition cursor-pointer flex items-center gap-1"
        >
          <span>{{ isExpanded ? t("types.similarityLookup.collapse") : t("types.similarityLookup.expand") }}</span>
          <ChevronDown
            class="w-3.5 h-3.5 transition-transform"
            :class="{ 'rotate-180': isExpanded }"
          />
        </button>
      </div>
    </div>

    <!-- Collapsible Studio Body -->
    <div v-if="isExpanded" class="p-5 space-y-4">
      <!-- MODE 1: BY CHANNEL -->
      <div v-if="mode === 'channel'" class="space-y-3">
        <form @submit.prevent="runChannelSearch()" class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div class="relative flex-1">
            <Search class="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              v-model="channelInput"
              type="text"
              :placeholder="t('types.similarityLookup.channelInputPlaceholder')"
              class="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-gray-50/70 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl focus:bg-white dark:focus:bg-gray-900 focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500 outline-none text-gray-900 dark:text-white placeholder-gray-400"
            />
            <button
              v-if="channelInput"
              type="button"
              @click="channelInput = ''"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-0.5 cursor-pointer"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="submit"
            :disabled="!channelInput.trim() || isLoading"
            class="px-4 py-2 text-xs font-semibold rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white transition cursor-pointer flex items-center justify-center gap-1.5 shrink-0"
          >
            <RefreshCw v-if="isLoading" class="w-3.5 h-3.5 animate-spin" />
            <Compass v-else class="w-3.5 h-3.5" />
            <span>{{ t("types.similarityLookup.searchChannelBtn") }}</span>
          </button>
        </form>

        <!-- Quick Sample Handles -->
        <div class="flex items-center gap-2 flex-wrap text-xs">
          <span class="text-[11px] font-medium text-gray-500 dark:text-gray-400">
            {{ t("types.similarityLookup.quickExamples") }}
          </span>
          <button
            v-for="sample in SAMPLE_HANDLES"
            :key="sample"
            type="button"
            @click="triggerSampleChannel(sample)"
            class="px-2 py-0.5 rounded-md border text-[11px] font-mono transition cursor-pointer"
            :class="
              activeAnchorProfile?.channel_key_lower === sample.toLowerCase()
                ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 font-semibold'
                : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-teal-400 hover:text-teal-700 dark:hover:text-teal-300'
            "
          >
            @{{ sample }}
          </button>
        </div>

        <!-- Reference Anchor Channel Profile Strip -->
        <div
          v-if="activeAnchorProfile"
          class="p-3.5 rounded-xl bg-gray-50/80 dark:bg-gray-900/60 border border-gray-200/80 dark:border-gray-700/70 flex flex-col md:flex-row md:items-center justify-between gap-3"
        >
          <div class="flex items-center gap-3 min-w-0">
            <div
              class="w-10 h-10 rounded-full overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 flex items-center justify-center shrink-0"
            >
              <img
                v-if="getActiveAvatarUrl(activeAnchorProfile)"
                :src="getActiveAvatarUrl(activeAnchorProfile)"
                :alt="activeAnchorProfile.channel_key"
                class="w-full h-full object-cover"
                loading="lazy"
                @error="handleAvatarError(activeAnchorProfile)"
              />
              <span v-else class="text-xs font-bold text-gray-500 dark:text-gray-400 uppercase">
                {{ activeAnchorProfile.channel_key.slice(0, 2) }}
              </span>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-xs font-bold text-gray-900 dark:text-white truncate">
                  {{ activeAnchorProfile.display_name || `@${activeAnchorProfile.channel_key}` }}
                </span>
                <span class="text-[11px] font-mono text-gray-500 dark:text-gray-400">
                  @{{ activeAnchorProfile.channel_key }}
                </span>
                <span
                  v-if="activeAnchorProfile.in_listen"
                  class="text-[11px] font-medium text-emerald-700 dark:text-emerald-400"
                >
                  · {{ activeAnchorProfile.listen_folder_path || t("types.similarityLookup.inListenShort") }}
                </span>
              </div>
              <div class="flex items-center gap-1.5 flex-wrap text-[11px] text-gray-600 dark:text-gray-300 mt-0.5 font-mono tabular-nums">
                <span class="font-sans font-semibold text-gray-800 dark:text-gray-200">
                  {{ formatSimilarityTopicLabel(activeAnchorProfile.topic) }}
                </span>
                <span v-if="activeAnchorProfile.secondary_topic" class="font-sans text-gray-500 dark:text-gray-400">
                  / {{ formatSimilarityTopicLabel(activeAnchorProfile.secondary_topic) }}
                </span>
                <span class="text-gray-300 dark:text-gray-600">·</span>
                <span class="font-sans">{{ formatSimilarityRegionLabel(activeAnchorProfile.target_country) }}</span>
                <span v-if="activeAnchorProfile.secondary_country" class="font-sans text-gray-500 dark:text-gray-400">
                  / {{ formatSimilarityRegionLabel(activeAnchorProfile.secondary_country) }}
                </span>
                <template v-if="activeAnchorProfile.read_value_score != null">
                  <span class="text-gray-300 dark:text-gray-600">·</span>
                  <span>RV {{ activeAnchorProfile.read_value_score.toFixed(2) }}</span>
                </template>
                <template v-if="activeAnchorProfile.is_domestic_affairs != null">
                  <span class="text-gray-300 dark:text-gray-600">·</span>
                  <span>{{ t("types.similarityLookup.domesticShort") }} {{ Math.round(activeAnchorProfile.is_domestic_affairs * 100) }}%</span>
                </template>
                <template v-if="activeAnchorProfile.sentiment">
                  <span class="text-gray-300 dark:text-gray-600">·</span>
                  <span class="font-sans">{{ formatSimilaritySentimentLabel(activeAnchorProfile.sentiment) }}</span>
                </template>
                <template v-if="activeAnchorProfile.has_linked_group && activeAnchorProfile.group_username">
                  <span class="text-gray-300 dark:text-gray-600">·</span>
                  <span class="text-teal-700 dark:text-teal-400">
                    {{ t("types.similarityLookup.groupPrefix") }} @{{ activeAnchorProfile.group_username }}
                  </span>
                </template>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              @click="forkAnchorToCustomProfile"
              class="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-teal-400 text-xs font-medium text-gray-700 dark:text-gray-200 transition cursor-pointer flex items-center gap-1"
              :title="t('types.similarityLookup.forkToProfileTooltip')"
            >
              <SlidersHorizontal class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <span>{{ t("types.similarityLookup.forkToProfileBtn") }}</span>
            </button>
            <button
              type="button"
              @click="emit('explore-channel', activeAnchorProfile.channel_key)"
              class="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-indigo-400 text-xs font-medium text-indigo-600 dark:text-indigo-400 transition cursor-pointer flex items-center gap-1"
            >
              <span>{{ t("types.similarityLookup.exploreBtn") }}</span>
              <ArrowUpRight class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      <!-- MODE 2: BY CUSTOM SYNTHETIC PROFILE -->
      <div v-else class="space-y-4">
        <!-- Research Presets -->
        <div class="flex items-center gap-2 flex-wrap text-xs">
          <span class="text-[11px] font-medium text-gray-500 dark:text-gray-400">
            {{ t("types.similarityLookup.presetsLabel") }}
          </span>
          <button
            v-for="preset in PROFILE_PRESETS"
            :key="preset.id"
            type="button"
            @click="applyProfilePreset(preset)"
            class="px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/60 hover:border-teal-400 hover:text-teal-700 dark:hover:text-teal-300 text-[11px] font-medium text-gray-700 dark:text-gray-300 transition cursor-pointer"
          >
            {{ t(preset.labelKey) }}
          </button>
        </div>

        <!-- 5-Dimension Profile Builder Grid -->
        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <!-- 1. Topic Mix -->
          <div class="p-3 rounded-xl bg-gray-50/70 dark:bg-gray-900/50 border border-gray-200/80 dark:border-gray-700/70 space-y-2">
            <div class="flex items-center justify-between text-[11px]">
              <span class="font-semibold text-gray-700 dark:text-gray-200">
                {{ t("types.similarityLookup.topicDimension") }}
              </span>
              <span v-if="profilePrimaryTopic && profileSecondaryTopic" class="font-mono tabular-nums text-teal-600 dark:text-teal-400">
                {{ profileTopicSplit }}% / {{ 100 - profileTopicSplit }}%
              </span>
            </div>
            <select
              v-model="profilePrimaryTopic"
              class="w-full px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-800 dark:text-gray-100 outline-none focus:border-teal-500"
            >
              <option value="">{{ t("types.similarityLookup.anyOption") }}</option>
              <option v-for="slug in availableTopics" :key="slug" :value="slug">
                {{ formatSimilarityTopicLabel(slug) }}
              </option>
            </select>
            <select
              v-model="profileSecondaryTopic"
              :disabled="!profilePrimaryTopic"
              class="w-full px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 outline-none focus:border-teal-500 disabled:opacity-45"
            >
              <option value="">{{ t("types.similarityLookup.secondaryOptional") }}</option>
              <option
                v-for="slug in availableTopics.filter((s) => s !== profilePrimaryTopic)"
                :key="slug"
                :value="slug"
              >
                + {{ formatSimilarityTopicLabel(slug) }}
              </option>
            </select>
            <input
              v-if="profilePrimaryTopic && profileSecondaryTopic"
              v-model.number="profileTopicSplit"
              type="range"
              min="50"
              max="90"
              step="5"
              class="w-full accent-teal-600 h-1.5 cursor-pointer"
            />
          </div>

          <!-- 2. Region Mix -->
          <div class="p-3 rounded-xl bg-gray-50/70 dark:bg-gray-900/50 border border-gray-200/80 dark:border-gray-700/70 space-y-2">
            <div class="flex items-center justify-between text-[11px]">
              <span class="font-semibold text-gray-700 dark:text-gray-200">
                {{ t("types.similarityLookup.regionDimension") }}
              </span>
              <span v-if="profilePrimaryRegion && profileSecondaryRegion" class="font-mono tabular-nums text-teal-600 dark:text-teal-400">
                {{ profileRegionSplit }}% / {{ 100 - profileRegionSplit }}%
              </span>
            </div>
            <select
              v-model="profilePrimaryRegion"
              class="w-full px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-800 dark:text-gray-100 outline-none focus:border-teal-500"
            >
              <option value="">{{ t("types.similarityLookup.anyOption") }}</option>
              <option v-for="slug in availableRegions" :key="slug" :value="slug">
                {{ formatSimilarityRegionLabel(slug) }}
              </option>
            </select>
            <select
              v-model="profileSecondaryRegion"
              :disabled="!profilePrimaryRegion"
              class="w-full px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 outline-none focus:border-teal-500 disabled:opacity-45"
            >
              <option value="">{{ t("types.similarityLookup.secondaryOptional") }}</option>
              <option
                v-for="slug in availableRegions.filter((s) => s !== profilePrimaryRegion)"
                :key="slug"
                :value="slug"
              >
                + {{ formatSimilarityRegionLabel(slug) }}
              </option>
            </select>
            <input
              v-if="profilePrimaryRegion && profileSecondaryRegion"
              v-model.number="profileRegionSplit"
              type="range"
              min="50"
              max="90"
              step="5"
              class="w-full accent-teal-600 h-1.5 cursor-pointer"
            />
          </div>

          <!-- 3. Read Value & Domestic Targets -->
          <div class="p-3 rounded-xl bg-gray-50/70 dark:bg-gray-900/50 border border-gray-200/80 dark:border-gray-700/70 space-y-3">
            <!-- Read Value -->
            <div class="space-y-1">
              <div class="flex items-center justify-between text-[11px]">
                <label class="flex items-center gap-1.5 font-semibold text-gray-700 dark:text-gray-200 cursor-pointer">
                  <input
                    v-model="profileUseReadValue"
                    type="checkbox"
                    class="rounded border-gray-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                  />
                  <span>{{ t("types.similarityLookup.readValueTarget") }}</span>
                </label>
                <span class="font-mono tabular-nums" :class="profileUseReadValue ? 'text-teal-600 dark:text-teal-400 font-semibold' : 'text-gray-400'">
                  {{ profileUseReadValue ? profileReadValue.toFixed(1) : t("types.similarityLookup.offLabel") }}
                </span>
              </div>
              <input
                v-model.number="profileReadValue"
                :disabled="!profileUseReadValue"
                type="range"
                min="0"
                max="3"
                step="0.1"
                class="w-full accent-teal-600 h-1.5 cursor-pointer disabled:opacity-40"
              />
            </div>

            <!-- Domestic Orientation -->
            <div class="space-y-1">
              <div class="flex items-center justify-between text-[11px]">
                <label class="flex items-center gap-1.5 font-semibold text-gray-700 dark:text-gray-200 cursor-pointer">
                  <input
                    v-model="profileUseDomestic"
                    type="checkbox"
                    class="rounded border-gray-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                  />
                  <span>{{ t("types.similarityLookup.domesticTarget") }}</span>
                </label>
                <span class="font-mono tabular-nums" :class="profileUseDomestic ? 'text-teal-600 dark:text-teal-400 font-semibold' : 'text-gray-400'">
                  {{ profileUseDomestic ? `${Math.round(profileDomestic * 100)}%` : t("types.similarityLookup.offLabel") }}
                </span>
              </div>
              <input
                v-model.number="profileDomestic"
                :disabled="!profileUseDomestic"
                type="range"
                min="0"
                max="1"
                step="0.05"
                class="w-full accent-teal-600 h-1.5 cursor-pointer disabled:opacity-40"
              />
            </div>
          </div>

          <!-- 4. Sentiment + Submit -->
          <div class="p-3 rounded-xl bg-gray-50/70 dark:bg-gray-900/50 border border-gray-200/80 dark:border-gray-700/70 flex flex-col justify-between gap-2.5">
            <div class="space-y-1.5">
              <span class="text-[11px] font-semibold text-gray-700 dark:text-gray-200 block">
                {{ t("types.similarityLookup.sentimentTarget") }}
              </span>
              <div class="flex flex-wrap gap-1">
                <button
                  type="button"
                  @click="profileSentiment = ''"
                  class="px-2 py-1 text-[11px] rounded-md border transition cursor-pointer"
                  :class="
                    profileSentiment === ''
                      ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-semibold'
                      : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                  "
                >
                  {{ t("types.similarityLookup.anyOption") }}
                </button>
                <button
                  v-for="sent in availableSentiments"
                  :key="sent"
                  type="button"
                  @click="profileSentiment = sent"
                  class="px-2 py-1 text-[11px] rounded-md border transition cursor-pointer"
                  :class="
                    profileSentiment === sent
                      ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-semibold'
                      : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                  "
                >
                  {{ formatSimilaritySentimentLabel(sent) }}
                </button>
              </div>
            </div>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                @click="runProfileSearch()"
                :disabled="!canRunProfileSearch || isLoading"
                class="flex-1 px-3 py-2 text-xs font-semibold rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white transition cursor-pointer flex items-center justify-center gap-1.5"
              >
                <RefreshCw v-if="isLoading" class="w-3.5 h-3.5 animate-spin" />
                <Compass v-else class="w-3.5 h-3.5" />
                <span>{{ t("types.similarityLookup.searchProfileBtn") }}</span>
              </button>
              <button
                type="button"
                @click="resetCustomProfile"
                class="px-2.5 py-2 text-xs font-medium rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 transition cursor-pointer"
                :title="t('types.similarityLookup.resetProfile')"
              >
                <RotateCcw class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Shared Hard Filter & Weight Toolbar -->
      <div class="pt-3 border-t border-gray-100 dark:border-gray-700/70 space-y-2.5">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <!-- Hard Filters -->
          <div class="flex items-center gap-2 flex-wrap">
            <select
              v-model="filterTopic"
              @change="onFilterOrWeightChanged"
              class="px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 outline-none focus:border-teal-500"
              :title="t('types.similarityLookup.filterTopic')"
            >
              <option value="">{{ t("types.similarityLookup.allTopics") }}</option>
              <option v-for="slug in availableTopics" :key="slug" :value="slug">
                {{ formatSimilarityTopicLabel(slug) }}
              </option>
            </select>

            <select
              v-model="filterRegion"
              @change="onFilterOrWeightChanged"
              class="px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 outline-none focus:border-teal-500"
              :title="t('types.similarityLookup.filterRegion')"
            >
              <option value="">{{ t("types.similarityLookup.allRegions") }}</option>
              <option v-for="slug in availableRegions" :key="slug" :value="slug">
                {{ formatSimilarityRegionLabel(slug) }}
              </option>
            </select>

            <select
              v-model="filterSentiment"
              @change="onFilterOrWeightChanged"
              class="px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 outline-none focus:border-teal-500"
              :title="t('types.similarityLookup.filterSentiment')"
            >
              <option value="">{{ t("types.similarityLookup.allSentiments") }}</option>
              <option v-for="slug in availableSentiments" :key="slug" :value="slug">
                {{ formatSimilaritySentimentLabel(slug) }}
              </option>
            </select>

            <select
              v-model.number="filterMinReadValue"
              @change="onFilterOrWeightChanged"
              class="px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 outline-none focus:border-teal-500 font-mono"
            >
              <option :value="0">{{ t("types.similarityLookup.anyReadValue") }}</option>
              <option :value="1.5">RV ≥ 1.5</option>
              <option :value="2.0">RV ≥ 2.0</option>
              <option :value="2.5">RV ≥ 2.5</option>
            </select>

            <button
              type="button"
              @click="filterInListenOnly = !filterInListenOnly; onFilterOrWeightChanged()"
              class="px-2.5 py-1.5 text-xs font-medium rounded-lg border transition cursor-pointer flex items-center gap-1"
              :class="
                filterInListenOnly
                  ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300'
                  : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'
              "
            >
              <Bookmark class="w-3 h-3" />
              <span>{{ t("types.similarityLookup.filterInListen") }}</span>
            </button>

            <button
              type="button"
              @click="filterHasLinkedGroup = !filterHasLinkedGroup; onFilterOrWeightChanged()"
              class="px-2.5 py-1.5 text-xs font-medium rounded-lg border transition cursor-pointer flex items-center gap-1"
              :class="
                filterHasLinkedGroup
                  ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300'
                  : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'
              "
            >
              <MessageSquare class="w-3 h-3" />
              <span>{{ t("types.similarityLookup.filterLinkedGroup") }}</span>
            </button>
          </div>

          <!-- Right Controls: Top K, Weights Drawer Toggle, Clear Filters -->
          <div class="flex items-center gap-2 flex-wrap">
            <select
              v-model.number="topK"
              @change="onFilterOrWeightChanged"
              class="px-2 py-1.5 text-xs font-mono rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 outline-none focus:border-teal-500"
            >
              <option :value="12">Top 12</option>
              <option :value="24">Top 24</option>
              <option :value="48">Top 48</option>
              <option :value="100">Top 100</option>
            </select>

            <button
              type="button"
              @click="showWeightsDrawer = !showWeightsDrawer"
              class="px-2.5 py-1.5 text-xs font-medium rounded-lg border transition cursor-pointer flex items-center gap-1.5"
              :class="
                showWeightsDrawer || hasCustomWeightsOrMinScore
                  ? 'border-teal-500 bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300'
                  : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'
              "
            >
              <SlidersHorizontal class="w-3.5 h-3.5" />
              <span>{{ t("types.similarityLookup.weightsBtn") }}</span>
            </button>

            <button
              v-if="hasActiveHardFilters"
              type="button"
              @click="clearHardFilters"
              class="text-xs font-medium text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 px-2 py-1.5 cursor-pointer"
            >
              {{ t("types.similarityLookup.clearFilters") }}
            </button>
          </div>
        </div>

        <!-- Expandable 5-Axis Hellinger Weights & Min Score Panel -->
        <div
          v-if="showWeightsDrawer"
          class="p-3.5 rounded-xl bg-gray-50/80 dark:bg-gray-900/60 border border-gray-200/80 dark:border-gray-700/70 space-y-3"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold text-gray-800 dark:text-gray-200">
              {{ t("types.similarityLookup.weightsTitle") }}
            </span>
            <button
              type="button"
              @click="resetWeightsAndMinScore"
              class="text-[11px] font-medium text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
            >
              {{ t("types.similarityLookup.resetWeights") }}
            </button>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div v-for="axis in WEIGHT_AXES" :key="axis.key" class="space-y-1">
              <div class="flex items-center justify-between text-[11px]">
                <span class="text-gray-600 dark:text-gray-300 font-medium">{{ t(axis.labelKey) }}</span>
                <span class="font-mono tabular-nums text-gray-800 dark:text-gray-100">
                  {{ normalizedWeightPct(axis.key) }}%
                </span>
              </div>
              <input
                v-model.number="weights[axis.key]"
                @change="onFilterOrWeightChanged"
                type="range"
                min="0"
                max="1"
                step="0.02"
                class="w-full accent-teal-600 h-1.5 cursor-pointer"
              />
            </div>

            <div class="space-y-1">
              <div class="flex items-center justify-between text-[11px]">
                <span class="text-gray-600 dark:text-gray-300 font-medium">
                  {{ t("types.similarityLookup.minScoreLabel") }}
                </span>
                <span class="font-mono tabular-nums text-gray-800 dark:text-gray-100">
                  {{ Math.round(minScore * 100) }}%
                </span>
              </div>
              <input
                v-model.number="minScore"
                @change="onFilterOrWeightChanged"
                type="range"
                min="0"
                max="0.95"
                step="0.05"
                class="w-full accent-teal-600 h-1.5 cursor-pointer"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- Error State -->
      <div
        v-if="errorMessage"
        class="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/70 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300"
      >
        <div class="flex items-center gap-2 min-w-0">
          <AlertCircle class="w-4 h-4 shrink-0" />
          <span class="truncate">{{ errorMessage }}</span>
        </div>
        <button
          type="button"
          @click="retryLastSearch"
          class="px-2.5 py-1 rounded-lg bg-white dark:bg-gray-900 border border-rose-200 dark:border-rose-800 font-semibold hover:bg-rose-100 dark:hover:bg-rose-900/50 transition cursor-pointer shrink-0"
        >
          {{ t("types.similarityLookup.retryBtn") }}
        </button>
      </div>

      <!-- Loading Skeleton -->
      <div v-else-if="isLoading" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        <div
          v-for="n in 6"
          :key="n"
          class="p-3.5 rounded-xl border border-gray-200/70 dark:border-gray-700/70 bg-gray-50/50 dark:bg-gray-900/40 animate-pulse space-y-2.5"
        >
          <div class="flex items-center gap-2.5">
            <div class="w-9 h-9 rounded-full bg-gray-200 dark:bg-gray-700 shrink-0"></div>
            <div class="flex-1 space-y-1.5">
              <div class="h-3 bg-gray-200 dark:bg-gray-700 rounded w-1/2"></div>
              <div class="h-2.5 bg-gray-200 dark:bg-gray-700 rounded w-3/4"></div>
            </div>
            <div class="h-4 bg-gray-200 dark:bg-gray-700 rounded w-10"></div>
          </div>
          <div class="h-1 bg-gray-200 dark:bg-gray-700 rounded-full w-full"></div>
          <div class="h-2.5 bg-gray-200 dark:bg-gray-700 rounded w-2/3"></div>
        </div>
      </div>

      <!-- Results Area -->
      <div v-else-if="hasSearched" class="space-y-3">
        <!-- Result Summary & View Switcher -->
        <div class="flex items-center justify-between gap-2 flex-wrap text-xs">
          <div class="flex items-center gap-2 font-mono tabular-nums text-gray-600 dark:text-gray-300">
            <span class="font-semibold text-gray-900 dark:text-white">
              {{ t("types.similarityLookup.resultsCount", { count: results.length.toLocaleString() }) }}
            </span>
            <span v-if="lastSearchMs != null" class="text-gray-400">
              · {{ lastSearchMs.toFixed(0) }}ms
            </span>
            <span v-if="lastIndexedCount" class="text-gray-400 hidden sm:inline">
              · {{ lastIndexedCount.toLocaleString() }} {{ t("types.similarityLookup.indexedShort") }}
            </span>
          </div>

          <div
            v-if="results.length > 0"
            class="inline-flex items-center p-0.5 rounded-lg bg-gray-100 dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700"
          >
            <button
              type="button"
              @click="viewMode = 'grid'"
              class="p-1.5 rounded-md transition cursor-pointer"
              :class="
                viewMode === 'grid'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-2xs'
                  : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
              "
              :title="t('types.similarityLookup.gridView')"
            >
              <LayoutGrid class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              @click="viewMode = 'table'"
              class="p-1.5 rounded-md transition cursor-pointer"
              :class="
                viewMode === 'table'
                  ? 'bg-white dark:bg-gray-800 text-teal-600 dark:text-teal-400 shadow-2xs'
                  : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
              "
              :title="t('types.similarityLookup.tableView')"
            >
              <List class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <!-- Empty Results -->
        <div
          v-if="results.length === 0"
          class="py-8 px-4 rounded-xl border border-dashed border-gray-200 dark:border-gray-700 text-center space-y-2"
        >
          <p class="text-xs font-medium text-gray-600 dark:text-gray-300">
            {{ t("types.similarityLookup.noMatches") }}
          </p>
          <button
            v-if="hasActiveHardFilters || minScore > 0"
            type="button"
            @click="clearHardFilters(); minScore = 0; retryLastSearch()"
            class="text-xs font-semibold text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
          >
            {{ t("types.similarityLookup.clearFiltersAndRetry") }}
          </button>
        </div>

        <!-- Grid View -->
        <div
          v-else-if="viewMode === 'grid'"
          class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3"
        >
          <article
            v-for="(hit, idx) in results"
            :key="hit.channel_key_lower || hit.channel_key"
            class="p-3.5 rounded-xl bg-white dark:bg-gray-900/50 border border-gray-200/80 dark:border-gray-700/70 hover:border-teal-400/70 dark:hover:border-teal-600/70 transition flex flex-col justify-between gap-2.5"
          >
            <div class="space-y-2">
              <!-- Top row: Rank + Avatar + Name + Similarity -->
              <div class="flex items-start justify-between gap-2">
                <div class="flex items-center gap-2.5 min-w-0">
                  <div
                    class="w-9 h-9 rounded-full overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 flex items-center justify-center shrink-0"
                  >
                    <img
                      v-if="getActiveAvatarUrl(hit)"
                      :src="getActiveAvatarUrl(hit)"
                      :alt="hit.channel_key"
                      class="w-full h-full object-cover"
                      loading="lazy"
                      @error="handleAvatarError(hit)"
                    />
                    <span v-else class="text-[11px] font-bold text-gray-500 dark:text-gray-400 uppercase">
                      {{ hit.channel_key.slice(0, 2) }}
                    </span>
                  </div>
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5 min-w-0">
                      <span class="text-[10px] font-mono tabular-nums text-gray-400 shrink-0">
                        #{{ idx + 1 }}
                      </span>
                      <button
                        type="button"
                        @click="emit('inspect-hit', hit)"
                        class="text-xs font-bold text-gray-900 dark:text-white hover:text-teal-600 dark:hover:text-teal-400 truncate text-left cursor-pointer"
                        :title="hit.display_name || `@${hit.channel_key}`"
                      >
                        {{ hit.display_name || `@${hit.channel_key}` }}
                      </button>
                    </div>
                    <div class="text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate">
                      @{{ hit.channel_key }}
                    </div>
                  </div>
                </div>

                <div class="text-right shrink-0">
                  <div class="text-xs font-mono font-bold tabular-nums text-teal-700 dark:text-teal-400">
                    {{ (hit.similarity * 100).toFixed(1) }}%
                  </div>
                </div>
              </div>

              <!-- Hairline Similarity Bar -->
              <div class="w-full h-1 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                <div
                  class="h-full bg-teal-500 rounded-full"
                  :style="{ width: `${Math.min(100, Math.max(2, Math.round(hit.similarity * 100)))}%` }"
                ></div>
              </div>

              <!-- Unboxed Metadata Line -->
              <div class="text-[11px] text-gray-600 dark:text-gray-300 leading-relaxed flex items-center gap-1.5 flex-wrap">
                <span class="font-semibold text-gray-800 dark:text-gray-100">
                  {{ formatSimilarityTopicLabel(hit.topic) }}
                </span>
                <span class="text-gray-300 dark:text-gray-600">·</span>
                <span>{{ formatSimilarityRegionLabel(hit.target_country) }}</span>
                <template v-if="hit.read_value_score != null">
                  <span class="text-gray-300 dark:text-gray-600">·</span>
                  <span class="font-mono tabular-nums">RV {{ hit.read_value_score.toFixed(2) }}</span>
                </template>
                <template v-if="hit.is_domestic_affairs != null">
                  <span class="text-gray-300 dark:text-gray-600">·</span>
                  <span class="font-mono tabular-nums">D {{ Math.round(hit.is_domestic_affairs * 100) }}%</span>
                </template>
                <template v-if="hit.sentiment">
                  <span class="text-gray-300 dark:text-gray-600">·</span>
                  <span>{{ formatSimilaritySentimentLabel(hit.sentiment) }}</span>
                </template>
              </div>

              <!-- Linked Group / Listen Folder Context -->
              <div
                v-if="hit.has_linked_group || hit.in_listen || isChannelSaved(hit.channel_key)"
                class="text-[10.5px] text-gray-500 dark:text-gray-400 flex items-center gap-2 flex-wrap truncate"
              >
                <span
                  v-if="hit.in_listen || isChannelSaved(hit.channel_key)"
                  class="text-emerald-700 dark:text-emerald-400 font-medium truncate"
                >
                  {{ hit.listen_folder_path || t("types.similarityLookup.savedLabel") }}
                </span>
                <span
                  v-if="hit.has_linked_group && hit.group_username"
                  class="font-mono text-teal-700 dark:text-teal-400 truncate"
                  :title="hit.group_title || `@${hit.group_username}`"
                >
                  {{ t("types.similarityLookup.groupPrefix") }} @{{ hit.group_username }}
                </span>
              </div>

              <!-- 5-Axis Similarity Breakdown -->
              <div class="text-[10px] font-mono tabular-nums text-gray-400 dark:text-gray-500 flex items-center gap-2 flex-wrap">
                <span v-if="hit.breakdown?.topic_sim != null" :title="t('types.similarityLookup.weightTopic')">
                  T {{ Math.round(hit.breakdown.topic_sim * 100) }}%
                </span>
                <span v-if="hit.breakdown?.region_sim != null" :title="t('types.similarityLookup.weightRegion')">
                  R {{ Math.round(hit.breakdown.region_sim * 100) }}%
                </span>
                <span v-if="hit.breakdown?.read_value_sim != null" :title="t('types.similarityLookup.weightReadValue')">
                  Q {{ Math.round(hit.breakdown.read_value_sim * 100) }}%
                </span>
                <span v-if="hit.breakdown?.domestic_sim != null" :title="t('types.similarityLookup.weightDomestic')">
                  D {{ Math.round(hit.breakdown.domestic_sim * 100) }}%
                </span>
                <span v-if="hit.breakdown?.sentiment_sim != null" :title="t('types.similarityLookup.weightSentiment')">
                  S {{ Math.round(hit.breakdown.sentiment_sim * 100) }}%
                </span>
              </div>
            </div>

            <!-- Action Row -->
            <div class="pt-2 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between gap-1.5">
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  @click="emit('inspect-hit', hit)"
                  class="px-2 py-1 rounded-md text-[11px] font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition cursor-pointer flex items-center gap-1"
                >
                  <Eye class="w-3 h-3" />
                  <span>{{ t("types.similarityLookup.inspectBtn") }}</span>
                </button>
                <button
                  type="button"
                  @click="pivotToChannel(hit.channel_key)"
                  class="px-2 py-1 rounded-md text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition cursor-pointer flex items-center gap-1"
                  :title="t('types.similarityLookup.pivotTooltip')"
                >
                  <Waypoints class="w-3 h-3" />
                  <span>{{ t("types.similarityLookup.similarBtn") }}</span>
                </button>
              </div>

              <div class="flex items-center gap-1">
                <button
                  type="button"
                  @click="handleAddToListen(hit)"
                  :disabled="isChannelSaved(hit.channel_key)"
                  class="px-2 py-1 rounded-md text-[11px] font-medium transition flex items-center gap-1"
                  :class="
                    isChannelSaved(hit.channel_key)
                      ? 'text-emerald-600 dark:text-emerald-400 opacity-75 cursor-default'
                      : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer'
                  "
                  :title="isChannelSaved(hit.channel_key) ? t('types.similarityLookup.savedLabel') : t('types.similarityLookup.addListenBtn')"
                >
                  <Check v-if="isChannelSaved(hit.channel_key)" class="w-3 h-3" />
                  <Plus v-else class="w-3 h-3" />
                  <span>{{ isChannelSaved(hit.channel_key) ? t("types.similarityLookup.savedLabel") : t("types.similarityLookup.listenShort") }}</span>
                </button>
                <button
                  type="button"
                  @click="emit('explore-channel', hit.channel_key)"
                  class="px-2 py-1 rounded-md text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition cursor-pointer flex items-center gap-0.5"
                >
                  <span>{{ t("types.similarityLookup.exploreBtn") }}</span>
                  <ArrowUpRight class="w-3 h-3" />
                </button>
              </div>
            </div>
          </article>
        </div>

        <!-- Table View -->
        <div
          v-else
          class="overflow-x-auto rounded-xl border border-gray-200/80 dark:border-gray-700/70"
        >
          <table class="w-full text-left border-collapse text-xs">
            <thead>
              <tr class="bg-gray-50/90 dark:bg-gray-900/70 border-b border-gray-200/80 dark:border-gray-700/70 text-[11px] text-gray-500 dark:text-gray-400 font-semibold">
                <th class="py-2.5 pl-3 pr-2 w-10">#</th>
                <th class="py-2.5 px-2">{{ t("types.similarityLookup.colChannel") }}</th>
                <th class="py-2.5 px-2">{{ t("types.similarityLookup.colClassification") }}</th>
                <th class="py-2.5 px-2 text-right">{{ t("types.similarityLookup.colReadValue") }}</th>
                <th class="py-2.5 px-2 text-right">{{ t("types.similarityLookup.colSimilarity") }}</th>
                <th class="py-2.5 px-2">{{ t("types.similarityLookup.colBreakdown") }}</th>
                <th class="py-2.5 pl-2 pr-3 text-right">{{ t("types.similarityLookup.colActions") }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
              <tr
                v-for="(hit, idx) in results"
                :key="hit.channel_key_lower || hit.channel_key"
                class="hover:bg-gray-50/70 dark:hover:bg-gray-800/40 transition"
              >
                <td class="py-2.5 pl-3 pr-2 font-mono tabular-nums text-gray-400">
                  {{ idx + 1 }}
                </td>
                <td class="py-2.5 px-2">
                  <div class="flex items-center gap-2 min-w-[160px]">
                    <div
                      class="w-7 h-7 rounded-full overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 flex items-center justify-center shrink-0"
                    >
                      <img
                        v-if="getActiveAvatarUrl(hit)"
                        :src="getActiveAvatarUrl(hit)"
                        :alt="hit.channel_key"
                        class="w-full h-full object-cover"
                        loading="lazy"
                        @error="handleAvatarError(hit)"
                      />
                      <span v-else class="text-[10px] font-bold text-gray-500 uppercase">
                        {{ hit.channel_key.slice(0, 2) }}
                      </span>
                    </div>
                    <div class="min-w-0">
                      <button
                        type="button"
                        @click="emit('inspect-hit', hit)"
                        class="font-semibold text-gray-900 dark:text-white hover:text-teal-600 dark:hover:text-teal-400 truncate max-w-[200px] block text-left cursor-pointer"
                      >
                        {{ hit.display_name || `@${hit.channel_key}` }}
                      </button>
                      <div class="text-[10.5px] font-mono text-gray-500 dark:text-gray-400 truncate max-w-[200px]">
                        @{{ hit.channel_key }}
                        <span v-if="hit.has_linked_group && hit.group_username" class="text-teal-600 dark:text-teal-400">
                          · {{ t("types.similarityLookup.groupPrefix") }} @{{ hit.group_username }}
                        </span>
                      </div>
                    </div>
                  </div>
                </td>
                <td class="py-2.5 px-2 text-gray-700 dark:text-gray-300 whitespace-nowrap">
                  <span class="font-medium text-gray-900 dark:text-gray-100">{{ formatSimilarityTopicLabel(hit.topic) }}</span>
                  <span class="text-gray-300 dark:text-gray-600 mx-1">·</span>
                  <span>{{ formatSimilarityRegionLabel(hit.target_country) }}</span>
                  <template v-if="hit.sentiment">
                    <span class="text-gray-300 dark:text-gray-600 mx-1">·</span>
                    <span class="text-gray-500 dark:text-gray-400">{{ formatSimilaritySentimentLabel(hit.sentiment) }}</span>
                  </template>
                </td>
                <td class="py-2.5 px-2 text-right font-mono tabular-nums text-gray-700 dark:text-gray-300 whitespace-nowrap">
                  {{ hit.read_value_score != null ? hit.read_value_score.toFixed(2) : "—" }}
                </td>
                <td class="py-2.5 px-2 text-right font-mono font-bold tabular-nums text-teal-700 dark:text-teal-400 whitespace-nowrap">
                  {{ (hit.similarity * 100).toFixed(1) }}%
                </td>
                <td class="py-2.5 px-2 font-mono tabular-nums text-[10.5px] text-gray-500 dark:text-gray-400 whitespace-nowrap">
                  <span>T {{ hit.breakdown?.topic_sim != null ? Math.round(hit.breakdown.topic_sim * 100) : "—" }}</span>
                  <span class="mx-1 text-gray-300 dark:text-gray-600">·</span>
                  <span>R {{ hit.breakdown?.region_sim != null ? Math.round(hit.breakdown.region_sim * 100) : "—" }}</span>
                  <span class="mx-1 text-gray-300 dark:text-gray-600">·</span>
                  <span>Q {{ hit.breakdown?.read_value_sim != null ? Math.round(hit.breakdown.read_value_sim * 100) : "—" }}</span>
                  <span class="mx-1 text-gray-300 dark:text-gray-600">·</span>
                  <span>D {{ hit.breakdown?.domestic_sim != null ? Math.round(hit.breakdown.domestic_sim * 100) : "—" }}</span>
                </td>
                <td class="py-2.5 pl-2 pr-3 text-right whitespace-nowrap">
                  <div class="inline-flex items-center gap-1">
                    <button
                      type="button"
                      @click="emit('inspect-hit', hit)"
                      class="p-1.5 rounded-md text-gray-500 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition cursor-pointer"
                      :title="t('types.similarityLookup.inspectBtn')"
                    >
                      <Eye class="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      @click="pivotToChannel(hit.channel_key)"
                      class="p-1.5 rounded-md text-teal-600 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/50 transition cursor-pointer"
                      :title="t('types.similarityLookup.pivotTooltip')"
                    >
                      <Waypoints class="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      @click="handleAddToListen(hit)"
                      :disabled="isChannelSaved(hit.channel_key)"
                      class="p-1.5 rounded-md transition"
                      :class="
                        isChannelSaved(hit.channel_key)
                          ? 'text-emerald-600 dark:text-emerald-400 opacity-75 cursor-default'
                          : 'text-gray-500 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer'
                      "
                      :title="isChannelSaved(hit.channel_key) ? t('types.similarityLookup.savedLabel') : t('types.similarityLookup.addListenBtn')"
                    >
                      <Check v-if="isChannelSaved(hit.channel_key)" class="w-3.5 h-3.5" />
                      <Plus v-else class="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      @click="emit('explore-channel', hit.channel_key)"
                      class="p-1.5 rounded-md text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition cursor-pointer"
                      :title="t('types.similarityLookup.exploreBtn')"
                    >
                      <ArrowUpRight class="w-3.5 h-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Initial Prompt State (before first search) -->
      <div
        v-else
        class="py-5 px-4 rounded-xl bg-gray-50/70 dark:bg-gray-900/40 border border-dashed border-gray-200 dark:border-gray-700/80 text-center text-xs text-gray-500 dark:text-gray-400"
      >
        {{
          mode === "channel"
            ? t("types.similarityLookup.idleChannelHint")
            : t("types.similarityLookup.idleProfileHint")
        }}
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, onUnmounted, nextTick } from "vue";
import { useI18n } from "../../i18n";
import {
  Compass,
  Search,
  SlidersHorizontal,
  RefreshCw,
  ChevronDown,
  X,
  ArrowUpRight,
  RotateCcw,
  Bookmark,
  MessageSquare,
  AlertCircle,
  LayoutGrid,
  List,
  Eye,
  Waypoints,
  Plus,
  Check,
} from "lucide-vue-next";
import type { ListenItem } from "../../types";
import {
  DEFAULT_CHANNEL_SIMILARITY_WEIGHTS,
  FALLBACK_SIMILARITY_TOPICS,
  FALLBACK_SIMILARITY_REGIONS,
  FALLBACK_SIMILARITY_SENTIMENTS,
  fetchChannelSimilarityStatus,
  searchSimilarChannelsByChannel,
  searchSimilarChannelsByProfile,
  normalizeChannelSimilarityKey,
  formatSimilarityTopicLabel,
  formatSimilarityRegionLabel,
  formatSimilaritySentimentLabel,
  getSimilarityAvatarCandidates,
  ChannelSimilarityApiError,
  type ChannelSimilarityStatusResponse,
  type ChannelSimilarityWeights,
  type ChannelClassificationProfile,
  type ChannelSimilarityHit,
  type ChannelSimilarityByChannelParams,
  type ChannelSimilarityByProfileRequest,
} from "../../utils/remoteChannelSimilarity";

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
  (e: "inspect-hit", hit: ChannelSimilarityHit): void;
}>();

const rootSectionRef = ref<HTMLElement | null>(null);
const isExpanded = ref(true);
const mode = ref<"channel" | "profile">("channel");
const viewMode = ref<"grid" | "table">("grid");

// Live server index status & taxonomy
const indexStatus = ref<ChannelSimilarityStatusResponse | null>(null);
const isLoadingStatus = ref(false);

const availableTopics = computed<string[]>(() =>
  indexStatus.value?.topics && indexStatus.value.topics.length > 0
    ? indexStatus.value.topics
    : [...FALLBACK_SIMILARITY_TOPICS]
);
const availableRegions = computed<string[]>(() =>
  indexStatus.value?.regions && indexStatus.value.regions.length > 0
    ? indexStatus.value.regions
    : [...FALLBACK_SIMILARITY_REGIONS]
);
const availableSentiments = computed<string[]>(() =>
  indexStatus.value?.sentiments && indexStatus.value.sentiments.length > 0
    ? indexStatus.value.sentiments
    : [...FALLBACK_SIMILARITY_SENTIMENTS]
);

const SAMPLE_HANDLES = ["tass_agency", "rian_ru", "BBCNews", "durov"];

interface ProfilePreset {
  id: string;
  labelKey: string;
  primaryTopic: string;
  secondaryTopic?: string;
  topicSplit?: number;
  primaryRegion: string;
  secondaryRegion?: string;
  regionSplit?: number;
  readValue?: number;
  domestic?: number;
  sentiment?: string;
}

const PROFILE_PRESETS: ProfilePreset[] = [
  {
    id: "mil_ru_ua",
    labelKey: "types.similarityLookup.presetMilRuUa",
    primaryTopic: "military",
    secondaryTopic: "political",
    topicSplit: 70,
    primaryRegion: "russia",
    secondaryRegion: "ukraine",
    regionSplit: 55,
    readValue: 2.4,
    domestic: 0.25,
  },
  {
    id: "tech_fin",
    labelKey: "types.similarityLookup.presetTechFinance",
    primaryTopic: "technology",
    secondaryTopic: "financial",
    topicSplit: 60,
    primaryRegion: "international",
    readValue: 2.3,
    domestic: 0.15,
  },
  {
    id: "us_eu_policy",
    labelKey: "types.similarityLookup.presetUsEuPolicy",
    primaryTopic: "political",
    secondaryTopic: "general_news",
    topicSplit: 65,
    primaryRegion: "united_states",
    secondaryRegion: "european_union",
    regionSplit: 60,
    readValue: 2.2,
    domestic: 0.4,
  },
  {
    id: "me_breaking",
    labelKey: "types.similarityLookup.presetMiddleEast",
    primaryTopic: "general_news",
    secondaryTopic: "military",
    topicSplit: 60,
    primaryRegion: "israel_palestine",
    secondaryRegion: "iran",
    regionSplit: 65,
    readValue: 2.0,
    domestic: 0.2,
  },
];

// Mode 1: By Channel state
const channelInput = ref("");
const activeAnchorProfile = ref<ChannelClassificationProfile | null>(null);

// Mode 2: By Custom Profile state
const profilePrimaryTopic = ref("political");
const profileSecondaryTopic = ref("");
const profileTopicSplit = ref(70);
const profilePrimaryRegion = ref("international");
const profileSecondaryRegion = ref("");
const profileRegionSplit = ref(65);
const profileUseReadValue = ref(true);
const profileReadValue = ref(2.2);
const profileUseDomestic = ref(false);
const profileDomestic = ref(0.5);
const profileSentiment = ref("");

const canRunProfileSearch = computed(() =>
  Boolean(
    profilePrimaryTopic.value ||
      profilePrimaryRegion.value ||
      profileUseReadValue.value ||
      profileUseDomestic.value ||
      profileSentiment.value
  )
);

// Shared Hard Filters & 5-Axis Hellinger Weights
const filterTopic = ref("");
const filterRegion = ref("");
const filterSentiment = ref("");
const filterMinReadValue = ref(0);
const filterInListenOnly = ref(false);
const filterHasLinkedGroup = ref(false);
const topK = ref(24);
const minScore = ref(0);
const showWeightsDrawer = ref(false);

const defaultWeights = ref<ChannelSimilarityWeights>({ ...DEFAULT_CHANNEL_SIMILARITY_WEIGHTS });
const weights = reactive<ChannelSimilarityWeights>({ ...DEFAULT_CHANNEL_SIMILARITY_WEIGHTS });

const WEIGHT_AXES: Array<{ key: keyof ChannelSimilarityWeights; labelKey: string }> = [
  { key: "topic", labelKey: "types.similarityLookup.weightTopic" },
  { key: "region", labelKey: "types.similarityLookup.weightRegion" },
  { key: "read_value", labelKey: "types.similarityLookup.weightReadValue" },
  { key: "domestic", labelKey: "types.similarityLookup.weightDomestic" },
  { key: "sentiment", labelKey: "types.similarityLookup.weightSentiment" },
];

const normalizedWeightPct = (key: keyof ChannelSimilarityWeights): number => {
  const sum =
    weights.topic + weights.region + weights.read_value + weights.domestic + weights.sentiment;
  if (sum <= 0) return 0;
  return Math.round((weights[key] / sum) * 100);
};

const hasCustomWeights = computed(() => {
  const d = defaultWeights.value;
  return (
    Math.abs(weights.topic - d.topic) > 0.005 ||
    Math.abs(weights.region - d.region) > 0.005 ||
    Math.abs(weights.read_value - d.read_value) > 0.005 ||
    Math.abs(weights.domestic - d.domestic) > 0.005 ||
    Math.abs(weights.sentiment - d.sentiment) > 0.005
  );
});

const hasCustomWeightsOrMinScore = computed(() => hasCustomWeights.value || minScore.value > 0);

const hasActiveHardFilters = computed(() =>
  Boolean(
    filterTopic.value ||
      filterRegion.value ||
      filterSentiment.value ||
      filterMinReadValue.value > 0 ||
      filterInListenOnly.value ||
      filterHasLinkedGroup.value
  )
);

// Query & Result State
const isLoading = ref(false);
const hasSearched = ref(false);
const lastExecutedMode = ref<"channel" | "profile" | null>(null);
const errorMessage = ref("");
const results = ref<ChannelSimilarityHit[]>([]);
const lastSearchMs = ref<number | null>(null);
const lastIndexedCount = ref<number>(0);

let activeAbortController: AbortController | null = null;

// Progressive avatar fallback state
const avatarAttemptMap = reactive<Record<string, number>>({});

const getAvatarCacheKey = (item: { channel_key: string; channel_key_lower?: string }) =>
  (item.channel_key_lower || item.channel_key || "").toLowerCase();

const getActiveAvatarUrl = (item: {
  channel_key: string;
  channel_key_lower?: string;
  channel_id?: string;
  avatar_url?: string;
}): string => {
  const key = getAvatarCacheKey(item);
  const candidates = getSimilarityAvatarCandidates(item);
  const idx = avatarAttemptMap[key] ?? 0;
  return candidates[idx] || "";
};

const handleAvatarError = (item: {
  channel_key: string;
  channel_key_lower?: string;
  channel_id?: string;
  avatar_url?: string;
}) => {
  const key = getAvatarCacheKey(item);
  const candidates = getSimilarityAvatarCandidates(item);
  const nextIdx = (avatarAttemptMap[key] ?? 0) + 1;
  avatarAttemptMap[key] = nextIdx <= candidates.length ? nextIdx : candidates.length;
};

// Listen Directory lookup
const savedChannelSet = computed(() => {
  const set = new Set<string>();
  const walk = (nodes: ListenItem[] | undefined) => {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (n.isFolder) {
        walk(n.children);
        continue;
      }
      if (n.type !== "keyword") {
        const clean = normalizeChannelSimilarityKey(n.argument || n.name || "").toLowerCase();
        if (clean) set.add(clean);
      }
      if (Array.isArray(n.children)) walk(n.children);
    }
  };
  walk(props.listenDirectory);
  return set;
});

const isChannelSaved = (handle: string): boolean => {
  const clean = normalizeChannelSimilarityKey(handle).toLowerCase();
  return Boolean(clean && savedChannelSet.value.has(clean));
};

const handleAddToListen = (hit: ChannelSimilarityHit) => {
  if (isChannelSaved(hit.channel_key)) return;
  emit("add-to-listen", {
    name: hit.display_name || `@${hit.channel_key}`,
    username: hit.channel_key,
  });
};

const loadIndexStatus = async (force = false) => {
  isLoadingStatus.value = true;
  try {
    const status = await fetchChannelSimilarityStatus({ force });
    indexStatus.value = status;
    if (status.default_weights) {
      const merged: ChannelSimilarityWeights = {
        topic: status.default_weights.topic ?? DEFAULT_CHANNEL_SIMILARITY_WEIGHTS.topic,
        region: status.default_weights.region ?? DEFAULT_CHANNEL_SIMILARITY_WEIGHTS.region,
        read_value:
          status.default_weights.read_value ?? DEFAULT_CHANNEL_SIMILARITY_WEIGHTS.read_value,
        domestic: status.default_weights.domestic ?? DEFAULT_CHANNEL_SIMILARITY_WEIGHTS.domestic,
        sentiment: status.default_weights.sentiment ?? DEFAULT_CHANNEL_SIMILARITY_WEIGHTS.sentiment,
      };
      const wasDefault = !hasCustomWeights.value;
      defaultWeights.value = merged;
      if (wasDefault) {
        Object.assign(weights, merged);
      }
    }
  } catch {
    // Non-blocking: fallback taxonomies remain active
  } finally {
    isLoadingStatus.value = false;
  }
};

const abortActiveRequest = () => {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
};

const runChannelSearch = async (overrideHandle?: string) => {
  const raw = overrideHandle !== undefined ? overrideHandle : channelInput.value;
  const clean = normalizeChannelSimilarityKey(raw);
  if (!clean) return;
  channelInput.value = clean;

  abortActiveRequest();
  const controller = new AbortController();
  activeAbortController = controller;

  isLoading.value = true;
  errorMessage.value = "";
  lastExecutedMode.value = "channel";

  const params: ChannelSimilarityByChannelParams = {
    top_k: topK.value,
    min_score: minScore.value > 0 ? minScore.value : undefined,
    topic: filterTopic.value || undefined,
    region: filterRegion.value || undefined,
    sentiment: filterSentiment.value || undefined,
    min_read_value: filterMinReadValue.value > 0 ? filterMinReadValue.value : undefined,
    in_listen_only: filterInListenOnly.value || undefined,
    has_linked_group: filterHasLinkedGroup.value || undefined,
  };

  if (hasCustomWeights.value) {
    params.w_topic = Number(weights.topic.toFixed(3));
    params.w_region = Number(weights.region.toFixed(3));
    params.w_read_value = Number(weights.read_value.toFixed(3));
    params.w_domestic = Number(weights.domestic.toFixed(3));
    params.w_sentiment = Number(weights.sentiment.toFixed(3));
  }

  try {
    const res = await searchSimilarChannelsByChannel(clean, params, {
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    activeAnchorProfile.value = res.query;
    results.value = res.results || [];
    lastSearchMs.value = res.search_ms;
    lastIndexedCount.value = res.indexed_count;
    hasSearched.value = true;
  } catch (err: any) {
    if (err?.name === "AbortError" || controller.signal.aborted) return;
    if (err instanceof ChannelSimilarityApiError && err.status === 404) {
      errorMessage.value = t("types.similarityLookup.channelNotIndexed", { channel: clean });
      activeAnchorProfile.value = null;
      results.value = [];
      hasSearched.value = true;
    } else {
      errorMessage.value = err?.message || t("types.similarityLookup.genericError");
    }
  } finally {
    if (activeAbortController === controller) {
      isLoading.value = false;
      activeAbortController = null;
    }
  }
};

const runProfileSearch = async () => {
  if (!canRunProfileSearch.value) return;

  abortActiveRequest();
  const controller = new AbortController();
  activeAbortController = controller;

  isLoading.value = true;
  errorMessage.value = "";
  lastExecutedMode.value = "profile";

  const body: ChannelSimilarityByProfileRequest = {
    top_k: topK.value,
    min_score: minScore.value > 0 ? minScore.value : 0,
    filter_topic: filterTopic.value || undefined,
    filter_region: filterRegion.value || undefined,
    filter_sentiment: filterSentiment.value || undefined,
    min_read_value: filterMinReadValue.value > 0 ? filterMinReadValue.value : undefined,
    in_listen_only: filterInListenOnly.value || undefined,
    has_linked_group: filterHasLinkedGroup.value || undefined,
  };

  if (profilePrimaryTopic.value) {
    if (profileSecondaryTopic.value && profileSecondaryTopic.value !== profilePrimaryTopic.value) {
      const p1 = Number((profileTopicSplit.value / 100).toFixed(2));
      body.topic_probs = {
        [profilePrimaryTopic.value]: p1,
        [profileSecondaryTopic.value]: Number((1 - p1).toFixed(2)),
      };
    } else {
      body.topic = profilePrimaryTopic.value;
    }
  }

  if (profilePrimaryRegion.value) {
    if (profileSecondaryRegion.value && profileSecondaryRegion.value !== profilePrimaryRegion.value) {
      const r1 = Number((profileRegionSplit.value / 100).toFixed(2));
      body.country_probs = {
        [profilePrimaryRegion.value]: r1,
        [profileSecondaryRegion.value]: Number((1 - r1).toFixed(2)),
      };
    } else {
      body.region = profilePrimaryRegion.value;
    }
  }

  if (profileUseReadValue.value) {
    body.read_value_score = Number(profileReadValue.value.toFixed(2));
  }

  if (profileUseDomestic.value) {
    body.is_domestic_affairs = Number(profileDomestic.value.toFixed(2));
  }

  if (profileSentiment.value) {
    body.sentiment = profileSentiment.value;
  }

  if (hasCustomWeights.value) {
    body.weights = {
      topic: Number(weights.topic.toFixed(3)),
      region: Number(weights.region.toFixed(3)),
      read_value: Number(weights.read_value.toFixed(3)),
      domestic: Number(weights.domestic.toFixed(3)),
      sentiment: Number(weights.sentiment.toFixed(3)),
    };
  }

  try {
    const res = await searchSimilarChannelsByProfile(body, { signal: controller.signal });
    if (controller.signal.aborted) return;
    results.value = res.results || [];
    lastSearchMs.value = res.search_ms;
    lastIndexedCount.value = res.indexed_count;
    hasSearched.value = true;
  } catch (err: any) {
    if (err?.name === "AbortError" || controller.signal.aborted) return;
    errorMessage.value = err?.message || t("types.similarityLookup.genericError");
  } finally {
    if (activeAbortController === controller) {
      isLoading.value = false;
      activeAbortController = null;
    }
  }
};

const triggerSampleChannel = (sample: string) => {
  channelInput.value = sample;
  void runChannelSearch(sample);
};

const pivotToChannel = (handle: string) => {
  mode.value = "channel";
  channelInput.value = handle;
  void runChannelSearch(handle);
};

const applyProfilePreset = (preset: ProfilePreset) => {
  profilePrimaryTopic.value = preset.primaryTopic;
  profileSecondaryTopic.value = preset.secondaryTopic || "";
  profileTopicSplit.value = preset.topicSplit ?? 70;
  profilePrimaryRegion.value = preset.primaryRegion;
  profileSecondaryRegion.value = preset.secondaryRegion || "";
  profileRegionSplit.value = preset.regionSplit ?? 65;
  if (preset.readValue != null) {
    profileUseReadValue.value = true;
    profileReadValue.value = preset.readValue;
  } else {
    profileUseReadValue.value = false;
  }
  if (preset.domestic != null) {
    profileUseDomestic.value = true;
    profileDomestic.value = preset.domestic;
  } else {
    profileUseDomestic.value = false;
  }
  profileSentiment.value = preset.sentiment || "";
  void runProfileSearch();
};

const forkAnchorToCustomProfile = () => {
  const anchor = activeAnchorProfile.value;
  if (!anchor) return;
  profilePrimaryTopic.value = anchor.topic && availableTopics.value.includes(anchor.topic) ? anchor.topic : "";
  profileSecondaryTopic.value =
    anchor.secondary_topic &&
    anchor.secondary_topic !== profilePrimaryTopic.value &&
    availableTopics.value.includes(anchor.secondary_topic)
      ? anchor.secondary_topic
      : "";
  profileTopicSplit.value = 70;

  profilePrimaryRegion.value =
    anchor.target_country && availableRegions.value.includes(anchor.target_country)
      ? anchor.target_country
      : "";
  profileSecondaryRegion.value =
    anchor.secondary_country &&
    anchor.secondary_country !== profilePrimaryRegion.value &&
    availableRegions.value.includes(anchor.secondary_country)
      ? anchor.secondary_country
      : "";
  profileRegionSplit.value = 65;

  if (anchor.read_value_score != null) {
    profileUseReadValue.value = true;
    profileReadValue.value = Number(anchor.read_value_score.toFixed(1));
  } else {
    profileUseReadValue.value = false;
  }

  if (anchor.is_domestic_affairs != null) {
    profileUseDomestic.value = true;
    profileDomestic.value = Number(anchor.is_domestic_affairs.toFixed(2));
  } else {
    profileUseDomestic.value = false;
  }

  profileSentiment.value =
    anchor.sentiment && availableSentiments.value.includes(anchor.sentiment) ? anchor.sentiment : "";

  mode.value = "profile";
};

const resetCustomProfile = () => {
  profilePrimaryTopic.value = "political";
  profileSecondaryTopic.value = "";
  profileTopicSplit.value = 70;
  profilePrimaryRegion.value = "international";
  profileSecondaryRegion.value = "";
  profileRegionSplit.value = 65;
  profileUseReadValue.value = true;
  profileReadValue.value = 2.2;
  profileUseDomestic.value = false;
  profileDomestic.value = 0.5;
  profileSentiment.value = "";
};

const clearHardFilters = () => {
  filterTopic.value = "";
  filterRegion.value = "";
  filterSentiment.value = "";
  filterMinReadValue.value = 0;
  filterInListenOnly.value = false;
  filterHasLinkedGroup.value = false;
  if (hasSearched.value) {
    retryLastSearch();
  }
};

const resetWeightsAndMinScore = () => {
  Object.assign(weights, defaultWeights.value);
  minScore.value = 0;
  if (hasSearched.value) {
    retryLastSearch();
  }
};

const retryLastSearch = () => {
  if (lastExecutedMode.value === "profile" || mode.value === "profile") {
    void runProfileSearch();
  } else if (channelInput.value.trim()) {
    void runChannelSearch();
  }
};

const onFilterOrWeightChanged = () => {
  if (!hasSearched.value) return;
  retryLastSearch();
};

const lookupChannel = async (handle: string) => {
  const clean = normalizeChannelSimilarityKey(handle);
  if (!clean) return;
  isExpanded.value = true;
  mode.value = "channel";
  channelInput.value = clean;
  await nextTick();
  rootSectionRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  void runChannelSearch(clean);
};

defineExpose({
  lookupChannel,
});

onMounted(() => {
  void loadIndexStatus(false);
});

onUnmounted(() => {
  abortActiveRequest();
});
</script>
