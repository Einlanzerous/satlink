<script setup lang="ts">
import { ref } from "vue";
import { saveToken } from "../api/token";
import Card from "./Card.vue";

// INTERIM (SATL-16): stands in for the real access design until it is decided.
const emit = defineEmits<{ connected: [] }>();
const token = ref("");

function submit() {
  const value = token.value.trim();
  if (value === "") return;
  saveToken(value);
  token.value = "";
  emit("connected");
}
</script>

<template>
  <Card class="connect" title="Connect to the Satlink API">
    <form @submit.prevent="submit">
      <label for="api-token">API token</label>
      <input
        id="api-token"
        v-model="token"
        type="password"
        autocomplete="off"
        spellcheck="false"
        required
      />
      <button type="submit">Connect</button>
    </form>
    <p class="note">
      The server rejected this request, or no token was sent. Interim sign-in: the token is kept for
      this browser tab only and is forgotten when the server rejects it.
    </p>
  </Card>
</template>

<style scoped>
.connect {
  max-width: 480px;
}

form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

label {
  flex-basis: 100%;
  font-size: 13px;
  font-weight: 600;
}

input {
  flex: 1 1 200px;
  min-width: 0;
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--text);
  font-family: var(--font-mono);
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

.note {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
