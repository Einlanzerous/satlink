<script setup lang="ts">
import type { OverviewEnv } from "@satlink/shared";
import Card from "./Card.vue";

// Satlink cannot reach the dev services yet, so a Dev reading would be a column of failures
// about the dashboard rather than about dev. Words instead, until SATL-136.
defineProps<{ env: Exclude<OverviewEnv, "prod"> }>();
</script>

<template>
  <Card class="dev-notice" title="Dev is under development">
    <p role="status">
      Prod is the current priority, and the dev view is still under development (yes, the irony).
      {{ env === "both" ? "Only prod is shown below." : "Choose Prod to see the estate." }}
    </p>
  </Card>
</template>

<style scoped>
.dev-notice {
  border-style: dashed;
  border-color: var(--border-strong);
}

p {
  margin: 0;
  max-width: 60ch;
  line-height: 1.5;
  color: var(--text-muted);
}
</style>
