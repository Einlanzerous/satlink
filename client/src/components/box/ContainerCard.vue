<script setup lang="ts">
import { computed, ref, useId } from "vue";
import type { BoxResponse } from "@satlink/shared";
import {
  changeText,
  sortContainers,
  type ContainerSort,
  type SortDirection,
} from "../../lib/box-page";
import { formatBytes } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import TrendLine from "../TrendLine.vue";

const props = defineProps<{ containers: BoxResponse["containers"] }>();

// The biggest first until a column is picked; the rest are one click away.
const SHOWN = 6;
const expanded = ref(false);
const bodyId = useId();

const COLUMNS: Array<{ key: ContainerSort; label: string }> = [
  { key: "name", label: "Container" },
  { key: "used", label: "Now" },
  { key: "limit", label: "Limit" },
  { key: "change", label: "7 d" },
];
const sortKey = ref<ContainerSort>("used");
const direction = ref<SortDirection>("desc");
const query = ref("");

function sortBy(key: ContainerSort): void {
  if (sortKey.value === key) {
    direction.value = direction.value === "asc" ? "desc" : "asc";
    return;
  }
  // Names read A to Z first, figures biggest first.
  sortKey.value = key;
  direction.value = key === "name" ? "asc" : "desc";
}

const needle = computed(() => query.value.trim().toLowerCase());
const sorted = computed(() =>
  props.containers.kind === "value"
    ? sortContainers(props.containers.value.rows, sortKey.value, direction.value)
    : [],
);
const matches = computed(() =>
  sorted.value.filter((c) => c.name.toLowerCase().includes(needle.value)),
);
// A search shows every match; otherwise the first few until all are asked for.
const shown = computed(() =>
  needle.value !== "" || expanded.value ? matches.value : matches.value.slice(0, SHOWN),
);
</script>

<template>
  <Card class="containers">
    <div class="head">
      <h2>Containers: memory</h2>
      <span class="hint">now, and change over 7 d</span>
    </div>
    <ReadingView :reading="containers" class="fill">
      <template #value="{ value }">
        <div class="find">
          <input
            v-model="query"
            type="search"
            placeholder="Search containers"
            aria-label="Search containers"
          />
          <span v-if="needle !== ''" class="hint" role="status"
            >{{ matches.length }} of {{ value.rows.length }}</span
          >
        </div>
        <p v-if="needle !== '' && matches.length === 0" class="hint">
          No container matches “{{ query.trim() }}”.
        </p>
        <div v-else class="scroll">
          <table>
            <thead>
              <tr>
                <th
                  v-for="col in COLUMNS"
                  :key="col.key"
                  scope="col"
                  :aria-sort="
                    sortKey !== col.key ? 'none' : direction === 'asc' ? 'ascending' : 'descending'
                  "
                >
                  <button type="button" class="sort" @click="sortBy(col.key)">
                    {{ col.label }}
                    <span aria-hidden="true" class="arrow">{{
                      sortKey !== col.key ? "" : direction === "asc" ? "▲" : "▼"
                    }}</span>
                  </button>
                </th>
                <th scope="col">Trend</th>
              </tr>
            </thead>
            <tbody :id="bodyId">
              <tr v-for="c in shown" :key="c.name">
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
          v-if="needle === '' && value.rows.length > SHOWN"
          type="button"
          class="more"
          :aria-expanded="expanded"
          :aria-controls="bodyId"
          @click="expanded = !expanded"
        >
          {{ expanded ? `Show only ${SHOWN}` : `Show all ${value.rows.length} containers` }}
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

.find {
  display: flex;
  align-items: center;
  gap: 10px;
}

.find input {
  flex: 0 1 280px;
  min-width: 0;
  min-height: 36px;
  box-sizing: border-box;
  padding: 7px 12px;
  font: inherit;
  font-size: 13px;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
}

.sort {
  padding: 4px 0;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  color: inherit;
  background: none;
  border: 0;
  cursor: pointer;
}

.arrow {
  display: inline-block;
  width: 1em;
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

p.hint {
  margin: 0;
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
