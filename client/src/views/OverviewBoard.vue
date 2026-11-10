<script setup lang="ts">
import { computed, onBeforeUnmount, onErrorCaptured, ref, watch } from "vue";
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
  config:
    "The API address is not allowed: sending the token over plain http to a non-local host would expose it. Use https or a local address (VITE_API_BASE).",
};

// Belt for the boundary check in api/overview-shape.ts: if a board part still throws while
// rendering, say the answer is unreadable instead of leaving half a page.
const renderFailed = ref(false);
onErrorCaptured(() => {
  renderFailed.value = true;
  return false;
});
watch(data, () => (renderFailed.value = false));

const failure = computed(() =>
  renderFailed.value
    ? ERROR_TEXT.invalid
    : error.value === null || error.value === "unauthorized"
      ? null
      : ERROR_TEXT[error.value],
);

// One short polite message when refreshing starts working again after a failure; the failure
// itself is the stale note in the same live region. Not repeated on every poll.
const RECOVERED_SHOWN_MS = 8_000;
const recovered = ref(false);
let recoveredTimer: ReturnType<typeof setTimeout> | undefined;
watch(error, (now, before) => {
  clearTimeout(recoveredTimer);
  recovered.value = false;
  if (now === null && before !== null && before !== "unauthorized" && data.value !== null) {
    recovered.value = true;
    recoveredTimer = setTimeout(() => (recovered.value = false), RECOVERED_SHOWN_MS);
  }
});
watch(env, () => {
  clearTimeout(recoveredTimer);
  recovered.value = false;
});
onBeforeUnmount(() => clearTimeout(recoveredTimer));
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
