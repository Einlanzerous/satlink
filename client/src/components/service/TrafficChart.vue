<script setup lang="ts">
import { computed } from "vue";
import type { TrafficPoint } from "@satlink/shared";
import { polylineRuns, slotX, yOf } from "../../lib/chart";
import { formatTime } from "../../lib/format";
import { hourlyValues, markerFraction, type HourMetric } from "../../lib/service";

// The 24 h traffic charts in plain SVG: requests per minute and worst p95 as lines, 5xx per hour
// as bars. An hour with no sample is a shaded gap in every panel (the line breaks, no bar), never
// a point at 0; a measured 0 is a point on the baseline or a hairline tick, so the two differ.
// Reported deploys are vertical marks labelled as the reporter's claim.
const props = defineProps<{ series: TrafficPoint[]; reportedDeploys: string[] }>();

const W = 480;
const H = 72;
const MIN_BAR = 2;

interface Panel {
  metric: HourMetric;
  title: string;
  unit: string;
  bars: boolean;
}
const PANELS: Panel[] = [
  { metric: "requestRate", title: "Requests", unit: "/ min", bars: false },
  { metric: "p95", title: "p95 latency", unit: "ms", bars: false },
  { metric: "errors5xx", title: "5xx responses", unit: "/ hour", bars: true },
];

const n = computed(() => props.series.length);
const slot = computed(() => W / n.value);

const panels = computed(() =>
  PANELS.map((panel) => {
    const values = hourlyValues(props.series, panel.metric);
    const known = values.filter((v): v is number => v !== null);
    const max = known.length === 0 ? 0 : Math.max(...known);
    const opts = { w: W, h: H, min: 0, max, centered: true };
    const latest = known.at(-1) ?? null;
    const gaps = values.flatMap((v, i) => (v === null ? [i] : []));
    return {
      ...panel,
      // The text alternative: what a sighted reader gets from the shape, in words.
      summary:
        known.length === 0
          ? `${panel.title}: no data in the window.`
          : `${panel.title}, hourly: peak ${Math.round(max * 10) / 10} ${panel.unit}, latest ${Math.round((latest ?? 0) * 10) / 10} ${panel.unit}, ${gaps.length} ${gaps.length === 1 ? "hour" : "hours"} with no data.`,
      rows: values.map((v, i) => ({
        hour: props.series[i]?.hour ?? "",
        text: v === null ? "no data" : `${Math.round(v * 10) / 10} ${panel.unit}`,
      })),
      peak: known.length === 0 ? null : Math.round(max * 10) / 10,
      gaps,
      runs: panel.bars ? [] : polylineRuns(values, opts),
      bars: panel.bars
        ? values.flatMap((v, i) =>
            v === null
              ? []
              : [
                  {
                    i,
                    count: v,
                    x: slotX(i, n.value, opts) - slot.value * 0.3,
                    // A measured 0 keeps a hairline so it is distinguishable from a gap, and any
                    // real count at least MIN_BAR so a 1 beside a peak of 1000 is still visible.
                    y: v === 0 ? H - 3 : H - 2 - Math.max(MIN_BAR, H - 2 - yOf(v, opts)),
                    h: v === 0 ? 1 : Math.max(MIN_BAR, H - 2 - yOf(v, opts)),
                  },
                ],
          )
        : [],
    };
  }),
);

const marks = computed(() =>
  props.reportedDeploys.flatMap((at) => {
    const f = markerFraction(at, props.series);
    return f === null ? [] : [{ at, x: f * W }];
  }),
);

// Axis labels at the start of every sixth hour, then "now".
const ticks = computed(() =>
  props.series.flatMap((p, i) =>
    i % 6 === 0 ? [formatTime(p.hour).replace(/^\d+ \w+ /, "")] : [],
  ),
);
</script>

<template>
  <div class="chart">
    <div class="legend">
      <span><i class="sw line" />requests / min</span>
      <span><i class="sw p95" />p95 ms</span>
      <span><i class="sw err" />5xx</span>
      <span><i class="sw gap" />shaded: no data for the hour</span>
      <span v-if="marks.length > 0"
        ><i class="sw mark" />reported deploy (the reporter's claim, not observed; whole service,
        not per environment)</span
      >
    </div>
    <div v-for="p in panels" :key="p.metric" class="panel" :data-panel="p.metric">
      <div class="head">
        <span class="title">{{ p.title }}</span>
        <span class="peak">
          <template v-if="p.peak !== null">peak {{ p.peak }} {{ p.unit }}</template>
          <template v-else>no data in the window</template>
        </span>
      </div>
      <svg
        role="img"
        :aria-label="p.summary"
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        width="100%"
        :height="H"
        fill="none"
      >
        <desc>{{ p.summary }}</desc>
        <line :x1="0" :y1="H - 1" :x2="W" :y2="H - 1" class="base" />
        <rect
          v-for="i in p.gaps"
          :key="`g${i}`"
          class="gap"
          data-gap="true"
          :data-hour="series[i]?.hour"
          :x="i * slot"
          y="0"
          :width="slot"
          :height="H"
        />
        <line
          v-for="m in marks"
          :key="m.at"
          class="mark"
          data-basis="reported_claim"
          :x1="m.x"
          :x2="m.x"
          y1="0"
          :y2="H"
        >
          <title>reported deploy {{ formatTime(m.at) }} (a claim)</title>
        </line>
        <polyline
          v-for="(run, i) in p.runs"
          :key="`r${i}`"
          class="run"
          :class="p.metric"
          :points="run"
        />
        <rect
          v-for="b in p.bars"
          :key="`b${b.i}`"
          class="bar"
          :data-count="b.count"
          :x="b.x"
          :y="b.y"
          :width="slot * 0.6"
          :height="b.h"
        />
      </svg>
      <table class="sr-only">
        <caption>
          {{
            p.title
          }}
          by hour
        </caption>
        <tbody>
          <tr v-for="r in p.rows" :key="r.hour">
            <th scope="row">{{ formatTime(r.hour) }}</th>
            <td>{{ r.text }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="axis" aria-hidden="true">
      <span v-for="t in ticks" :key="t">{{ t }}</span>
      <span>now</span>
    </div>
  </div>
</template>

<style scoped>
.chart {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  min-width: 0;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 12px;
  color: var(--text-muted);
}

.sw {
  display: inline-block;
  width: 10px;
  height: 3px;
  margin-right: 6px;
  border-radius: 2px;
  vertical-align: middle;
}
.sw.line {
  background: var(--accent);
}
.sw.p95 {
  background: var(--text-muted);
}
.sw.err {
  height: 10px;
  background: var(--state-bad);
}
.sw.gap {
  height: 10px;
  background: var(--track);
  outline: 1px dashed var(--text-faint);
  outline-offset: -1px;
}
.sw.mark {
  width: 3px;
  height: 12px;
  background: var(--state-info);
}

.head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.title {
  font-weight: 600;
}
.peak {
  font-family: var(--font-mono);
}

svg {
  display: block;
  overflow: hidden;
}

.base {
  stroke: var(--border);
  vector-effect: non-scaling-stroke;
}
/* The fill alone is 1.2:1 against the card, so the band also has a dashed edge (3:1 and up). */
.gap {
  fill: var(--track);
  stroke: var(--text-faint);
  stroke-dasharray: 3 3;
  vector-effect: non-scaling-stroke;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.mark {
  stroke: var(--state-info);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}
.run {
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-linecap: round;
  vector-effect: non-scaling-stroke;
}
.run.requestRate {
  stroke: var(--accent);
}
.run.p95 {
  stroke: var(--text-muted);
}
.bar {
  fill: var(--state-bad);
}

.axis {
  display: flex;
  justify-content: space-between;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-faint);
}
</style>
