<script setup lang="ts">
import type { Tone } from "../../lib/alerts";

// A chip whose words carry the meaning: the tone is never the only signal. `unknown` draws the
// dashed edge the other boards use for "nothing was observed", so it is never read as a verdict.
// `column` gives every chip of a list one width, so what follows them lines up: "severity" for the
// ERR/WARN tags, "status" for the words of an incident, a warning or a post. `plain` is a
// sentence-case chip for a glyph and a time ("✓ Posted 14:53"), which upper-casing would garble.
defineProps<{
  tone: Tone;
  label: string;
  unknown?: boolean;
  column?: "severity" | "status";
  plain?: boolean;
  /** Makes the chip a link (SATL-221); `name` is its accessible name and starts with the label. */
  href?: string | null;
  name?: string | null;
}>();
</script>

<template>
  <a
    v-if="href"
    class="chip link"
    :class="[tone, column, { unknown, plain }]"
    :href="href"
    :aria-label="name ?? label"
    >{{ label }}</a
  >
  <span v-else class="chip" :class="[tone, column, { unknown, plain }]">{{ label }}</span>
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

.plain {
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}

/* A minimum, so a longer word than today's grows its chip instead of being cut. */
.severity,
.status {
  box-sizing: border-box;
  text-align: center;
}

.severity {
  min-width: 52px;
}

.status {
  min-width: 128px;
}

.ok {
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
}

.info {
  background: var(--chip-info-bg);
  color: var(--chip-info-fg);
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

/* Same look as the plain chip: the design draws the link as the chip itself, underlined on hover. */
.link {
  color: var(--chip-info-fg);
  text-decoration: none;
}

.link:hover {
  text-decoration: underline;
}

/* The global :focus-visible ring (base.css) stays; this keeps it from being clipped by the chip. */
.link:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.unknown {
  outline: 1px dashed currentcolor;
  outline-offset: -2px;
}
</style>
