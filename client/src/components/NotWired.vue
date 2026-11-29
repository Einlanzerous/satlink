<script setup lang="ts">
import type { Page } from "../nav";
import Card from "./Card.vue";

defineProps<{ board: string; ticket: string; related: readonly Page[] }>();
</script>

<template>
  <Card class="not-wired" title="Coming later">
    <p>
      The {{ board }} page is not built yet, so it shows nothing rather than a guess. It is tracked
      in {{ ticket }}.
    </p>
    <p v-for="page in related" :key="page.name">
      Also coming later:
      <RouterLink :to="page.path">{{ page.label }}</RouterLink>
    </p>
  </Card>
</template>

<style scoped>
.not-wired {
  border-style: dashed;
  border-color: var(--border-strong);
}

p {
  margin: 0;
  max-width: 60ch;
  line-height: 1.5;
  color: var(--text-muted);
}

p + p {
  margin-top: 10px;
}

a {
  color: var(--accent);
}
</style>
