<script setup lang="ts">
import type { ActiveCount, PeopleMeasure, Reading } from "@satlink/shared";
import { MEASURE_APP, MEASURE_LABEL } from "../lib/people";
import ReadingView from "./ReadingView.vue";

// One app's count with its caption beside it on the baseline, like the other KPI tiles' units, so a
// bare number never stands alone and a reading with no value (unavailable, not wired) still says
// what it would have measured. `measure` is what this row is for; the server never mixes them up
// (Argosy's series is only ever `watching_now`).
// Aggregates only: no names.
defineProps<{ reading: Reading<ActiveCount>; measure: PeopleMeasure }>();
</script>

<template>
  <div class="people-count" :class="{ absent: reading.kind !== 'value' }" :data-measure="measure">
    <ReadingView :reading="reading">
      <template #value="{ value }">
        <span class="big">{{ value.count }}</span>
      </template>
    </ReadingView>
    <span class="caption">
      <span class="app">{{ MEASURE_APP[measure] }}:</span> {{ MEASURE_LABEL[measure] }}
    </span>
  </div>
</template>

<style scoped>
.people-count {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  min-width: 0;
}

.big {
  font-family: var(--font-mono);
  font-size: 34px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.caption {
  font-size: 13px;
  color: var(--text-muted);
}

/* With no number to sit beside, the caption heads the row so it stays next to the chip and its
   detail instead of floating past a full-width detail line. */
.absent .caption {
  order: -1;
  flex-basis: 100%;
}

.app {
  font-weight: 600;
}
</style>
