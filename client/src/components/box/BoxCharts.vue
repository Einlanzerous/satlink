<script setup lang="ts">
import { computed } from "vue";
import type { BoxResponse, BoxSeries } from "@satlink/shared";
import {
  formatSince,
  noHistoryShare,
  RANGE_AGO,
  RANGE_LABEL,
  seriesPeak,
  seriesValues,
  TEMP_LINE,
} from "../../lib/box-page";
import { niceCeil } from "../../lib/chart";
import { formatBytes } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import BoxChart from "./BoxChart.vue";

const props = defineProps<{ box: BoxResponse }>();

const range = computed(() => props.box.range);
const ago = computed(() => RANGE_AGO[range.value]);
const empty = (series: BoxSeries) => noHistoryShare(series, props.box.from, props.box.to);
const sinceNote = (series: BoxSeries) =>
  series.since === null
    ? null
    : `Collected since ${formatSince(series.since, range.value)}, so the ${RANGE_LABEL[range.value]} range starts part empty.`;

// Only the lines that can be drawn; the rest are listed under the chart with their reason.
const temps = computed(() =>
  props.box.charts.temps.flatMap(({ line, reading }) =>
    reading.kind === "value" ? [{ line, reading, series: reading.value }] : [],
  ),
);
const unreadTemps = computed(() =>
  props.box.charts.temps.filter((t) => t.reading.kind !== "value"),
);
const tempTop = computed(() =>
  niceCeil(Math.max(0, ...temps.value.map((t) => seriesPeak(t.series.points) ?? 0)), 100),
);
const tempLines = computed(() =>
  temps.value.map((t) => ({
    key: t.line,
    tone: TEMP_LINE[t.line].tone,
    values: seriesValues(t.series.points),
  })),
);
const tempLabel = computed(() => {
  const peaks = temps.value.map(
    (t) => `${TEMP_LINE[t.line].label} peak ${Math.round(seriesPeak(t.series.points) ?? 0)} °C`,
  );
  return `Temperatures over ${RANGE_LABEL[range.value]}: ${peaks.join(", ")}`;
});
// One sentence for the lines that start late, not one each.
const tempSince = computed(() => {
  const late = temps.value.flatMap((t) =>
    t.series.since === null
      ? []
      : [`${TEMP_LINE[t.line].label} ${formatSince(t.series.since, range.value)}`],
  );
  return late.length === 0
    ? null
    : `Collected since: ${late.join(", ")}. The ${RANGE_LABEL[range.value]} range starts part empty.`;
});
// The shading stops where the oldest line starts.
const tempEmpty = computed(() => Math.min(...temps.value.map((t) => empty(t.series))));

// The figures beside a chart's title are the current sensors, not the chart's last bucket.
const tempNow = computed(() => {
  const rows = [props.box.sensors.board, props.box.sensors.gpu].flatMap((r) =>
    r.kind === "value" ? r.value : [],
  );
  const parts = [
    ["CPU", rows.find((r) => r.label === "CPU package")],
    ["GPU", rows.find((r) => r.label.startsWith("GPU junction"))],
    ["NVMe", rows.find((r) => r.label === "NVMe 1")],
  ] as const;
  const known = parts.flatMap(([name, row]) =>
    row && !row.stale ? [`${name} ${Math.round(row.celsius)}`] : [],
  );
  return known.length === 0 ? null : `${known.join(" · ")} °C`;
});
</script>

<template>
  <div class="charts">
    <Card class="chart-card" data-chart="cpu">
      <div class="head">
        <h2>CPU utilisation</h2>
        <span v-if="box.now.cpuPercent.kind === 'value' && !box.now.cpuPercent.stale" class="now"
          >now {{ Math.round(box.now.cpuPercent.value) }}%</span
        >
      </div>
      <ReadingView :reading="box.charts.cpu" class="fill">
        <template #value="{ value }">
          <BoxChart
            :lines="[{ key: 'cpu', tone: 'accent', values: seriesValues(value.points) }]"
            :top="100"
            top-label="100%"
            :ago="ago"
            :empty="empty(value)"
            area
            :label="`CPU utilisation over ${RANGE_LABEL[range]}, peak ${Math.round(seriesPeak(value.points) ?? 0)}%`"
          />
          <p v-if="sinceNote(value)" class="note">{{ sinceNote(value) }}</p>
        </template>
      </ReadingView>
    </Card>

    <Card class="chart-card" data-chart="memory">
      <div class="head">
        <h2>Host memory</h2>
        <span v-if="box.memory.kind === 'value' && !box.memory.stale" class="now"
          >now {{ formatBytes(box.memory.value.usedBytes) }}</span
        >
      </div>
      <ReadingView :reading="box.charts.memory" class="fill">
        <template #value="{ value }">
          <BoxChart
            :lines="[{ key: 'memory', tone: 'accent', values: seriesValues(value.points) }]"
            :top="value.totalBytes"
            :top-label="formatBytes(value.totalBytes)"
            :ago="ago"
            :empty="empty(value)"
            area
            :label="`Host memory over ${RANGE_LABEL[range]}, peak ${formatBytes(seriesPeak(value.points) ?? 0)} of ${formatBytes(value.totalBytes)}`"
          />
          <p v-if="sinceNote(value)" class="note">{{ sinceNote(value) }}</p>
        </template>
      </ReadingView>
    </Card>

    <Card class="chart-card" data-chart="gpu">
      <div class="head"><h2>GPU memory</h2></div>
      <ReadingView :reading="box.charts.gpu" class="fill">
        <template #value="{ value }">
          <div v-for="c in value.cards" :key="c.card" class="gpu">
            <p class="now">
              <template v-if="value.cards.length > 1">{{ c.card }}: </template>
              <template v-if="seriesPeak(c.points) !== null"
                >peak {{ formatBytes(seriesPeak(c.points) ?? 0) }} of
                {{ formatBytes(c.totalBytes) }}</template
              >
              <template v-else>no sample in this range</template>
            </p>
            <BoxChart
              :lines="[{ key: c.card, tone: 'accent', values: seriesValues(c.points) }]"
              :top="c.totalBytes"
              :top-label="formatBytes(c.totalBytes)"
              :ago="ago"
              :empty="empty(c)"
              area
              :label="`${c.card} memory over ${RANGE_LABEL[range]}`"
            />
            <p v-if="sinceNote(c)" class="note">{{ sinceNote(c) }}</p>
          </div>
        </template>
      </ReadingView>
      <p class="note">
        Utilisation now
        <ReadingView :reading="box.now.gpuBusyPercent" compact>
          <template #value="{ value }">{{ Math.round(value) }}%</template>
        </ReadingView>
      </p>
    </Card>

    <Card class="chart-card" data-chart="temps">
      <div class="head">
        <h2>Temperatures</h2>
        <span v-if="tempNow !== null" class="now">{{ tempNow }}</span>
      </div>
      <template v-if="temps.length > 0">
        <BoxChart
          :lines="tempLines"
          :top="tempTop"
          :top-label="`${tempTop} °C`"
          :ago="ago"
          :empty="tempEmpty"
          :label="tempLabel"
        />
        <p class="note">
          <template v-for="(t, i) in temps" :key="t.line"
            ><template v-if="i > 0"> · </template
            ><span class="legend" :class="`tone-${TEMP_LINE[t.line].tone}`">{{
              TEMP_LINE[t.line].label
            }}</span></template
          >. Every sensor is in the table below.
        </p>
        <p v-if="tempSince !== null" class="note">{{ tempSince }}</p>
        <template v-for="t in temps" :key="t.line">
          <p v-if="t.reading.stale" class="note">
            {{ TEMP_LINE[t.line].label }}: <ReadingView :reading="t.reading" compact />
          </p>
        </template>
      </template>
      <p v-for="t in unreadTemps" :key="t.line" class="note">
        {{ TEMP_LINE[t.line].label }}: <ReadingView :reading="t.reading" />
      </p>
    </Card>
  </div>
</template>

<style scoped>
.charts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr));
  gap: 20px;
  align-items: start;
}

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

.now,
.note {
  font-size: 12px;
  color: var(--text-muted);
}

.now,
.note {
  margin: 0;
}

/* Two classes, to win over ReadingView's own wrapping row. */
.fill.reading {
  display: flex;
  flex-direction: column;
  flex-wrap: nowrap;
  align-items: flex-start;
  gap: 8px;
}

.fill.reading[data-kind="value"] {
  align-items: stretch;
}

.gpu {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.legend {
  font-weight: 600;
}

.tone-accent {
  color: var(--accent);
}

.tone-bad {
  color: var(--state-bad);
}

.tone-info {
  color: var(--state-info);
}
</style>
