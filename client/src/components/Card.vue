<script setup lang="ts">
defineProps<{ title?: string }>();
</script>

<template>
  <section class="card">
    <header v-if="title && $slots.action" class="card-head">
      <h2 class="card-title">{{ title }}</h2>
      <slot name="action" />
    </header>
    <h2 v-else-if="title" class="card-title">{{ title }}</h2>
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

/* A title with a control beside it: the control wraps under the title when the card is narrow. */
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
}

.card-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}
</style>
