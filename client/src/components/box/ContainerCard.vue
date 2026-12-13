<script setup lang="ts">
import { ref, useId } from "vue";
import type { BoxResponse } from "@satlink/shared";
import { changeText } from "../../lib/box-page";
import { formatBytes } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import TrendLine from "../TrendLine.vue";

defineProps<{ containers: BoxResponse["containers"] }>();

// The biggest first; the rest are one click away.
const SHOWN = 6;
const expanded = ref(false);
const bodyId = useId();
</script>

<template>
  <Card class="containers">
    <div class="head">
      <h2>Biggest consumers: memory</h2>
      <span class="hint">by container · now, and change over 7 d</span>
    </div>
    <ReadingView :reading="containers" class="fill">
      <template #value="{ value }">
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Container</th>
                <th scope="col">Now</th>
                <th scope="col">Limit</th>
                <th scope="col">7 d</th>
                <th scope="col">Trend</th>
              </tr>
            </thead>
            <tbody :id="bodyId">
              <tr v-for="c in expanded ? value.rows : value.rows.slice(0, SHOWN)" :key="c.name">
                <th scope="row" :title="c.name">{{ c.name }}</th>
                <td class="mono">{{ formatBytes(c.usedBytes) }}</td>
                <td class="mono muted">
                  {{ c.limitBytes === null ? "no limit" : formatBytes(c.limitBytes) }}
                </td>
                <td class="mono muted">{{ changeText(c.change7d) }}</td>
                <td class="trend">
                  <TrendLine
                    v-if="c.trend.some((p) => p !== null)"
                    :points="c.trend"
                    :label="`${c.name} memory over 7 d`"
                  />
                  <span v-else class="muted">no history</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <button
          v-if="value.rows.length > SHOWN"
          type="button"
          class="more"
          :aria-expanded="expanded"
          :aria-controls="bodyId"
          @click="expanded = !expanded"
        >
          {{ expanded ? `Show the biggest ${SHOWN}` : `Show all ${value.rows.length} containers` }}
        </button>
      </template>
    </ReadingView>
  </Card>
</template>

<style scoped>
.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}

h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.hint {
  font-size: 12px;
  color: var(--text-muted);
}

/* Two classes, to win over ReadingView's own wrapping row. */
.fill.reading {
  display: flex;
  flex-direction: column;
  flex-wrap: nowrap;
  align-items: stretch;
  gap: 12px;
}

.scroll {
  overflow-x: auto;
}

table {
  width: 100%;
  min-width: 560px;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 13px;
}

th,
td {
  padding: 8px;
  height: 43px;
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid var(--border-faint);
}

thead th {
  height: auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  background: var(--surface-sunken);
}

thead th:first-child {
  width: 32%;
}

thead th:last-child {
  width: 22%;
}

tbody th {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

tbody tr:last-child > * {
  border-bottom: 0;
}

.mono {
  font-family: var(--font-mono);
}

.muted {
  color: var(--text-muted);
}

.trend {
  color: var(--accent);
}

.more {
  align-self: flex-start;
  min-height: 36px;
  padding: 7px 14px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  cursor: pointer;
}

.more:hover {
  background: var(--surface-hover);
}
</style>
