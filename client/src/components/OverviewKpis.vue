<script setup lang="ts">
import type { OverviewKpis, PracticesTile } from "@satlink/shared";
import { formatDuration } from "../lib/format";
import { trendView } from "../lib/practices";
import { trendPoints } from "../lib/reading";
import KpiTile from "./KpiTile.vue";
import PeopleCount from "./PeopleCount.vue";
import ReadingView from "./ReadingView.vue";
import TrendLine from "./TrendLine.vue";

defineProps<{ kpis: OverviewKpis }>();

// Nothing is recomputed: the count is the board's, and the trend words are the board's too. An
// unreadable cell is said beside the count, since "not covered" would be a claim about it.
function practicesNote(v: PracticesTile): string {
  const trend = trendView(v.coverageTrend);
  const parts = [
    trend.value === null ? `no trend yet: ${trend.note}` : `${trend.value} pts / 30 d`,
  ];
  if (v.fullyCovered.undetermined > 0) {
    parts.push(`${v.fullyCovered.undetermined} undetermined (unreadable cells)`);
  }
  return parts.join("; ");
}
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
      <ReadingView :reading="kpis.openAlerts" />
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

    <KpiTile label="Practices">
      <ReadingView :reading="kpis.practices">
        <template #value="{ value }">
          <span class="big">{{ value.fullyCovered.count }}</span>
          <span class="unit">of {{ value.fullyCovered.of }} repos fully covered</span>
          <span class="note">{{ practicesNote(value) }}</span>
        </template>
      </ReadingView>
    </KpiTile>
    <KpiTile label="Evals"><ReadingView :reading="kpis.evals" /></KpiTile>
  </section>
</template>

<style scoped>
.kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 14px;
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

.people {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 28px;
}

.trend {
  flex-basis: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--accent);
}
</style>
