<script setup lang="ts">
import Card from "./Card.vue";

// Satlink sits behind Cloudflare Access (SATL-16): the server refuses a request that carries no
// valid assertion or one for an address that is not on its list. There is nothing to type here,
// the browser holds no credential of its own; a reload sends it back through the Access login.
const emit = defineEmits<{ retry: [] }>();
const reload = () => window.location.reload();
</script>

<template>
  <Card class="denied" title="Access required">
    <p>
      Satlink did not admit this request. Your Cloudflare Access session may have ended, or this
      account may not be on the list.
    </p>
    <div class="actions">
      <button type="button" @click="emit('retry')">Try again</button>
      <button type="button" class="secondary" @click="reload">Sign in again</button>
    </div>
  </Card>
</template>

<style scoped>
.denied {
  max-width: 480px;
}

p {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--text-muted);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

button {
  min-height: 36px;
  padding: 0 16px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--accent);
  color: var(--accent-solid-text);
  font-weight: 600;
  cursor: pointer;
}

button.secondary {
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text);
}
</style>
