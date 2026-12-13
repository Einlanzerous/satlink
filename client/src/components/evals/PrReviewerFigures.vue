<script setup lang="ts">
import { computed } from "vue";
import { EVAL_WINDOWS, type PrReviewerEval, type PrReviewWindow } from "@satlink/shared";
import { percentileText, shareText } from "../../lib/evals";
import { formatCount, formatTime, formatTokens } from "../../lib/format";

// The PR reviewer's figures over 7 and 30 days side by side, in place of the design's score and
// sparkline: a catch rate is not measured, and trailing totals and percentiles make no trend.
const props = defineProps<{ value: PrReviewerEval }>();

const windows = computed(() => EVAL_WINDOWS.map((name) => props.value.windows[name]));
const HEAD = { "7d": "Last 7 days", "30d": "Last 30 days" } as const;
const PASSES: Array<[keyof PrReviewWindow["passes"], string]> = [
  ["one", "1"],
  ["two", "2"],
  ["three", "3"],
  ["four", "4"],
  ["fivePlus", "5+"],
];
const SHARES = [
  ["firstPassConverged", "Single clean pass", "One pass, within its turn budget, no malfunction"],
  ["exhausted", "Turn budget exhausted", "The reviewer ran out of turns"],
] as const;
const PERCENTILES = [
  ["p50", "Tokens per PR, median"],
  ["p90", "Tokens per PR, 90th percentile"],
] as const;
</script>

<template>
  <div class="figures">
    <table>
      <caption class="sr">
        PR reviewer figures over the last 7 and 30 days
      </caption>
      <thead>
        <tr>
          <th scope="col"><span class="sr">Measure</span></th>
          <th v-for="w in windows" :key="w.window" scope="col">{{ HEAD[w.window] }}</th>
        </tr>
      </thead>
      <tbody>
        <tr data-row="prs">
          <th scope="row">Pull requests reviewed</th>
          <td v-for="w in windows" :key="w.window" class="big">{{ formatCount(w.prs) }}</td>
        </tr>
        <tr v-for="[key, label, hint] in SHARES" :key="key" :data-row="key">
          <th scope="row">
            {{ label }}
            <span class="hint">{{ hint }}</span>
          </th>
          <td v-for="w in windows" :key="w.window">
            <template v-if="shareText(w[key]).percent !== null">
              <span class="big">{{ shareText(w[key]).percent }}</span>
              <span class="of">{{ shareText(w[key]).count }}</span>
            </template>
            <span v-else class="of">{{ shareText(w[key]).count }}</span>
          </td>
        </tr>
        <tr v-for="[key, label] in PERCENTILES" :key="key" :data-row="key">
          <th scope="row">
            {{ label }}
            <span class="hint">Attributed rows only, so a lower bound</span>
          </th>
          <td v-for="w in windows" :key="w.window" class="big">
            {{ percentileText(w.tokensPerPr[key]) }}
          </td>
        </tr>
        <tr data-row="unattributed">
          <th scope="row">
            Reviewer calls with no PR
            <span class="hint">In none of the figures above</span>
          </th>
          <td v-for="w in windows" :key="w.window">
            <span class="big">{{ formatCount(w.unattributed.calls) }}</span>
            <span class="of">{{ formatTokens(w.unattributed.tokens) }} tokens</span>
          </td>
        </tr>
      </tbody>
    </table>

    <table class="passes">
      <caption>
        Pull requests by number of review passes
      </caption>
      <thead>
        <tr>
          <th scope="col"><span class="sr">Window</span></th>
          <th v-for="[key, label] in PASSES" :key="key" scope="col">{{ label }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="w in windows" :key="w.window">
          <th scope="row">{{ HEAD[w.window] }}</th>
          <td v-for="[key] in PASSES" :key="key">
            <span class="cell">{{ formatCount(w.passes[key]) }}</span>
          </td>
        </tr>
      </tbody>
    </table>

    <p v-for="w in windows" :key="w.window" class="note">
      {{ HEAD[w.window] }}: complete from {{ formatTime(w.coversFrom) }}.
    </p>
    <p class="note">
      Newest review seen by Switchyard: {{ formatTime(value.windows["7d"].latestObservationAt) }}.
      Per-PR figures cover every retained pass of a PR; calls with no PR are counted inside the
      window only.
    </p>
  </div>
</template>

<style scoped>
.figures {
  flex: 1 1 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 12px 40px;
  min-width: 0;
}

table {
  flex: 1 1 380px;
  border-collapse: collapse;
  min-width: 0;
  font-size: 13px;
}

.passes {
  flex: 0 1 340px;
}

caption {
  text-align: left;
  padding-bottom: 6px;
  font-weight: 600;
}

th,
td {
  padding: 8px 8px 8px 0;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--border);
}

thead th {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-muted);
}

tbody th {
  font-weight: 500;
}

.hint,
.of {
  display: block;
  font-size: 12px;
  font-weight: 400;
  color: var(--text-muted);
}

.big {
  font-family: var(--font-mono);
  font-size: 16px;
  font-weight: 500;
}

/* The Practices matrix's cell shape, in the neutral tone: a count is not a state. */
.cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 26px;
  padding: 0 4px;
  border-radius: 7px;
  background: var(--chip-neutral-bg);
  color: var(--chip-neutral-fg);
  font-family: var(--font-mono);
  font-weight: 700;
}

.note {
  flex: 1 1 100%;
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
