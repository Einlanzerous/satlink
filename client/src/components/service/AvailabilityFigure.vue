<script setup lang="ts">
import { computed } from "vue";
import type { AvailabilityValue } from "@satlink/shared";
import { describeAvailability } from "../../lib/service";

// A percentage appears only when the API returned one (`percent`); the other two results say what
// was seen instead, so a sliver of data can never read as a week of uptime.
const props = defineProps<{ value: AvailabilityValue; small?: boolean }>();
const text = computed(() => describeAvailability(props.value));
</script>

<template>
  <span v-if="text.percent !== null" class="figure" :class="{ small }">
    <span class="big">{{ text.percent }}</span
    ><span class="unit">%</span>
  </span>
  <span class="note" :data-result="value.result">{{ text.note }}</span>
</template>

<style scoped>
.figure {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.big {
  font-family: var(--font-mono);
  font-size: 30px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.small {
  gap: 1px;
}

.small .big {
  font-size: 13px;
  letter-spacing: normal;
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
