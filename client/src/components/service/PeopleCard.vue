<script setup lang="ts">
import type { NotWired } from "@satlink/shared";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";

// The design's People panel is cut down to what exists: the API says `not_wired` and names the
// ticket that will wire it. No users, routes or error counts are drawn.
defineProps<{ people: NotWired }>();
</script>

<template>
  <Card title="People" class="people">
    <ReadingView :reading="people" />
  </Card>
</template>

<style scoped>
.people {
  border-style: dashed;
  border-color: var(--border-strong);
}
</style>
