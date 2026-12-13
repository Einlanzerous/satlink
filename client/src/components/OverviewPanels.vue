<script setup lang="ts">
import type { OverviewPanels } from "@satlink/shared";
import { coverageView } from "../lib/coverage";
import Card from "./Card.vue";
import EvalsPanel from "./EvalsPanel.vue";
import ReadingView from "./ReadingView.vue";

// The design's panels beside the services: Practice coverage (the Practices board's own per-column
// figures) and Evals (the PR reviewer card of `GET /api/evals`). Alerts is not drawn here.
defineProps<{ panels: OverviewPanels }>();
</script>

<template>
  <div class="panels">
    <Card class="panel" aria-label="Practice coverage">
      <div class="head">
        <h2>Practice coverage</h2>
        <RouterLink :to="{ name: 'practices' }" class="link">Matrix →</RouterLink>
      </div>
      <ReadingView :reading="panels.practiceCoverage">
        <template #value="{ value }">
          <div class="rows">
            <div
              v-for="row in value.columns"
              :key="row.id"
              class="row"
              :data-kind="row.kind"
              :data-column="row.id"
            >
              <span class="label">{{ row.column }}</span>
              <template v-if="coverageView(row).bar !== null">
                <div
                  class="track"
                  role="meter"
                  :aria-label="`${row.column} coverage`"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  :aria-valuenow="Math.round(coverageView(row).bar!.fraction * 100)"
                >
                  <div
                    class="fill"
                    :class="coverageView(row).bar!.tone"
                    :style="{ width: `${coverageView(row).bar!.fraction * 100}%` }"
                  />
                </div>
                <span class="n">{{ coverageView(row).text }}</span>
              </template>
              <span v-else class="absent">{{ coverageView(row).text }}</span>
              <span v-if="coverageView(row).note !== null" class="note">{{
                coverageView(row).note
              }}</span>
            </div>
            <p v-if="value.scanStatus === 'partial'" class="note">
              Partial scan: {{ value.reposUnreadable }} repos had unreadable cells, counted apart.
            </p>
          </div>
        </template>
      </ReadingView>
    </Card>

    <Card class="panel" aria-label="Evals">
      <div class="head">
        <h2>Evals</h2>
        <RouterLink :to="{ name: 'evals' }" class="link">All harnesses →</RouterLink>
      </div>
      <EvalsPanel :reading="panels.evals" />
    </Card>
  </div>
</template>

<style scoped>
.panels {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}

.panel {
  flex: 1 1 360px;
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.link {
  font-size: 13px;
  font-weight: 600;
  color: var(--accent);
  text-decoration: none;
}

.link:hover {
  text-decoration: underline;
}

.rows {
  flex: 1 1 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.row {
  display: grid;
  grid-template-columns: 1.3fr 1.6fr 0.4fr;
  gap: 4px 10px;
  align-items: center;
}

.label {
  font-size: 13px;
}

.track {
  height: 8px;
  border-radius: 99px;
  background: var(--track);
  overflow: hidden;
}

.fill {
  height: 100%;
  border-radius: 99px;
}

.fill.ok {
  background: var(--state-ok);
}

.fill.info {
  background: var(--accent);
}

.fill.warn {
  background: var(--state-warn);
}

.n {
  font-family: var(--font-mono);
  font-size: 12px;
  text-align: right;
}

/* No figure: words across the bar and count columns, never an empty bar that reads as zero. */
.absent {
  grid-column: 2 / 4;
  font-size: 12px;
  color: var(--text-muted);
  text-align: right;
}

.note {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
