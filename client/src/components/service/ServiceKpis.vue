<script setup lang="ts">
import type { AvailabilityWindow, ServiceEnvBlock } from "@satlink/shared";
import { formatDuration, scaleLatency } from "../../lib/format";
import { formatErrorPercent, RESTARTS_SCOPE_TEXT } from "../../lib/service";
import AvailabilityFigure from "./AvailabilityFigure.vue";
import KpiTile from "../KpiTile.vue";
import ReadingView from "../ReadingView.vue";

defineProps<{ block: ServiceEnvBlock }>();

const WINDOWS: Array<{ key: AvailabilityWindow; label: string }> = [
  { key: "h24", label: "Availability, 24 h" },
  { key: "d7", label: "Availability, 7 d" },
  { key: "d30", label: "Availability, 30 d" },
];
</script>

<template>
  <div class="kpis">
    <KpiTile
      v-for="w in WINDOWS"
      :key="w.key"
      :label="w.label"
      :data-tile="`availability-${w.key}`"
    >
      <ReadingView :reading="block.availability[w.key]">
        <template #value="{ value }">
          <AvailabilityFigure :value="value" />
        </template>
      </ReadingView>
    </KpiTile>

    <KpiTile label="p95 latency">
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

    <KpiTile label="Requests">
      <ReadingView :reading="block.traffic.requestRate">
        <template #value="{ value }">
          <span class="figure"
            ><span class="big">{{ Math.round(value.perMinute * 10) / 10 }}</span
            ><span class="unit">/ min</span></span
          >
          <span class="note">mean of last {{ value.windowMinutes }} min</span>
        </template>
      </ReadingView>
      <span class="note faint" :title="block.traffic.coverage">Traefik-routed only</span>
    </KpiTile>

    <KpiTile label="Error rate, 24 h">
      <ReadingView :reading="block.traffic.errorRate">
        <template #value="{ value }">
          <template v-if="value.requests > 0">
            <span class="figure"
              ><span class="big">{{ formatErrorPercent(value.percent, value.errors) }}</span
              ><span class="unit">% 5xx</span></span
            >
            <span class="note">{{ value.errors }} of {{ value.requests }} requests</span>
          </template>
          <span v-else class="note">No requests in the window, so no rate.</span>
        </template>
      </ReadingView>
    </KpiTile>

    <KpiTile label="Restarts">
      <ReadingView :reading="block.restarts">
        <template #value="{ value }">
          <span class="figure"
            ><span class="big">{{ value.count }}</span></span
          >
          <span class="note">{{ RESTARTS_SCOPE_TEXT[value.scope] }}</span>
        </template>
      </ReadingView>
    </KpiTile>

    <KpiTile label="Uptime">
      <ReadingView :reading="block.uptime">
        <template #value="{ value }">
          <span class="figure"
            ><span class="big">{{ formatDuration(value.seconds) }}</span></span
          >
          <span class="note">since the container started</span>
        </template>
      </ReadingView>
    </KpiTile>
  </div>
</template>

<style scoped>
.kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 14px;
}

.figure {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.big {
  font-family: var(--font-mono);
  font-size: 30px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.unit,
.note {
  font-size: 13px;
  color: var(--text-muted);
}

.note {
  font-size: 12px;
}

.faint {
  display: block;
  color: var(--text-faint);
  font-size: 11px;
}
</style>
