<script setup lang="ts">
import { computed, ref } from "vue";
import type { ApiError } from "../api/client";
import { getOverview } from "../api/client";
import type { OverviewEnv } from "@satlink/shared";
import BoxCard from "../components/BoxCard.vue";
import Card from "../components/Card.vue";
import ConnectForm from "../components/ConnectForm.vue";
import EnvToggle from "../components/EnvToggle.vue";
import OverviewKpis from "../components/OverviewKpis.vue";
import ServicesTable from "../components/ServicesTable.vue";
import StatusBanner from "../components/StatusBanner.vue";
import { usePolled } from "../composables/usePolled";
import { formatClock } from "../lib/format";

const env = ref<OverviewEnv>("prod");
const { data, error, loading, updatedAt, refresh } = usePolled(() => getOverview(env.value), env);

// Words for the failure, never the raw error. `unauthorized` has its own form.
const ERROR_TEXT: Record<Exclude<ApiError, "unauthorized">, string> = {
  server: "The Satlink server reported an error.",
  network: "The Satlink server could not be reached.",
  invalid: "The Satlink server sent an answer this board cannot read.",
};
const failure = computed(() =>
  error.value === null || error.value === "unauthorized" ? null : ERROR_TEXT[error.value],
);
</script>

<template>
  <div class="board">
    <div class="toolbar">
      <EnvToggle v-model="env" />
      <span v-if="updatedAt !== null" class="updated">updated {{ formatClock(updatedAt) }}</span>
      <button type="button" class="refresh" @click="refresh">Refresh</button>
    </div>

    <ConnectForm v-if="error === 'unauthorized'" @connected="refresh" />
    <Card v-else-if="loading && data === null" class="state" aria-busy="true">
      <p>Loading the overview…</p>
    </Card>
    <Card v-else-if="data === null" class="state" title="No overview to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
    </Card>
    <template v-else>
      <p v-if="failure !== null" class="stale-note" role="alert">
        {{ failure }} Showing the last good data from
        {{ updatedAt !== null ? formatClock(updatedAt) : "earlier" }}: it may be out of date.
      </p>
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

.stale-note {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
  font-weight: 600;
  font-size: 13px;
}

/* Last good data after a failed refresh: visibly muted, never blanked. */
.outdated {
  opacity: 0.6;
}

.lower {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}
</style>
