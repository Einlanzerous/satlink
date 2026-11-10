<script setup lang="ts">
import { computed } from "vue";
import type { DeployMarkers, Reading, ServiceEnvBlock } from "@satlink/shared";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import TrafficChart from "./TrafficChart.vue";

// The chart plus WebSocket upgrades, which are counted apart from the chart's series: they are in
// neither p95 nor the rate, and the count covers only the minutes Traefik was observed.
const props = defineProps<{
  block: ServiceEnvBlock;
  deploys: Reading<DeployMarkers>;
  title: string;
}>();

// Only a `value` reading has markers; any other kind is drawn as itself below the chart.
const reported = computed(() =>
  props.deploys.kind === "value" ? props.deploys.value.markers.map((m) => m.reportedAt) : [],
);
</script>

<template>
  <Card :title="title">
    <ReadingView :reading="block.traffic.series24h" class="fill">
      <template #value="{ value }">
        <TrafficChart :series="value" :reported-deploys="reported" />
      </template>
    </ReadingView>
    <p v-if="deploys.kind !== 'value'" class="deploys-note">
      Deploy markers:
      <ReadingView :reading="deploys" compact />
    </p>
    <p v-else-if="reported.length === 0" class="deploys-note">
      No reported deploy in the last {{ deploys.value.windowHours }} h.
    </p>
    <p class="footnote">{{ block.traffic.coverage }}</p>

    <div class="ws">
      <h3>WebSocket upgrades, 24 h</h3>
      <ReadingView :reading="block.traffic.wsUpgrades">
        <template #value="{ value }">
          <span class="big">{{ value.count }}</span>
          <span class="note"
            >counted in the {{ value.coveredMinutes }} of {{ value.windowMinutes }} minutes Traefik
            was observed<template v-if="value.coveredMinutes < value.windowMinutes"
              >: a lower bound, the collector missed the rest</template
            ></span
          >
        </template>
      </ReadingView>
      <p class="footnote">Not part of p95 or the request rate above.</p>
    </div>
  </Card>
</template>

<style scoped>
.fill {
  display: flex;
  width: 100%;
}

.deploys-note,
.footnote {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.ws {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 12px;
  border-top: 1px solid var(--border-faint);
}

h3 {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.big {
  font-family: var(--font-mono);
  font-size: 22px;
}

.note {
  font-size: 12px;
  color: var(--text-muted);
}
</style>
