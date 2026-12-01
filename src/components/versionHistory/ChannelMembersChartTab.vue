<template>
  <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4 bg-white dark:bg-gray-900/40">
    <!-- Empty State -->
    <div
      v-if="trajectory.observedPoints.length === 0"
      class="h-full min-h-[340px] flex flex-col items-center justify-center text-center px-6 py-12"
    >
      <div class="p-3 rounded-2xl bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 mb-3">
        <Users class="w-7 h-7" />
      </div>
      <h3 class="text-sm font-bold text-gray-900 dark:text-gray-100">
        {{ t('diff.membersNoDataTitle') }}
      </h3>
      <p class="text-xs text-gray-500 dark:text-gray-400 max-w-md mt-1 leading-relaxed">
        {{ t('diff.membersNoDataDesc') }}
      </p>
    </div>

    <template v-else>
      <!-- Top Unboxed KPI Strip (Hairline Dividers, Tabular Numerals) -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-0 border border-gray-200/80 dark:border-gray-800 rounded-2xl bg-gray-50/70 dark:bg-gray-900/70 overflow-hidden divide-y sm:divide-y-0 sm:divide-x divide-gray-200/80 dark:divide-gray-800">
        <!-- Latest Observed Members -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            {{ t('diff.membersLatestObserved') }}
          </div>
          <div class="mt-1 flex items-baseline gap-2">
            <span class="text-xl font-bold font-mono tabular-nums text-gray-900 dark:text-gray-50">
              {{ formatCompactNumber(trajectory.summary.latestMembers ?? 0) }}
            </span>
            <span class="text-[11px] font-mono tabular-nums text-teal-600 dark:text-teal-400 font-semibold">
              V{{ latestObservedPoint?.versionIndex }}
            </span>
          </div>
          <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums truncate">
            {{ latestObservedPoint ? formatFullDateTime(latestObservedPoint.mtimeMs) : '—' }}
          </div>
        </div>

        <!-- Estimated Current Members -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            {{ t('diff.membersEstCurrent') }}
          </div>
          <div class="mt-1 flex items-baseline gap-2">
            <span class="text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
              {{ formatCompactNumber(trajectory.summary.predictedNowMembers ?? 0) }}
            </span>
            <span
              v-if="estimatedDeltaFromLatest !== 0"
              class="text-[11px] font-mono tabular-nums font-semibold"
              :class="estimatedDeltaFromLatest > 0 ? 'text-teal-600 dark:text-teal-400' : 'text-rose-600 dark:text-rose-400'"
            >
              {{ estimatedDeltaFromLatest > 0 ? '+' : '' }}{{ formatCompactNumber(estimatedDeltaFromLatest) }}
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

        <!-- Net Change Across Observed Versions -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            {{ t('diff.membersNetChange') }}
          </div>
          <div class="mt-1 flex items-baseline gap-2">
            <span
              class="text-xl font-bold font-mono tabular-nums"
              :class="
                trajectory.summary.netChange > 0
                  ? 'text-teal-600 dark:text-teal-400'
                  : trajectory.summary.netChange < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-gray-900 dark:text-gray-50'
              "
            >
              {{ trajectory.summary.netChange > 0 ? '+' : '' }}{{ formatCompactNumber(trajectory.summary.netChange) }}
            </span>
            <span
              v-if="trajectory.summary.netChangePercent !== null"
              class="text-[11px] font-mono tabular-nums text-gray-500 dark:text-gray-400"
            >
              ({{ trajectory.summary.netChangePercent > 0 ? '+' : '' }}{{ trajectory.summary.netChangePercent.toFixed(1) }}%)
            </span>
          </div>
          <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums truncate">
            <template v-if="trajectory.summary.observedSpanMs > 0">
              {{ trajectory.summary.observedCount }} {{ trajectory.summary.observedCount === 1 ? t('diff.viewsPoint') : t('diff.viewsPoints') }} · {{ formatDuration(trajectory.summary.observedSpanMs) }}
            </template>
            <template v-else>
              {{ t('diff.viewsSingleSnapshot') }}
            </template>
          </div>
        </div>

        <!-- Daily Growth / Churn Rate & Observed Range -->
        <div class="px-4 py-3">
          <div class="text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            {{ t('diff.membersDailyRate') }}
          </div>
          <div class="mt-1 flex items-baseline gap-1.5">
            <span
              class="text-xl font-bold font-mono tabular-nums"
              :class="
                displayRatePerDay !== null && displayRatePerDay > 0
                  ? 'text-teal-600 dark:text-teal-400'
                  : displayRatePerDay !== null && displayRatePerDay < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-gray-900 dark:text-gray-50'
              "
            >
              <template v-if="displayRatePerDay !== null">
                {{ displayRatePerDay > 0 ? '+' : '' }}{{ formatRate(displayRatePerDay) }}
              </template>
              <template v-else>—</template>
            </span>
            <span v-if="displayRatePerDay !== null" class="text-[11px] text-gray-500 dark:text-gray-400 font-medium">
              / {{ t('diff.membersDayUnit') }}
            </span>
          </div>
          <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums truncate">
            <template v-if="trajectory.summary.minMembers !== null && trajectory.summary.maxMembers !== null">
              {{ t('diff.membersMinMaxShort') }}: {{ formatCompactNumber(trajectory.summary.minMembers) }}–{{ formatCompactNumber(trajectory.summary.maxMembers) }}
            </template>
            <template v-else>—</template>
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
              v-if="showForecast && trajectory.summary.hasForecast"
              class="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span class="w-4 border-t-2 border-dashed border-amber-500 dark:border-amber-400 inline-block" />
              <span>{{ t('diff.viewsLegendForecast') }}</span>
            </span>

            <span
              v-if="showForecast && showConfidenceBand && trajectory.summary.hasForecast"
              class="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span class="w-3.5 h-2.5 rounded-xs bg-amber-500/15 dark:bg-amber-400/20 border border-amber-500/30 inline-block" />
              <span>{{ t('diff.viewsLegendBand') }}</span>
            </span>
          </div>

          <!-- Interactive Controls -->
          <div class="flex items-center gap-2 flex-wrap">
            <!-- Forecast Toggle -->
            <button
              type="button"
              @click="showForecast = !showForecast"
              :class="[
                'px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0',
                showForecast
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
                  : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('diff.membersToggleForecast') }}
            </button>

            <!-- Confidence Band Toggle -->
            <button
              type="button"
              :disabled="!showForecast"
              @click="showConfidenceBand = !showConfidenceBand"
              :class="[
                'px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0',
                !showForecast
                  ? 'opacity-40 cursor-not-allowed bg-gray-100 dark:bg-gray-800 text-gray-400 border-gray-200 dark:border-gray-700'
                  : showConfidenceBand
                  ? 'cursor-pointer bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/70'
                  : 'cursor-pointer bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 border-gray-200 dark:border-gray-700 hover:text-gray-800 dark:hover:text-gray-200'
              ]"
            >
              {{ t('diff.viewsToggleBand') }}
            </button>

            <!-- Y-Baseline Segmented Control: Auto-fit vs Zero-base -->
            <div class="flex p-0.5 bg-gray-200/70 dark:bg-gray-800 rounded-lg border border-gray-300/50 dark:border-gray-700/60">
              <button
                type="button"
                @click="yBaselineMode = 'auto'"
                :class="[
                  'px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0',
                  yBaselineMode === 'auto'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-2xs'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                ]"
              >
                {{ t('diff.membersBaselineAuto') }}
              </button>
              <button
                type="button"
                @click="yBaselineMode = 'zero'"
                :class="[
                  'px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0',
                  yBaselineMode === 'zero'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-2xs'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                ]"
              >
                {{ t('diff.membersBaselineZero') }}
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

            <!-- Now Reference Marker -->
            <g v-if="showForecast && trajectory.summary.hasForecast">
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

            <!-- Curves (Clipped) -->
            <g :clip-path="`url(#${plotClipId})`">
              <!-- Forecast Confidence Band -->
              <path
                v-if="showForecast && showConfidenceBand && forecastBandPath"
                :d="forecastBandPath"
                :fill="isDark ? 'rgba(251, 191, 36, 0.14)' : 'rgba(245, 158, 11, 0.12)'"
              />

              <!-- Observed Area Fill -->
              <path
                v-if="observedAreaPath"
                :d="observedAreaPath"
                :fill="`url(#${observedAreaGradId})`"
              />

              <!-- Observed Solid Line -->
              <path
                v-if="observedLinePath"
                :d="observedLinePath"
                fill="none"
                :stroke="isDark ? '#2dd4bf' : '#0d9488'"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />

              <!-- Forecast Dashed Line -->
              <path
                v-if="showForecast && forecastLinePath"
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

            <!-- Forecast End Hollow Diamond Anchor at Now -->
            <g
              v-if="showForecast && trajectory.summary.hasForecast && trajectory.summary.predictedNowMembers !== null"
              :transform="`translate(${xToPx(trajectory.nowMs)}, ${yToPx(trajectory.summary.predictedNowMembers)})`"
            >
              <polygon
                points="0,-5 5,0 0,5 -5,0"
                :fill="isDark ? '#111827' : '#ffffff'"
                :stroke="isDark ? '#fbbf24' : '#d97706'"
                stroke-width="2"
              />
            </g>

            <!-- True Observed Version Points (Exact mtime, members) -->
            <g>
              <g
                v-for="pt in trajectory.observedPoints"
                :key="`obs-${pt.rawIndex}-${pt.mtimeMs}`"
                class="cursor-pointer"
                @click="emit('inspect-version', pt.rawIndex)"
              >
                <circle
                  v-if="isPointHighlighted(pt)"
                  :cx="xToPx(pt.mtimeMs)"
                  :cy="yToPx(pt.members)"
                  r="10"
                  :fill="isDark ? 'rgba(45, 212, 191, 0.22)' : 'rgba(13, 148, 136, 0.18)'"
                />
                <circle
                  :cx="xToPx(pt.mtimeMs)"
                  :cy="yToPx(pt.members)"
                  r="11"
                  fill="transparent"
                />
                <circle
                  :cx="xToPx(pt.mtimeMs)"
                  :cy="yToPx(pt.members)"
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
                class="font-bold text-[11px]"
                :class="hoverBadgeClass"
              >
                <template v-if="hoverState.observedPoint">
                  {{ t('diff.viewsVersionLabel', { v: hoverState.observedPoint.versionIndex }) }} · {{ t('diff.viewsObservedTag') }}
                </template>
                <template v-else-if="hoverState.segment === 'forecast'">
                  {{ t('diff.viewsForecastTag') }}
                </template>
                <template v-else>
                  {{ t('diff.viewsInterpolatedTag') }}
                </template>
              </span>
            </div>

            <div class="font-mono tabular-nums text-[11px] text-gray-500 dark:text-gray-400">
              {{ formatFullDateTime(hoverState.t) }}
            </div>

            <div class="mt-1.5 flex items-baseline justify-between gap-2">
              <span class="text-gray-500 dark:text-gray-400">{{ t('diff.membersColCount') }}</span>
              <span class="text-base font-bold font-mono tabular-nums text-gray-900 dark:text-white">
                {{ hoverState.members.toLocaleString() }}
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

            <!-- Observed delta & daily rate -->
            <template v-if="hoverState.observedPoint">
              <div
                v-if="hoverState.observedPoint.deltaMembers !== null"
                class="mt-1 flex items-baseline justify-between gap-2 text-[11px]"
              >
                <span class="text-gray-500 dark:text-gray-400">{{ t('diff.viewsDeltaPrev') }}</span>
                <span
                  class="font-mono tabular-nums font-semibold"
                  :class="
                    hoverState.observedPoint.deltaMembers > 0
                      ? 'text-teal-600 dark:text-teal-400'
                      : hoverState.observedPoint.deltaMembers < 0
                      ? 'text-rose-500'
                      : 'text-gray-500 dark:text-gray-400'
                  "
                >
                  {{ hoverState.observedPoint.deltaMembers > 0 ? '+' : '' }}{{ hoverState.observedPoint.deltaMembers.toLocaleString() }}
                  <template v-if="hoverState.observedPoint.deltaPercent !== null">
                    ({{ hoverState.observedPoint.deltaPercent > 0 ? '+' : '' }}{{ hoverState.observedPoint.deltaPercent.toFixed(2) }}%)
                  </template>
                </span>
              </div>
              <div
                v-if="hoverState.observedPoint.ratePerDay !== null"
                class="mt-0.5 flex items-baseline justify-between gap-2 text-[11px]"
              >
                <span class="text-gray-500 dark:text-gray-400">{{ t('diff.membersDailyRate') }}</span>
                <span class="font-mono tabular-nums text-gray-700 dark:text-gray-300">
                  {{ hoverState.observedPoint.ratePerDay > 0 ? '+' : '' }}{{ formatRate(hoverState.observedPoint.ratePerDay) }} / {{ t('diff.membersDayUnit') }}
                </span>
              </div>
              <div class="mt-2 pt-1.5 border-t border-gray-100 dark:border-gray-800 text-[10px] text-teal-600 dark:text-teal-400 font-medium">
                {{ t('diff.viewsClickToInspect') }}
              </div>
            </template>
          </div>
        </div>

        <!-- Subtle Model Footnote -->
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
          <h4 class="text-xs font-bold text-gray-700 dark:text-gray-200">
            {{ t('diff.membersLedgerTitle') }}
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
                <th class="py-2 px-3 text-right">{{ t('diff.membersColCount') }}</th>
                <th class="py-2 px-3 text-right">{{ t('diff.viewsColDelta') }}</th>
                <th class="py-2 px-3 text-right">{{ t('diff.membersColDailyRate') }}</th>
                <th class="py-2 px-4 text-right">{{ t('diff.viewsColAction') }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800/80">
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
                    class="ml-1.5 text-[10px] font-bold text-amber-600 dark:text-amber-400"
                  >
                    · {{ t('diff.latest') }}
                  </span>
                </td>
                <td class="py-2 px-3 font-mono tabular-nums text-gray-700 dark:text-gray-300 whitespace-nowrap">
                  {{ formatFullDateTime(pt.mtimeMs) }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums font-bold text-gray-900 dark:text-white whitespace-nowrap">
                  {{ pt.members.toLocaleString() }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                  <span
                    v-if="pt.deltaMembers !== null"
                    :class="
                      pt.deltaMembers > 0
                        ? 'text-teal-600 dark:text-teal-400 font-semibold'
                        : pt.deltaMembers < 0
                        ? 'text-rose-500 font-semibold'
                        : 'text-gray-500 dark:text-gray-400'
                    "
                  >
                    {{ pt.deltaMembers > 0 ? '+' : '' }}{{ pt.deltaMembers.toLocaleString() }}
                    <span
                      v-if="pt.deltaPercent !== null"
                      class="text-[10px] font-normal opacity-80 ml-1"
                    >
                      ({{ pt.deltaPercent > 0 ? '+' : '' }}{{ pt.deltaPercent.toFixed(1) }}%)
                    </span>
                  </span>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums text-gray-600 dark:text-gray-300 whitespace-nowrap">
                  <template v-if="pt.ratePerDay !== null">
                    {{ pt.ratePerDay > 0 ? '+' : '' }}{{ formatRate(pt.ratePerDay) }}/{{ t('diff.membersDayUnit') }}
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
                v-if="showForecast && trajectory.summary.hasForecast && trajectory.summary.predictedNowMembers !== null"
                class="bg-amber-50/30 dark:bg-amber-950/15 text-gray-700 dark:text-gray-300"
              >
                <td class="py-2 px-4 font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap">
                  {{ t('diff.viewsEstCurrentRow') }}
                </td>
                <td class="py-2 px-3 font-mono tabular-nums whitespace-nowrap">
                  {{ formatFullDateTime(trajectory.nowMs) }}
                </td>
                <td class="py-2 px-3 text-right font-mono tabular-nums font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
                  ~{{ trajectory.summary.predictedNowMembers.toLocaleString() }}
                </td>
                <td
                  class="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap"
                  :class="
                    estimatedDeltaFromLatest > 0
                      ? 'text-teal-600 dark:text-teal-400'
                      : estimatedDeltaFromLatest < 0
                      ? 'text-rose-500'
                      : 'text-gray-500'
                  "
                >
                  {{ estimatedDeltaFromLatest > 0 ? '+' : '' }}{{ estimatedDeltaFromLatest.toLocaleString() }}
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
import { Users, Info } from 'lucide-vue-next';
import { type VersionSnapshotLike } from '../../utils/postViewsTrajectory';
import {
  buildChannelMembersTrajectory,
  sampleMembersTrajectoryAtTime,
  type ObservedMemberPoint,
  type PredictedMemberPoint,
} from '../../utils/channelMembersTrajectory';

const props = defineProps<{
  versions: VersionSnapshotLike[];
  isDark?: boolean;
}>();

const emit = defineEmits<{
  (e: 'inspect-version', rawIndex: number): void;
}>();

const { t } = useI18n();

const showForecast = ref(true);
const showConfidenceBand = ref(true);
const yBaselineMode = ref<'auto' | 'zero'>('auto');
const nowMs = ref(Date.now());
const hoveredLedgerRawIndex = ref<number | null>(null);

const chartContainerRef = ref<HTMLDivElement | null>(null);
const chartWidth = ref(0);
const chartHeight = 316;
const margin = { top: 20, right: 20, bottom: 32, left: 60 };

const uid = Math.random().toString(36).slice(2, 9);
const observedAreaGradId = `channel-members-area-${uid}`;
const plotClipId = `channel-members-clip-${uid}`;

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
  buildChannelMembersTrajectory(props.versions || [], {
    nowMs: nowMs.value,
  })
);

const latestObservedPoint = computed<ObservedMemberPoint | null>(() => {
  const pts = trajectory.value.observedPoints;
  return pts.length > 0 ? pts[pts.length - 1] : null;
});

const estimatedDeltaFromLatest = computed(() => {
  const pred = trajectory.value.summary.predictedNowMembers;
  const latest = trajectory.value.summary.latestMembers;
  if (pred === null || latest === null) return 0;
  return pred - latest;
});

const displayRatePerDay = computed(() => {
  if (trajectory.value.summary.avgRatePerDay !== null) {
    return trajectory.value.summary.avgRatePerDay;
  }
  return trajectory.value.summary.recentRatePerDay;
});

const modelFootnote = computed(() => {
  if (!showForecast.value) {
    return t('diff.membersModelObservedOnly');
  }
  const desc = trajectory.value.summary.modelDescription;
  if (desc === 'stable-plateau') {
    return t('diff.membersModelStable');
  }
  if (desc === 'single-snapshot') {
    return t('diff.membersModelSingle');
  }
  return t('diff.membersModelDamped');
});

// Active X-domain
const activeDomainStartMs = computed(() => {
  const tr = trajectory.value;
  if (tr.observedPoints.length === 0) return tr.domainStartMs;
  const firstT = tr.observedPoints[0].mtimeMs;
  const lastT = showForecast.value && tr.summary.hasForecast
    ? tr.nowMs
    : tr.observedPoints[tr.observedPoints.length - 1].mtimeMs;
  if (lastT <= firstT) return firstT - 3_600_000;
  const pad = Math.max(60_000, (lastT - firstT) * 0.03);
  return firstT - pad;
});

const activeDomainEndMs = computed(() => {
  const tr = trajectory.value;
  if (tr.observedPoints.length === 0) return tr.domainEndMs;
  const firstT = tr.observedPoints[0].mtimeMs;
  const lastT = showForecast.value && tr.summary.hasForecast
    ? tr.nowMs
    : tr.observedPoints[tr.observedPoints.length - 1].mtimeMs;
  if (lastT <= firstT) return lastT + 3_600_000;
  const pad = Math.max(60_000, (lastT - firstT) * 0.03);
  return lastT + pad;
});

// Active Y-domain (supports Auto-fit zoomed range or Zero-based full range)
const yBounds = computed<{ min: number; max: number }>(() => {
  const tr = trajectory.value;
  let dataMin = tr.minObservedMembers;
  let dataMax = tr.maxObservedMembers;

  if (showForecast.value && tr.forecastCurve.length > 0) {
    for (const pt of tr.forecastCurve) {
      const lo = showConfidenceBand.value ? pt.low : pt.members;
      const hi = showConfidenceBand.value ? pt.high : pt.members;
      if (lo < dataMin) dataMin = lo;
      if (hi > dataMax) dataMax = hi;
    }
  }

  if (yBaselineMode.value === 'zero') {
    const upper = dataMax <= 0 ? 10 : niceUpperBound(dataMax * 1.1);
    return { min: 0, max: upper };
  }

  // Auto-fit: zoom around actual member range with breathing room
  const span = dataMax - dataMin;
  if (span <= 0) {
    const pad = Math.max(5, Math.round(dataMax * 0.05));
    return {
      min: Math.max(0, dataMin - pad),
      max: dataMax + pad,
    };
  }

  const pad = Math.max(1, span * 0.14);
  const rawMin = Math.max(0, dataMin - pad);
  const rawMax = dataMax + pad;
  return computeNiceBounds(rawMin, rawMax);
});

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

function computeNiceBounds(rawMin: number, rawMax: number): { min: number; max: number } {
  const range = Math.max(1, rawMax - rawMin);
  const roughStep = range / 4;
  const exp = Math.floor(Math.log10(roughStep));
  const pow = Math.pow(10, exp);
  const frac = roughStep / pow;
  let niceStep = pow;
  if (frac <= 1) niceStep = 1 * pow;
  else if (frac <= 2) niceStep = 2 * pow;
  else if (frac <= 2.5) niceStep = 2.5 * pow;
  else if (frac <= 5) niceStep = 5 * pow;
  else niceStep = 10 * pow;

  const min = Math.max(0, Math.floor(rawMin / niceStep) * niceStep);
  const max = Math.ceil(rawMax / niceStep) * niceStep;
  return { min, max: max > min ? max : min + niceStep };
}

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

function yToPx(members: number): number {
  const { min, max } = yBounds.value;
  const span = Math.max(1, max - min);
  const ratio = (members - min) / span;
  return margin.top + (1 - Math.max(0, Math.min(1, ratio))) * plotHeight.value;
}

const yTicks = computed<number[]>(() => {
  const { min, max } = yBounds.value;
  const count = 4;
  const result: number[] = [];
  for (let i = 0; i <= count; i++) {
    result.push(Math.round(min + ((max - min) * i) / count));
  }
  return result;
});

const xTicks = computed<Array<{ t: number; label: string }>>(() => {
  const start = activeDomainStartMs.value;
  const end = activeDomainEndMs.value;
  const span = Math.max(1, end - start);
  const tickCount = plotWidth.value < 480 ? 4 : 6;
  const ticks: Array<{ t: number; label: string }> = [];
  for (let i = 0; i <= tickCount; i++) {
    const t = start + (span * i) / tickCount;
    ticks.push({ t, label: formatAdaptiveAxisDate(t, span) });
  }
  return ticks;
});

function buildLinePath(points: Array<{ t: number; members: number }>): string {
  if (points.length < 2) return '';
  return points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xToPx(pt.t).toFixed(2)} ${yToPx(pt.members).toFixed(2)}`)
    .join(' ');
}

function buildBandPath(points: PredictedMemberPoint[]): string {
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
  members: number;
  low?: number;
  high?: number;
  px: number;
  py: number;
  segment: 'observed' | 'forecast';
  observedPoint: ObservedMemberPoint | null;
}

const hoverState = ref<HoverState | null>(null);

function handlePointerMove(event: MouseEvent) {
  if (!chartContainerRef.value || trajectory.value.observedPoints.length === 0) return;
  const rect = chartContainerRef.value.getBoundingClientRect();
  const mouseX = event.clientX - rect.left - 8;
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

  let nearestObs: ObservedMemberPoint | null = null;
  let minPxDist = 15;
  for (const pt of trajectory.value.observedPoints) {
    const ptX = xToPx(pt.mtimeMs);
    const dist = Math.abs(ptX - clampedX);
    if (dist < minPxDist) {
      minPxDist = dist;
      nearestObs = pt;
    }
  }

  if (nearestObs) {
    hoverState.value = {
      t: nearestObs.mtimeMs,
      members: nearestObs.members,
      px: xToPx(nearestObs.mtimeMs),
      py: yToPx(nearestObs.members),
      segment: 'observed',
      observedPoint: nearestObs,
    };
    return;
  }

  const targetTime = pxToTime(clampedX);
  const firstObs = trajectory.value.observedPoints[0];
  const lastObs = trajectory.value.observedPoints[trajectory.value.observedPoints.length - 1];

  if (targetTime < firstObs.mtimeMs) {
    hoverState.value = null;
    return;
  }
  if (!showForecast.value && targetTime > lastObs.mtimeMs) {
    hoverState.value = null;
    return;
  }

  const sampled = sampleMembersTrajectoryAtTime(trajectory.value, targetTime);
  if (!sampled) {
    hoverState.value = null;
    return;
  }

  hoverState.value = {
    t: targetTime,
    members: sampled.members,
    low: sampled.low,
    high: sampled.high,
    px: xToPx(targetTime),
    py: yToPx(sampled.members),
    segment: sampled.segment,
    observedPoint: null,
  };
}

function handlePointerLeave() {
  hoverState.value = null;
}

function isPointHighlighted(pt: ObservedMemberPoint): boolean {
  if (hoveredLedgerRawIndex.value === pt.rawIndex) return true;
  if (hoverState.value?.observedPoint?.rawIndex === pt.rawIndex) return true;
  return false;
}

const hoverColor = computed(() => {
  if (!hoverState.value) return '#0d9488';
  if (hoverState.value.observedPoint || hoverState.value.segment === 'observed') {
    return props.isDark ? '#2dd4bf' : '#0d9488';
  }
  return props.isDark ? '#fbbf24' : '#d97706';
});

const hoverBadgeClass = computed(() => {
  if (!hoverState.value) return '';
  if (hoverState.value.observedPoint || hoverState.value.segment === 'observed') {
    return 'text-teal-600 dark:text-teal-400';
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

function formatRate(ratePerDay: number): string {
  const abs = Math.abs(ratePerDay);
  if (abs >= 1000) return formatCompactNumber(ratePerDay);
  if (abs >= 10) return Math.round(ratePerDay).toLocaleString();
  return ratePerDay.toFixed(1);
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
  if (months < 24) return `${months.toFixed(1)}mo`;
  return `${(days / 365).toFixed(1)}y`;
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
