<script setup lang="ts">
import Card from "../Card.vue";

// The design lists each person on the service. The apps report only counts, and the one count there
// is heads the page's Online tile, so this card draws no number, table or header row until the
// per-person data exists: an empty table would read as "nobody".
defineProps<{ service: string }>();
</script>

<template>
  <Card :title="`People on ${service}`" class="people-list">
    <p>
      Coming later: each person on this service, with when they were last seen, their errors and how
      they connected. The list is tracked in SATL-148, and errors by person in SATL-149.
    </p>
  </Card>
</template>

<style scoped>
.people-list {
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
