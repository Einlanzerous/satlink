<script setup lang="ts">
import { computed, inject } from "vue";
import { HEADER_SLOT } from "../header-slot";

// Board controls (scope, updated, refresh) live in the app header. A board mounted
// without a shell (a test) or before the header exists draws them in place.
const slot = inject(HEADER_SLOT, null);
const target = computed(() => slot?.value ?? null);
</script>

<template>
  <Teleport :to="target ?? 'body'" :disabled="target === null">
    <div class="header-controls">
      <slot />
    </div>
  </Teleport>
</template>

<style>
.header-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}
</style>
