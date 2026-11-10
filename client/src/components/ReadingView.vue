<script setup lang="ts" generic="T">
import { computed } from "vue";
import { formatTime } from "../lib/format";
import { describeReading, staleAsOf, type AnyReading } from "../lib/reading";
import StatusChip from "./StatusChip.vue";

// Draws one reading of any kind, honestly. The `value` slot draws a measurement; every other
// kind is drawn here and none of them can pass for a number, a zero or a healthy state.
// `compact` keeps the label and moves the explanation into a tooltip, for dense cells.
const props = defineProps<{ reading: AnyReading<T>; compact?: boolean }>();
defineSlots<{ value(props: { value: T }): unknown }>();

const text = computed(() => describeReading(props.reading));
// `unavailable` carries a null asOf when no run ended; a stale mark needs a moment to name.
const staleAt = computed(() => {
  const asOf = staleAsOf(props.reading);
  return asOf === null ? null : formatTime(asOf);
});
</script>

<template>
  <span class="reading" :data-kind="reading.kind" :class="{ stale: staleAt !== null }">
    <template v-if="reading.kind === 'value'">
      <slot name="value" :value="reading.value" />
    </template>
    <template v-else-if="reading.kind === 'unprobed'">
      <StatusChip state="unprobed" :title="text.detail" />
      <span v-if="!compact" class="detail">{{ text.detail }}</span>
    </template>
    <template v-else-if="reading.kind === 'not_wired' || reading.kind === 'unavailable'">
      <span class="label" :title="compact ? text.detail : undefined">{{ text.label }}</span>
      <span v-if="reading.kind === 'not_wired'" class="ticket">{{ reading.ticket }}</span>
      <span v-if="!compact" class="detail">{{ text.detail }}</span>
    </template>
    <span v-if="staleAt !== null" class="stale-mark">stale, as of {{ staleAt }}</span>
  </span>
</template>

<style scoped>
.reading {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  min-width: 0;
}

.label {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: var(--radius-chip);
  background: var(--chip-neutral-bg);
  color: var(--chip-neutral-fg);
  outline: 1px dashed currentcolor;
  outline-offset: -2px;
  white-space: nowrap;
}

.ticket {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.detail {
  font-size: 12px;
  color: var(--text-muted);
  flex-basis: 100%;
}

.stale-mark {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-chip);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
  white-space: nowrap;
}
</style>
