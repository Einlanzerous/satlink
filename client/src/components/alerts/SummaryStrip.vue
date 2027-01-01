<script setup lang="ts">
import type { AlertsResponse } from "@satlink/shared";
import { computed } from "vue";
import { openNowTile, watchedTile, weekView } from "../../lib/alerts";

// Three tiles from what the page already has (SATL-215). Red only while an outage is open; a figure
// that cannot be known is said so, dashed, and never drawn as 0 or as fine.
const props = defineProps<{ data: AlertsResponse; now: number }>();
const open = computed(() => openNowTile(props.data, props.now));
const week = computed(() => weekView(props.data, new Date(props.now)));
const watched = computed(() => watchedTile(props.data));
</script>

<template>
  <section class="strip" aria-label="Summary">
    <div class="tile open" :class="[open.tone, { unknown: open.unknown }]" data-tile="open">
      <span class="glyph" aria-hidden="true">{{
        open.tone === "bad" ? "▼" : open.tone === "ok" ? "✓" : "?"
      }}</span>
      <div>
        <div class="label">{{ open.label }}</div>
        <div class="big">{{ open.headline }}</div>
        <div class="sub">{{ open.detail }}</div>
      </div>
    </div>

    <div class="tile" data-tile="week">
      <div class="label">Last 7 days</div>
      <div class="big">{{ week.headline }}</div>
      <ol class="days" aria-label="Seven days, oldest first, one bar each">
        <li
          v-for="d in week.days"
          :key="d.label"
          class="day"
          :class="{ down: d.down }"
          :title="`${d.label}: ${d.down ? 'an incident' : 'no incident'}`"
        >
          <span class="sr">{{ d.label }}: {{ d.down ? "an incident" : "no incident" }}</span>
        </li>
      </ol>
    </div>

    <div class="tile" :class="{ unknown: watched.unknown }" data-tile="watched">
      <div class="label">{{ watched.label }}</div>
      <div class="big">{{ watched.headline }}</div>
      <div class="sub">{{ watched.detail }}</div>
    </div>
  </section>
</template>

<style scoped>
.strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr));
  gap: 14px;
}

.tile {
  min-width: 0;
  padding: 16px 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tile.unknown {
  border-style: dashed;
}

.open {
  flex-direction: row;
  align-items: center;
  gap: 16px;
}

/* Red only while something is down; a quiet page is not a red page. */
.open.bad {
  background: color-mix(in srgb, var(--state-bad) 9%, var(--surface));
  border-color: color-mix(in srgb, var(--state-bad) 45%, var(--border));
}

.glyph {
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  background: var(--chip-neutral-bg);
  color: var(--chip-neutral-fg);
}

.bad .glyph {
  background: var(--chip-bad-bg);
  color: var(--chip-bad-fg);
}

.ok .glyph {
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
}

.label {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.bad .label {
  color: var(--chip-bad-fg);
}

.big {
  font-size: 22px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.sub {
  font-size: 13px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.days {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  gap: 3px;
}

.day {
  flex: 1;
  height: 8px;
  border-radius: 2px;
  background: var(--state-ok);
}

.day.down {
  background: var(--state-bad);
}

/* Two columns (a Fold's inner screen): the open tile takes the first row, the other two share the next. */
@media (max-width: 900px) {
  .open {
    grid-column: 1 / -1;
  }
}

.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
