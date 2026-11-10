<script setup lang="ts">
import { computed } from "vue";
import { polylineRuns } from "../lib/chart";

// `null` is a gap: the line breaks there instead of dipping to zero or bridging it.
const props = defineProps<{ points: Array<number | null>; label: string }>();

const W = 84;
const H = 26;

const segments = computed(() => {
  const known = props.points.filter((p): p is number => p !== null);
  return polylineRuns(props.points, {
    w: W,
    h: H,
    min: Math.min(...known),
    max: Math.max(...known),
  });
});
</script>

<template>
  <svg
    role="img"
    :aria-label="label"
    :width="W"
    :height="H"
    :viewBox="`0 0 ${W} ${H}`"
    fill="none"
    class="spark"
  >
    <polyline
      v-for="(seg, i) in segments"
      :key="i"
      :points="seg"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linejoin="round"
      stroke-linecap="round"
    />
  </svg>
</template>

<style scoped>
.spark {
  flex: 0 0 auto;
}
</style>
