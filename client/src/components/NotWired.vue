<script setup lang="ts">
import Card from "./Card.vue";

defineProps<{ board: string }>();
</script>

<template>
  <Card class="not-wired" title="Not wired yet">
    <p>
      The {{ board }} board has no data source yet, so it shows nothing rather than a guess. No
      figures, statuses or charts appear here until its collectors are connected.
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
</style>
