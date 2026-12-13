<script setup lang="ts">
import type { NotWired } from "@satlink/shared";

// The design's dashed block for a thing nothing collects. It names the ticket that would.
defineProps<{ title: string; reading: NotWired }>();
</script>

<template>
  <section class="block" data-kind="not_wired" :aria-label="title">
    <div class="head">
      <h3>{{ title }}</h3>
      <span class="state">not wired · {{ reading.ticket }}</span>
    </div>
    <p>{{ reading.note }}</p>
  </section>
</template>

<style scoped>
.block {
  padding: 12px 14px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface-subtle);
}

.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 4px 8px;
}

h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.state,
p {
  font-size: 12px;
  color: var(--text-muted);
}

p {
  margin: 4px 0 0;
}
</style>
