<script setup lang="ts">
import { computed } from "vue";
import type { ServiceHealthState } from "@satlink/shared";
import InfoTip from "./InfoTip.vue";
import { STATE_SPECS, type CellState } from "../lib/state-spec";

const props = defineProps<{ state: ServiceHealthState | CellState; note?: string }>();

// With a note the whole chip is the tooltip's trigger: one button, no second icon.
const spec = computed(() => STATE_SPECS[props.state]);
</script>

<template>
  <InfoTip
    v-if="note !== undefined"
    class="chip tipped"
    :class="[`tone-${spec.tone}`, { unknown: spec.unknown }]"
    :data-state="state"
  >
    <template #trigger>
      <span aria-hidden="true" class="glyph">{{ spec.glyph }}</span>
      <span>{{ spec.label }}</span>
    </template>
    {{ note }}
  </InfoTip>
  <span
    v-else
    class="chip"
    :class="[`tone-${spec.tone}`, { unknown: spec.unknown }]"
    :data-state="state"
  >
    <span aria-hidden="true" class="glyph">{{ spec.glyph }}</span>
    <span>{{ spec.label }}</span>
  </span>
</template>

<style scoped>
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: var(--radius-chip);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

/* The padding moves to the button, so the whole chip is the target. */
.tipped {
  padding: 0;
}

.tipped :deep(.trigger) {
  padding: 3px 9px;
  gap: 6px;
}

.glyph {
  font-weight: 700;
}

.unknown {
  outline: 1px dashed currentcolor;
  outline-offset: -2px;
}

.tone-ok {
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
}

.tone-warn {
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.tone-bad {
  background: var(--chip-bad-bg);
  color: var(--chip-bad-fg);
}

.tone-neutral {
  background: var(--chip-neutral-bg);
  color: var(--chip-neutral-fg);
}
</style>
