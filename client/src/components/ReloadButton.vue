<script setup lang="ts">
// The way out when waiting does not help: a fresh document, which also passes the Access login.
// `to` is a page to load afresh instead of the one shown, for a board whose files failed twice.
const props = defineProps<{ to?: string }>();
const reload = () =>
  props.to === undefined ? window.location.reload() : window.location.assign(props.to);
</script>

<template>
  <button type="button" class="reload" @click="reload">Reload page</button>
</template>

<style scoped>
.reload {
  /* A card is a column: the button keeps its own width there. */
  width: fit-content;
  min-height: 36px;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
</style>
