<script setup lang="ts">
import { computed } from "vue";

// `null` is a gap: the line breaks there instead of dipping to zero or bridging it.
const props = defineProps<{ points: Array<number | null>; label: string }>();

const W = 84;
const H = 26;

const segments = computed(() => {
  const known = props.points.filter((p): p is number => p !== null);
  const min = Math.min(...known);
  const range = Math.max(...known) - min || 1;
  const step = props.points.length > 1 ? W / (props.points.length - 1) : 0;
  const runs: string[][] = [];
  let run: string[] | null = null;
  props.points.forEach((p, i) => {
    if (p === null) {
      run = null;
      return;
    }
    if (run === null) {
      run = [];
      runs.push(run);
    }
    run.push(`${(i * step).toFixed(1)},${(H - 2 - ((p - min) / range) * (H - 4)).toFixed(1)}`);
  });
  return runs.map((r) => (r.length === 1 ? `${r[0]} ${r[0]}` : r.join(" ")));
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
