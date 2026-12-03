<script setup lang="ts">
import { formatClock } from "../lib/format";
import ReloadButton from "./ReloadButton.vue";

// What a flagged or signed-out reader is told, in words, with the reload button. `since` is the
// time of the last good data still drawn below, or null when none is.
defineProps<{ words: string; since?: Date | null; now?: Date; reloadTo?: string }>();
</script>

<template>
  <div class="stale-note connection">
    <p>
      {{ words }}
      <template v-if="since">
        Showing the last good data from {{ formatClock(since, now) }}: it may be out of date.
      </template>
    </p>
    <ReloadButton :to="reloadTo" />
  </div>
</template>

<style scoped>
.connection {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
}

p {
  flex: 1 1 240px;
  min-width: 0;
  margin: 0;
}
</style>
