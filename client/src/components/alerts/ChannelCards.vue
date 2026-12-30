<script setup lang="ts">
import type { AlertsResponse } from "@satlink/shared";
import { computed } from "vue";
import { channelCards } from "../../lib/alerts";
import ToneChip from "./ToneChip.vue";

const props = defineProps<{ channels: AlertsResponse["channels"] }>();
const cards = computed(() => channelCards(props.channels));
</script>

<template>
  <section class="channels" aria-label="Channels">
    <article v-for="c in cards" :key="c.id" class="channel" :data-channel="c.id">
      <div class="head">
        <h2>{{ c.name }}</h2>
        <ToneChip :tone="c.tone" :label="c.state" :unknown="c.unknown" />
      </div>
      <p class="body">{{ c.body }}</p>
      <p class="meta">{{ c.meta }}</p>
    </article>
  </section>
</template>

<style scoped>
.channels {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

@media (max-width: 1100px) {
  .channels {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 520px) {
  .channels {
    grid-template-columns: minmax(0, 1fr);
  }
}

.channel {
  min-width: 0;
  padding: 14px 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}

h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}

p {
  margin: 0;
}

.body {
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.45;
}

.meta {
  margin-top: auto;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-faint);
}
</style>
