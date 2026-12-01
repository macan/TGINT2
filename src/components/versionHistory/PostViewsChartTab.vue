<template>
  <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4 bg-white dark:bg-gray-900/40">
    <!-- Empty State -->
    <div
      v-if="trajectory.observedPoints.length === 0"
      class="h-full min-h-[340px] flex flex-col items-center justify-center text-center px-6 py-12"
    >
      <div class="p-3 rounded-2xl bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 mb-3">
        <TrendingUp class="w-7 h-7" />
      </div>
      <h3 class="text-sm font-bold text-gray-900 dark:text-gray-100">
        {{ t('diff.viewsNoDataTitle') }}
      </h3>
      <p class="text-xs text-gray-500 dark:text-gray-400 max-w-md mt-1 leading-relaxed">
        {{ t('diff.viewsNoDataDesc') }}
      </p>
    </div>

    <template v-else>
      <!-- Top Unboxed KPI Strip (Hairline Dividers, Tabular Numerals) -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-0 border border-gray-200/80 dark:border-gray-800 rounded-2xl bg-gray-50/70 dark:bg-gray-900/70 overflow-hidden divide-y sm:divide-y-0 sm:divide-x divide-gray-200/80 dark:divide-gray-800">
        <!-- Latest Observed -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            {{ t('diff.viewsLatestObserved') }}
          </div>
          <div class="mt-1 flex items-baseline gap-2">
            <span class="text-xl font-bold font-mono tabular-nums text-gray-900 dark:text-gray-50">
              {{ formatCompactNumber(trajectory.summary.latestViews ?? 0) }}
            </span>
            <span class="text-[11px] font-mono tabular-nums text-teal-600 dark:text-teal-400 font-semibold">
              V{{ latestObservedPoint?.versionIndex }}
            </span>
          </div>
          <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums truncate">
            {{ latestObservedPoint ? formatFullDateTime(latestObservedPoint.mtimeMs) : '—' }}
          </div>
        </div>

        <!-- Estimated Current Views -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            {{ t('diff.viewsEstCurrent') }}
          </div>
          <div class="mt-1 flex items-baseline gap-2">
            <span class="text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
              {{ formatCompactNumber(trajectory.summary.predictedNowViews ?? 0) }}
            </span>
            <span
              v-if="estimatedDeltaFromLatest > 0"
              class="text-[11px] font-mono tabular-nums text-amber-600/85 dark:text-amber-400/85 font-semibold"
            >
              +{{ formatCompactNumber(estimatedDeltaFromLatest) }}
            </span>
          </div>
          <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums truncate">
            <template v-if="trajectory.summary.hasForecast && trajectory.summary.predictedNowLow !== null && trajectory.summary.predictedNowHigh !== null">
              {{ t('diff.viewsRange') }}: {{ formatCompactNumber(trajectory.summary.predictedNowLow) }}–{{ formatCompactNumber(trajectory.summary.predictedNowHigh) }}
            </template>
            <template v-else>
              {{ t('diff.viewsUpToDate') }}
            </template>
          </div>
        </div>

        <!-- Observed Growth -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            {{ t('diff.viewsObservedGain') }}
          </div>
          <div class="mt-1 flex items-baseline gap-2">
            <span
              class="text-xl font-bold font-mono tabular-nums"
              :class="trajectory.summary.totalObservedGain >= 0 ? 'text-gray-900 dark:text-gray-50' : 'text-rose-600 dark:text-rose-400'"
            >
              {{ trajectory.summary.totalObservedGain >= 0 ? '+' : '' }}{{ formatCompactNumber(trajectory.summary.totalObservedGain) }}
            </span>
            <span class="text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400">
              {{ trajectory.summary.observedCount }} {{ trajectory.summary.observedCount === 1 ? t('diff.viewsPoint') : t('diff.viewsPoints') }}
            </span>
          </div>
          <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums truncate">
            <template v-if="trajectory.summary.observedSpanMs > 0">
              {{ t('diff.viewsSpan') }}: {{ formatDuration(trajectory.summary.observedSpanMs) }}
            </template>
            <template v-else>
              {{ t('diff.viewsSingleSnapshot') }}
            </template>
          </div>
        </div>

        <!-- Velocity & Publish Info -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            {{ trajectory.summary.peakVelocityPerHour !== null ? t('diff.viewsPeakRate') : t('diff.viewsAvgRate') }}
          </div>
          <div class="mt-1 flex items-baseline gap-1.5">
            <span class="text-xl font-bold font-mono tabular-nums text-gray-900 dark:text-gray-50">
              {{ displayVelocity !== null ? formatRate(displayVelocity) : '—' }}
            </span>
            <span v-if="displayVelocity !== null" class="text-[11px] text-gray-500 dark:text-gray-400 font-medium">
              / {{ t('diff.viewsHourUnit') }}
            </span>
          </div>
          <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums truncate">
            <template v-if="trajectory.publishTimeMs !== null">
              {{ t('diff.viewsPublishedShort') }}: {{ formatCompactDate(trajectory.publishTimeMs) }}
            </template>
            <template v-else>
              {{ t('diff.viewsNoPublishDate') }}
            </template>
          </div>
        </div>
      </div>

      <!-- Main Chart Container -->
      <div class="rounded-2xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900/80 overflow-hidden">
        <!-- Toolbar & Legend -->
        <div class="px-4 py-2.5 border-b border-gray-200/70 dark:border-gray-800 flex flex-wrap items-center justify-between gap-3 bg-gray-50/50 dark:bg-gray-900/60">
          <!-- Legend -->
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] font-medium text-gray-600 dark:text-gray-300">
            <span class="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
              <span class="w-4 h-0.5 bg-teal-600 dark:bg-teal-400 relative inline-block">
                <span class="w-2 h-2 rounded-full bg-teal-600 dark:bg-teal-400 border border-white dark:border-gray-900 absolute -top-[3px] left-1" />
              </span>
              <span>{{ t('diff.viewsLegendObserved') }}</span>
            </span>

            <span
              v-if="showPredictions && trajectory.summary.hasBackcast"
              class="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span class="w-4 border-t-2 border-dashed border-indigo-500 dark:border-indigo-400 inline-block" />
              <span>{{ t('diff.viewsLegendBackcast') }}</span>
            </span>

            <span
              v-if="showPredictions && trajectory.summary.hasForecast"
              class="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span class="w-4 border-t-2 border-dashed border-amber-500 dark:border-amber-400 inline-block" />
              <span>{{ t('diff.viewsLegendForecast') }}</span>
            </span>

            <span
              v-if="showPredictions && showConfidenceBand && (trajectory.summary.hasBackcast || trajectory.summary.hasForecast)"
              class="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span class="w-3.5 h-2.5 rounded-xs bg-amber-500/15 dark:bg-amber-400/20 border border-amber-500/30 inline-block" />
              <span>{{ t('diff.viewsLegendBand') }}</span>
            </span>
          </div>

          <!-- Controls -->
          <div class="flex items-center gap-2 flex-wrap">
            <!-- Predictions Toggle -->
            <button
              type="button"
              @click="showPredictions = !showPredictions"
              :class="[
                'px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0',
                showPredictions
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
                  : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('diff.viewsTogglePredict') }}
            </button>

            <!-- Confidence Band Toggle -->
            <button
              type="button"
              :disabled="!showPredictions"
              @click="showConfidenceBand = !showConfidenceBand"
              :class="[
                'px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0',
                !showPredictions
                  ? 'opacity-40 cursor-not-allowed bg-gray-100 dark:bg-gray-800 text-gray-400 border-gray-200 dark:border-gray-700'
                  : showConfidenceBand
                  ? 'cursor-pointer bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/70'
                  : 'cursor-pointer bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('diff.viewsToggleBand') }}
            </button>

            <!-- Y-Axis Scale -->
            <div class="flex p-0.5 bg-gray-200/70 dark:bg-gray-800 rounded-lg border border-gray-300/50 dark:border-gray-700/60">
              <button
                type="button"
                @click="yScaleMode = 'linear'"
                :class="[
                  'px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0',
                  yScaleMode === 'linear'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-2xs'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                ]"
              >
                {{ t('diff.viewsScaleLinear') }}
              </button>
              <button
                type="button"
                @click="yScaleMode = 'log'"
                :class="[
                  'px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0',
                  yScaleMode === 'log'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-2xs'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                ]"
              >
                {{ t('diff.viewsScaleLog') }}
              </button>
            </div>

            <!-- X-Axis Mode (only if publish date available) -->
            <div
              v-if="trajectory.publishTimeMs !== null"
              class="flex p-0.5 bg-gray-200/70 dark:bg-gray-800 rounded-lg border border-gray-300/50 dark:border-gray-700/60"
            >
              <button
                type="button"
                @click="xAxisMode = 'datetime'"
                :class="[
                  'px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0',
                  xAxisMode === 'datetime'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-2xs'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                ]"
              >
                {{ t('diff.viewsAxisDate') }}
              </button>
              <button
                type="button"
                @click="xAxisMode = 'age'"
                :class="[
                  'px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0',
                  xAxisMode === 'age'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-2xs'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                ]"
              >
                {{ t('diff.viewsAxisAge') }}
              </button>
            </div>
          </div>
        </div>

        <!-- SVG Plot Area -->
        <div
          ref="chartContainerRef"
          class="relative w-full h-[330px] select-none px-2 pt-2 pb-1"
          @mousemove="handlePointerMove"
          @mouseleave="handlePointerLeave"
        >
          <svg
            v-if="chartWidth > 0"
            :width="chartWidth"
            :height="chartHeight"
            :viewBox="`0 0 ${chartWidth} ${chartHeight}`"
            class="overflow-visible block"
          >
            <defs>
              <linearGradient :id="observedAreaGradId" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" :stop-color="isDark ? '#2dd4bf' : '#0d9488'" stop-opacity="0.22" />
                <stop offset="100%" :stop-color="isDark ? '#2dd4bf' : '#0d9488'" stop-opacity="0.01" />
              </linearGradient>
              <clipPath :id="plotClipId">
                <rect
                  :x="margin.left - 4"
                  :y="margin.top - 8"
                  :width="plotWidth + 8"
                  :height="plotHeight + 16"
                />
              </clipPath>
            </defs>

            <!-- Horizontal Grid Lines & Y-Axis Ticks -->
            <g>
              <template v-for="(tick, idx) in yTicks" :key="`y-${idx}`">
                <line
                  :x1="margin.left"
                  :x2="margin.left + plotWidth"
                  :y1="yToPx(tick)"
                  :y2="yToPx(tick)"
                  :stroke="isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(100, 116, 139, 0.15)'"
                  stroke-dasharray="3 3"
                  stroke-width="1"
                />
                <text
                  :x="margin.left - 10"
                  :y="yToPx(tick) + 3.5"
                  text-anchor="end"
                  class="text-[10px] font-mono tabular-nums fill-gray-500 dark:fill-gray-400"
                >
                  {{ formatCompactNumber(tick) }}
                </text>
              </template>
            </g>

            <!-- Vertical Reference Markers (Publish / Latest Snapshot / Now) -->
            <g>
              <!-- Publish marker -->
              <g v-if="showPredictions && trajectory.summary.hasBackcast && trajectory.publishTimeMs !== null">
                <line
                  :x1="xToPx(trajectory.publishTimeMs)"
                  :x2="xToPx(trajectory.publishTimeMs)"
                  :y1="margin.top"
                  :y2="margin.top + plotHeight"
                  :stroke="isDark ? 'rgba(129, 140, 248, 0.35)' : 'rgba(99, 102, 241, 0.3)'"
                  stroke-dasharray="2 3"
                  stroke-width="1"
                />
                <text
                  :x="xToPx(trajectory.publishTimeMs) + 4"
                  :y="margin.top + 10"
                  text-anchor="start"
                  class="text-[10px] font-semibold fill-indigo-500 dark:fill-indigo-400"
                >
                  {{ t('diff.viewsMarkerPublished') }}
                </text>
              </g>

              <!-- Now marker -->
              <g v-if="showPredictions && trajectory.summary.hasForecast">
                <line
                  :x1="xToPx(trajectory.nowMs)"
                  :x2="xToPx(trajectory.nowMs)"
                  :y1="margin.top"
                  :y2="margin.top + plotHeight"
                  :stroke="isDark ? 'rgba(251, 191, 36, 0.38)' : 'rgba(217, 119, 6, 0.35)'"
                  stroke-dasharray="2 3"
                  stroke-width="1"
                />
                <text
                  :x="xToPx(trajectory.nowMs) - 4"
                  :y="margin.top + 10"
                  text-anchor="end"
                  class="text-[10px] font-semibold fill-amber-600 dark:fill-amber-400"
                >
                  {{ t('diff.viewsMarkerNow') }}
                </text>
              </g>
            </g>

            <!-- Baseline X-Axis Line -->
            <line
              :x1="margin.left"
              :x2="margin.left + plotWidth"
              :y1="margin.top + plotHeight"
              :y2="margin.top + plotHeight"
              :stroke="isDark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(100, 116, 139, 0.28)'"
              stroke-width="1"
            />

            <!-- X-Axis Ticks -->
            <g>
              <template v-for="(tick, idx) in xTicks" :key="`x-${idx}`">
                <line
                  :x1="xToPx(tick.t)"
                  :x2="xToPx(tick.t)"
                  :y1="margin.top + plotHeight"
                  :y2="margin.top + plotHeight + 5"
                  :stroke="isDark ? 'rgba(148, 163, 184, 0.35)' : 'rgba(100, 116, 139, 0.35)'"
                  stroke-width="1"
                />
                <text
                  :x="xToPx(tick.t)"
                  :y="margin.top + plotHeight + 19"
                  text-anchor="middle"
                  class="text-[10px] font-mono tabular-nums fill-gray-500 dark:fill-gray-400"
                >
                  {{ tick.label }}
                </text>
              </template>
            </g>

            <!-- Data Curves (Clipped) -->
            <g :clip-path="`url(#${plotClipId})`">
              <!-- Backcast Confidence Band -->
              <path
                v-if="showPredictions && showConfidenceBand && backcastBandPath"
                :d="backcastBandPath"
                :fill="isDark ? 'rgba(129, 140, 248, 0.14)' : 'rgba(99, 102, 241, 0.11)'"
              />

              <!-- Forecast Confidence Band -->
              <path
                v-if="showPredictions && showConfidenceBand && forecastBandPath"
                :d="forecastBandPath"
                :fill="isDark ? 'rgba(251, 191, 36, 0.14)' : 'rgba(245, 158, 11, 0.12)'"
              />

              <!-- Observed Area Fill -->
              <path
                v-if="observedAreaPath"
                :d="observedAreaPath"
                :fill="`url(#${observedAreaGradId})`"
              />

              <!-- Backcast Dashed Line (Publish -> First Observed) -->
              <path
                v-if="showPredictions && backcastLinePath"
                :d="backcastLinePath"
                fill="none"
                :stroke="isDark ? '#818cf8' : '#6366f1'"
                stroke-width="2"
                stroke-dasharray="5 4"
                stroke-linecap="round"
              />

              <!-- Observed Solid Line (Measured Version Snapshots) -->
              <path
                v-if="observedLinePath"
                :d="observedLinePath"
                fill="none"
                :stroke="isDark ? '#2dd4bf' : '#0d9488'"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />

              <!-- Forecast Dashed Line (Latest Observed -> Now) -->
              <path
                v-if="showPredictions && forecastLinePath"
                :d="forecastLinePath"
                fill="none"
                :stroke="isDark ? '#fbbf24' : '#d97706'"
                stroke-width="2"
                stroke-dasharray="5 4"
                stroke-linecap="round"
              />
            </g>

            <!-- Hover Crosshair -->
            <g v-if="hoverState" class="pointer-events-none">
              <line
                :x1="hoverState.px"
                :x2="hoverState.px"
                :y1="margin.top"
                :y2="margin.top + plotHeight"
                :stroke="isDark ? 'rgba(226, 232, 240, 0.32)' : 'rgba(51, 65, 85, 0.25)'"
                stroke-width="1"
                stroke-dasharray="3 3"
              />
              <circle
                :cx="hoverState.px"
                :cy="hoverState.py"
                r="5"
                :fill="hoverColor"
                :stroke="isDark ? '#111827' : '#ffffff'"
                stroke-width="2"
              />
            </g>

            <!-- Publish Origin Hollow Anchor -->
            <circle
              v-if="showPredictions && trajectory.summary.hasBackcast && trajectory.publishTimeMs !== null"
              :cx="xToPx(trajectory.publishTimeMs)"
              :cy="yToPx(0)"
              r="4"
              :fill="isDark ? '#111827' : '#ffffff'"
              :stroke="isDark ? '#818cf8' : '#6366f1'"
              stroke-width="2"
            />

            <!-- Forecast End Hollow Diamond Anchor at Now -->
            <g
              v-if="showPredictions && trajectory.summary.hasForecast && trajectory.summary.predictedNowViews !== null"
              :transform="`translate(${xToPx(trajectory.nowMs)}, ${yToPx(trajectory.summary.predictedNowViews)})`"
            >
              <polygon
                points="0,-5 5,0 0,5 -5,0"
                :fill="isDark ? '#111827' : '#ffffff'"
                :stroke="isDark ? '#fbbf24' : '#d97706'"
                stroke-width="2"
              />
            </g>

            <!-- True Observed Version Points (Exact mtime, views) -->
            <g>
              <g
                v-for="pt in trajectory.observedPoints"
                :key="`obs-${pt.rawIndex}-${pt.mtimeMs}`"
                class="cursor-pointer"
                @click="emit('inspect-version', pt.rawIndex)"
              >
                <!-- Subtle halo when hovered from chart or ledger table -->
                <circle
                  v-if="isPointHighlighted(pt)"
                  :cx="xToPx(pt.mtimeMs)"
                  :cy="yToPx(pt.views)"
                  r="10"
                  :fill="isDark ? 'rgba(45, 212, 191, 0.22)' : 'rgba(13, 148, 136, 0.18)'"
                />
                <!-- Invisible enlarged hit area -->
                <circle
                  :cx="xToPx(pt.mtimeMs)"
                  :cy="yToPx(pt.views)"
                  r="11"
                  fill="transparent"
                />
                <!-- Crisp solid marker for exact true point -->
                <circle
                  :cx="xToPx(pt.mtimeMs)"
                  :cy="yToPx(pt.views)"
                  :r="isPointHighlighted(pt) ? 5.5 : 4.2"
                  :fill="isDark ? '#2dd4bf' : '#0d9488'"
                  :stroke="isDark ? '#0f172a' : '#ffffff'"
                  stroke-width="2"
                  class="transition-all duration-100"
                />
              </g>
            </g>
          </svg>

          <!-- Floating Tooltip -->
          <div
            v-if="hoverState"
            class="pointer-events-none absolute top-3 z-20 w-60 rounded-xl border border-gray-200 dark:border-gray-700 bg-white/95 dark:bg-gray-900/95 backdrop-blur-md shadow-lg px-3.5 py-2.5 text-xs transition-transform duration-75"
            :style="tooltipStyle"
          >
            <div class="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-gray-100 dark:border-gray-800">
              <span
                class="font-bold text-[11px] uppercase tracking-wider"
                :class="hoverBadgeClass"
              >
                <template v-if="hoverState.observedPoint">
                  {{ t('diff.viewsVersionLabel', { v: hoverState.observedPoint.versionIndex }) }} · {{ t('diff.viewsObservedTag') }}
                </template>
                <template v-else-if="hoverState.segment === 'backcast'">
                  {{ t('diff.viewsBackcastTag') }}
                </template>
                <template v-else-if="hoverState.segment === 'forecast'">
                  {{ t('diff.viewsForecastTag') }}
                </template>
                <template v-else>
                  {{ t('diff.viewsInterpolatedTag') }}
                </template>
              </span>
              <span
                v-if="hoverState.ageMs !== null"
                class="font-mono tabular-nums text-[10px] text-gray-500 dark:text-gray-400"
              >
                +{{ formatDuration(hoverState.ageMs) }}
              </span>
            </div>

            <div class="font-mono tabular-nums text-[11px] text-gray-500 dark:text-gray-400">
              {{ formatFullDateTime(hoverState.t) }}
            </div>

            <div class="mt-1.5 flex items-baseline justify-between gap-2">
              <span class="text-gray-500 dark:text-gray-400">{{ t('diff.viewsColumnViews') }}</span>
              <span class="text-base font-bold font-mono tabular-nums text-gray-900 dark:text-white">
                {{ hoverState.views.toLocaleString() }}
              </span>
            </div>

            <!-- Confidence range for predicted points -->
            <div
              v-if="!hoverState.observedPoint && hoverState.low !== undefined && hoverState.high !== undefined && hoverState.high > hoverState.low"
              class="mt-1 flex items-baseline justify-between gap-2 text-[11px]"
            >
              <span class="text-gray-500 dark:text-gray-400">{{ t('diff.viewsEstRange') }}</span>
              <span class="font-mono tabular-nums text-gray-700 dark:text-gray-300">
                {{ hoverState.low.toLocaleString() }} – {{ hoverState.high.toLocaleString() }}
              </span>
            </div>

            <!-- Observed delta & velocity -->
            <template v-if="hoverState.observedPoint">
              <div
                v-if="hoverState.observedPoint.deltaViews !== null"
                class="mt-1 flex items-baseline justify-between gap-2 text-[11px]"
              >
                <span class="text-gray-500 dark:text-gray-400">{{ t('diff.viewsDeltaPrev') }}</span>
                <span
                  class="font-mono tabular-nums font-semibold"
                  :class="hoverState.observedPoint.deltaViews >= 0 ? 'text-teal-600 dark:text-teal-400' : 'text-rose-500'"
                >
                  {{ hoverState.observedPoint.deltaViews >= 0 ? '+' : '' }}{{ hoverState.observedPoint.deltaViews.toLocaleString() }}
                </span>
              </div>
              <div
                v-if="hoverState.observedPoint.velocityPerHour !== null"
                class="mt-0.5 flex items-baseline justify-between gap-2 text-[11px]"
              >
                <span class="text-gray-500 dark:text-gray-400">{{ t('diff.viewsRateLabel') }}</span>
                <span class="font-mono tabular-nums text-gray-700 dark:text-gray-300">
                  {{ formatRate(hoverState.observedPoint.velocityPerHour) }} / {{ t('diff.viewsHourUnit') }}
                </span>
              </div>
              <div class="mt-2 pt-1.5 border-t border-gray-100 dark:border-gray-800 text-[10px] text-teal-600 dark:text-teal-400 font-medium">
                {{ t('diff.viewsClickToInspect') }}
              </div>
            </template>
          </div>
        </div>

        <!-- Subtle Model Explanation Footer -->
        <div class="px-4 py-2 border-t border-gray-100 dark:border-gray-800/80 bg-gray-50/40 dark:bg-gray-900/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500 dark:text-gray-400">
          <div class="flex items-center gap-1.5">
            <Info class="w-3.5 h-3.5 shrink-0 text-gray-400" />
            <span>{{ modelFootnote }}</span>
          </div>
          <span class="font-mono tabular-nums text-[10px] text-gray-400 dark:text-gray-500">
            {{ t('diff.viewsClickHintShort') }}
          </span>
        </div>
      </div>

      <!-- Chronological Snapshot Ledger Table -->
      <div class="rounded-2xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900/70 overflow-hidden">
        <div class="px-4 py-2.5 border-b border-gray-200/70 dark:border-gray-800 flex items-center justify-between">
          <h4 class="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300">
            {{ t('diff.viewsLedgerTitle') }}
          </h4>
          <span class="text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400">
            {{ trajectory.observedPoints.length }} {{ trajectory.observedPoints.length === 1 ? t('diff.viewsVersionSingular') : t('diff.viewsVersionPlural') }}
          </span>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead>
              <tr class="border-b border-gray-200/70 dark:border-gray-800 bg-gray-50/60 dark:bg-gray-900/60 text-[11px] font-semibold text-gray-500 dark:text-gray-400">
                <th class="py-2 px-4">{{ t('diff.viewsColMilestone') }}</th>
                <th class="py-2 px-3">{{ t('diff.viewsColTimestamp') }}</th>
                <th class="py-2 px-3 text-right">{{ t('diff.viewsColAge') }}</th>
                <th class="py-2 px-3 text-right">{{ t('diff.viewsColumnViews') }}</th>
                <th class="py-2 px-3 text-right">{{ t('diff.viewsColDelta') }}</th>
                <th class="py-2 px-3 text-right">{{ t('diff.viewsColRate') }}</th>
                <th class="py-2 px-4 text-right">{{ t('diff.viewsColAction') }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800/80">
              <!-- Published Origin Row -->
              <tr
                v-if="trajectory.publishTimeMs !== null"
                class="text-gray-600 dark:text-gray-400 bg-indigo-50/25 dark:bg-indigo-950/15"
              >
                <td class="py-2 px-4 font-semibold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                  {{ t('diff.viewsMarkerPublished') }}
                </td>
                <td class="py-2 px-3 font-mono tabular-nums whitespace-nowrap">
                  {{ formatFullDateTime(trajectory.publishTimeMs) }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                  +0m
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                  0
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums text-gray-400">—</td>
                <td class="py-2 px-3 text-right font-mono tabular-nums text-gray-400">—</td>
                <td class="py-2 px-4 text-right text-[11px] text-gray-400">
                  {{ t('diff.viewsOriginLabel') }}
                </td>
              </tr>

              <!-- Observed Snapshot Rows -->
              <tr
                v-for="pt in trajectory.observedPoints"
                :key="`row-${pt.rawIndex}-${pt.mtimeMs}`"
                class="transition-colors hover:bg-teal-50/40 dark:hover:bg-teal-950/20"
                :class="hoveredLedgerRawIndex === pt.rawIndex ? 'bg-teal-50/50 dark:bg-teal-950/30' : ''"
                @mouseenter="hoveredLedgerRawIndex = pt.rawIndex"
                @mouseleave="hoveredLedgerRawIndex = null"
              >
                <td class="py-2 px-4 whitespace-nowrap">
                  <span class="font-semibold text-gray-900 dark:text-gray-100">
                    {{ t('diff.viewsVersionLabel', { v: pt.versionIndex }) }}
                  </span>
                  <span
                    v-if="pt.rawIndex === 0"
                    class="ml-1.5 text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400"
                  >
                    {{ t('diff.latest') }}
                  </span>
                </td>
                <td class="py-2 px-3 font-mono tabular-nums text-gray-700 dark:text-gray-300 whitespace-nowrap">
                  {{ formatFullDateTime(pt.mtimeMs) }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums text-gray-500 dark:text-gray-400 whitespace-nowrap">
                  {{ pt.ageMs !== null ? `+${formatDuration(pt.ageMs)}` : '—' }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums font-bold text-gray-900 dark:text-white whitespace-nowrap">
                  {{ pt.views.toLocaleString() }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                  <span
                    v-if="pt.deltaViews !== null"
                    :class="pt.deltaViews >= 0 ? 'text-teal-600 dark:text-teal-400 font-semibold' : 'text-rose-500 font-semibold'"
                  >
                    {{ pt.deltaViews >= 0 ? '+' : '' }}{{ pt.deltaViews.toLocaleString() }}
                  </span>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums text-gray-600 dark:text-gray-300 whitespace-nowrap">
                  <template v-if="pt.velocityPerHour !== null">
                    {{ formatRate(pt.velocityPerHour) }}/h
                  </template>
                  <template v-else>—</template>
                </td>
                <td class="py-2 px-4 text-right whitespace-nowrap">
                  <button
                    type="button"
                    @click="emit('inspect-version', pt.rawIndex)"
                    class="text-[11px] font-semibold text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                  >
                    {{ t('diff.viewsInspectBtn') }}
                  </button>
                </td>
              </tr>

              <!-- Forecasted Current Row -->
              <tr
                v-if="showPredictions && trajectory.summary.hasForecast && trajectory.summary.predictedNowViews !== null"
                class="bg-amber-50/30 dark:bg-amber-950/15 text-gray-700 dark:text-gray-300"
              >
                <td class="py-2 px-4 font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap">
                  {{ t('diff.viewsEstCurrentRow') }}
                </td>
                <td class="py-2 px-3 font-mono tabular-nums whitespace-nowrap">
                  {{ formatFullDateTime(trajectory.nowMs) }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                  {{ trajectory.summary.postAgeMs !== null ? `+${formatDuration(trajectory.summary.postAgeMs)}` : '—' }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
                  ~{{ trajectory.summary.predictedNowViews.toLocaleString() }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                  +{{ Math.max(0, estimatedDeltaFromLatest).toLocaleString() }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums text-gray-400 whitespace-nowrap">
                  <template v-if="trajectory.summary.predictedNowLow !== null && trajectory.summary.predictedNowHigh !== null">
                    {{ formatCompactNumber(trajectory.summary.predictedNowLow) }}–{{ formatCompactNumber(trajectory.summary.predictedNowHigh) }}
                  </template>
                  <template v-else>—</template>
                </td>
                <td class="py-2 px-4 text-right text-[11px] text-amber-600/80 dark:text-amber-400/80">
                  {{ t('diff.viewsProjectedLabel') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from '../../i18n';
import { TrendingUp, Info } from 'lucide-vue-next';
import {
  buildPostViewsTrajectory,
  sampleTrajectoryAtTime,
  type ObservedViewPoint,
  type PredictedCurvePoint,
  type VersionSnapshotLike,
} from '../../utils/postViewsTrajectory';

const props = defineProps<{
  versions: VersionSnapshotLike[];
  sourcePost?: any;
  isDark?: boolean;
}>();

const emit = defineEmits<{
  (e: 'inspect-version', rawIndex: number): void;
}>();

const { t } = useI18n();

const showPredictions = ref(true);
const showConfidenceBand = ref(true);
const yScaleMode = ref<'linear' | 'log'>('linear');
const xAxisMode = ref<'datetime' | 'age'>('datetime');
const nowMs = ref(Date.now());
const hoveredLedgerRawIndex = ref<number | null>(null);

const chartContainerRef = ref<HTMLDivElement | null>(null);
const chartWidth = ref(0);
const chartHeight = 316;
const margin = { top: 20, right: 20, bottom: 32, left: 56 };

const uid = Math.random().toString(36).slice(2, 9);
const observedAreaGradId = `post-views-area-${uid}`;
const plotClipId = `post-views-clip-${uid}`;

let resizeObserver: ResizeObserver | null = null;

onMounted(() => {
  if (chartContainerRef.value) {
    chartWidth.value = Math.max(320, chartContainerRef.value.clientWidth - 16);
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        if (w > 0) {
          chartWidth.value = Math.max(320, Math.floor(w - 16));
        }
      }
    });
    resizeObserver.observe(chartContainerRef.value);
  }
});

onBeforeUnmount(() => {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
});

watch(
  () => props.versions,
  () => {
    nowMs.value = Date.now();
  }
);

const trajectory = computed(() =>
  buildPostViewsTrajectory(props.versions || [], {
    sourcePost: props.sourcePost,
    nowMs: nowMs.value,
  })
);

const latestObservedPoint = computed<ObservedViewPoint | null>(() => {
  const pts = trajectory.value.observedPoints;
  return pts.length > 0 ? pts[pts.length - 1] : null;
});

const estimatedDeltaFromLatest = computed(() => {
  const pred = trajectory.value.summary.predictedNowViews;
  const latest = trajectory.value.summary.latestViews;
  if (pred === null || latest === null) return 0;
  return Math.max(0, pred - latest);
});

const displayVelocity = computed(() => {
  if (trajectory.value.summary.peakVelocityPerHour !== null) {
    return trajectory.value.summary.peakVelocityPerHour;
  }
  return trajectory.value.summary.avgVelocityPerHour;
});

const modelFootnote = computed(() => {
  const desc = trajectory.value.summary.modelDescription;
  if (!showPredictions.value) {
    return t('diff.viewsModelObservedOnly');
  }
  if (desc === 'plateau') {
    return t('diff.viewsModelPlateau');
  }
  if (desc === 'single-snapshot-prior') {
    return t('diff.viewsModelSinglePrior');
  }
  return t('diff.viewsModelSaturating');
});

// Active X-domain responds cleanly when toggling predictions off
const activeDomainStartMs = computed(() => {
  const tr = trajectory.value;
  if (showPredictions.value) return tr.domainStartMs;
  if (tr.observedPoints.length === 0) return tr.domainStartMs;
  const firstT = tr.observedPoints[0].mtimeMs;
  const lastT = tr.observedPoints[tr.observedPoints.length - 1].mtimeMs;
  if (lastT <= firstT) return firstT - 1_800_000;
  const pad = Math.max(60_000, (lastT - firstT) * 0.04);
  return firstT - pad;
});

const activeDomainEndMs = computed(() => {
  const tr = trajectory.value;
  if (showPredictions.value) return tr.domainEndMs;
  if (tr.observedPoints.length === 0) return tr.domainEndMs;
  const firstT = tr.observedPoints[0].mtimeMs;
  const lastT = tr.observedPoints[tr.observedPoints.length - 1].mtimeMs;
  if (lastT <= firstT) return lastT + 1_800_000;
  const pad = Math.max(60_000, (lastT - firstT) * 0.04);
  return lastT + pad;
});

// Active Y-domain
const activeMaxY = computed(() => {
  const tr = trajectory.value;
  let peak = 0;
  for (const pt of tr.observedPoints) {
    if (pt.views > peak) peak = pt.views;
  }
  if (showPredictions.value) {
    peak = Math.max(peak, showConfidenceBand.value ? tr.maxUpperViews : tr.maxViews);
  }
  if (peak <= 0) return 10;
  return niceUpperBound(peak * 1.1);
});

const plotWidth = computed(() => Math.max(120, chartWidth.value - margin.left - margin.right));
const plotHeight = computed(() => Math.max(120, chartHeight - margin.top - margin.bottom));

function xToPx(t: number): number {
  const start = activeDomainStartMs.value;
  const end = activeDomainEndMs.value;
  const span = Math.max(1, end - start);
  const ratio = (t - start) / span;
  return margin.left + Math.max(0, Math.min(1, ratio)) * plotWidth.value;
}

function pxToTime(px: number): number {
  const start = activeDomainStartMs.value;
  const end = activeDomainEndMs.value;
  const ratio = Math.max(0, Math.min(1, (px - margin.left) / plotWidth.value));
  return start + ratio * (end - start);
}

function yToPx(views: number): number {
  const maxVal = activeMaxY.value;
  const clamped = Math.max(0, views);
  let ratio: number;
  if (yScaleMode.value === 'log') {
    ratio = Math.log10(1 + clamped) / Math.log10(1 + maxVal);
  } else {
    ratio = clamped / maxVal;
  }
  return margin.top + (1 - Math.max(0, Math.min(1, ratio))) * plotHeight.value;
}

function niceUpperBound(raw: number): number {
  if (raw <= 10) return Math.ceil(raw);
  const exp = Math.floor(Math.log10(raw));
  const pow = Math.pow(10, exp);
  const frac = raw / pow;
  let niceFrac = 1;
  if (frac <= 1.2) niceFrac = 1.2;
  else if (frac <= 1.5) niceFrac = 1.5;
  else if (frac <= 2) niceFrac = 2;
  else if (frac <= 2.5) niceFrac = 2.5;
  else if (frac <= 3) niceFrac = 3;
  else if (frac <= 4) niceFrac = 4;
  else if (frac <= 5) niceFrac = 5;
  else if (frac <= 6) niceFrac = 6;
  else if (frac <= 8) niceFrac = 8;
  else niceFrac = 10;
  return Math.ceil(niceFrac * pow);
}

const yTicks = computed<number[]>(() => {
  const maxVal = activeMaxY.value;
  if (yScaleMode.value === 'log') {
    const ticks = [0];
    let p = 1;
    while (p < maxVal) {
      if (p >= 10 || maxVal <= 100) {
        ticks.push(p);
      }
      p *= 10;
    }
    if (ticks[ticks.length - 1] !== maxVal) {
      ticks.push(maxVal);
    }
    return ticks;
  }

  const count = 4;
  const result: number[] = [];
  for (let i = 0; i <= count; i++) {
    result.push(Math.round((maxVal * i) / count));
  }
  return result;
});

const xTicks = computed<Array<{ t: number; label: string }>>(() => {
  const start = activeDomainStartMs.value;
  const end = activeDomainEndMs.value;
  const span = Math.max(1, end - start);
  const tickCount = plotWidth.value < 480 ? 4 : 6;
  const publishMs = trajectory.value.publishTimeMs;
  const useAge = xAxisMode.value === 'age' && publishMs !== null;

  const ticks: Array<{ t: number; label: string }> = [];
  for (let i = 0; i <= tickCount; i++) {
    const t = start + (span * i) / tickCount;
    const label = useAge && publishMs !== null
      ? `+${formatDuration(Math.max(0, t - publishMs))}`
      : formatAdaptiveAxisDate(t, span);
    ticks.push({ t, label });
  }
  return ticks;
});

function buildLinePath(points: Array<{ t: number; views: number }>): string {
  if (points.length < 2) return '';
  return points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xToPx(pt.t).toFixed(2)} ${yToPx(pt.views).toFixed(2)}`)
    .join(' ');
}

function buildBandPath(points: PredictedCurvePoint[]): string {
  if (points.length < 2) return '';
  const upper = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xToPx(pt.t).toFixed(2)} ${yToPx(pt.high).toFixed(2)}`)
    .join(' ');
  const lower = [...points]
    .reverse()
    .map((pt) => `L ${xToPx(pt.t).toFixed(2)} ${yToPx(pt.low).toFixed(2)}`)
    .join(' ');
  return `${upper} ${lower} Z`;
}

const backcastLinePath = computed(() => buildLinePath(trajectory.value.backcastCurve));
const backcastBandPath = computed(() => buildBandPath(trajectory.value.backcastCurve));
const observedLinePath = computed(() => buildLinePath(trajectory.value.observedCurve));
const forecastLinePath = computed(() => buildLinePath(trajectory.value.forecastCurve));
const forecastBandPath = computed(() => buildBandPath(trajectory.value.forecastCurve));

const observedAreaPath = computed(() => {
  const pts = trajectory.value.observedCurve;
  if (pts.length < 2) return '';
  const line = buildLinePath(pts);
  const baselineY = (margin.top + plotHeight.value).toFixed(2);
  const lastX = xToPx(pts[pts.length - 1].t).toFixed(2);
  const firstX = xToPx(pts[0].t).toFixed(2);
  return `${line} L ${lastX} ${baselineY} L ${firstX} ${baselineY} Z`;
});

// Interactive Hover State
interface HoverState {
  t: number;
  views: number;
  low?: number;
  high?: number;
  px: number;
  py: number;
  segment: 'backcast' | 'observed' | 'forecast';
  observedPoint: ObservedViewPoint | null;
  ageMs: number | null;
}

const hoverState = ref<HoverState | null>(null);

function handlePointerMove(event: MouseEvent) {
  if (!chartContainerRef.value || trajectory.value.observedPoints.length === 0) return;
  const rect = chartContainerRef.value.getBoundingClientRect();
  const mouseX = event.clientX - rect.left - 8; // match px-2 offset
  const mouseY = event.clientY - rect.top - 8;

  if (
    mouseX < margin.left - 12 ||
    mouseX > margin.left + plotWidth.value + 12 ||
    mouseY < margin.top - 12 ||
    mouseY > margin.top + plotHeight.value + 18
  ) {
    hoverState.value = null;
    return;
  }

  const clampedX = Math.max(margin.left, Math.min(margin.left + plotWidth.value, mouseX));

  // Snap to nearest true observed version point if cursor is within 15px horizontally
  let nearestObs: ObservedViewPoint | null = null;
  let minPxDist = 15;
  for (const pt of trajectory.value.observedPoints) {
    const ptX = xToPx(pt.mtimeMs);
    const dist = Math.abs(ptX - clampedX);
    if (dist < minPxDist) {
      minPxDist = dist;
      nearestObs = pt;
    }
  }

  const publishMs = trajectory.value.publishTimeMs;

  if (nearestObs) {
    hoverState.value = {
      t: nearestObs.mtimeMs,
      views: nearestObs.views,
      px: xToPx(nearestObs.mtimeMs),
      py: yToPx(nearestObs.views),
      segment: 'observed',
      observedPoint: nearestObs,
      ageMs: nearestObs.ageMs,
    };
    return;
  }

  const targetTime = pxToTime(clampedX);
  const firstObs = trajectory.value.observedPoints[0];
  const lastObs = trajectory.value.observedPoints[trajectory.value.observedPoints.length - 1];

  // If predictions are hidden, don't sample outside observed span
  if (!showPredictions.value && (targetTime < firstObs.mtimeMs || targetTime > lastObs.mtimeMs)) {
    hoverState.value = null;
    return;
  }

  const sampled = sampleTrajectoryAtTime(trajectory.value, targetTime);
  if (!sampled) {
    hoverState.value = null;
    return;
  }

  hoverState.value = {
    t: targetTime,
    views: sampled.views,
    low: sampled.low,
    high: sampled.high,
    px: xToPx(targetTime),
    py: yToPx(sampled.views),
    segment: sampled.segment,
    observedPoint: null,
    ageMs: publishMs !== null ? Math.max(0, targetTime - publishMs) : null,
  };
}

function handlePointerLeave() {
  hoverState.value = null;
}

function isPointHighlighted(pt: ObservedViewPoint): boolean {
  if (hoveredLedgerRawIndex.value === pt.rawIndex) return true;
  if (hoverState.value?.observedPoint?.rawIndex === pt.rawIndex) return true;
  return false;
}

const hoverColor = computed(() => {
  if (!hoverState.value) return '#0d9488';
  if (hoverState.value.observedPoint || hoverState.value.segment === 'observed') {
    return props.isDark ? '#2dd4bf' : '#0d9488';
  }
  if (hoverState.value.segment === 'backcast') {
    return props.isDark ? '#818cf8' : '#6366f1';
  }
  return props.isDark ? '#fbbf24' : '#d97706';
});

const hoverBadgeClass = computed(() => {
  if (!hoverState.value) return '';
  if (hoverState.value.observedPoint || hoverState.value.segment === 'observed') {
    return 'text-teal-600 dark:text-teal-400';
  }
  if (hoverState.value.segment === 'backcast') {
    return 'text-indigo-600 dark:text-indigo-400';
  }
  return 'text-amber-600 dark:text-amber-400';
});

const tooltipStyle = computed(() => {
  if (!hoverState.value) return {};
  const tooltipW = 244;
  const preferRight = hoverState.value.px + 18 + tooltipW < chartWidth.value;
  const leftPx = preferRight
    ? hoverState.value.px + 16
    : Math.max(8, hoverState.value.px - tooltipW - 14);
  return {
    left: `${leftPx}px`,
  };
});

// Formatters
function formatCompactNumber(num: number): string {
  const abs = Math.abs(num);
  if (abs >= 1_000_000) return `${(num / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
  if (abs >= 10_000) return `${(num / 1_000).toFixed(1)}K`;
  if (abs >= 1_000) return `${(num / 1_000).toFixed(2).replace(/\.00$/, '')}K`;
  return Math.round(num).toLocaleString();
}

function formatRate(ratePerHour: number): string {
  if (ratePerHour >= 1000) return formatCompactNumber(ratePerHour);
  if (ratePerHour >= 10) return Math.round(ratePerHour).toLocaleString();
  return ratePerHour.toFixed(1);
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const totalHours = totalMin / 60;
  if (totalHours < 48) {
    const h = Math.floor(totalHours);
    const m = totalMin % 60;
    return m > 0 && h < 12 ? `${h}h ${m}m` : `${h}h`;
  }
  const days = totalHours / 24;
  if (days < 60) return `${days.toFixed(days < 10 ? 1 : 0)}d`;
  const months = days / 30;
  return `${months.toFixed(1)}mo`;
}

function formatFullDateTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCompactDate(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatAdaptiveAxisDate(ms: number, totalSpanMs: number): string {
  const d = new Date(ms);
  const oneDay = 86_400_000;
  if (totalSpanMs <= oneDay * 1.5) {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  if (totalSpanMs <= oneDay * 45) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString(undefined, { year: '2-digit', month: 'short', day: 'numeric' });
}
</script>
