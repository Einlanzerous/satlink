<script setup lang="ts">
import type { ChipTone } from "../../lib/delivery";

// A state chip at one fixed width, so the values behind it line up down a column.
defineProps<{ label: string; tone: ChipTone }>();
</script>

<template>
  <span class="chip" :class="tone">{{ label }}</span>
</template>

<style scoped>
.chip {
  flex: 0 0 112px;
  width: 112px;
  text-align: center;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 0;
  border-radius: var(--radius-chip);
  white-space: nowrap;
}

/* The design's solid fills: each carries its own ink, so one pair serves light and dark. */
.ok {
  background: #00875f;
  color: #ffffff;
}

.bad {
  background: #c4141f;
  color: #ffffff;
}

.warn {
  background: #ffb000;
  color: #1a1000;
}

.info {
  background: var(--accent);
  color: var(--accent-solid-text);
}

.neutral {
  background: var(--chip-neutral-bg);
  color: var(--text);
}
</style>
