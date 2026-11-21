<script setup lang="ts">
import type { ActiveCount, PeopleMeasure, Reading } from "@satlink/shared";
import { MEASURE_APP, MEASURE_LABEL } from "../lib/people";
import ReadingView from "./ReadingView.vue";

// One app's count with its caption beneath, so a bare number never stands alone and a reading with
// no value (unavailable, not wired) still says what it would have measured. `measure` is what this
// row is for; the server never mixes them up (Argosy's series is only ever `watching_now`).
// Aggregates only: no names.
defineProps<{ reading: Reading<ActiveCount>; measure: PeopleMeasure }>();
</script>

<template>
  <div class="people-count" :data-measure="measure">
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
  flex-direction: column;
  gap: 2px;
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

.app {
  font-weight: 600;
}
</style>
