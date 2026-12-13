<script setup lang="ts">
import { computed } from "vue";
import type { BoxPoint, BoxResponse, BoxSeries, BoxTempLine } from "@satlink/shared";
import {
  bucketText,
  formatBucketTime,
  formatSince,
  noHistoryShare,
  RANGE_AGO,
  RANGE_LABEL,
  seriesPeak,
  seriesValues,
  TEMP_LINE,
  type ChartTone,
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

const percent = (v: number) => `${Math.round(v)}%`;
const celsius = (v: number) => `${Math.round(v)} °C`;

const times = (series: BoxSeries) => series.points.map((p) => formatBucketTime(p.at));
const rowFor = (
  key: string,
  tone: ChartTone,
  series: BoxSeries,
  index: number,
  format: (v: number) => string,
  prefix = "",
) => {
  const point: BoxPoint | undefined = series.points[index];
  return point === undefined
    ? []
    : [{ key, tone, text: prefix + bucketText(point, series.since, range.value, format) }];
};
const single = (series: BoxSeries, format: (v: number) => string) => (index: number) =>
  rowFor("value", "accent", series, index, format);

// A header figure with nothing current or nothing stored is a dash, never 0.
const figure = (value: number | null, format: (v: number) => string) =>
  value === null ? "—" : format(value);
const peakOf = (series: BoxSeries | null) => (series === null ? null : seriesPeak(series.points));

const cpuHead = computed(() => {
  const now = props.box.now.cpuPercent;
  const chart = props.box.charts.cpu;
  return {
    now: figure(now.kind === "value" && !now.stale ? now.value : null, percent),
    peak: figure(peakOf(chart.kind === "value" ? chart.value : null), percent),
  };
});
const memoryHead = computed(() => {
  const now = props.box.memory;
  const chart = props.box.charts.memory;
  return {
    now: figure(now.kind === "value" && !now.stale ? now.value.usedBytes : null, formatBytes),
    peak: figure(peakOf(chart.kind === "value" ? chart.value : null), formatBytes),
  };
});

// A card for each GPU, so every chart card has the one shape.
const gpus = computed(() => {
  const chart = props.box.charts.gpu;
  if (chart.kind !== "value") return [];
  const now = props.box.gpu;
  return chart.value.cards.map((c) => {
    const used =
      now.kind === "value" && !now.stale
        ? (now.value.cards.find((n) => n.card === c.card)?.usedBytes ?? null)
        : null;
    return {
      series: c,
      title: chart.value.cards.length > 1 ? `GPU memory · ${c.card}` : "GPU memory",
      now: figure(used, formatBytes),
      peak: figure(seriesPeak(c.points), formatBytes),
    };
  });
});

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
const tempTimes = computed(() => {
  const first = temps.value[0];
  return first === undefined ? [] : times(first.series);
});
const tempReadout = (index: number) =>
  temps.value.flatMap((t) =>
    rowFor(t.line, TEMP_LINE[t.line].tone, t.series, index, celsius, `${TEMP_LINE[t.line].label} `),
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

// The current figures are the current sensors, not the chart's last bucket.
const SENSOR: Record<BoxTempLine, (label: string) => boolean> = {
  cpu: (label) => label === "CPU package",
  gpu: (label) => label.startsWith("GPU junction"),
  nvme: (label) => label === "NVMe 1",
};
const tempNow = (line: BoxTempLine) => {
  const row = [props.box.sensors.board, props.box.sensors.gpu]
    .flatMap((r) => (r.kind === "value" ? r.value : []))
    .find((r) => SENSOR[line](r.label));
  return row && !row.stale ? row.celsius : null;
};
const legend = computed(() =>
  temps.value.map((t) => ({
    line: t.line,
    tone: TEMP_LINE[t.line].tone,
    label: TEMP_LINE[t.line].label,
    now: tempNow(t.line),
    peak: seriesPeak(t.series.points),
  })),
);
// The header is the hottest of the three, now and over the range.
const hottest = (values: Array<number | null>) => {
  const known = values.filter((v): v is number => v !== null);
  return figure(known.length === 0 ? null : Math.max(...known), celsius);
};
const tempHead = computed(() => ({
  now: hottest(legend.value.map((l) => l.now)),
  peak: hottest(legend.value.map((l) => l.peak)),
}));
</script>

<template>
  <div class="charts">
    <Card class="chart-card" data-chart="cpu">
      <div class="head">
        <h2>CPU utilisation</h2>
        <p class="stat">now {{ cpuHead.now }} | peak {{ cpuHead.peak }}</p>
      </div>
      <ReadingView :reading="box.charts.cpu" class="fill">
        <template #value="{ value }">
          <BoxChart
            :lines="[{ key: 'cpu', tone: 'accent', values: seriesValues(value.points) }]"
            :top="100"
            top-label="100%"
            :ago="ago"
            :empty="empty(value)"
            :times="times(value)"
            :readout="single(value, percent)"
            area
            :label="`CPU utilisation over ${RANGE_LABEL[range]}, peak ${cpuHead.peak}`"
          />
          <p v-if="sinceNote(value)" class="note">{{ sinceNote(value) }}</p>
        </template>
      </ReadingView>
    </Card>

    <Card class="chart-card" data-chart="memory">
      <div class="head">
        <h2>Host memory</h2>
        <p class="stat">now {{ memoryHead.now }} | peak {{ memoryHead.peak }}</p>
      </div>
      <ReadingView :reading="box.charts.memory" class="fill">
        <template #value="{ value }">
          <BoxChart
            :lines="[{ key: 'memory', tone: 'accent', values: seriesValues(value.points) }]"
            :top="value.totalBytes"
            :top-label="formatBytes(value.totalBytes)"
            :ago="ago"
            :empty="empty(value)"
            :times="times(value)"
            :readout="single(value, formatBytes)"
            area
            :label="`Host memory over ${RANGE_LABEL[range]}, peak ${memoryHead.peak} of ${formatBytes(value.totalBytes)}`"
          />
          <p v-if="sinceNote(value)" class="note">{{ sinceNote(value) }}</p>
        </template>
      </ReadingView>
    </Card>

    <Card v-if="gpus.length === 0" class="chart-card" data-chart="gpu">
      <div class="head">
        <h2>GPU memory</h2>
        <p class="stat">now — | peak —</p>
      </div>
      <ReadingView :reading="box.charts.gpu" class="fill" />
    </Card>
    <Card v-for="g in gpus" :key="g.series.card" class="chart-card" data-chart="gpu">
      <div class="head">
        <h2>{{ g.title }}</h2>
        <p class="stat">now {{ g.now }} | peak {{ g.peak }}</p>
      </div>
      <ReadingView :reading="box.charts.gpu" class="fill">
        <template #value>
          <BoxChart
            :lines="[{ key: g.series.card, tone: 'accent', values: seriesValues(g.series.points) }]"
            :top="g.series.totalBytes"
            :top-label="formatBytes(g.series.totalBytes)"
            :ago="ago"
            :empty="empty(g.series)"
            :times="times(g.series)"
            :readout="single(g.series, formatBytes)"
            area
            :label="`${g.series.card} memory over ${RANGE_LABEL[range]}, peak ${g.peak}`"
          />
          <p v-if="sinceNote(g.series)" class="note">{{ sinceNote(g.series) }}</p>
        </template>
      </ReadingView>
    </Card>

    <Card class="chart-card" data-chart="temps">
      <div class="head">
        <h2>Temperatures</h2>
        <p class="stat">now {{ tempHead.now }} | peak {{ tempHead.peak }}</p>
      </div>
      <template v-if="temps.length > 0">
        <BoxChart
          :lines="tempLines"
          :top="tempTop"
          :top-label="`${tempTop} °C`"
          :ago="ago"
          :empty="tempEmpty"
          :times="tempTimes"
          :readout="tempReadout"
          :label="tempLabel"
        />
        <p class="note">
          <template v-for="(l, i) in legend" :key="l.line"
            ><template v-if="i > 0"> · </template
            ><span class="legend" :class="`tone-${l.tone}`">{{ l.label }}</span>
            {{ figure(l.now, celsius) }} | {{ figure(l.peak, celsius) }}</template
          >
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
  grid-auto-rows: 1fr;
  gap: 20px;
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

.stat,
.note {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.stat {
  margin-left: auto;
  font-family: var(--font-mono);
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
