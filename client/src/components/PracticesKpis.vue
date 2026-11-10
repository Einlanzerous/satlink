<script setup lang="ts">
import { computed } from "vue";
import type { PracticesKpis } from "@satlink/shared";
import { trendView } from "../lib/practices";
import KpiTile from "./KpiTile.vue";

// `biggestGap` ranks by known `missing` cells alone, so the unreadable count of its column (and of
// the whole scan when there is no gap) is said beside it: an unknown is not a zero.
const props = defineProps<{
  kpis: PracticesKpis;
  /** Unreadable cells per practice id (from the columns). */
  unreadableByColumn: Record<string, number>;
}>();

const covered = computed(() => props.kpis.fullyCovered);
const gap = computed(() => props.kpis.biggestGap);
const trend = computed(() => trendView(props.kpis.coverageTrend));

const coveredNote = computed(() => {
  const parts = ["every applicable practice present"];
  if (covered.value.undetermined > 0)
    parts.push(`${covered.value.undetermined} undetermined (unreadable cells)`);
  if (covered.value.excludedColumns.length > 0)
    parts.push(`${covered.value.excludedColumns.join(", ")} left out (not defined yet)`);
  return parts.join("; ");
});

const gapNote = computed(() => {
  const g = gap.value;
  if (g.kind === "none") {
    const n = props.kpis.unreadableCells;
    return n > 0
      ? `nothing is known to be missing; ${n} unreadable cells could hide one`
      : "no defined practice is missing anywhere";
  }
  const unreadable = props.unreadableByColumn[g.practice] ?? 0;
  return unreadable > 0
    ? `${g.column} is missing; ${unreadable} more unreadable there, not counted`
    : `${g.column} is missing`;
});
</script>

<template>
  <section class="kpis" aria-label="Summary">
    <KpiTile label="Fully covered">
      <span class="row"
        ><span class="big">{{ covered.count }}</span
        ><span class="unit">of {{ covered.of }} repos</span></span
      >
      <span class="note">{{ coveredNote }}</span>
    </KpiTile>

    <KpiTile label="Biggest gap">
      <span class="row">
        <template v-if="gap.kind === 'gap'"
          ><span class="big">{{ gap.repos }}</span
          ><span class="unit">repos</span></template
        >
        <span v-else class="big text">None</span>
      </span>
      <span class="note">{{ gapNote }}</span>
    </KpiTile>

    <KpiTile label="Stale cells">
      <span class="row"
        ><span class="big">{{ kpis.staleCells }}</span
        ><span class="unit">cells</span></span
      >
      <span class="note"
        >present but stale or misconfigured<template v-if="kpis.unreadableCells > 0"
          >; {{ kpis.unreadableCells }} unreadable, not counted here</template
        ></span
      >
    </KpiTile>

    <KpiTile label="Coverage trend">
      <span class="row">
        <template v-if="trend.value !== null"
          ><span class="big">{{ trend.value }}</span
          ><span class="unit">pts / 30 d</span></template
        >
        <span v-else class="big text">No trend yet</span>
      </span>
      <span class="note">{{ trend.note }}</span>
    </KpiTile>
  </section>
</template>

<style scoped>
.kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

@media (max-width: 1100px) {
  .kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 520px) {
  .kpis {
    grid-template-columns: minmax(0, 1fr);
  }
}

.row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.big {
  font-family: var(--font-mono);
  font-size: 30px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

/* A word, not a measurement: smaller, so it does not read as a figure. */
.big.text {
  font-family: var(--font-sans);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: 0;
}

.unit {
  font-size: 13px;
  color: var(--text-muted);
}

.note {
  font-size: 12px;
  color: var(--text-muted);
}
</style>
