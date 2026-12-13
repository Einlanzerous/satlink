<script setup lang="ts">
import { BOX_RANGES, type BoxRange } from "@satlink/shared";
import { RANGE_LABEL } from "../../lib/box-page";

const range = defineModel<BoxRange>({ required: true });
</script>

<template>
  <div class="toggle" role="group" aria-label="Time range">
    <button
      v-for="choice in BOX_RANGES"
      :key="choice"
      type="button"
      :class="{ active: range === choice }"
      :aria-pressed="range === choice"
      @click="range = choice"
    >
      {{ RANGE_LABEL[choice] }}
    </button>
  </div>
</template>

<style scoped>
.toggle {
  display: flex;
  background: var(--track);
  border-radius: var(--radius-control);
  padding: 3px;
}

button {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 500;
  padding: 7px 16px;
  min-height: 36px;
  border-radius: var(--radius-item);
  cursor: pointer;
}

button.active {
  background: var(--surface);
  color: var(--text);
  font-weight: 600;
  box-shadow: var(--shadow-raised);
}
</style>
