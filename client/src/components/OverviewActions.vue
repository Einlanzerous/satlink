<script setup lang="ts">
// The Overview's header actions as the design draws them. Only 24 hours is read today, so the
// other ranges are listed and cannot be picked (SATL-144).
const LATER = ["Last 1 h", "Last 3 h", "Last 3 days"];
</script>

<template>
  <select class="range" aria-label="Time range">
    <option selected>Last 24 h</option>
    <optgroup label="Coming later (SATL-144)">
      <option v-for="range in LATER" :key="range" disabled>{{ range }}</option>
    </optgroup>
  </select>
  <RouterLink class="ask" :to="{ name: 'ask' }">
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M3 4h10v7H8l-3 3v-3H3z" />
    </svg>
    Ask Relay
  </RouterLink>
</template>

<style scoped>
.range,
.ask {
  min-height: 36px;
  border-radius: var(--radius-control);
  font-size: 13px;
}

.range {
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-weight: 500;
  cursor: pointer;
}

.ask {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
  background: var(--accent);
  color: var(--accent-solid-text);
  font-weight: 600;
  text-decoration: none;
}
</style>
