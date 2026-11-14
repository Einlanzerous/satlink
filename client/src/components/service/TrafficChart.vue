<script setup lang="ts">
import { computed } from "vue";
import type { TrafficPoint } from "@satlink/shared";
import { axisScale, formatAmount, polylineRuns, slotX, yOf } from "../../lib/chart";
import { formatTime } from "../../lib/format";
import { errorsValue, hourlyTraffic, markerFraction, type HourErrors } from "../../lib/service";

// The 24 h traffic plot (SATL-64), one plot as the design draws it: requests per minute as a line
// over a light area, 5xx as a red line, deploys as a vertical band, 180 px tall, ticks every six
// hours ending in "now". Requests are per minute and 5xx are per hour, so the two do NOT share a
// scale: requests read on the left axis, 5xx on the right axis in the error colour, each titled
// with its unit, so neither line can be read against the other's numbers.
// An hour with no requests sample is a shaded gap (both lines break); an hour whose requests were
// measured and were all zero is a measured zero on the baseline (5xx is a subset of requests, so it
// is provably 0 too). Reported deploys are the reporter's claim.
const props = defineProps<{ series: TrafficPoint[]; reportedDeploys: string[] }>();

const W = 600;
const H = 180;
const GRID = [0, 0.25, 0.5, 0.75, 1];

const n = computed(() => props.series.length);
const slot = computed(() => W / n.value);
const hours = computed(() => hourlyTraffic(props.series));

const reqValues = computed(() => hours.value.map((h) => h.requests));
const errValues = computed(() => hours.value.map((h) => errorsValue(h.errors)));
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

const gaps = computed(() => hours.value.flatMap((h, i) => (h.requests === null ? [i] : [])));
const quiet = computed(() => hours.value.flatMap((h, i) => (h.requests === 0 ? [i] : [])));

const marks = computed(() =>
  props.reportedDeploys.flatMap((at) => {
    const f = markerFraction(at, props.series);
    return f === null ? [] : [{ at, x: f * W }];
  }),
);

const round1 = (v: number) => Math.round(v * 10) / 10;
const errText = (e: HourErrors): string => {
  switch (e.kind) {
    case "count":
      return `5xx ${e.count} / hour`;
    case "none_no_requests":
      return "5xx 0 / hour (no requests)";
    case "not_recorded":
      return "5xx not recorded";
    case "no_data":
      return "5xx no data";
  }
};
const reqText = (r: number | null) =>
  r === null
    ? "requests no data"
    : r === 0
      ? "no requests"
      : `requests ${formatAmount(round1(r))} / min`;

const rows = computed(() =>
  hours.value.map((h) => ({
    hour: h.hour,
    requests:
      h.requests === null
        ? "no data"
        : h.requests === 0
          ? "no requests"
          : `${formatAmount(round1(h.requests))} / min`,
    errors: errText(h.errors).replace(/^5xx /, ""),
    title: `${formatTime(h.hour)}: ${reqText(h.requests)}, ${errText(h.errors)}`,
  })),
);

const peakText = (peak: number | null, unit: string) =>
  peak === null ? "no data" : `peak ${formatAmount(round1(peak))} ${unit}`;
const reqPeak = computed(() => peakText(reqScale.value.peak, "/ min"));
const errPeak = computed(() => peakText(errScale.value.peak, "/ hour"));

// The text alternative: what a sighted reader gets from the shape, in words.
const summary = computed(() => {
  const lastReq = reqValues.value.filter((v) => v !== null).at(-1) ?? null;
  const lastErr = errValues.value.filter((v) => v !== null).at(-1) ?? null;
  const plural = (c: number, w: string) => `${c} ${w}${c === 1 ? "" : "s"}`;
  return (
    `Requests per minute and 5xx per hour, hourly: ${reqPeak.value}, latest ${lastReq === null ? "no data" : `${formatAmount(round1(lastReq))} / min`}; ` +
    `5xx ${errPeak.value}, latest ${lastErr === null ? "no data" : `${formatAmount(round1(lastErr))} / hour`}; ` +
    `${plural(gaps.value.length, "hour")} with no data, ${plural(quiet.value.length, "hour")} with no requests (measured zero).`
  );
});

const tickLabels = (max: number) =>
  GRID.filter((_, i) => i % 2 === 0).map((f) => ({ f, text: formatAmount(max * f) }));
const leftTicks = computed(() => tickLabels(reqScale.value.max));
const rightTicks = computed(() => tickLabels(errScale.value.max));
const labelTop = (f: number, max: number) => `${yOf(f * max, geom(max)) - 7}px`;

// "02:00" is "02h": five characters collide at 360 px, three do not.
const tickLabel = (t: string) => (t.endsWith(":00") ? `${t.slice(0, -3)}h` : t);

// Axis labels at the start of every sixth hour, then "now".
const ticks = computed(() =>
  props.series.flatMap((p, i) =>
    i % 6 === 0
      ? [
          {
            at: (i / n.value) * 100,
            text: tickLabel(formatTime(p.hour).replace(/^\d+ \w+ /, "")),
          },
        ]
      : [],
  ),
);
</script>

<template>
  <div class="chart">
    <div class="legend">
      <span><i class="sw line" />requests / min</span>
      <span><i class="sw err" />5xx / hour</span>
      <span><i class="sw gap" />shaded (no data)</span>
      <span><i class="sw zero" />flat (no requests)</span>
      <span v-if="marks.length > 0"><i class="sw mark" />deploy</span>
    </div>
    <div class="plot">
      <div class="axis-title left">
        <span>requests / min</span>
        <span class="peak" data-peak="requests">{{ reqPeak }}</span>
      </div>
      <div class="axis-title right">
        <span>5xx / hour</span>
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
          :data-hour="series[i]?.hour"
          :x="i * slot"
          y="0"
          :width="slot"
          :height="H"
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
          :class="{ first: t.at === 0 }"
          >{{ t.text }}</span
        >
        <span class="now">now</span>
      </div>
    </div>
    <details class="howto">
      <summary>How to read this</summary>
      <ul>
        <li>
          Requests (left axis, per minute) and 5xx (right axis, per hour) have their own scales:
          read each line against its own axis, never against the other's numbers.
        </li>
        <li>shaded: no data for the hour (no requests sample was taken).</li>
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
          Requests per minute and 5xx per hour, by hour
        </caption>
        <thead>
          <tr>
            <th scope="col">Hour</th>
            <th scope="col">Requests / min</th>
            <th scope="col">5xx / hour</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.hour">
            <th scope="row">{{ formatTime(r.hour) }}</th>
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
