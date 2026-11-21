<script setup lang="ts">
import type { ActiveCount, Reading } from "@satlink/shared";
import { computed } from "vue";
import { measureOfService } from "../../lib/people";
import Card from "../Card.vue";
import PeopleCount from "../PeopleCount.vue";
import ReadingView from "../ReadingView.vue";

// The design's People panel is cut down to what the apps report: Argosy's count of sessions
// playing now on the `argosy` page, Lyceum's members active in the last 15 minutes on `lyceum`.
// No names, users, routes or error counts are drawn. Any other service has no such source, and the
// API says so; that is drawn as the reading it is, never as a 0.
const props = defineProps<{ service: string; people: Reading<ActiveCount> }>();
const measure = computed(() => measureOfService(props.service));
</script>

<template>
  <Card title="People" class="people">
    <PeopleCount v-if="measure !== null" :reading="people" :measure="measure" />
    <ReadingView v-else :reading="people" />
  </Card>
</template>
