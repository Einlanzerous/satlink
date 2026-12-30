<script setup lang="ts">
import type { Tone } from "../../lib/alerts";

// A chip whose words carry the meaning: the tone is never the only signal. `unknown` draws the
// dashed edge the other boards use for "nothing was observed", so it is never read as a verdict.
defineProps<{ tone: Tone; label: string; unknown?: boolean }>();
</script>

<template>
  <span class="chip" :class="[tone, { unknown }]">{{ label }}</span>
</template>

<style scoped>
.chip {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  padding: 3px 8px;
  border-radius: var(--radius-chip);
  white-space: nowrap;
}

.ok {
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
}

.warn {
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.bad {
  background: var(--chip-bad-bg);
  color: var(--chip-bad-fg);
}

.neutral {
  background: var(--chip-neutral-bg);
  color: var(--chip-neutral-fg);
}

.unknown {
  outline: 1px dashed currentcolor;
  outline-offset: -2px;
}
</style>
