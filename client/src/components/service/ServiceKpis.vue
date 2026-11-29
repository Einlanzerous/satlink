<script setup lang="ts">
import { computed } from "vue";
import type { ActiveCount, AvailabilityWindow, Reading, ServiceEnvBlock } from "@satlink/shared";
import { scaleLatency } from "../../lib/format";
import { measureOfService } from "../../lib/people";
import { formatErrorPercent } from "../../lib/service";
import AvailabilityFigure from "./AvailabilityFigure.vue";
import KpiTile from "../KpiTile.vue";
import PeopleCount from "../PeopleCount.vue";
import ReadingView from "../ReadingView.vue";

// The design's four tiles. The shorter availability windows sit under the 30 day one and the 5xx
// rate under the request rate; restarts and uptime are the heading's facts (ServiceHead).
const props = defineProps<{
  block: ServiceEnvBlock;
  service: string;
  people: Reading<ActiveCount>;
}>();

const SHORT: Array<{ key: AvailabilityWindow; label: string }> = [
  { key: "h24", label: "24 h" },
  { key: "d7", label: "7 d" },
];
const measure = computed(() => measureOfService(props.service));
</script>

<template>
  <div class="kpis">
    <KpiTile label="Availability, 30 d">
      <div class="part" data-tile="availability-d30">
        <ReadingView :reading="block.availability.d30">
          <template #value="{ value }">
            <AvailabilityFigure :value="value" />
          </template>
        </ReadingView>
      </div>
      <div
        v-for="w in SHORT"
        :key="w.key"
        class="sub"
        :data-tile="`availability-${w.key}`"
        role="group"
        :aria-label="`Availability, ${w.label}`"
      >
        <span class="sub-label">{{ w.label }}</span>
        <ReadingView :reading="block.availability[w.key]">
          <template #value="{ value }">
            <AvailabilityFigure :value="value" small />
          </template>
        </ReadingView>
      </div>
    </KpiTile>

    <KpiTile label="p95 latency" data-tile="p95">
      <ReadingView :reading="block.traffic.p95">
        <template #value="{ value }">
          <span class="figure"
            ><span class="big">{{ scaleLatency(value.ms).value }}</span
            ><span class="unit">{{ scaleLatency(value.ms).unit }}</span></span
          >
          <span class="note">worst of last {{ value.windowMinutes }} min</span>
        </template>
      </ReadingView>
      <span class="note faint" :title="block.traffic.coverage">Traefik-routed only</span>
    </KpiTile>

    <KpiTile label="Requests" data-tile="requests">
      <ReadingView :reading="block.traffic.requestRate">
        <template #value="{ value }">
          <span class="figure"
            ><span class="big">{{ Math.round(value.perMinute * 10) / 10 }}</span
            ><span class="unit">/ min</span></span
          >
          <span class="note">mean of last {{ value.windowMinutes }} min</span>
        </template>
      </ReadingView>
      <div class="sub" data-tile="error-rate" role="group" aria-label="Error rate, 24 h">
        <span class="sub-label">5xx, 24 h</span>
        <ReadingView :reading="block.traffic.errorRate">
          <template #value="{ value }">
            <template v-if="value.requests > 0">
              <span class="small">{{ formatErrorPercent(value.percent, value.errors) }}%</span>
              <span class="note">{{ value.errors }} of {{ value.requests }} requests</span>
            </template>
            <span v-else class="note">No requests in the window, so no rate.</span>
          </template>
        </ReadingView>
      </div>
      <span class="note faint" :title="block.traffic.coverage">Traefik-routed only</span>
    </KpiTile>

    <KpiTile label="Online" data-tile="people">
      <PeopleCount v-if="measure !== null" :reading="people" :measure="measure" />
      <ReadingView v-else :reading="people" />
    </KpiTile>
  </div>
</template>

<style scoped>
.kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.part {
  display: flex;
  flex-direction: column;
}

.figure {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.big {
  font-family: var(--font-mono);
  font-size: 30px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.sub {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  min-width: 0;
}

/* Beside its label where the tile has room, under it where it does not. */
.sub > :deep(.reading) {
  flex: 1 1 9em;
}

.sub-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}

.small {
  font-family: var(--font-mono);
  font-size: 13px;
}

.unit,
.note {
  font-size: 13px;
  color: var(--text-muted);
}

.note {
  font-size: 12px;
}

.unit {
  white-space: nowrap;
}

/* "30 d" never splits from itself in a narrow tile. */
.kpis :deep(h3) {
  text-wrap: balance;
}

/* The people count is this row's figure, so it matches the others. */
.kpis :deep(.people-count .big) {
  font-size: 30px;
}

.faint {
  display: block;
  color: var(--text-faint);
  font-size: 11px;
}

/* An absent reading's chips must wrap inside a narrow tile rather than push it wider. */
.kpis :deep(.label),
.kpis :deep(.stale-mark) {
  white-space: normal;
}

@media (max-width: 900px) {
  .kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  .kpis > .tile {
    padding: 14px 12px;
  }
}
</style>
