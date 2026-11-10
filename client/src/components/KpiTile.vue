<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <section class="tile" :aria-label="label">
    <h3 class="label">{{ label }}</h3>
    <slot />
  </section>
</template>

<style scoped>
.tile {
  min-width: 0;
  padding: 16px 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.label {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
</style>
