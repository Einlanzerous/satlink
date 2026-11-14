<script setup lang="ts">
import { THEME_CHOICES, type ThemeChoice } from "../theme";

const theme = defineModel<ThemeChoice>({ required: true });

const LABELS: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

// 16x16 stroke icons: monitor, sun, moon.
const ICONS: Record<ThemeChoice, string> = {
  system: "M2 3h12v8H2zM6 14h4M8 11v3",
  light:
    "M8 5.2a2.8 2.8 0 100 5.6 2.8 2.8 0 000-5.6zM8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1",
  dark: "M13.5 9.6A5.8 5.8 0 016.4 2.5a5.8 5.8 0 107.1 7.1z",
};
</script>

<template>
  <div class="switch" role="group" aria-label="Colour theme">
    <button
      v-for="choice in THEME_CHOICES"
      :key="choice"
      type="button"
      :class="{ active: theme === choice }"
      :aria-pressed="theme === choice"
      :aria-label="`${LABELS[choice]} theme`"
      :title="`${LABELS[choice]} theme`"
      @click="theme = choice"
    >
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path :d="ICONS[choice]" />
      </svg>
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
  flex: 1 1 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  min-width: 36px;
  min-height: 36px;
  border-radius: var(--radius-item);
  cursor: pointer;
}

button.active {
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-raised);
}
</style>
