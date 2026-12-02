<script setup lang="ts">
import { computed, ref } from "vue";
import { getPractices } from "../../api/client";
import { useBoardFeedback } from "../../composables/useBoardFeedback";
import { usePolled } from "../../composables/usePolled";
import { formatTime } from "../../lib/format";
import {
  PRACTICES_POLL_MS,
  UNAVAILABLE_TEXT,
  cellState,
  coverageText,
  rowCoverage,
  rowForService,
} from "../../lib/practices";
import { assertNever } from "../../lib/reading";
import { STATE_SPECS, type CellState } from "../../lib/state-spec";
import Card from "../Card.vue";
import ConnectionNote from "../ConnectionNote.vue";
import PracticeMark from "../PracticeMark.vue";

// One repo's row of `GET /api/practices`, matched to the service by the repo list's record of
// which compose services run the repo's image. It reads on its own: a failure here costs this
// card and nothing else on the page.
const props = defineProps<{ service: string }>();

const key = ref("practices");
const polled = usePolled(getPractices, key, PRACTICES_POLL_MS);
const { data, notice, updatedAt, checkedAt } = polled;
const { renderFailed, failure } = useBoardFeedback(polled, key);

const LATEST_RUN_FAILED = {
  unavailable: "The newest scan attempt was unavailable",
  error: "The newest scan attempt ended in an error",
} as const;

// Everything the card can be, decided once. A failed latest run hides the earlier scan here, as on
// the Overview (invariants 15 and 18): the Practices board is where the old scan is still shown.
// With no data the note also carries "nothing is shown": there is no old time to give.
const note = computed(() => {
  if (failure.value === null || renderFailed.value) return null;
  if (data.value !== null || notice.value === "signin") return failure.value;
  return `${failure.value} Nothing is shown.`;
});

const view = computed(() => {
  if (notice.value === "refused") return { kind: "words", text: "Access required." } as const;
  const body = data.value;
  if (renderFailed.value) {
    return { kind: "words", text: `${failure.value} Nothing is shown.` } as const;
  }
  if (body === null) {
    // Flagged or signed out with nothing to keep: the note says it.
    return failure.value === null
      ? ({ kind: "words", text: "Loading the practices…" } as const)
      : ({ kind: "none" } as const);
  }
  switch (body.kind) {
    case "unavailable":
      return { kind: "words", text: UNAVAILABLE_TEXT[body.reason] } as const;
    case "not_wired":
      return {
        kind: "words",
        text: `Not wired: the practices scan is not part of this build (${body.ticket}).`,
      } as const;
    case "ok": {
      const { latestRun, scannedAt } = body.scan;
      if (latestRun === "unavailable" || latestRun === "error") {
        return {
          kind: "words",
          text: `${LATEST_RUN_FAILED[latestRun]}, so no practice is shown here. The previous scan was ${formatTime(scannedAt)}.`,
        } as const;
      }
      const row = rowForService(body.rows, props.service);
      if (row === null) {
        return {
          kind: "words",
          text: "No confident match: the latest scan does not record exactly one repo as running this service, so no practices are shown.",
        } as const;
      }
      return {
        kind: "row",
        scan: body.scan,
        repo: row.repo,
        coverage: rowCoverage(row, body.columns),
        checks: body.columns.map((column) => {
          const state: CellState = cellState(row, column);
          const explained = state === "missing" || state === "stale" || state === "unreadable";
          return {
            id: column.id,
            label: column.column,
            state,
            word: STATE_SPECS[state].label,
            note: explained
              ? (row.cells[column.id]?.evidence ?? "")
              : state === "not_defined" && column.decidedBy !== null
                ? `decided by ${column.decidedBy}`
                : "",
          };
        }),
      } as const;
    }
    default:
      return assertNever(body);
  }
});
</script>

<template>
  <Card class="practices">
    <div class="top">
      <h2>Practices for this repo</h2>
      <!-- A fraction only when every applicable cell was read: otherwise the sentence below. -->
      <span
        v-if="view.kind === 'row' && view.coverage.unknown === 0 && view.coverage.of > 0"
        class="count"
        >{{ view.coverage.present }} / {{ view.coverage.of }}</span
      >
    </div>
    <!-- Words from an earlier answer are flagged like its cells would be. -->
    <div class="live" role="status">
      <ConnectionNote v-if="note !== null" :words="note" :since="updatedAt" :now="checkedAt" />
    </div>
    <p v-if="view.kind === 'words'" class="words" role="status">{{ view.text }}</p>
    <template v-else-if="view.kind === 'row'">
      <p v-if="view.scan.datedInFuture" class="stale-note">
        This scan is dated in the future ({{ formatTime(view.scan.scannedAt) }}): do not read it as
        fresh.
      </p>
      <p v-else-if="view.scan.stale" class="stale-note">
        Stale scan, as of {{ formatTime(view.scan.scannedAt) }}.
      </p>
      <p class="words">
        <span class="repo">{{ view.repo }}</span> · scanned {{ formatTime(view.scan.scannedAt) }}
      </p>
      <p v-if="view.coverage.unknown > 0 || view.coverage.of === 0" class="words" data-coverage>
        {{ coverageText(view.coverage) }}
      </p>
      <ul>
        <li v-for="c in view.checks" :key="c.id">
          <PracticeMark :state="c.state" :context="`${view.repo}, ${c.label}`" />
          <span class="name">{{ c.label }}</span>
          <span class="state">{{ c.word }}</span>
          <span v-if="c.note !== ''" class="note">{{ c.note }}</span>
        </li>
      </ul>
    </template>
  </Card>
</template>

<style scoped>
.practices {
  gap: 8px;
}

.top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.count,
.repo {
  font-family: var(--font-mono);
  font-size: 12px;
}

.count {
  color: var(--text-muted);
}

.live {
  display: contents;
}

.words {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 10px;
  font-size: 13px;
}

li :deep(.mark) {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  font-size: 11px;
}

.state {
  font-size: 12px;
  color: var(--text-muted);
}

.note {
  grid-column: 2 / -1;
  font-size: 12px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
</style>
