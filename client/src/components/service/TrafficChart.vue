<script setup lang="ts">
import { computed, useId } from "vue";
import type { ChartPoint, ChartWindow } from "@satlink/shared";
import { axisScale, formatAmount, polylineRuns, slotX, timeTicks, yOf } from "../../lib/chart";
import { formatTime12 as formatTime } from "../../lib/format";
import { assertNever } from "../../lib/reading";
import {
  bucketTraffic,
  bucketUnit,
  errorsValue,
  markerFraction,
  requestsValue,
  SERVICE_RANGE_LABEL,
  type BucketErrors,
  type BucketRequests,
} from "../../lib/service";

// The service traffic plot (SATL-64, SATL-66), one plot as the design draws it: requests per
// minute as a line over a light area, 5xx as a red line, deploys as a vertical band, 180 px tall,
// ticks snapped to the clock and ending in "now". Requests are per minute and 5xx are per bucket,
// so the two do NOT share a scale: requests read on the left axis, 5xx on the right axis in the
// error colour, each titled with its unit, so neither line can be read against the other's numbers.
// A bucket with settled minutes and no requests sample is a shaded gap (both lines break); one not
// settled yet is blank; one with fewer minutes recorded than it holds is hatched and worded; one
// whose requests were measured and were all zero is a measured zero on the baseline (5xx is a
// subset of requests, so it is provably 0 too). Reported deploys are the reporter's claim.
const props = defineProps<{
  points: ChartPoint[];
  window: ChartWindow;
  reportedDeploys: string[];
}>();

const W = 600;
const H = 180;
const GRID = [0, 0.25, 0.5, 0.75, 1];

const hatchId = `hatch-${useId()}`;
const n = computed(() => props.points.length);
const slot = computed(() => W / n.value);
const buckets = computed(() => bucketTraffic(props.points, props.window));
const unit = computed(() => bucketUnit(props.window.bucketSeconds));
const rangeText = computed(() => SERVICE_RANGE_LABEL[props.window.range]);

const reqValues = computed(() => buckets.value.map((b) => requestsValue(b.requests)));
const errValues = computed(() => buckets.value.map((b) => errorsValue(b.errors)));
const reqScale = computed(() => axisScale(reqValues.value, 0.4));
const errScale = computed(() => axisScale(errValues.value, 4));

const geom = (max: number) => ({ w: W, h: H, min: 0, max, centered: true });

// The line is drawn at the clipped height for an outlier; the chevron and the peak label say so.
const clamp = (v: number | null, max: number) => (v === null ? null : Math.min(v, max));

const reqRuns = computed(() =>
  polylineRuns(
    reqValues.value.map((v) => clamp(v, reqScale.value.max)),
    geom(reqScale.value.max),
  ),
);
const errRuns = computed(() =>
  polylineRuns(
    errValues.value.map((v) => clamp(v, errScale.value.max)),
    geom(errScale.value.max),
  ),
);
// The area under each unbroken requests run, closed to the baseline.
const areas = computed(() =>
  reqRuns.value.map((run) => {
    const pts = run.split(" ");
    const x = (p: string | undefined) => (p ?? "0,0").split(",")[0];
    return `${x(pts[0])},${H - 2} ${run} ${x(pts.at(-1))},${H - 2}`;
  }),
);

// A requests hour above zero also gets a dot, so a quiet-but-live hour (a fraction of a request a
// minute) is never mistaken for the flat measured zero.
const reqDots = computed(() =>
  reqValues.value.flatMap((v, i) => {
    if (v === null || v === 0) return [];
    const p = `${slotX(i, n.value, geom(1)).toFixed(1)},${yOf(Math.min(v, reqScale.value.max), geom(reqScale.value.max)).toFixed(1)}`;
    return [{ i, points: `${p} ${p}` }];
  }),
);

// A count above zero also gets a dot (a zero-length round-capped segment), so one isolated hour of
// errors between two unknown hours is visible.
const errDots = computed(() =>
  errValues.value.flatMap((v, i) => {
    if (v === null || v === 0) return [];
    const p = `${slotX(i, n.value, geom(1)).toFixed(1)},${yOf(Math.min(v, errScale.value.max), geom(errScale.value.max)).toFixed(1)}`;
    return [{ i, count: v, points: `${p} ${p}` }];
  }),
);

const chevrons = (scale: { clipped: number[]; max: number }, series: "req" | "err") =>
  scale.clipped.map((i) => {
    const x = slotX(i, n.value, geom(1));
    return { i, series, d: `M${(x - 4).toFixed(1)},9 L${x.toFixed(1)},3 L${(x + 4).toFixed(1)},9` };
  });
const clips = computed(() => [
  ...chevrons(reqScale.value, "req"),
  ...chevrons(errScale.value, "err"),
]);

const gaps = computed(() =>
  buckets.value.flatMap((b, i) => (b.requests.kind === "gap" ? [i] : [])),
);
const pending = computed(() =>
  buckets.value.flatMap((b, i) => (b.requests.kind === "pending" ? [i] : [])),
);
const quiet = computed(() =>
  buckets.value.flatMap((b, i) =>
    b.requests.kind === "value" && b.requests.perMinute === 0 ? [i] : [],
  ),
);
// Fewer minutes recorded than the bucket's settled minutes: hatched, never scaled up.
const incomplete = computed(() =>
  buckets.value.flatMap((b, i) =>
    b.requests.kind === "value" && b.requests.minutes < b.requests.of ? [i] : [],
  ),
);

const marks = computed(() =>
  props.reportedDeploys.flatMap((at) => {
    const f = markerFraction(at, props.window);
    return f === null ? [] : [{ at, x: f * W }];
  }),
);

const round1 = (v: number) => Math.round(v * 10) / 10;
const errText = (e: BucketErrors): string => {
  switch (e.kind) {
    case "count":
      return `5xx ${e.count} / ${unit.value}`;
    case "none_no_requests":
      return `5xx 0 / ${unit.value} (no requests)`;
    case "not_recorded":
      return "5xx not recorded";
    case "no_data":
      return "5xx no data";
    case "pending":
      return "5xx not settled yet";
    default:
      return assertNever(e);
  }
};
// "11 of 15 minutes recorded" for an incomplete bucket; "so far" for a bucket still filling.
const coverageText = (r: BucketRequests, full: number): string => {
  switch (r.kind) {
    case "value":
      return r.minutes < r.of
        ? `${r.minutes} of ${r.of} minutes recorded`
        : r.of < full
          ? "so far"
          : "";
    case "gap":
    case "pending":
      return "";
    default:
      return assertNever(r);
  }
};
const reqText = (r: BucketRequests): string => {
  switch (r.kind) {
    case "value":
      return r.perMinute === 0
        ? "no requests"
        : `requests ${formatAmount(round1(r.perMinute))} / min`;
    case "gap":
      return "requests no data";
    case "pending":
      return "requests not settled yet";
    default:
      return assertNever(r);
  }
};
const reqCell = (r: BucketRequests): string => {
  switch (r.kind) {
    case "value":
      return r.perMinute === 0 ? "no requests" : `${formatAmount(round1(r.perMinute))} / min`;
    case "gap":
      return "no data";
    case "pending":
      return "not settled yet";
    default:
      return assertNever(r);
  }
};

const rows = computed(() =>
  buckets.value.map((b) => {
    const note = coverageText(b.requests, b.full);
    return {
      at: b.at,
      requests: note === "" ? reqCell(b.requests) : `${reqCell(b.requests)} (${note})`,
      errors: errText(b.errors).replace(/^5xx /, ""),
      title:
        `${formatTime(b.at)}: ${reqText(b.requests)}, ${errText(b.errors)}` +
        (note === "" ? "" : ` (${note})`),
    };
  }),
);

const peakText = (peak: number | null, unit: string) =>
  peak === null ? "no data" : `peak ${formatAmount(round1(peak))} ${unit}`;
const reqPeak = computed(() => peakText(reqScale.value.peak, "/ min"));
const errPeak = computed(() => peakText(errScale.value.peak, `/ ${unit.value}`));

// The text alternative: what a sighted reader gets from the shape, in words.
const summary = computed(() => {
  const lastReq = reqValues.value.filter((v) => v !== null).at(-1) ?? null;
  const lastErr = errValues.value.filter((v) => v !== null).at(-1) ?? null;
  const plural = (c: number, w: string) => `${c} ${w}${c === 1 ? "" : "s"}`;
  return (
    `Requests per minute and 5xx per ${unit.value}, last ${rangeText.value} in ${unit.value} buckets: ${reqPeak.value}, latest ${lastReq === null ? "no data" : `${formatAmount(round1(lastReq))} / min`}; ` +
    `5xx ${errPeak.value}, latest ${lastErr === null ? "no data" : `${formatAmount(round1(lastErr))} / ${unit.value}`}; ` +
    `${plural(gaps.value.length, "bucket")} with no data, ${plural(quiet.value.length, "bucket")} with no requests (measured zero), ` +
    `${plural(incomplete.value.length, "bucket")} with minutes missing, ${plural(pending.value.length, "bucket")} not settled yet.`
  );
});

const tickLabels = (max: number) =>
  GRID.filter((_, i) => i % 2 === 0).map((f) => ({ f, text: formatAmount(max * f) }));
const leftTicks = computed(() => tickLabels(reqScale.value.max));
const rightTicks = computed(() => tickLabels(errScale.value.max));
const labelTop = (f: number, max: number) => `${yOf(f * max, geom(max)) - 7}px`;

// Axis labels on clock marks (lib/chart.ts), then "now".
const ticks = computed(() =>
  timeTicks(props.window.range, props.window.from, props.window.to).map((t) => ({
    at: t.fraction * 100,
    text: t.text,
  })),
);
</script>

<template>
  <div class="chart">
    <div class="legend">
      <span><i class="sw line" />requests / min</span>
      <span><i class="sw err" />5xx / {{ unit }}</span>
      <span><i class="sw gap" />shaded (no data)</span>
      <span><i class="sw hatch" />hatched (minutes missing)</span>
      <span><i class="sw zero" />flat (no requests)</span>
      <span v-if="marks.length > 0"><i class="sw mark" />deploy</span>
    </div>
    <div class="plot">
      <div class="axis-title left">
        <span>requests / min</span>
        <span class="peak" data-peak="requests">{{ reqPeak }}</span>
      </div>
      <div class="axis-title right">
        <span>5xx / {{ unit }}</span>
        <span class="peak" data-peak="errors">{{ errPeak }}</span>
      </div>
      <div class="yaxis left" aria-hidden="true" data-axis="requests">
        <span v-for="t in leftTicks" :key="t.f" :style="{ top: labelTop(t.f, reqScale.max) }">{{
          t.text
        }}</span>
      </div>
      <svg
        role="img"
        :aria-label="summary"
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        width="100%"
        :height="H"
        fill="none"
      >
        <defs>
          <pattern
            :id="hatchId"
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="6" class="hatch-line" />
          </pattern>
        </defs>
        <line
          v-for="f in GRID"
          :key="f"
          class="grid"
          :class="{ base: f === 0 }"
          x1="0"
          :y1="yOf(f, { h: H, min: 0, max: 1 })"
          :x2="W"
          :y2="yOf(f, { h: H, min: 0, max: 1 })"
        />
        <rect
          v-for="i in gaps"
          :key="`g${i}`"
          class="gap"
          data-gap="true"
          :data-at="points[i]?.at"
          :x="i * slot"
          y="0"
          :width="slot"
          :height="H"
        />
        <rect
          v-for="i in incomplete"
          :key="`i${i}`"
          class="incomplete"
          data-incomplete="true"
          :data-at="points[i]?.at"
          :x="i * slot"
          y="0"
          :width="slot"
          :height="H"
          :fill="`url(#${hatchId})`"
        />
        <polygon v-for="(a, i) in areas" :key="`a${i}`" class="area" :points="a" />
        <polyline v-for="(run, i) in reqRuns" :key="`r${i}`" class="run req" :points="run" />
        <polyline v-for="(run, i) in errRuns" :key="`e${i}`" class="run err" :points="run" />
        <polyline
          v-for="d in reqDots"
          :key="`q${d.i}`"
          class="dot req"
          data-dot="req"
          :points="d.points"
        />
        <polyline
          v-for="d in errDots"
          :key="`d${d.i}`"
          class="dot err"
          :data-count="d.count"
          :points="d.points"
        />
        <path
          v-for="c in clips"
          :key="`c${c.series}${c.i}`"
          class="clip"
          :class="c.series"
          :data-clipped="c.series"
          :d="c.d"
        />
        <rect
          v-for="(r, i) in rows"
          :key="`h${i}`"
          class="hover"
          :x="i * slot"
          y="0"
          :width="slot"
          :height="H"
        >
          <title>{{ r.title }}</title>
        </rect>
        <template v-for="(m, mi) in marks" :key="`${m.at}-${mi}`">
          <rect class="band" :x="m.x - 3" y="0" width="6" :height="H">
            <title>reported deploy {{ formatTime(m.at) }} (a claim)</title>
          </rect>
          <line class="mark" data-basis="reported_claim" :x1="m.x" :x2="m.x" y1="0" :y2="H">
            <title>reported deploy {{ formatTime(m.at) }} (a claim)</title>
          </line>
        </template>
      </svg>
      <div class="yaxis right" aria-hidden="true" data-axis="errors">
        <span v-for="t in rightTicks" :key="t.f" :style="{ top: labelTop(t.f, errScale.max) }">{{
          t.text
        }}</span>
      </div>
      <div class="xaxis" aria-hidden="true">
        <span
          v-for="t in ticks"
          :key="t.at"
          :style="{ left: `${t.at}%` }"
          :class="{ first: t.at < 3 }"
          >{{ t.text }}</span
        >
        <span class="now">now</span>
      </div>
    </div>
    <details class="howto">
      <summary>How to read this</summary>
      <ul>
        <li>
          Requests (left axis, per minute) and 5xx (right axis, per {{ unit }}) have their own
          scales: read each line against its own axis, never against the other's numbers.
        </li>
        <li>shaded: no data for the {{ unit }} (no requests sample was taken).</li>
        <li>
          hatched: fewer minutes were recorded than the {{ unit }} holds; the numbers are from the
          minutes that were, not scaled up.
        </li>
        <li>
          blank: not settled yet. The newest five minutes are left out, because the collector has
          not stored them; "so far" marks a {{ unit }} that is still filling.
        </li>
        <li>flat: no requests (measured 0, so 5xx 0).</li>
        <li v-if="marks.length > 0">
          deploy: reported deploy (the reporter's claim, not observed; whole service, not per
          environment).
        </li>
      </ul>
    </details>
    <!-- The visually-hidden style is on this wrapper, not on the table: a table's caption is laid
         out outside the clipped table box in some engines and leaked onto the page (SATL-64). -->
    <div class="sr-only" data-sr-only>
      <table>
        <caption>
          Requests per minute and 5xx per
          {{
            unit
          }}, last
          {{
            rangeText
          }}, by
          {{
            unit
          }}
        </caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Requests / min</th>
            <th scope="col">5xx / {{ unit }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.at">
            <th scope="row">{{ formatTime(r.at) }}</th>
            <td>{{ r.requests }}</td>
            <td>{{ r.errors }}</td>
          </tr>
        </tbody>
      </table>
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
.sw.err {
  background: var(--state-bad);
}
.sw.gap {
  height: 10px;
  background: var(--track);
  outline: 1px dashed var(--text-faint);
  outline-offset: -1px;
}
.sw.hatch {
  height: 10px;
  background: repeating-linear-gradient(45deg, var(--text-faint) 0 1px, transparent 1px 4px);
  outline: 1px solid var(--text-faint);
  outline-offset: -1px;
}
.sw.zero {
  height: 1px;
  background: var(--text-muted);
}
.sw.mark {
  width: 10px;
  height: 10px;
  border-radius: 0;
  background: color-mix(in srgb, var(--state-info) 18%, transparent);
  outline: 1px solid var(--state-info);
  outline-offset: -1px;
}

.plot {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) 34px;
  grid-template-rows: auto 180px 20px;
  column-gap: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
}
.axis-title {
  grid-row: 1;
  display: flex;
  flex-direction: column;
  white-space: nowrap;
  font-family: var(--font-sans);
  font-size: 11px;
  padding-bottom: 4px;
}
.axis-title .peak {
  font-family: var(--font-mono);
  font-size: 12px;
}
.axis-title.right {
  align-items: flex-end;
}
.axis-title.left {
  grid-column: 1 / 3;
  color: var(--accent);
}
.axis-title.right {
  grid-column: 2 / 4;
  justify-self: end;
  color: var(--chip-bad-fg);
}
.yaxis {
  grid-row: 2;
  position: relative;
}
.yaxis span {
  position: absolute;
  line-height: 14px;
}
.yaxis.left {
  grid-column: 1;
  color: var(--accent);
  text-align: right;
}
.yaxis.left span {
  right: 0;
}
.yaxis.right {
  grid-column: 3;
  color: var(--chip-bad-fg);
}

svg {
  grid-row: 2;
  grid-column: 2;
  display: block;
  overflow: hidden;
}

.xaxis {
  grid-row: 3;
  grid-column: 2;
  position: relative;
  color: var(--text-faint);
  font-size: 10px;
}
.xaxis span {
  position: absolute;
  top: 4px;
  transform: translateX(-50%);
}
.xaxis span.first {
  transform: none;
}
.xaxis .now {
  right: 0;
  transform: none;
}

.grid {
  stroke: var(--border-faint);
  vector-effect: non-scaling-stroke;
}
.grid.base {
  stroke: var(--border);
}
/* The fill alone is 1.2:1 against the card, so the band also has a dashed edge (3:1 and up). */
.gap {
  fill: var(--track);
  stroke: var(--text-faint);
  stroke-dasharray: 3 3;
  vector-effect: non-scaling-stroke;
}
.hatch-line {
  stroke: var(--text-faint);
  stroke-width: 1;
}
.hover {
  fill: transparent;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  margin: -1px;
  padding: 0;
  border: 0;
  clip-path: inset(50%);
  white-space: nowrap;
}

.band {
  fill: var(--state-info);
  opacity: 0.18;
}
.mark {
  stroke: var(--state-info);
  stroke-width: 1;
  opacity: 0.7;
  vector-effect: non-scaling-stroke;
}
.area {
  fill: var(--accent-soft);
}
.run,
.dot {
  stroke-linejoin: round;
  stroke-linecap: round;
  vector-effect: non-scaling-stroke;
}
.run {
  stroke-width: 2;
}
.dot {
  stroke-width: 6;
}
.run.req {
  stroke: var(--accent);
}
.dot.req {
  stroke: var(--accent);
  stroke-width: 4;
}
.run.err,
.dot.err {
  stroke: var(--state-bad);
}
.clip {
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}
.clip.req {
  stroke: var(--accent);
}
.clip.err {
  stroke: var(--state-bad);
}

.howto {
  font-size: 12px;
  color: var(--text-muted);
}
.howto summary {
  cursor: pointer;
  font-weight: 600;
}
.howto ul {
  margin: 6px 0 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
