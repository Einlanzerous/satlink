<script setup lang="ts">
import { computed } from "vue";
import {
  SERVICE_RANGES,
  type ChartDeploys,
  type ChartWindow,
  type Reading,
  type ServiceEnvBlock,
  type ServiceRange,
} from "@satlink/shared";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import RangeToggle from "../box/RangeToggle.vue";
import { deployBand, SERVICE_RANGE_LABEL, type ChartState } from "../../lib/service";
import TrafficChart from "./TrafficChart.vue";

// The chart plus WebSocket upgrades, which are counted apart from the chart's series: they are in
// neither p95 nor the rate, and the count covers only the minutes Traefik was observed. The range
// control sits beside the title (SATL-66): it stays mounted while a range loads, and only the plot
// waits, so the tiles and the control never leave the page.
const props = defineProps<{
  block: ServiceEnvBlock;
  chartDeploys: Reading<ChartDeploys>;
  chartWindow: ChartWindow;
  /** Whether the plot is the selected range's, still loading, or has not loaded (lib/service.ts). */
  state: ChartState;
  /** The connection note's words, for a range that has not loaded. */
  failure: string | null;
}>();
const range = defineModel<ServiceRange>("range", { required: true });

const rangeText = computed(() => SERVICE_RANGE_LABEL[range.value]);
const title = computed(() => `Requests and errors, last ${rangeText.value}`);
const band = computed(() => deployBand(props.chartDeploys, props.chartWindow.range));
const reported = computed(() => (band.value.kind === "markers" ? band.value.reportedAt : []));
</script>

<template>
  <Card :title="title">
    <template #action>
      <RangeToggle
        v-model="range"
        :options="SERVICE_RANGES"
        :labels="SERVICE_RANGE_LABEL"
        label="Chart time range"
      />
    </template>

    <template v-if="state === 'ready'">
      <ReadingView :reading="block.traffic.chart" class="fill">
        <template #value="{ value }">
          <TrafficChart :points="value" :window="chartWindow" :reported-deploys="reported" />
        </template>
      </ReadingView>
      <p v-if="band.kind === 'reading'" class="deploys-note">
        Deploy markers:
        <ReadingView :reading="chartDeploys" compact />
      </p>
      <p v-else-if="band.kind === 'none'" class="deploys-note">{{ band.text }}</p>
    </template>
    <p v-else-if="state === 'loading'" class="plot-state" aria-busy="true" role="status">
      Loading the last {{ rangeText }}…
    </p>
    <p v-else class="plot-state" role="status">
      The last {{ rangeText }} has not loaded.
      <template v-if="failure !== null">{{ failure }}</template>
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

/* The plot's own height (its title row, 180 px of plot and its axis) so the card does not jump. */
.plot-state {
  box-sizing: border-box;
  min-height: 230px;
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--text-muted);
  border: 1px dashed var(--border);
  border-radius: var(--radius-control);
  padding: 12px;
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
