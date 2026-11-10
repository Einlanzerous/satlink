<script setup lang="ts">
import { computed } from "vue";
import { STATE_SPECS, type CellState } from "../lib/state-spec";

// One practices cell: a small square with the state's glyph. The glyph is hidden from assistive
// tech because the state's words are the accessible name (and the tooltip), so colour is never the
// only signal. `context` says which repo and practice the cell is.
const props = defineProps<{ state: CellState; context: string }>();

const spec = computed(() => STATE_SPECS[props.state]);
const words = computed(() => `${props.context}: ${spec.value.label}`);
</script>

<template>
  <span
    class="mark"
    :class="[`tone-${spec.tone}`, { unknown: spec.unknown }]"
    :data-state="state"
    role="img"
    :aria-label="words"
    :title="words"
  >
    <span aria-hidden="true">{{ spec.glyph }}</span>
  </span>
</template>

<style scoped>
.mark {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  font-weight: 700;
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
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
