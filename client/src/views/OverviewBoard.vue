<script setup lang="ts">
import { ref } from "vue";
import { getOverview } from "../api/client";
import type { OverviewEnv } from "@satlink/shared";
import BoxCard from "../components/BoxCard.vue";
import Card from "../components/Card.vue";
import ConnectForm from "../components/ConnectForm.vue";
import EnvToggle from "../components/EnvToggle.vue";
import OverviewKpis from "../components/OverviewKpis.vue";
import ServicesTable from "../components/ServicesTable.vue";
import StatusBanner from "../components/StatusBanner.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { formatClock } from "../lib/format";

const env = ref<OverviewEnv>("prod");
const { data, error, loading, updatedAt, refresh } = usePolled(() => getOverview(env.value), env);

const { renderFailed, failure, recovered } = useBoardFeedback(data, error, env);
</script>

<template>
  <div class="board">
    <div class="toolbar">
      <EnvToggle v-model="env" />
      <span v-if="updatedAt !== null" class="updated">updated {{ formatClock(updatedAt) }}</span>
      <button type="button" class="refresh" @click="refresh">Refresh</button>
    </div>

    <div class="live" role="status">
      <p v-if="data !== null && failure !== null" class="stale-note">
        {{ failure }} Showing the last good data from
        {{ updatedAt !== null ? formatClock(updatedAt) : "earlier" }}: it may be out of date.
      </p>
      <p v-else-if="recovered" class="recovered">Updates have resumed; the data is current.</p>
    </div>

    <ConnectForm v-if="error === 'unauthorized'" @connected="refresh" />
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
            :services="data.services"
            :env="data.env"
            :generated-at="data.generatedAt"
          />
          <BoxCard :box="data.box" />
        </div>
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

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}

.updated {
  font-size: 13px;
  color: var(--text-muted);
  font-family: var(--font-mono);
}

.refresh {
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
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

.stale-note {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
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
.lower {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}
</style>
