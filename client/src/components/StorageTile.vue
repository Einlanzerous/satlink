<script setup lang="ts">
import { computed, ref, useId } from "vue";
import type { BoxCard } from "@satlink/shared";
import { describeForecast } from "../lib/box";
import { formatBytes } from "../lib/format";
import { drivesReadableText, summarizeStorage, TONE_WORD, type ReadDrive } from "../lib/storage";
import ReadingView from "./ReadingView.vue";

const props = defineProps<{ disks: BoxCard["disks"] }>();

const expanded = ref(false);
const listId = useId();
const summary = computed(() => summarizeStorage(props.disks));
const readableText = computed(() => drivesReadableText(summary.value));

// The card takes the worst counted drive's tone; with nothing readable it has none.
const tone = computed(() => summary.value.worst?.tone ?? "none");

const freeLine = (d: ReadDrive) => `${d.freePercent.toFixed(2)}% free`;
</script>

<template>
  <div class="storage" :data-tone="tone" data-testid="storage">
    <div class="head">
      <span class="label">Storage</span>
      <span
        v-if="summary.worst !== null && summary.worst.tone !== 'ok'"
        class="pill"
        :class="`tone-${summary.worst.tone}`"
        >{{ TONE_WORD[summary.worst.tone] }}</span
      >
    </div>

    <template v-if="summary.totals !== null">
      <div class="total" data-testid="storage-total">
        <span class="big">{{ formatBytes(summary.totals.freeBytes) }}</span>
        <span class="muted"> free of {{ formatBytes(summary.totals.totalBytes) }}</span>
      </div>
      <div class="stack" aria-hidden="true" data-testid="storage-stack">
        <div
          v-for="d in summary.counted"
          :key="d.mount"
          class="seg"
          :class="`tone-${d.tone}`"
          :style="{ flexGrow: d.totalBytes }"
          :title="`${d.mount}: ${formatBytes(d.freeBytes)} free of ${formatBytes(d.totalBytes)}`"
        >
          <div class="fill" :style="{ width: `${d.usedFraction * 100}%` }" />
        </div>
      </div>
      <div v-if="summary.worst !== null" class="worst" data-testid="storage-worst">
        Highest on the scale:
        <span class="mono">{{ summary.worst.mount }}</span
        >, {{ freeLine(summary.worst) }}
        <span v-if="summary.worst.tone !== 'ok'">({{ TONE_WORD[summary.worst.tone] }})</span>
      </div>
    </template>
    <p v-else class="none" data-testid="storage-none">
      No drive could be read, so there is no total and no colour.
    </p>

    <p v-if="readableText !== null" class="note strong" data-testid="storage-readable">
      {{ readableText }}; the total covers the readable ones only.
    </p>
    <p v-if="summary.duplicates > 0" class="note" data-testid="storage-dup">
      {{ summary.duplicates }} {{ summary.duplicates === 1 ? "path is" : "paths are" }} the same
      filesystem as another and {{ summary.duplicates === 1 ? "is" : "are" }} counted once.
    </p>
    <p v-if="summary.undeduplicable > 0" class="note" data-testid="storage-nodev">
      {{ summary.undeduplicable }}
      {{ summary.undeduplicable === 1 ? "drive reports" : "drives report" }} no filesystem id, so
      one that shares a filesystem with another would be counted twice.
    </p>

    <button
      type="button"
      class="toggle"
      :aria-expanded="expanded"
      :aria-controls="listId"
      @click="expanded = !expanded"
    >
      <span class="chev" aria-hidden="true">{{ expanded ? "▾" : "▸" }}</span>
      {{ expanded ? "Hide" : "Show" }} {{ summary.configured }}
      {{ summary.configured === 1 ? "drive" : "drives" }}
    </button>

    <ul v-show="expanded" :id="listId" class="drives" data-testid="storage-list">
      <li v-for="d in summary.drives" :key="d.mount" class="drive" :data-kind="d.kind">
        <template v-if="d.kind === 'read'">
          <div class="row">
            <span class="mono path">{{ d.mount }}</span>
            <span v-if="d.tone !== 'ok'" class="pill" :class="`tone-${d.tone}`">{{
              TONE_WORD[d.tone]
            }}</span>
          </div>
          <div class="mono fig">
            {{ formatBytes(d.usedBytes) }} used of {{ formatBytes(d.totalBytes) }},
            {{ formatBytes(d.freeBytes) }} free ({{ (d.usedFraction * 100).toFixed(2) }}% used,
            {{ freeLine(d) }})
          </div>
          <div class="seg wide" :class="`tone-${d.tone}`" aria-hidden="true">
            <div class="fill" :style="{ width: `${d.usedFraction * 100}%` }" />
          </div>
          <div v-if="d.duplicateOf !== null" class="note">
            Same filesystem as {{ d.duplicateOf }}: counted once, not in the total again.
          </div>
          <div v-else class="note">{{ describeForecast(d.forecast) }}</div>
        </template>
        <template v-else-if="d.kind === 'other'">
          <div class="row">
            <span class="mono path">{{ d.mount }}</span>
          </div>
          <ReadingView :reading="d.reading" />
        </template>
        <template v-else>
          <div class="row">
            <span class="mono path">{{ d.mount }}</span>
          </div>
          <span class="note"
            >Unreadable: the reading contradicts itself, so no number is shown.</span
          >
        </template>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.storage {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

/* The card takes the worst drive's tone: an edge, plus the word beside the title. */
.storage[data-tone="yellow"],
.storage[data-tone="red"] {
  padding-left: 10px;
  border-left: 4px solid var(--state-warn);
}

.storage[data-tone="red"] {
  border-left-color: var(--state-bad);
}

.head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.label {
  font-size: 13px;
  font-weight: 600;
}

.big {
  font-size: 22px;
  font-weight: 650;
}

.muted,
.note,
.none {
  font-size: 12px;
  color: var(--text-muted);
}

.note,
.none {
  margin: 0;
}

.strong {
  font-weight: 600;
  color: var(--text);
}

.mono {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.worst {
  font-size: 13px;
}

.pill {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 8px;
  border-radius: var(--radius-chip);
}

.pill.tone-yellow {
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.pill.tone-red {
  background: var(--chip-bad-bg);
  color: var(--chip-bad-fg);
}

/* The segments carry the tone in the fill; the border keeps a pale fill visible on the track. */
.stack {
  display: flex;
  gap: 3px;
  height: 12px;
}

.seg {
  position: relative;
  flex: 1 1 0;
  min-width: 4px;
  height: 100%;
  overflow: hidden;
  border-radius: 4px;
  background: var(--track);
  box-shadow: inset 0 0 0 1px var(--border-strong);
}

.seg.wide {
  flex: none;
  width: 100%;
  height: 8px;
}

.fill {
  height: 100%;
  background: var(--accent);
}

.seg.tone-yellow .fill {
  background: var(--state-warn);
}

.seg.tone-red .fill {
  background: var(--state-bad);
}

.toggle {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 10px;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  background: var(--surface-sunken);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  cursor: pointer;
}

.toggle:hover {
  background: var(--surface-hover);
}

.toggle:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.drives {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.drive {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px 8px;
}

.path {
  color: var(--text);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.fig {
  overflow-wrap: anywhere;
}
</style>
