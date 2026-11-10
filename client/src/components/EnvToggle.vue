<script setup lang="ts">
import { OVERVIEW_ENVS, type OverviewEnv } from "@satlink/shared";

const env = defineModel<OverviewEnv>({ required: true });
</script>

<template>
  <div class="toggle" role="group" aria-label="Environment">
    <button
      v-for="choice in OVERVIEW_ENVS"
      :key="choice"
      type="button"
      :class="{ active: env === choice }"
      :aria-pressed="env === choice"
      @click="env = choice"
    >
      {{ choice }}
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
  text-transform: capitalize;
  cursor: pointer;
}

button.active {
  background: var(--surface);
  color: var(--text);
  font-weight: 600;
  box-shadow: var(--shadow-raised);
}
</style>
