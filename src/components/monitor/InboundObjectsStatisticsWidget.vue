<template>
  <section
    class="bg-white dark:bg-gray-800 p-5 sm:p-6 rounded-3xl border border-gray-200 dark:border-gray-700 shadow-sm"
    :aria-label="t('monitor.inboundObjectsStats.title')"
  >
    <!-- Header Row -->
    <div class="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <BarChart3 class="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0" />
          <h3 class="text-base font-bold text-gray-900 dark:text-white tracking-tight text-balance">
            {{ t('monitor.inboundObjectsStats.title') }}
          </h3>
        </div>

        <!-- Clean Unboxed Metadata Line (Zero Pills, Tabular Numerals) -->
        <div
          class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400"
        >
          <span>{{ rangeSubtitle }}</span>
          <template v-if="seriesNames.length > 0">
            <span aria-hidden="true">·</span>
            <span class="font-mono tabular-nums">
              {{ t('monitor.inboundObjectsStats.seriesCount', { count: visibleSeriesNames.length, total: seriesNames.length }) }}
            </span>
          </template>
          <template v-if="isLoading && loadProgress.total > 0">
            <span aria-hidden="true">·</span>
            <span class="inline-flex items-center gap-1.5 text-teal-600 dark:text-teal-400 font-mono tabular-nums">
              <Loader2 class="h-3 w-3 animate-spin shrink-0" />
              <span>{{ t('monitor.inboundObjectsStats.loadingProgress', { done: loadProgress.done, total: loadProgress.total }) }}</span>
            </span>
          </template>
          <template v-else-if="lastUpdatedLabel">
            <span aria-hidden="true">·</span>
            <span class="font-mono tabular-nums">
              {{ t('monitor.inboundObjectsStats.updatedAt', { time: lastUpdatedLabel }) }}
            </span>
          </template>
        </div>
      </div>

      <!-- Right Controls: Range Selector, Chart Mode Selector, Refresh -->
      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <!-- Time Range Segmented Toggle (7d / 14d) -->
        <div
          class="inline-flex items-center p-0.5 bg-gray-100 dark:bg-gray-900/80 rounded-lg border border-gray-200/70 dark:border-gray-700/70"
          role="group"
          :aria-label="t('monitor.inboundObjectsStats.rangeAria')"
        >
          <button
            type="button"
            @click="setRangeDays(7)"
            class="px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            :class="
              rangeDays === 7
                ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
          >
            {{ t('monitor.inboundObjectsStats.lastWeek') }}
          </button>
          <button
            type="button"
            @click="setRangeDays(14)"
            class="px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            :class="
              rangeDays === 14
                ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
          >
            {{ t('monitor.inboundObjectsStats.lastTwoWeeks') }}
          </button>
        </div>

        <!-- Chart Mode Segmented Toggle (Lines / Stacked Bars) -->
        <div
          class="inline-flex items-center p-0.5 bg-gray-100 dark:bg-gray-900/80 rounded-lg border border-gray-200/70 dark:border-gray-700/70"
          role="group"
          :aria-label="t('monitor.inboundObjectsStats.chartModeAria')"
        >
          <button
            type="button"
            @click="chartMode = 'line'"
            class="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            :class="
              chartMode === 'line'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-300 shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
            :title="t('monitor.inboundObjectsStats.modeLines')"
          >
            <TrendingUp class="h-3.5 w-3.5 shrink-0" />
            <span>{{ t('monitor.inboundObjectsStats.modeLines') }}</span>
          </button>
          <button
            type="button"
            @click="chartMode = 'bar'"
            class="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            :class="
              chartMode === 'bar'
                ? 'bg-white dark:bg-gray-800 text-teal-700 dark:text-teal-300 shadow-xs'
                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
            "
            :title="t('monitor.inboundObjectsStats.modeStacked')"
          >
            <BarChart2 class="h-3.5 w-3.5 shrink-0" />
            <span>{{ t('monitor.inboundObjectsStats.modeStacked') }}</span>
          </button>
        </div>

        <!-- Refresh Button -->
        <button
          type="button"
          @click="loadRangeData(true)"
          :disabled="isLoading"
          class="p-2 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:text-teal-600 dark:hover:text-teal-400 hover:bg-gray-50 dark:hover:bg-gray-700/60 disabled:opacity-45 transition-colors cursor-pointer shrink-0"
          :title="t('monitor.inboundObjectsStats.refresh')"
        >
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isLoading }" />
        </button>
      </div>
    </div>

    <!-- Unboxed Editorial KPI Strip (Hairline Dividers, Tabular Numerals) -->
    <div
      v-if="hasAnyData"
      class="mt-5 pt-4 border-t border-gray-100 dark:border-gray-700/70 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 sm:divide-x divide-gray-100 dark:divide-gray-700/70"
    >
      <div class="py-2 sm:py-0 sm:pr-4">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          {{ t('monitor.inboundObjectsStats.periodTotal') }}
        </div>
        <div class="mt-1 text-xl font-bold font-mono tabular-nums text-gray-900 dark:text-white">
          {{ formatFull(kpiSummary.periodTotal) }}
        </div>
        <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums">
          {{ t('monitor.inboundObjectsStats.activeDays', { active: kpiSummary.daysWithData, total: rangeDays }) }}
        </div>
      </div>

      <div class="py-2 sm:py-0 sm:px-4">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          {{ t('monitor.inboundObjectsStats.dailyAverage') }}
        </div>
        <div class="mt-1 text-xl font-bold font-mono tabular-nums text-gray-900 dark:text-white">
          {{ formatFull(kpiSummary.dailyAverage) }}
        </div>
        <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">
          {{ t('monitor.inboundObjectsStats.objectsPerDay') }}
        </div>
      </div>

      <div class="py-2 sm:py-0 sm:px-4">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          {{ t('monitor.inboundObjectsStats.peakDay') }}
        </div>
        <div class="mt-1 text-xl font-bold font-mono tabular-nums text-gray-900 dark:text-white">
          {{ formatFull(kpiSummary.peakValue) }}
        </div>
        <div class="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 font-mono tabular-nums">
          {{ kpiSummary.peakDateLabel || '—' }}
        </div>
      </div>

      <div class="py-2 sm:py-0 sm:pl-4">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          {{ t('monitor.inboundObjectsStats.todaySoFar') }}
        </div>
        <div class="mt-1 text-xl font-bold font-mono tabular-nums text-gray-900 dark:text-white">
          {{ formatFull(kpiSummary.todayTotal) }}
        </div>
        <div
          class="mt-0.5 text-[11px] font-mono tabular-nums font-medium"
          :class="
            kpiSummary.todayVsAvgPct === null
              ? 'text-gray-500 dark:text-gray-400'
              : kpiSummary.todayVsAvgPct >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-amber-600 dark:text-amber-400'
          "
        >
          <template v-if="kpiSummary.todayVsAvgPct !== null">
            {{ kpiSummary.todayVsAvgPct >= 0 ? '▲' : '▼' }}
            {{ Math.abs(kpiSummary.todayVsAvgPct).toFixed(1) }}%
            {{ t('monitor.inboundObjectsStats.vsDailyAvg') }}
          </template>
          <template v-else>—</template>
        </div>
      </div>
    </div>

    <!-- Interactive Series Legend / Filter Controls -->
    <div
      v-if="seriesNames.length > 0"
      class="mt-4 pt-3.5 border-t border-gray-100 dark:border-gray-700/70 flex flex-wrap items-center gap-x-2 gap-y-1.5"
    >
      <!-- Total Aggregate Toggle (shown in Line mode when 2+ series exist) -->
      <button
        v-if="chartMode === 'line' && seriesNames.length > 1"
        type="button"
        @click="showTotalLine = !showTotalLine"
        class="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
        :class="
          showTotalLine
            ? 'bg-gray-100 dark:bg-gray-700/80 text-gray-900 dark:text-white font-semibold'
            : 'text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 line-through'
        "
      >
        <span
          class="inline-block w-3 h-0.5 rounded-full border-t-2 border-dashed border-gray-700 dark:border-gray-200"
        ></span>
        <span>{{ t('monitor.inboundObjectsStats.totalSeries') }}</span>
      </button>

      <!-- Individual Counter Type Toggles -->
      <button
        v-for="name in seriesNames"
        :key="name"
        type="button"
        @click="toggleSeries(name)"
        @mouseenter="highlightedSeries = name"
        @mouseleave="highlightedSeries = null"
        class="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
        :class="
          !hiddenSeries.has(name)
            ? 'bg-gray-50 dark:bg-gray-900/50 text-gray-800 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700/70'
            : 'text-gray-400 dark:text-gray-500 opacity-60 hover:opacity-100 line-through'
        "
        :title="t('monitor.inboundObjectsStats.toggleSeriesHint', { name })"
      >
        <span
          class="inline-block w-2.5 h-2.5 rounded-xs shrink-0"
          :style="{ backgroundColor: seriesColorMap[name] }"
        ></span>
        <span class="font-medium">{{ name }}</span>
        <span class="font-mono tabular-nums text-[11px] text-gray-500 dark:text-gray-400">
          {{ formatCompact(seriesTotals[name] || 0) }}
        </span>
      </button>

      <!-- Reset Hidden Series Action -->
      <button
        v-if="hiddenSeries.size > 0"
        type="button"
        @click="resetSeriesSelection"
        class="ml-auto text-xs font-semibold text-teal-600 dark:text-teal-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
      >
        {{ t('monitor.inboundObjectsStats.showAll') }}
      </button>
    </div>

    <!-- Chart Body -->
    <div class="mt-4">
      <!-- Error State (when all requests failed and no data cached) -->
      <div
        v-if="errorMessage && !hasAnyData && !isLoading"
        class="h-[300px] flex flex-col items-center justify-center text-center px-4 border border-dashed border-gray-200 dark:border-gray-700 rounded-2xl"
      >
        <AlertCircle class="h-6 w-6 text-rose-500 mb-2" />
        <p class="text-sm font-semibold text-gray-800 dark:text-gray-200">
          {{ t('monitor.inboundObjectsStats.loadError') }}
        </p>
        <p class="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-md">
          {{ errorMessage }}
        </p>
        <button
          type="button"
          @click="loadRangeData(true)"
          class="mt-3 px-4 py-2 rounded-lg text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white transition-colors cursor-pointer"
        >
          {{ t('monitor.inboundObjectsStats.retry') }}
        </button>
      </div>

      <!-- Initial Loading Skeleton (matches exact 300px chart geometry) -->
      <div
        v-else-if="isLoading && !hasAnyData"
        class="h-[300px] flex flex-col justify-between py-4 px-2 animate-pulse"
        aria-busy="true"
      >
        <div class="space-y-9">
          <div class="h-px w-full bg-gray-100 dark:bg-gray-700/70"></div>
          <div class="h-px w-full bg-gray-100 dark:bg-gray-700/70"></div>
          <div class="h-px w-full bg-gray-100 dark:bg-gray-700/70"></div>
          <div class="h-px w-full bg-gray-100 dark:bg-gray-700/70"></div>
        </div>
        <div class="flex items-end justify-between gap-2 h-40 px-8 -mt-44">
          <div
            v-for="n in rangeDays"
            :key="n"
            class="flex-1 rounded-t-md bg-gray-100 dark:bg-gray-700/60"
            :style="{ height: `${28 + ((n * 19) % 62)}%` }"
          ></div>
        </div>
        <div class="flex justify-between px-8 pt-2">
          <div class="h-2.5 w-10 rounded bg-gray-100 dark:bg-gray-700/70"></div>
          <div class="h-2.5 w-10 rounded bg-gray-100 dark:bg-gray-700/70"></div>
          <div class="h-2.5 w-10 rounded bg-gray-100 dark:bg-gray-700/70"></div>
          <div class="h-2.5 w-10 rounded bg-gray-100 dark:bg-gray-700/70"></div>
        </div>
      </div>

      <!-- Empty State -->
      <div
        v-else-if="!hasAnyData"
        class="h-[300px] flex flex-col items-center justify-center text-center px-4 border border-dashed border-gray-200 dark:border-gray-700 rounded-2xl"
      >
        <BarChart3 class="h-6 w-6 text-gray-400 mb-2" />
        <p class="text-sm font-semibold text-gray-700 dark:text-gray-300">
          {{ t('monitor.inboundObjectsStats.emptyTitle') }}
        </p>
        <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
          {{ t('monitor.inboundObjectsStats.emptyDesc') }}
        </p>
        <button
          type="button"
          @click="loadRangeData(true)"
          class="mt-3 px-4 py-2 rounded-lg text-xs font-semibold bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-100 transition-colors cursor-pointer"
        >
          {{ t('monitor.inboundObjectsStats.refresh') }}
        </button>
      </div>

      <!-- Interactive SVG Chart Viewport -->
      <div
        v-else
        ref="chartContainerRef"
        class="relative w-full select-none"
        @mouseleave="hoveredIndex = null"
      >
        <svg
          :viewBox="`0 0 ${svgWidth} ${svgHeight}`"
          class="w-full h-[300px] overflow-visible block"
          role="img"
          :aria-label="t('monitor.inboundObjectsStats.title')"
        >
          <defs>
            <linearGradient
              v-for="name in visibleSeriesNames"
              :key="`grad-${name}`"
              :id="`inbound-grad-${sanitizeId(name)}`"
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" :stop-color="seriesColorMap[name]" stop-opacity="0.20" />
              <stop offset="100%" :stop-color="seriesColorMap[name]" stop-opacity="0.01" />
            </linearGradient>
            <linearGradient id="inbound-grad-total" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#0D9488" stop-opacity="0.14" />
              <stop offset="100%" stop-color="#0D9488" stop-opacity="0.0" />
            </linearGradient>
          </defs>

          <!-- Horizontal Gridlines & Y-Axis Labels -->
          <g class="pointer-events-none">
            <template v-for="(tick, idx) in yTicks" :key="`ytick-${idx}`">
              <line
                :x1="padLeft"
                :x2="svgWidth - padRight"
                :y1="yScale(tick)"
                :y2="yScale(tick)"
                class="stroke-gray-100 dark:stroke-gray-700/70"
                :stroke-dasharray="idx === 0 ? undefined : '3 3'"
                stroke-width="1"
              />
              <text
                :x="padLeft - 10"
                :y="yScale(tick) + 4"
                text-anchor="end"
                class="fill-gray-400 dark:fill-gray-500 text-[11px] font-mono tabular-nums"
              >
                {{ formatCompact(tick) }}
              </text>
            </template>
          </g>

          <!-- Hovered Day Band / Crosshair -->
          <g v-if="hoveredIndex !== null && dayPoints[hoveredIndex]" class="pointer-events-none">
            <rect
              v-if="chartMode === 'bar'"
              :x="barSlotX(hoveredIndex)"
              :y="padTop"
              :width="barSlotWidth"
              :height="plotHeight"
              rx="6"
              class="fill-gray-100/80 dark:fill-gray-700/35"
            />
            <line
              v-else
              :x1="xScale(hoveredIndex)"
              :x2="xScale(hoveredIndex)"
              :y1="padTop"
              :y2="padTop + plotHeight"
              class="stroke-gray-300 dark:stroke-gray-600"
              stroke-width="1"
              stroke-dasharray="3 3"
            />
          </g>

          <!-- MODE 1: Multi-Series Smooth Lines / Area -->
          <g v-if="chartMode === 'line'">
            <!-- Optional Total Aggregate Dashed Line + Subtle Area -->
            <template v-if="showTotalLine && seriesNames.length > 1 && visibleSeriesNames.length > 0">
              <path
                :d="totalAreaPath"
                fill="url(#inbound-grad-total)"
                class="pointer-events-none"
              />
              <path
                :d="totalLinePath"
                fill="none"
                class="stroke-gray-700 dark:stroke-gray-300 pointer-events-none"
                stroke-width="1.75"
                stroke-dasharray="5 4"
                stroke-linecap="round"
                :opacity="highlightedSeries ? 0.35 : 0.85"
              />
            </template>

            <!-- Individual Counter Series Area (when only 1 series visible or hovered) + Lines -->
            <template v-for="name in visibleSeriesNames" :key="`series-${name}`">
              <path
                v-if="visibleSeriesNames.length === 1 || highlightedSeries === name"
                :d="seriesPaths[name]?.area || ''"
                :fill="`url(#inbound-grad-${sanitizeId(name)})`"
                class="pointer-events-none"
              />
              <path
                :d="seriesPaths[name]?.line || ''"
                fill="none"
                :stroke="seriesColorMap[name]"
                :stroke-width="highlightedSeries === name ? 3 : 2.15"
                stroke-linecap="round"
                stroke-linejoin="round"
                :opacity="highlightedSeries && highlightedSeries !== name ? 0.22 : 1"
                class="transition-opacity duration-150 pointer-events-none"
              />
            </template>

            <!-- Data Points (subtle resting dots, emphasized on hover) -->
            <template v-for="name in visibleSeriesNames" :key="`dots-${name}`">
              <circle
                v-for="(pt, dIdx) in dayPoints"
                :key="`dot-${name}-${pt.dateKey}`"
                :cx="xScale(dIdx)"
                :cy="yScale(pt.values[name] || 0)"
                :r="hoveredIndex === dIdx ? 4.5 : rangeDays <= 7 ? 3 : 2.25"
                :fill="hoveredIndex === dIdx ? '#ffffff' : seriesColorMap[name]"
                :stroke="seriesColorMap[name]"
                :stroke-width="hoveredIndex === dIdx ? 2.5 : 0"
                :opacity="highlightedSeries && highlightedSeries !== name ? 0.2 : 1"
                class="pointer-events-none transition-opacity duration-150"
              />
            </template>

            <!-- Total Hover Dot -->
            <circle
              v-if="
                hoveredIndex !== null &&
                showTotalLine &&
                seriesNames.length > 1 &&
                visibleSeriesNames.length > 0 &&
                dayPoints[hoveredIndex]
              "
              :cx="xScale(hoveredIndex)"
              :cy="yScale(dayPoints[hoveredIndex].visibleTotal)"
              r="4"
              class="fill-white dark:fill-gray-900 stroke-gray-700 dark:stroke-gray-200 pointer-events-none"
              stroke-width="2"
            />
          </g>

          <!-- MODE 2: Stacked Vertical Bars -->
          <g v-else>
            <template v-for="(day, dIdx) in stackedBars" :key="`bar-day-${day.dateKey}`">
              <rect
                v-for="seg in day.segments"
                :key="`seg-${day.dateKey}-${seg.name}`"
                :x="barCenterX(dIdx) - barWidth / 2"
                :y="seg.y"
                :width="barWidth"
                :height="Math.max(0, seg.height)"
                :rx="seg.isTop ? 3 : 0"
                :fill="seriesColorMap[seg.name]"
                :opacity="
                  highlightedSeries && highlightedSeries !== seg.name
                    ? 0.25
                    : hoveredIndex !== null && hoveredIndex !== dIdx
                      ? 0.72
                      : 0.94
                "
                class="transition-opacity duration-150 pointer-events-none"
              />
            </template>
          </g>

          <!-- X-Axis Date Labels -->
          <g class="pointer-events-none">
            <template v-for="(pt, dIdx) in dayPoints" :key="`xlabel-${pt.dateKey}`">
              <text
                v-if="shouldShowXLabel(dIdx)"
                :x="chartMode === 'bar' ? barCenterX(dIdx) : xScale(dIdx)"
                :y="svgHeight - 8"
                text-anchor="middle"
                class="text-[11px] font-mono tabular-nums"
                :class="
                  hoveredIndex === dIdx || pt.isToday
                    ? 'fill-gray-900 dark:fill-white font-semibold'
                    : 'fill-gray-400 dark:fill-gray-500'
                "
              >
                {{ pt.isToday ? t('monitor.inboundObjectsStats.todayShort') : pt.shortLabel }}
              </text>
            </template>
          </g>

          <!-- Invisible Pointer Hit Targets per Day Column -->
          <g>
            <rect
              v-for="(pt, dIdx) in dayPoints"
              :key="`hit-${pt.dateKey}`"
              :x="hitTargetRect(dIdx).x"
              :y="padTop"
              :width="hitTargetRect(dIdx).width"
              :height="plotHeight + 24"
              fill="transparent"
              class="cursor-crosshair"
              @mouseenter="hoveredIndex = dIdx"
              @click="hoveredIndex = hoveredIndex === dIdx ? null : dIdx"
            />
          </g>
        </svg>

        <!-- Smart-Positioned Hover Tooltip -->
        <div
          v-if="hoveredDay"
          class="pointer-events-none absolute top-2 z-20 w-60 rounded-xl bg-white/95 dark:bg-gray-900/95 backdrop-blur-md border border-gray-200 dark:border-gray-700 shadow-lg p-3 text-xs transition-opacity duration-150"
          :style="tooltipPositionStyle"
        >
          <div class="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-gray-100 dark:border-gray-800">
            <span class="font-bold text-gray-900 dark:text-white truncate">
              {{ hoveredDay.fullLabel }}
            </span>
            <span
              v-if="hoveredDay.isToday"
              class="text-[10px] font-semibold text-teal-600 dark:text-teal-400 shrink-0"
            >
              {{ t('monitor.inboundObjectsStats.liveLabel') }}
            </span>
          </div>

          <div class="flex items-center justify-between gap-2 mb-2">
            <span class="text-gray-500 dark:text-gray-400 font-medium">
              {{ t('monitor.inboundObjectsStats.dayTotal') }}
            </span>
            <span class="font-mono tabular-nums font-bold text-gray-900 dark:text-white">
              {{ formatFull(hoveredDay.visibleTotal) }}
            </span>
          </div>

          <div class="space-y-1.5 max-h-44 overflow-hidden">
            <div
              v-for="row in hoveredDayBreakdown"
              :key="row.name"
              class="flex items-center justify-between gap-2"
            >
              <div class="flex items-center gap-1.5 min-w-0">
                <span
                  class="inline-block w-2 h-2 rounded-xs shrink-0"
                  :style="{ backgroundColor: seriesColorMap[row.name] }"
                ></span>
                <span class="text-gray-700 dark:text-gray-300 truncate">{{ row.name }}</span>
              </div>
              <div class="flex items-center gap-1.5 font-mono tabular-nums shrink-0">
                <span class="font-semibold text-gray-900 dark:text-white">
                  {{ formatFull(row.value) }}
                </span>
                <span class="text-[10px] text-gray-400 w-9 text-right">
                  {{ row.sharePct }}%
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { format, subDays } from "date-fns";
import {
  AlertCircle,
  BarChart2,
  BarChart3,
  Loader2,
  RefreshCw,
  TrendingUp,
} from "lucide-vue-next";
import { useI18n } from "../../i18n";

export type FetchCountersFn = (
  targetDate?: Date | string,
  signal?: AbortSignal
) => Promise<Record<string, number> | null>;

const props = defineProps<{
  fetchCounters: FetchCountersFn;
  todayCounters: Record<string, number>;
  isActive: boolean;
}>();

const { t } = useI18n();

const CACHE_STORAGE_KEY = "gingko_monitor_daily_counters_v1";
const MAX_STORED_DAYS = 30;
const FETCH_CONCURRENCY = 4;

// Curated high-contrast accessible palette for up to 10 counter series
const SERIES_PALETTE = [
  "#0D9488", // Teal
  "#2563EB", // Blue
  "#E11D48", // Rose
  "#D97706", // Amber
  "#7C3AED", // Violet
  "#059669", // Emerald
  "#0284C7", // Sky
  "#EA580C", // Orange
  "#4F46E5", // Indigo
  "#DB2777", // Pink
];

const rangeDays = ref<7 | 14>(7);
const chartMode = ref<"line" | "bar">("line");
const showTotalLine = ref<boolean>(true);
const hiddenSeries = ref<Set<string>>(new Set());
const highlightedSeries = ref<string | null>(null);
const hoveredIndex = ref<number | null>(null);

const dailyCountersMap = ref<Record<string, Record<string, number>>>({});
const isLoading = ref<boolean>(false);
const loadProgress = ref<{ done: number; total: number }>({ done: 0, total: 0 });
const errorMessage = ref<string>("");
const lastUpdatedAt = ref<number | null>(null);
const hasTriggeredInitialLoad = ref<boolean>(false);

const chartContainerRef = ref<HTMLElement | null>(null);
const measuredWidth = ref<number>(840);
let resizeObserver: ResizeObserver | null = null;
let activeAbortController: AbortController | null = null;

// SVG chart geometry
const svgWidth = computed(() => Math.max(340, measuredWidth.value));
const svgHeight = 300;
const padLeft = 56;
const padRight = 18;
const padTop = 18;
const padBottom = 32;
const plotWidth = computed(() => Math.max(120, svgWidth.value - padLeft - padRight));
const plotHeight = svgHeight - padTop - padBottom;

// ---------------------------------------------------------------------------
// LocalStorage Cache for Completed Past Days (Immutable Historical Counters)
// ---------------------------------------------------------------------------

function getTodayKey(): string {
  return format(new Date(), "yyyyMMdd");
}

function readPersistedCache(): Record<string, Record<string, number>> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const todayKey = getTodayKey();
    const clean: Record<string, Record<string, number>> = {};
    for (const [k, v] of Object.entries(parsed)) {
      // Only trust cached completed past days (strictly < today)
      if (/^\d{8}$/.test(k) && k < todayKey && v && typeof v === "object") {
        clean[k] = sanitizeCounterRecord(v as Record<string, unknown>);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writePersistedCache(map: Record<string, Record<string, number>>): void {
  try {
    if (typeof localStorage === "undefined") return;
    const todayKey = getTodayKey();
    const pastKeys = Object.keys(map)
      .filter((k) => /^\d{8}$/.test(k) && k < todayKey)
      .sort()
      .slice(-MAX_STORED_DAYS);
    const toStore: Record<string, Record<string, number>> = {};
    for (const k of pastKeys) {
      toStore[k] = map[k];
    }
    localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(toStore));
  } catch {
    // ignore storage quota errors
  }
}

function sanitizeCounterRecord(raw: Record<string, unknown> | null | undefined): Record<string, number> {
  const clean: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return clean;
  for (const [key, val] of Object.entries(raw)) {
    const num = typeof val === "number" ? val : Number(val);
    if (Number.isFinite(num) && num >= 0) {
      clean[key] = num;
    }
  }
  return clean;
}

// ---------------------------------------------------------------------------
// Date Range Construction & Data Fetching
// ---------------------------------------------------------------------------

const dateDescriptors = computed(() => {
  const now = new Date();
  const todayKey = format(now, "yyyyMMdd");
  const list: Array<{
    date: Date;
    dateKey: string;
    shortLabel: string;
    fullLabel: string;
    isToday: boolean;
  }> = [];
  for (let offset = rangeDays.value - 1; offset >= 0; offset--) {
    const d = subDays(now, offset);
    const dateKey = format(d, "yyyyMMdd");
    list.push({
      date: d,
      dateKey,
      shortLabel: format(d, "MMM d"),
      fullLabel: format(d, "EEE, MMM d, yyyy"),
      isToday: dateKey === todayKey,
    });
  }
  return list;
});

async function loadRangeData(forceRefresh = false): Promise<void> {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  const controller = new AbortController();
  activeAbortController = controller;

  // Hydrate cached past days on first run
  if (Object.keys(dailyCountersMap.value).length === 0) {
    const cached = readPersistedCache();
    if (Object.keys(cached).length > 0) {
      dailyCountersMap.value = { ...cached };
    }
  }

  const todayKey = getTodayKey();
  // Seed today immediately from live Monitor counters if already populated
  if (!forceRefresh && props.todayCounters && Object.keys(props.todayCounters).length > 0) {
    dailyCountersMap.value = {
      ...dailyCountersMap.value,
      [todayKey]: sanitizeCounterRecord(props.todayCounters),
    };
  }

  const targetKeys = dateDescriptors.value.map((d) => d.dateKey);
  const toFetch = targetKeys.filter((k) => {
    if (forceRefresh) return true;
    if (k === todayKey) return Object.keys(dailyCountersMap.value[k] || {}).length === 0;
    return !(k in dailyCountersMap.value);
  });

  if (toFetch.length === 0) {
    isLoading.value = false;
    errorMessage.value = "";
    lastUpdatedAt.value = Date.now();
    return;
  }

  isLoading.value = true;
  errorMessage.value = "";
  loadProgress.value = { done: 0, total: toFetch.length };

  let failedCount = 0;
  let cursor = 0;

  const worker = async () => {
    while (cursor < toFetch.length) {
      if (controller.signal.aborted) return;
      const dateKey = toFetch[cursor++];
      if (!dateKey) break;
      try {
        const res = await props.fetchCounters(dateKey, controller.signal);
        if (controller.signal.aborted) return;
        if (res !== null) {
          dailyCountersMap.value = {
            ...dailyCountersMap.value,
            [dateKey]: sanitizeCounterRecord(res),
          };
        } else {
          failedCount++;
        }
      } catch {
        if (controller.signal.aborted) return;
        failedCount++;
      } finally {
        if (!controller.signal.aborted) {
          loadProgress.value = {
            done: Math.min(loadProgress.value.total, loadProgress.value.done + 1),
            total: loadProgress.value.total,
          };
        }
      }
    }
  };

  try {
    const concurrency = Math.min(FETCH_CONCURRENCY, toFetch.length);
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (controller.signal.aborted) return;

    writePersistedCache(dailyCountersMap.value);
    lastUpdatedAt.value = Date.now();

    if (failedCount === toFetch.length && !hasAnyData.value) {
      errorMessage.value = t("monitor.inboundObjectsStats.networkErrorHint");
    }
  } finally {
    if (activeAbortController === controller) {
      isLoading.value = false;
      activeAbortController = null;
    }
  }
}

function setRangeDays(days: 7 | 14): void {
  if (rangeDays.value === days) return;
  rangeDays.value = days;
  hoveredIndex.value = null;
  void loadRangeData(false);
}

// ---------------------------------------------------------------------------
// Computed Series, Colors, KPI Metrics & SVG Paths
// ---------------------------------------------------------------------------

const seriesTotals = computed<Record<string, number>>(() => {
  const totals: Record<string, number> = {};
  for (const desc of dateDescriptors.value) {
    const rec = dailyCountersMap.value[desc.dateKey];
    if (!rec) continue;
    for (const [key, val] of Object.entries(rec)) {
      totals[key] = (totals[key] || 0) + (Number.isFinite(val) ? val : 0);
    }
  }
  return totals;
});

const seriesNames = computed<string[]>(() => {
  return Object.entries(seriesTotals.value)
    .filter(([, total]) => total > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);
});

const visibleSeriesNames = computed<string[]>(() =>
  seriesNames.value.filter((name) => !hiddenSeries.value.has(name))
);

const seriesColorMap = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  seriesNames.value.forEach((name, idx) => {
    map[name] = SERIES_PALETTE[idx % SERIES_PALETTE.length];
  });
  return map;
});

const dayPoints = computed(() => {
  const vis = visibleSeriesNames.value;
  return dateDescriptors.value.map((desc) => {
    const values = dailyCountersMap.value[desc.dateKey] || {};
    let visibleTotal = 0;
    for (const name of vis) {
      visibleTotal += values[name] || 0;
    }
    return {
      ...desc,
      values,
      visibleTotal,
    };
  });
});

const hasAnyData = computed(() => {
  return seriesNames.value.length > 0;
});

const kpiSummary = computed(() => {
  const pts = dayPoints.value;
  let periodTotal = 0;
  let daysWithData = 0;
  let peakValue = 0;
  let peakDateLabel = "";

  for (const pt of pts) {
    periodTotal += pt.visibleTotal;
    if (pt.visibleTotal > 0) daysWithData++;
    if (pt.visibleTotal >= peakValue && pt.visibleTotal > 0) {
      peakValue = pt.visibleTotal;
      peakDateLabel = pt.isToday ? t("monitor.inboundObjectsStats.todayShort") : pt.shortLabel;
    }
  }

  const dailyAverage = daysWithData > 0 ? Math.round(periodTotal / daysWithData) : 0;
  const todayPt = pts[pts.length - 1];
  const todayTotal = todayPt?.visibleTotal || 0;

  // Compare today against the average of completed past days (or overall avg if only today exists)
  const pastWithData = pts.slice(0, -1).filter((p) => p.visibleTotal > 0);
  const baselineAvg =
    pastWithData.length > 0
      ? pastWithData.reduce((acc, p) => acc + p.visibleTotal, 0) / pastWithData.length
      : dailyAverage;

  const todayVsAvgPct =
    baselineAvg > 0 ? ((todayTotal - baselineAvg) / baselineAvg) * 100 : null;

  return {
    periodTotal,
    daysWithData,
    dailyAverage,
    peakValue,
    peakDateLabel,
    todayTotal,
    todayVsAvgPct,
  };
});

const rangeSubtitle = computed(() => {
  const pts = dateDescriptors.value;
  if (pts.length === 0) return "";
  return `${pts[0].shortLabel} – ${pts[pts.length - 1].shortLabel}`;
});

const lastUpdatedLabel = computed(() => {
  if (!lastUpdatedAt.value) return "";
  return format(new Date(lastUpdatedAt.value), "HH:mm:ss");
});

// Nice Y-Axis Scale Calculation
const yMax = computed(() => {
  let maxVal = 0;
  if (chartMode.value === "bar" || (showTotalLine.value && seriesNames.value.length > 1)) {
    for (const pt of dayPoints.value) {
      if (pt.visibleTotal > maxVal) maxVal = pt.visibleTotal;
    }
  } else {
    for (const pt of dayPoints.value) {
      for (const name of visibleSeriesNames.value) {
        const v = pt.values[name] || 0;
        if (v > maxVal) maxVal = v;
      }
    }
  }
  if (maxVal <= 0) return 10;
  const rawStep = maxVal / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let niceNorm = 1;
  if (norm <= 1) niceNorm = 1;
  else if (norm <= 2) niceNorm = 2;
  else if (norm <= 2.5) niceNorm = 2.5;
  else if (norm <= 5) niceNorm = 5;
  else niceNorm = 10;
  const step = niceNorm * mag;
  return Math.ceil(maxVal / step) * step;
});

const yTicks = computed(() => {
  const max = yMax.value;
  return [0, max * 0.25, max * 0.5, max * 0.75, max];
});

function xScale(idx: number): number {
  const n = dayPoints.value.length;
  if (n <= 1) return padLeft + plotWidth.value / 2;
  return padLeft + (idx / (n - 1)) * plotWidth.value;
}

function yScale(val: number): number {
  const max = yMax.value || 1;
  const clamped = Math.max(0, Math.min(max, val));
  return padTop + plotHeight - (clamped / max) * plotHeight;
}

// Monotone cubic interpolation (Fritsch-Carlson) so curves are smooth and never dip below 0
function buildMonotonePath(points: Array<{ x: number; y: number }>): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (n === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }

  const dx: number[] = [];
  const dy: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1].x - points[i].x);
    dy.push(points[i + 1].y - points[i].y);
    slopes.push(dx[i] !== 0 ? dy[i] / dx[i] : 0);
  }

  const m = new Array<number>(n).fill(0);
  m[0] = slopes[0];
  m[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
  }

  // Enforce monotonicity constraints
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slopes[i]) < 1e-9) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / slopes[i];
      const b = m[i + 1] / slopes[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const tau = 3 / h;
        m[i] = tau * a * slopes[i];
        m[i + 1] = tau * b * slopes[i];
      }
    }
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  const baselineY = padTop + plotHeight;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const segDx = dx[i] / 3;
    const cp1x = p0.x + segDx;
    const cp1y = Math.min(baselineY, Math.max(padTop, p0.y + m[i] * segDx));
    const cp2x = p1.x - segDx;
    const cp2y = Math.min(baselineY, Math.max(padTop, p1.y - m[i + 1] * segDx));
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function buildAreaFromLine(linePath: string, points: Array<{ x: number; y: number }>): string {
  if (!linePath || points.length < 2) return "";
  const baselineY = (padTop + plotHeight).toFixed(1);
  const firstX = points[0].x.toFixed(1);
  const lastX = points[points.length - 1].x.toFixed(1);
  return `${linePath} L ${lastX} ${baselineY} L ${firstX} ${baselineY} Z`;
}

const seriesPaths = computed<Record<string, { line: string; area: string }>>(() => {
  const out: Record<string, { line: string; area: string }> = {};
  const pts = dayPoints.value;
  for (const name of visibleSeriesNames.value) {
    const coords = pts.map((pt, idx) => ({
      x: xScale(idx),
      y: yScale(pt.values[name] || 0),
    }));
    const line = buildMonotonePath(coords);
    out[name] = {
      line,
      area: buildAreaFromLine(line, coords),
    };
  }
  return out;
});

const totalLineCoords = computed(() =>
  dayPoints.value.map((pt, idx) => ({
    x: xScale(idx),
    y: yScale(pt.visibleTotal),
  }))
);

const totalLinePath = computed(() => buildMonotonePath(totalLineCoords.value));
const totalAreaPath = computed(() => buildAreaFromLine(totalLinePath.value, totalLineCoords.value));

// Stacked Bar Geometry
const barSlotWidth = computed(() => plotWidth.value / Math.max(1, dayPoints.value.length));
const barWidth = computed(() => Math.max(10, Math.min(44, barSlotWidth.value * 0.56)));

function barSlotX(idx: number): number {
  return padLeft + idx * barSlotWidth.value;
}

function barCenterX(idx: number): number {
  return barSlotX(idx) + barSlotWidth.value / 2;
}

const stackedBars = computed(() => {
  const vis = visibleSeriesNames.value;
  const baseline = padTop + plotHeight;
  return dayPoints.value.map((pt) => {
    let cumVal = 0;
    const segments: Array<{ name: string; y: number; height: number; isTop: boolean }> = [];
    for (const name of vis) {
      const val = pt.values[name] || 0;
      if (val <= 0) continue;
      const yBottom = yScale(cumVal);
      cumVal += val;
      const yTop = yScale(cumVal);
      const height = Math.max(1.5, yBottom - yTop);
      segments.push({
        name,
        y: Math.min(baseline - 1.5, yTop),
        height,
        isTop: false,
      });
    }
    if (segments.length > 0) {
      segments[segments.length - 1].isTop = true;
    }
    return {
      dateKey: pt.dateKey,
      segments,
    };
  });
});

function hitTargetRect(idx: number): { x: number; width: number } {
  const n = dayPoints.value.length;
  if (chartMode.value === "bar") {
    return { x: barSlotX(idx), width: barSlotWidth.value };
  }
  if (n <= 1) return { x: padLeft, width: plotWidth.value };
  const step = plotWidth.value / (n - 1);
  const cx = xScale(idx);
  const left = idx === 0 ? padLeft : cx - step / 2;
  const right = idx === n - 1 ? padLeft + plotWidth.value : cx + step / 2;
  return { x: left, width: Math.max(8, right - left) };
}

function shouldShowXLabel(idx: number): boolean {
  const n = dayPoints.value.length;
  if (n <= 7) return true;
  if (svgWidth.value >= 720) return true;
  // On compact viewports in 14-day mode, show every 2nd day plus the final day (Today)
  return idx === n - 1 || idx % 2 === 0;
}

// ---------------------------------------------------------------------------
// Tooltip & Interaction Helpers
// ---------------------------------------------------------------------------

const hoveredDay = computed(() => {
  if (hoveredIndex.value === null) return null;
  return dayPoints.value[hoveredIndex.value] || null;
});

const hoveredDayBreakdown = computed(() => {
  const day = hoveredDay.value;
  if (!day) return [];
  const total = day.visibleTotal;
  return visibleSeriesNames.value
    .map((name) => {
      const value = day.values[name] || 0;
      const sharePct = total > 0 ? ((value / total) * 100).toFixed(1) : "0.0";
      return { name, value, sharePct };
    })
    .sort((a, b) => b.value - a.value);
});

const tooltipPositionStyle = computed<Record<string, string>>(() => {
  if (hoveredIndex.value === null) return {};
  const anchorX =
    chartMode.value === "bar" ? barCenterX(hoveredIndex.value) : xScale(hoveredIndex.value);
  const tooltipW = 248;
  const preferRight = anchorX + 16 + tooltipW <= svgWidth.value;
  const leftPx = preferRight
    ? Math.min(svgWidth.value - tooltipW - 4, anchorX + 14)
    : Math.max(padLeft + 4, anchorX - tooltipW - 14);
  return {
    left: `${Math.round(leftPx)}px`,
  };
});

function toggleSeries(name: string): void {
  const next = new Set(hiddenSeries.value);
  if (next.has(name)) {
    next.delete(name);
  } else {
    // Keep at least one series visible so the chart never goes blank accidentally
    if (visibleSeriesNames.value.length <= 1) {
      next.clear();
    } else {
      next.add(name);
    }
  }
  hiddenSeries.value = next;
}

function resetSeriesSelection(): void {
  hiddenSeries.value = new Set();
}

function sanitizeId(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function formatFull(n: number): string {
  return Math.round(n).toLocaleString();
}

function formatCompact(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(0)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

// ---------------------------------------------------------------------------
// Lifecycle & Reactive Sync with Live Monitor Counters
// ---------------------------------------------------------------------------

// Keep today's bar/point synced live whenever Monitor's 30s fetchCounters() updates
watch(
  () => props.todayCounters,
  (next) => {
    if (!next || Object.keys(next).length === 0) return;
    const todayKey = getTodayKey();
    dailyCountersMap.value = {
      ...dailyCountersMap.value,
      [todayKey]: sanitizeCounterRecord(next),
    };
    if (lastUpdatedAt.value !== null) {
      lastUpdatedAt.value = Date.now();
    }
  },
  { deep: true }
);

// Lazy-load historical counters once Monitor tab becomes visible
watch(
  () => props.isActive,
  (active) => {
    if (active && !hasTriggeredInitialLoad.value) {
      hasTriggeredInitialLoad.value = true;
      void loadRangeData(false);
    }
  },
  { immediate: true }
);

function attachResizeObserver(): void {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  const el = chartContainerRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width > 0) measuredWidth.value = Math.round(rect.width);
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          measuredWidth.value = Math.round(entry.contentRect.width);
        }
      }
    });
    resizeObserver.observe(el);
  }
}

watch(chartContainerRef, () => {
  attachResizeObserver();
});

onMounted(() => {
  attachResizeObserver();
});

onUnmounted(() => {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
});
</script>
