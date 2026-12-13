<script setup lang="ts">
import { computed, ref } from "vue";
import type { ChartTone } from "../../lib/box-page";
import { polylineRuns, slotX, yOf } from "../../lib/chart";

// A line over time. `null` is a gap: the line breaks there. The shaded left part is the time
// before anything was collected, which is not the same as a gap.
const props = defineProps<{
  lines: Array<{ key: string; tone: ChartTone; values: Array<number | null> }>;
  /** The value at the top of the chart; the bottom is 0. */
  top: number;
  topLabel: string;
  ago: string;
  /** Share of the width, from the left, with no history yet. */
  empty: number;
  /** Fill under the line; only for a single series. */
  area?: boolean;
  label: string;
  /** One per bucket: the time written under the chart while that bucket is pointed at. */
  times: string[];
  /** What the pointed bucket says, a row for each line. */
  readout: (index: number) => Array<{ key: string; tone: ChartTone; text: string }>;
}>();

const W = 600;
const H = 90;

// The bucket under the pointer, or picked with the arrow keys.
const picked = ref<number | null>(null);
const count = computed(() => props.times.length);
const clamp = (i: number) => Math.min(count.value - 1, Math.max(0, i));

function point(event: PointerEvent): void {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  if (box.width <= 0 || count.value === 0) return;
  picked.value = clamp(Math.floor(((event.clientX - box.left) / box.width) * count.value));
}

function step(by: number): void {
  if (count.value === 0) return;
  picked.value = clamp((picked.value ?? count.value) + by);
}

const cursor = computed(() => {
  const index = picked.value;
  if (index === null || index >= count.value) return null;
  const share = (index + 0.5) / count.value;
  const opts = { w: W, h: H, min: 0, max: props.top, centered: true };
  return {
    index,
    time: props.times[index],
    // A label is anchored by the same share of its own width, so it never leaves the chart.
    at: { left: `${share * 100}%`, transform: `translateX(-${share * 100}%)` },
    left: `${share * 100}%`,
    rows: props.readout(index),
    dots: props.lines.flatMap((line) => {
      const v = line.values[index] ?? null;
      return v === null
        ? []
        : [{ key: line.key, tone: line.tone, top: `${(yOf(v, opts) / H) * 100}%` }];
    }),
  };
});

const drawn = computed(() =>
  props.lines.map((line) => {
    const opts = { w: W, h: H, min: 0, max: props.top, centered: true };
    const runs = polylineRuns(line.values, opts);
    // Each run's area closes down to the baseline under its own first and last point.
    const areas = runs.map((run) => {
      const points = run.split(" ");
      const x = (p: string | undefined) => p?.split(",")[0] ?? "0";
      return `${x(points[0])},${H} ${run} ${x(points[points.length - 1])},${H}`;
    });
    // A value on its own has no length to see, so it is widened to its slot.
    const half = W / line.values.length / 2;
    const lone = line.values.flatMap((v, i) => {
      if (v === null || (line.values[i - 1] ?? null) !== null) return [];
      if ((line.values[i + 1] ?? null) !== null) return [];
      const x = slotX(i, line.values.length, opts);
      return [{ x1: x - half, x2: x + half, y: yOf(v, opts) }];
    });
    return { ...line, runs, areas, lone };
  }),
);
</script>

<template>
  <figure>
    <div
      class="plot"
      tabindex="0"
      role="group"
      :aria-label="`${label}. Arrow keys read each point.`"
      @pointermove="point"
      @pointerdown="point"
      @pointerleave="picked = null"
      @blur="picked = null"
      @keydown.left.prevent="step(-1)"
      @keydown.right.prevent="step(1)"
      @keydown.esc="picked = null"
    >
      <svg role="img" :aria-label="label" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none">
        <rect v-if="empty > 0" class="empty" x="0" y="0" :width="empty * W" :height="H" />
        <g v-for="line in drawn" :key="line.key" :class="`tone-${line.tone}`">
          <template v-if="area">
            <polygon v-for="(points, i) in line.areas" :key="i" class="area" :points="points" />
          </template>
          <polyline v-for="(points, i) in line.runs" :key="i" class="line" :points="points" />
          <line
            v-for="dot in line.lone"
            :key="dot.x1"
            class="line"
            :x1="dot.x1"
            :x2="dot.x2"
            :y1="dot.y"
            :y2="dot.y"
          />
        </g>
      </svg>
      <template v-if="cursor !== null">
        <span class="cursor" :style="{ left: cursor.left }" />
        <span
          v-for="dot in cursor.dots"
          :key="dot.key"
          class="dot"
          :class="`tone-${dot.tone}`"
          :style="{ left: cursor.left, top: dot.top }"
        />
        <span class="readout" role="status" :style="cursor.at">
          <span v-for="row in cursor.rows" :key="row.key" :class="`tone-${row.tone}`">{{
            row.text
          }}</span>
        </span>
      </template>
    </div>
    <figcaption v-if="cursor === null">
      <span>{{ ago }}</span>
      <span>top of chart {{ topLabel }}</span>
      <span>now</span>
    </figcaption>
    <figcaption v-else class="picked">
      <time :style="cursor.at" :data-share="cursor.left">{{ cursor.time }}</time>
    </figcaption>
  </figure>
</template>

<style scoped>
figure {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.plot {
  position: relative;
  cursor: crosshair;
  touch-action: pan-y;
}

.cursor {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--border-strong);
  pointer-events: none;
}

.dot {
  position: absolute;
  width: 7px;
  height: 7px;
  margin: -3.5px 0 0 -3.5px;
  border-radius: 50%;
  background: currentColor;
  pointer-events: none;
}

.readout {
  position: absolute;
  top: 0;
  display: flex;
  flex-direction: column;
  padding: 4px 8px;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  pointer-events: none;
}

/* The pointed time sits under the cursor, in a caption as tall as the resting one. */
figcaption.picked {
  display: block;
  position: relative;
  height: 1.5em;
}

figcaption.picked time {
  position: absolute;
  color: var(--text);
  white-space: nowrap;
}

svg {
  display: block;
  width: 100%;
  height: 120px;
  border-bottom: 1px solid var(--border);
}

.empty {
  fill: var(--track);
  opacity: 0.6;
}

.line {
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}

.area {
  fill: currentColor;
  opacity: 0.14;
}

.tone-accent {
  color: var(--accent);
}

.tone-bad {
  color: var(--state-bad);
}

.tone-info {
  color: var(--state-info);
}

figcaption {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}
</style>
