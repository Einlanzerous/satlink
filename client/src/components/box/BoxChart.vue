<script setup lang="ts">
import { computed } from "vue";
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
}>();

const W = 600;
const H = 90;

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
    <figcaption>
      <span>{{ ago }}</span>
      <span>top of chart {{ topLabel }}</span>
      <span>now</span>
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

svg {
  display: block;
  width: 100%;
  height: 96px;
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
