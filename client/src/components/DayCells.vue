<script setup lang="ts">
import { computed } from "vue";
import type { StatusCell } from "@satlink/shared";
import { formatTime } from "../lib/format";
import { assertNever } from "../lib/reading";

// One cell per hour. Only a probed `healthy` hour is green: a gap (no probe) and an unprobed
// hour have looks of their own, so a missing hour can never read as a good one.
const props = defineProps<{ cells: StatusCell[] }>();

function cellState(c: StatusCell): string {
  switch (c.kind) {
    case "value":
      return c.state;
    case "unprobed":
      return "unprobed";
    case "unavailable":
      return "no data";
    default:
      return assertNever(c);
  }
}

const summary = computed(() => {
  const counts = new Map<string, number>();
  for (const c of props.cells) counts.set(cellState(c), (counts.get(cellState(c)) ?? 0) + 1);
  return `Last ${props.cells.length} hours: ${[...counts].map(([s, n]) => `${n} ${s}`).join(", ")}`;
});
</script>

<template>
  <span class="cells" role="img" :aria-label="summary" :title="summary">
    <span
      v-for="c in cells"
      :key="c.hour"
      class="cell"
      :data-state="cellState(c)"
      :title="`${formatTime(c.hour)} ${cellState(c)}`"
    />
  </span>
</template>

<style scoped>
.cells {
  display: inline-flex;
  height: 18px;
  gap: 2px;
  align-items: flex-end;
}

.cell {
  width: 5px;
  height: 18px;
  border-radius: 2px;
  box-sizing: border-box;
}

.cell[data-state="healthy"] {
  background: var(--state-ok);
}

/* A failed hour is shorter as well as another colour: the two failures differ in height too. */
.cell[data-state="unhealthy"] {
  height: 8px;
  background: var(--state-bad);
}

.cell[data-state="unreachable"] {
  height: 12px;
  background: var(--state-warn);
}

/* Not green, not red, and not each other: an unprobed hour is a solid muted block (a run reads
   as one grey stretch), a gap is a hollow solid-outlined cell. Fill against outline is the shape
   signal, so colour is never the only one. Both use --text-faint, and the unprobed fill at 75% keeps 3:1 (WCAG 1.4.11) on the card and
   on a hovered row in both themes (test/contrast.test.ts). */
.cell[data-state="unprobed"] {
  background: color-mix(in srgb, var(--text-faint) 75%, transparent);
}

.cell[data-state="no data"] {
  border: 1px solid var(--text-faint);
}
</style>
