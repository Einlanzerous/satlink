<script setup lang="ts">
import { ref } from "vue";
import { getOverview } from "../api/client";
import type { OverviewEnv } from "@satlink/shared";
import BoxCard from "../components/BoxCard.vue";
import Card from "../components/Card.vue";
import AccessDenied from "../components/AccessDenied.vue";
import HeaderControls from "../components/HeaderControls.vue";
import EnvToggle from "../components/EnvToggle.vue";
import DevNotice from "../components/DevNotice.vue";
import OverviewActions from "../components/OverviewActions.vue";
import OverviewKpis from "../components/OverviewKpis.vue";
import OverviewPanels from "../components/OverviewPanels.vue";
import ServicesTable from "../components/ServicesTable.vue";
import StatusBanner from "../components/StatusBanner.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { formatClock } from "../lib/format";

// The server sorts by attention, so the rows left for the Services page are the quietest.
const SHOWN = 10;

// Only prod is read: the toggle decides whether it is drawn and whether the dev notice shows.
const env = ref<OverviewEnv>("prod");
const source = ref("prod");
const { data, error, loading, updatedAt, refresh } = usePolled(() => getOverview("prod"), source);

const { renderFailed, failure, recovered } = useBoardFeedback(data, error, source);
</script>

<template>
  <div class="board">
    <HeaderControls>
      <EnvToggle v-model="env" />
      <OverviewActions />
    </HeaderControls>

    <DevNotice v-if="env !== 'prod' && error !== 'unauthorized'" :env="env" />

    <div v-if="env !== 'dev'" class="live" role="status">
      <p v-if="data !== null && failure !== null" class="stale-note">
        {{ failure }} Showing the last good data from
        {{ updatedAt !== null ? formatClock(updatedAt) : "earlier" }}: it may be out of date.
      </p>
      <p v-else-if="recovered" class="recovered">Updates have resumed; the data is current.</p>
    </div>

    <AccessDenied v-if="error === 'unauthorized'" @retry="refresh" />
    <template v-else-if="env === 'dev'" />
    <Card v-else-if="loading && data === null" class="state" aria-busy="true">
      <p>Loading the overview…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No overview to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
    </Card>
    <template v-else-if="data !== null">
      <div class="data" :class="{ outdated: failure !== null }">
        <StatusBanner :banner="data.banner" />
        <OverviewKpis :kpis="data.kpis" />
        <div class="lower">
          <ServicesTable
            :services="data.services.slice(0, SHOWN)"
            :env="data.env"
            :generated-at="data.generatedAt"
          >
            <template v-if="data.services.length > 0" #footer>
              <div class="more">
                <span
                  >Showing {{ Math.min(SHOWN, data.services.length) }} of
                  {{ data.services.length }} · sorted by attention</span
                >
                <RouterLink :to="{ name: 'services' }"
                  >View all {{ data.services.length }} →</RouterLink
                >
              </div>
            </template>
          </ServicesTable>
          <BoxCard :box="data.box" />
        </div>
        <OverviewPanels :panels="data.panels" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.board,
.data {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.state p {
  margin: 0;
  color: var(--text-muted);
}

.live {
  display: contents;
}

.recovered {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
  font-weight: 600;
  font-size: 13px;
}

/* Last good data after a failed refresh: flagged by the note above and a dashed edge, never
   dimmed, because dimming text drops it below AA contrast exactly when it matters. */
.outdated {
  outline: 2px dashed var(--chip-warn-fg);
  outline-offset: 6px;
  border-radius: var(--radius-card);
}
.more {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  color: var(--text-muted);
}

.more a {
  color: var(--accent);
  font-weight: 600;
}

.lower {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}
</style>
