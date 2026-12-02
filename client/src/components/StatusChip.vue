<script setup lang="ts">
import { computed } from "vue";
import type { ServiceHealthState } from "@satlink/shared";
import InfoTip from "./InfoTip.vue";
import { STATE_SPECS, type CellState } from "../lib/state-spec";

const props = defineProps<{ state: ServiceHealthState | CellState; note?: string }>();

const spec = computed(() => STATE_SPECS[props.state]);
</script>

<template>
  <span class="chip" :class="[`tone-${spec.tone}`, { unknown: spec.unknown }]" :data-state="state">
    <!-- With a note the glyph is the tooltip's trigger: no second icon beside the chip. -->
    <InfoTip v-if="note !== undefined" :label="`About ${spec.label}`" :glyph="spec.glyph">{{
      note
    }}</InfoTip>
    <span v-else aria-hidden="true" class="glyph">{{ spec.glyph }}</span>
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
