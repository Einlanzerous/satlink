<script setup lang="ts" generic="T extends string">
// The segmented range control of the box page (SATL-142) and of the service chart (SATL-66): each
// page owns its own list of ranges and the words for them, so one control serves both. Every
// button stays mounted while the answer for the new range loads, so the clicked one keeps focus.
withDefaults(defineProps<{ options: readonly T[]; labels: Record<T, string>; label?: string }>(), {
  label: "Time range",
});
const range = defineModel<T>({ required: true });
</script>

<template>
  <div class="toggle" role="group" :aria-label="label">
    <button
      v-for="choice in options"
      :key="choice"
      type="button"
      :class="{ active: range === choice }"
      :aria-pressed="range === choice"
      @click="range = choice"
    >
      {{ labels[choice] }}
    </button>
  </div>
</template>

<style scoped>
/* Equal-width segments: a grid column is as wide as the widest label, so "3 d" is as wide as "24 h". */
.toggle {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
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
