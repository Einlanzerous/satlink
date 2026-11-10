<script setup lang="ts">
defineProps<{ fraction: number; label: string }>();
</script>

<template>
  <div
    class="meter"
    role="meter"
    :aria-label="label"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="Math.round(fraction * 100)"
  >
    <div class="fill" :style="{ width: `${Math.min(100, Math.max(0, fraction * 100))}%` }" />
  </div>
</template>

<style scoped>
.meter {
  height: 8px;
  border-radius: 99px;
  background: var(--track);
  overflow: hidden;
}

.fill {
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
}
</style>
