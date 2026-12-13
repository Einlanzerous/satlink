<script setup lang="ts">
import { computed } from "vue";
import type { BoxResponse } from "@satlink/shared";
import { growthText } from "../../lib/box-page";
import { formatBytes, formatTime } from "../../lib/format";
import { staleAsOf } from "../../lib/reading";
import { summarizeStorage, TONE_WORD } from "../../lib/storage";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import NotWiredBlock from "./NotWiredBlock.vue";

const props = defineProps<{ box: BoxResponse }>();

// The Overview tile's rules for tones and for two paths on one filesystem (lib/storage.ts).
const drives = computed(() => summarizeStorage(props.box.disks).drives);
const staleAsOfMount = computed(
  () =>
    new Map(
      props.box.disks.flatMap(({ mount, reading }) => {
        const asOf = staleAsOf(reading);
        return asOf === null ? [] : [[mount, asOf] as const];
      }),
    ),
);
</script>

<template>
  <Card class="storage">
    <div class="head">
      <h2>Storage</h2>
      <span class="hint">used of total · growth over up to 30 d</span>
    </div>
    <ul>
      <li v-for="d in drives" :key="d.mount" :data-mount="d.mount">
        <template v-if="d.kind === 'read'">
          <span class="path">{{ d.mount }}</span>
          <div class="row">
            <span class="chip" :class="`tone-${d.tone}`">{{ TONE_WORD[d.tone] }}</span>
            <span class="figure"
              >{{ formatBytes(d.usedBytes) }} / {{ formatBytes(d.totalBytes) }}</span
            >
          </div>
          <div class="bar" :class="`tone-${d.tone}`" aria-hidden="true">
            <div :style="{ width: `${d.usedFraction * 100}%` }" />
          </div>
          <p v-if="d.duplicateOf !== null" class="note">Same filesystem as {{ d.duplicateOf }}.</p>
          <p v-else-if="box.diskGrowth[d.mount]" class="note">
            {{ growthText(box.diskGrowth[d.mount]!, box.generatedAt) }}
          </p>
          <p v-if="staleAsOfMount.has(d.mount)" class="stale">
            stale, as of {{ formatTime(staleAsOfMount.get(d.mount)!) }}
          </p>
        </template>
        <template v-else>
          <span class="path">{{ d.mount }}</span>
          <ReadingView v-if="d.kind === 'other'" :reading="d.reading" />
          <p v-else class="note">
            Unreadable: the reading contradicts itself, so no number is shown.
          </p>
        </template>
      </li>
    </ul>
    <NotWiredBlock title="What is using the space" :reading="box.storageUse" />
  </Card>
</template>

<style scoped>
.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}

h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.hint,
.note {
  font-size: 12px;
  color: var(--text-muted);
}

.note,
.stale {
  margin: 0;
}

.stale {
  font-size: 11px;
  font-weight: 600;
  color: var(--chip-warn-fg);
}

ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

li {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.path {
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.chip {
  flex: 0 0 64px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  padding: 1px 0;
  border-radius: var(--radius-chip);
}

.figure {
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--text-muted);
}

.chip.tone-ok {
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
}

.chip.tone-yellow {
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.chip.tone-red {
  background: var(--chip-bad-bg);
  color: var(--chip-bad-fg);
}

.bar {
  height: 8px;
  border-radius: 99px;
  background: var(--track);
  overflow: hidden;
}

.bar div {
  height: 100%;
  background: var(--accent);
}

.bar.tone-yellow div {
  background: var(--state-warn);
}

.bar.tone-red div {
  background: var(--state-bad);
}
</style>
