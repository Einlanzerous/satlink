<script setup lang="ts">
import { computed, ref } from "vue";
import { getPractices } from "../api/client";
import Card from "../components/Card.vue";
import AccessDenied from "../components/AccessDenied.vue";
import ConnectionNote from "../components/ConnectionNote.vue";
import ReloadButton from "../components/ReloadButton.vue";
import GapDetail from "../components/GapDetail.vue";
import PracticesKpis from "../components/PracticesKpis.vue";
import PracticesMatrix from "../components/PracticesMatrix.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { formatTime } from "../lib/format";
import {
  PRACTICES_POLL_MS,
  UNAVAILABLE_TEXT,
  filterCounts,
  matches,
  type PracticesOk,
  type RowFilter,
} from "../lib/practices";

const key = ref("practices");
const polled = usePolled(getPractices, key, PRACTICES_POLL_MS);
const { data, notice, updatedAt, checkedAt, refresh } = polled;

const { renderFailed, failure } = useBoardFeedback(polled, key);
// The note stands over kept data, and alone for a lapsed sign-in with none to keep. With no data
// otherwise, the card below says it.
const noted = computed(
  () => notice.value === "signin" || (data.value !== null && !renderFailed.value),
);

const ok = computed<PracticesOk | null>(() => (data.value?.kind === "ok" ? data.value : null));

const filter = ref<RowFilter>("all");
const selectedRepo = ref<string | null>(null);

const counts = computed(() => (ok.value ? filterCounts(ok.value.rows, ok.value.columns) : null));
const visibleRows = computed(() =>
  ok.value ? ok.value.rows.filter((r) => matches(r, ok.value!.columns, filter.value)) : [],
);
// A selection the filter (or a newer scan) took away is no selection: the panel never describes a
// row that is not on screen.
const selectedRow = computed(
  () => visibleRows.value.find((r) => r.repo === selectedRepo.value) ?? null,
);
const unreadableByColumn = computed(() =>
  Object.fromEntries((ok.value?.columns ?? []).map((c) => [c.id, c.unreadableCells])),
);

const FILTERS: Array<[RowFilter, string]> = [
  ["all", "All repos"],
  ["gap", "Has a gap"],
  ["unreadable", "Unreadable"],
  ["services", "Services only"],
];

const LATEST_RUN_TEXT = {
  unavailable: "The newest scan attempt was unavailable, so this is the previous scan.",
  error: "The newest scan attempt ended in an error, so this is the previous scan.",
} as const;
</script>

<template>
  <div class="board">
    <div class="toolbar">
      <div class="pills" role="group" aria-label="Filter repos">
        <button
          v-for="[id, label] in FILTERS"
          :key="id"
          type="button"
          class="pill"
          :aria-pressed="filter === id"
          :disabled="counts === null"
          @click="filter = id"
        >
          {{ label }}<template v-if="counts !== null"> · {{ counts[id] }}</template>
        </button>
      </div>
    </div>
    <p class="lede">
      What every repo in the estate should have, read from each repo's default branch.
    </p>

    <div class="live" role="status">
      <ConnectionNote
        v-if="noted && failure !== null"
        class="pinned"
        :words="failure"
        :since="data !== null && !renderFailed ? updatedAt : null"
        :now="checkedAt"
      />
    </div>

    <AccessDenied v-if="notice === 'refused'" @retry="refresh" />
    <template v-else-if="data === null && notice === 'signin'" />
    <Card v-else-if="data === null && notice === 'none'" class="state" aria-busy="true">
      <p>Loading the practices…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No practices to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
      <ReloadButton />
    </Card>
    <Card v-else-if="data.kind === 'unavailable'" class="state" title="No practices scan to show">
      <p role="status" :data-reason="data.reason">
        {{ UNAVAILABLE_TEXT[data.reason] }} There is no matrix and no figure until a scan exists.
      </p>
    </Card>
    <Card v-else-if="data.kind === 'not_wired'" class="state not-wired" title="Not wired yet">
      <p>
        The practices scan is not part of this build ({{ data.ticket }}), so it shows nothing rather
        than a guess.
      </p>
    </Card>
    <div v-else-if="ok !== null" class="data">
      <p class="scan" :data-status="ok.scan.status">
        Scanned {{ formatTime(ok.scan.scannedAt) }} · scan {{ ok.scan.status }}
        <template v-if="ok.scan.reposUnreadable > 0"
          >· {{ ok.scan.reposUnreadable }} of {{ ok.scan.reposTotal }} repos have unreadable
          cells</template
        >
        <template v-if="ok.scan.latestRun === 'unavailable' || ok.scan.latestRun === 'error'">
          · {{ LATEST_RUN_TEXT[ok.scan.latestRun] }}</template
        >
      </p>
      <p v-if="ok.scan.datedInFuture" class="stale-note" role="alert">
        This scan is dated in the future ({{ formatTime(ok.scan.scannedAt) }}): a clock is wrong
        somewhere, so do not read it as fresh.
      </p>
      <p v-else-if="ok.scan.stale" class="stale-note" role="alert">
        This scan is stale: it was taken {{ formatTime(ok.scan.scannedAt) }}, and a newer one is
        overdue. What follows may be out of date.
      </p>
      <PracticesKpis :kpis="ok.kpis" :unreadable-by-column="unreadableByColumn" />
      <div class="lower">
        <PracticesMatrix
          :columns="ok.columns"
          :rows="visibleRows"
          :selected="selectedRepo"
          @select="selectedRepo = $event"
        />
        <GapDetail :row="selectedRow" :columns="ok.columns" />
      </div>
    </div>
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

.pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pill {
  min-height: 36px;
  padding: 7px 14px;
  border: 1px solid var(--border-strong);
  border-radius: 99px;
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.pill[aria-pressed="true"] {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

/* No board, nothing to filter: visibly inert, not just a different cursor. */
.pill:disabled {
  cursor: default;
  opacity: 0.55;
  border-style: dashed;
}

.lede,
.scan,
.state p {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}

.scan {
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.not-wired {
  border-style: dashed;
  border-color: var(--border-strong);
}

.live {
  display: contents;
}

.lower {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}
</style>
