<script setup lang="ts">
import { computed, ref } from "vue";
import { getOverview } from "../api/client";
import type { OverviewEnv } from "@satlink/shared";
import BoxCard from "../components/BoxCard.vue";
import Card from "../components/Card.vue";
import AccessDenied from "../components/AccessDenied.vue";
import ConnectionNote from "../components/ConnectionNote.vue";
import ReloadButton from "../components/ReloadButton.vue";
import HeaderControls from "../components/HeaderControls.vue";
import EnvToggle from "../components/EnvToggle.vue";
import DevNotice from "../components/DevNotice.vue";
import OverviewActions from "../components/OverviewActions.vue";
import LlmUsageCard from "../components/LlmUsageCard.vue";
import OverviewKpis from "../components/OverviewKpis.vue";
import OverviewPanels from "../components/OverviewPanels.vue";
import ServicesTable from "../components/ServicesTable.vue";
import StatusBanner from "../components/StatusBanner.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";

// The server sorts by attention, so the rows left for the Services page are the quietest.
const SHOWN = 10;

// Only prod is read: the toggle decides whether it is drawn and whether the dev notice shows.
const env = ref<OverviewEnv>("prod");
const source = ref("prod");
const polled = usePolled(() => getOverview("prod"), source);
const { data, notice, updatedAt, checkedAt, refresh } = polled;

const { renderFailed, failure, recovered } = useBoardFeedback(polled, source);
// The note stands over kept data, and alone for a lapsed sign-in with none to keep. With no data
// otherwise, the card below says it.
const noted = computed(
  () => notice.value === "signin" || (data.value !== null && !renderFailed.value),
);
</script>

<template>
  <div class="board">
    <HeaderControls>
      <EnvToggle v-model="env" />
      <OverviewActions />
    </HeaderControls>

    <DevNotice v-if="env !== 'prod' && notice !== 'refused'" :env="env" />

    <div v-if="env !== 'dev' || notice === 'signin'" class="live" role="status">
      <ConnectionNote
        v-if="noted && failure !== null"
        class="pinned"
        :words="failure"
        :since="data !== null && !renderFailed && env !== 'dev' ? updatedAt : null"
        :now="checkedAt"
      />
      <p v-else-if="recovered" class="recovered">Updates have resumed; the data is current.</p>
    </div>

    <AccessDenied v-if="notice === 'refused'" @retry="refresh" />
    <template v-else-if="env === 'dev'" />
    <!-- A lapsed sign-in with nothing to keep: the note stands alone. -->
    <template v-else-if="data === null && notice === 'signin'" />
    <Card v-else-if="data === null && notice === 'none'" class="state" aria-busy="true">
      <p>Loading the overview…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No overview to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
      <ReloadButton />
    </Card>
    <template v-else-if="data !== null">
      <div class="data">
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
        <LlmUsageCard :reading="data.panels.llmUsage" :generated-at="data.generatedAt" />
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
