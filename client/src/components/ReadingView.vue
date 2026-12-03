<script setup lang="ts" generic="T">
import { computed } from "vue";
import { formatTime } from "../lib/format";
import { describeReading, staleAsOf, type AnyReading } from "../lib/reading";
import InfoTip from "./InfoTip.vue";
import StatusChip from "./StatusChip.vue";

// Draws one reading of any kind, honestly. The `value` slot draws a measurement; every other
// kind is drawn here and none of them can pass for a number, a zero or a healthy state.
// `compact` keeps the label and moves the explanation into the same InfoTip an unprobed chip uses
// (hover, focus, tap), for dense cells and every table; an unprobed reading always does, since its
// one sentence is the same on every row. Without it the sentence is printed, where a card has room
// and an operator should not have to ask for it.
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
      <!-- The sentence lives in the tooltip on every surface, so an unprobed row is as tall as a
           probed one; the label stays visible and the note is reachable by focus and touch. -->
      <span class="unprobed">
        <StatusChip state="unprobed" :note="text.detail" />
      </span>
    </template>
    <template v-else-if="reading.kind === 'not_wired' || reading.kind === 'unavailable'">
      <span v-if="compact" class="tip">
        <InfoTip>
          <template #trigger
            ><span class="label">{{ text.label }}</span></template
          >
          {{ text.detail }}
        </InfoTip>
      </span>
      <span v-else class="label">{{ text.label }}</span>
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

/* The note is placed against the nearest positioned ancestor (InfoTip), so this is the anchor; its
   width would be the label's, so the note gets the window's instead. */
.unprobed,
.tip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.unprobed :deep(.note),
.tip :deep(.note) {
  max-width: min(52ch, calc(100vw - 48px));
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
