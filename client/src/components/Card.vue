<script setup lang="ts">
defineProps<{ title?: string }>();
</script>

<template>
  <section class="card">
    <h2 v-if="title" class="card-title">{{ title }}</h2>
    <slot />
  </section>
</template>

<style scoped>
.card {
  min-width: 0;
  padding: 16px 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.card-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}
</style>
