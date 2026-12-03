<script setup lang="ts">
import { computed } from "vue";
import type { StatusReading } from "@satlink/shared";
import { statusMark } from "../lib/status-mark";
import ReadingView from "./ReadingView.vue";

// A service's name with its probe status: a mark whose glyph differs per state, and words under
// the name. Only a fresh healthy reading keeps the words off screen (the mark and the legend say
// it); every other state, and any stale one, prints them. A status with no value keeps its label
// and says why in the same tooltip as every other cell of the table, so the row stays short.
const props = defineProps<{ reading: StatusReading }>();
defineSlots<{ default(): unknown }>();

const mark = computed(() => statusMark(props.reading));
</script>

<template>
  <span class="status">
    <span
      class="mark"
      :class="[`tone-${mark.tone}`, { unknown: mark.unknown }]"
      :data-state="mark.state"
      :title="mark.label"
      aria-hidden="true"
      >{{ mark.glyph }}</span
    >
    <span class="name-line"><slot /></span>
    <span class="status-line" :class="{ 'sr-only': mark.quiet }">
      <span class="sr-only">Status: </span>
      <ReadingView :reading="reading" compact>
        <template #value="{ value }">
          <span class="words" :class="`text-${mark.tone}`"
            >{{ mark.label
            }}<template v-if="value.cause !== null"> · {{ value.cause }}</template></span
          >
        </template>
      </ReadingView>
    </span>
  </span>
</template>

<style scoped>
.status {
  position: relative;
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  gap: 2px 10px;
  align-items: center;
}

.mark {
  display: inline-flex;
  align-self: start;
  align-items: center;
  justify-content: center;
  margin-top: 1px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}

.unknown {
  border: 1px dashed currentcolor;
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

.name-line {
  min-width: 0;
  overflow-wrap: anywhere;
}

.status-line {
  grid-column: 2;
  min-width: 0;
  font-weight: 400;
}

.words {
  font-size: 12px;
  font-weight: 600;
}

.text-ok {
  color: var(--chip-ok-fg);
}

.text-warn {
  color: var(--chip-warn-fg);
}

.text-bad {
  color: var(--chip-bad-fg);
}

.text-neutral {
  color: var(--chip-neutral-fg);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
