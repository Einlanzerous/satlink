<script setup lang="ts">
// `value` is a string so an unreadable figure can be shown as "—", never a 0.
defineProps<{ label: string; value: string; unit?: string; note?: string }>();
</script>

<template>
  <div class="kpi">
    <div class="kpi-label">{{ label }}</div>
    <div class="kpi-figure">
      <span class="kpi-value">{{ value }}</span>
      <span v-if="unit" class="kpi-unit">{{ unit }}</span>
    </div>
    <div v-if="note" class="kpi-note">{{ note }}</div>
  </div>
</template>

<style scoped>
.kpi {
  min-width: 0;
  padding: 16px 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.kpi-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.kpi-figure {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.kpi-value {
  font-family: var(--font-mono);
  font-size: 34px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.kpi-unit,
.kpi-note {
  font-size: 13px;
  color: var(--text-muted);
}

.kpi-note {
  font-size: 12px;
}
</style>
