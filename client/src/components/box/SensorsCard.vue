<script setup lang="ts">
import { computed } from "vue";
import type { BoxResponse, SensorRow } from "@satlink/shared";
import { SOURCE_LABEL } from "../../lib/box-page";
import { formatTime } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";

const props = defineProps<{ sensors: BoxResponse["sensors"] }>();

// One table, so both groups share their columns; a group that cannot be read is a line under it.
const rows = computed<SensorRow[]>(() =>
  [props.sensors.board, props.sensors.gpu].flatMap((r) => (r.kind === "value" ? r.value : [])),
);
const unread = computed(() =>
  (
    [
      ["CPU, drive and board sensors", props.sensors.board],
      ["GPU sensors", props.sensors.gpu],
    ] as const
  ).filter(([, r]) => r.kind !== "value"),
);
</script>

<template>
  <Card class="sensors">
    <div class="head">
      <h2>All sensors</h2>
      <span class="hint">latest · highest in 24 h</span>
    </div>
    <div v-if="rows.length > 0" class="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Sensor</th>
            <th scope="col">Now</th>
            <th scope="col">24 h max</th>
            <th scope="col">Source</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id">
            <th scope="row">{{ r.label }}</th>
            <td>
              <span class="mono">{{ Math.round(r.celsius) }} °C</span>
              <span v-if="r.stale" class="stale">stale, as of {{ formatTime(r.asOf) }}</span>
            </td>
            <td class="mono">{{ Math.round(r.max24h) }} °C</td>
            <td>{{ SOURCE_LABEL[r.source] }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-for="[title, reading] in unread" :key="title" class="unread">
      {{ title }}: <ReadingView :reading="reading" />
    </p>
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

.scroll {
  overflow-x: auto;
}

table {
  width: 100%;
  min-width: 320px;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 13px;
}

th,
td {
  padding: 8px;
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid var(--border-faint);
}

thead th {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  background: var(--surface-sunken);
}

thead th:first-child {
  width: 40%;
}

tbody th {
  font-weight: 600;
  overflow-wrap: anywhere;
}

tbody tr:last-child > * {
  border-bottom: 0;
}

.mono {
  font-family: var(--font-mono);
}

.stale {
  display: block;
  font-size: 11px;
  font-weight: 600;
  color: var(--chip-warn-fg);
}

.unread {
  margin: 0;
  font-size: 13px;
}
</style>
