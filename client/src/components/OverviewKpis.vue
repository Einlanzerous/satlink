<script setup lang="ts">
import type { OverviewKpis } from "@satlink/shared";
import { formatDuration } from "../lib/format";
import { trendPoints } from "../lib/reading";
import KpiTile from "./KpiTile.vue";
import PeopleCount from "./PeopleCount.vue";
import ReadingView from "./ReadingView.vue";
import TrendLine from "./TrendLine.vue";

defineProps<{ kpis: OverviewKpis }>();
</script>

<template>
  <section class="kpis" aria-label="Key figures">
    <KpiTile label="Services healthy">
      <ReadingView :reading="kpis.servicesHealthy">
        <template #value="{ value }">
          <span class="big">{{ value.healthy }}</span>
          <span class="unit">of {{ value.probed }} probed</span>
          <span class="trend">
            <span class="note">last 10 h, a gap is an hour with no probe</span>
            <TrendLine
              class="spark"
              label="Healthy services over the last 10 hours"
              :points="trendPoints(value.trend)"
            />
          </span>
        </template>
      </ReadingView>
    </KpiTile>

    <KpiTile label="Active users">
      <div class="people">
        <PeopleCount :reading="kpis.activeUsers.argosy" measure="watching_now" />
        <PeopleCount :reading="kpis.activeUsers.lyceum" measure="active_last_15m" />
      </div>
    </KpiTile>

    <KpiTile label="Open alerts">
      <ReadingView :reading="kpis.openAlerts">
        <template #value="{ value }">
          <span class="big" data-open-alerts>{{ value.open }}</span>
          <span class="unit">open</span>
          <span class="note">
            <RouterLink :to="{ name: 'alerts' }">Alerts and routing →</RouterLink>
          </span>
        </template>
      </ReadingView>
      <span class="note">MTTA</span>
      <ReadingView :reading="kpis.mtta" />
    </KpiTile>

    <KpiTile label="Dev ahead of prod">
      <ReadingView :reading="kpis.devAhead">
        <template #value="{ value }">
          <span class="big">{{ value.ahead }}</span>
          <span class="unit">of {{ value.comparable }} comparable</span>
          <span class="note">
            <template v-if="value.oldestAgeS !== null"
              >oldest: {{ formatDuration(value.oldestAgeS) }}</template
            >
            <template v-else>none waiting for promotion</template>
          </span>
        </template>
      </ReadingView>
    </KpiTile>
  </section>
</template>

<style scoped>
.kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

@media (max-width: 1100px) {
  .kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 520px) {
  .kpis {
    grid-template-columns: minmax(0, 1fr);
  }
}

.big {
  font-family: var(--font-mono);
  font-size: 34px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.unit {
  font-size: 13px;
  color: var(--text-muted);
}

.note {
  font-size: 12px;
  color: var(--text-muted);
}

.note a {
  color: var(--accent);
  font-weight: 600;
}

.people {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 28px;
}

/* The note takes the tile's width and the line sits under it: side by side, both are squeezed. */
.trend {
  flex-basis: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--accent);
}

.spark {
  align-self: flex-end;
}
</style>
