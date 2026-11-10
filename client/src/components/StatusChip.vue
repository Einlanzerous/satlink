<script setup lang="ts">
import { computed } from "vue";
import type { PracticeCellState, ServiceHealthState } from "@satlink/shared";

type Tone = "ok" | "warn" | "bad" | "neutral";
interface Spec {
  tone: Tone;
  glyph: string;
  label: string;
  unknown?: true;
}

// The mark is never the only signal: each state has its own glyph and label as
// well as a colour. Glyphs and tones for the practice states are the design's
// legend; the health states follow the same four tones. Unreachable is amber
// and unprobed/unreadable are neutral with a dashed edge: none of them may read
// as healthy or present, and none claims a failure we did not observe.
const STATES: Record<ServiceHealthState | PracticeCellState, Spec> = {
  healthy: { tone: "ok", glyph: "✓", label: "Healthy" },
  unhealthy: { tone: "bad", glyph: "✕", label: "Unhealthy" },
  unreachable: { tone: "warn", glyph: "!", label: "Unreachable" },
  unprobed: { tone: "neutral", glyph: "?", label: "Unprobed", unknown: true },
  present: { tone: "ok", glyph: "✓", label: "Present" },
  stale: { tone: "warn", glyph: "!", label: "Stale" },
  missing: { tone: "bad", glyph: "✕", label: "Missing" },
  not_applicable: { tone: "neutral", glyph: "–", label: "Not applicable" },
  unreadable: { tone: "neutral", glyph: "?", label: "Unreadable", unknown: true },
};

const props = defineProps<{ state: ServiceHealthState | PracticeCellState }>();

const spec = computed(() => STATES[props.state]);
</script>

<template>
  <span class="chip" :class="[`tone-${spec.tone}`, { unknown: spec.unknown }]" :data-state="state">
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
