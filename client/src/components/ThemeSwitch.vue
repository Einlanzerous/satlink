<script setup lang="ts">
import { THEME_CHOICES, type ThemeChoice } from "../theme";

const theme = defineModel<ThemeChoice>({ required: true });
</script>

<template>
  <div class="switch" role="group" aria-label="Colour theme">
    <button
      v-for="choice in THEME_CHOICES"
      :key="choice"
      type="button"
      :class="{ active: theme === choice }"
      :aria-pressed="theme === choice"
      @click="theme = choice"
    >
      {{ choice }}
    </button>
  </div>
</template>

<style scoped>
.switch {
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
  padding: 7px 14px;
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
