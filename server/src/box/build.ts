import {
  BOX_RANGE_SPECS,
  HOST_METRIC,
  type BoxContainerRow,
  type BoxPoint,
  type BoxResponse,
  type BoxSeries,
  type BoxTempLine,
  type HottestSensor,
  type NotWired,
  type Reading,
  type SensorRow,
  type SensorSource,
} from "@satlink/shared";
import { boxLastGood, buildBoxCard } from "../overview/box-card.js";
import { COLLECTOR, gateFor, noSamples, provenance, type Gate } from "../overview/gate.js";
import { latestKey } from "../overview/shape.js";
import type { LatestSample } from "../overview/types.js";
import { DAY_MS, HOUR_MS } from "../store/types.js";
import { TREND_WINDOW_MS } from "./read.js";
import { cpuPackage, firstNvme, GPU_TEMP_LABELS, type NamedSensor } from "./sensors.js";
import {
  boardSensors,
  CPU_SERIES,
  GPU_JUNCTION_SERIES,
  gpuSubjects,
  MEMORY_SERIES,
  seriesKeyOf,
  type SeriesKey,
} from "./series.js";
import type { BoxStoreSnapshot } from "./types.js";

export const FOLLOW_UP_TICKET = "SATL-176";
const TREND_POINTS = 28;
/** How far after "seven days ago" the baseline hour may fall, so one missed hour is not no history. */
const BASELINE_HOURS = 3;

const notWired = (note: string): NotWired => ({
  kind: "not_wired",
  ticket: FOLLOW_UP_TICKET,
  note,
});

const sampleName = (s: BoxStoreSnapshot, name: string): Date | null => {
  if (name === COLLECTOR.system || name === COLLECTOR.temps) {
    const match = (subject: string) =>
      name === COLLECTOR.system ? subject === "host:system" : subject.startsWith("host:temp:");
    let best: Date | null = null;
    for (const r of s.latest.values()) {
      if (match(r.subject) && (best === null || r.ts > best)) best = r.ts;
    }
    return best;
  }
  return boxLastGood(s, name);
};

/** The whole response from one snapshot. Pure: the clock is `s.now`. */
export function buildBox(s: BoxStoreSnapshot): BoxResponse {
  const gate = (name: string) => gateFor(s.statuses, name, sampleName(s, name));
  const sample = (subject: string, metric: string): LatestSample | undefined =>
    s.latest.get(latestKey(subject, metric));

  const card = buildBoxCard(s, gate);
  const system = gate(COLLECTOR.system);
  const temps = gate(COLLECTOR.temps);
  const gpu = gate(COLLECTOR.gpu);

  const one = (g: Gate, subject: string, metric: string): Reading<number> => {
    if (!g.open) return g.reading;
    const smp = sample(subject, metric);
    return smp
      ? { kind: "value", ...provenance(g, smp.ts, s.now), value: smp.value }
      : noSamples(g);
  };

  // --- load and uptime ------------------------------------------------------------------------
  let load: BoxResponse["now"]["load"];
  let uptime: BoxResponse["now"]["uptime"];
  if (!system.open) load = uptime = system.reading;
  else {
    const l1 = sample("host:system", HOST_METRIC.load1m);
    const l5 = sample("host:system", HOST_METRIC.load5m);
    const l15 = sample("host:system", HOST_METRIC.load15m);
    load =
      l1 && l5 && l15
        ? {
            kind: "value",
            ...provenance(system, l1.ts, s.now),
            value: { load1: l1.value, load5: l5.value, load15: l15.value },
          }
        : noSamples(system);
    const up = sample("host:system", HOST_METRIC.uptimeS);
    uptime = up
      ? {
          kind: "value",
          ...provenance(system, up.ts, s.now),
          value: {
            seconds: up.value,
            bootedAt: new Date(up.ts.getTime() - up.value * 1000).toISOString(),
          },
        }
      : noSamples(system);
  }

  // --- sensors --------------------------------------------------------------------------------
  const row = (
    g: Extract<Gate, { open: true }>,
    subject: string,
    metric: string,
    label: string,
    source: SensorSource,
  ): SensorRow[] => {
    const key = latestKey(subject, metric);
    const smp = s.latest.get(key);
    const max = s.tempMax.get(key);
    if (!smp || max === undefined) return [];
    const { asOf, stale } = provenance(g, smp.ts, s.now);
    return [
      { id: `${subject}|${metric}`, label, source, celsius: smp.value, asOf, stale, max24h: max },
    ];
  };
  const group = (
    g: Gate,
    rows: (open: Extract<Gate, { open: true }>) => SensorRow[],
  ): Reading<SensorRow[]> => {
    if (!g.open) return g.reading;
    const out = rows(g);
    if (out.length === 0) return noSamples(g);
    // The oldest row sets the group's age; each row also carries its own.
    const oldest = out.reduce((a, b) => (a.asOf <= b.asOf ? a : b));
    return {
      kind: "value",
      source: g.source,
      asOf: oldest.asOf,
      stale: out.every((r) => r.stale),
      value: out,
    };
  };

  const named = boardSensors(s.latest);
  const board = group(temps, (g) =>
    named.flatMap((n) => row(g, n.subject, HOST_METRIC.tempC, n.label, n.source)),
  );
  const cards = gpuSubjects(s.latest);
  const cardName = (subject: string) =>
    subject === "host:gpu" ? "card0" : subject.slice("host:gpu:".length);
  // Cards are found by VRAM, so a card whose temperatures outlived it is not listed.
  const gpuSensors = group(gpu, (g) =>
    cards.flatMap((subject) =>
      Object.entries(GPU_TEMP_LABELS).flatMap(([metric, label]) =>
        row(
          g,
          subject,
          metric,
          cards.length > 1 ? `${label} (${cardName(subject)})` : label,
          "gpu",
        ),
      ),
    ),
  );

  const asHottest = (r: SensorRow, source: string): Reading<HottestSensor> => ({
    kind: "value",
    source,
    asOf: r.asOf,
    stale: r.stale,
    value: { label: r.label, celsius: r.celsius },
  });
  const rowsOf = (r: Reading<SensorRow[]>) => (r.kind === "value" ? r.value : []);
  const all = [
    ...rowsOf(board).map((r) => ({ r, source: COLLECTOR.temps as string })),
    ...rowsOf(gpuSensors).map((r) => ({ r, source: COLLECTOR.gpu as string })),
  ];
  // A stale sensor only counts when nothing is current.
  const current = all.filter((x) => !x.r.stale);
  const top = (current.length > 0 ? current : all).reduce<(typeof all)[number] | null>(
    (best, x) => (best === null || x.r.celsius > best.r.celsius ? x : best),
    null,
  );
  const hottest: Reading<HottestSensor> = top
    ? asHottest(top.r, top.source)
    : board.kind !== "value"
      ? board
      : noSamples(temps as Extract<Gate, { open: true }>);

  const nvme = firstNvme(named);
  const nvmeRow = rowsOf(board).find((r) => r.id === `${nvme?.subject}|${HOST_METRIC.tempC}`);
  const drive: Reading<HottestSensor> =
    board.kind !== "value"
      ? board
      : nvmeRow
        ? asHottest(nvmeRow, COLLECTOR.temps)
        : noSamples(temps as Extract<Gate, { open: true }>, "not_in_source");

  // --- charts ---------------------------------------------------------------------------------
  const { bucketSeconds, buckets } = BOX_RANGE_SPECS[s.range];
  const bucketMs = bucketSeconds * 1000;
  const firstBucket = Math.floor(s.now.getTime() / bucketMs) - buckets + 1;
  const from = firstBucket * bucketMs;

  const seriesOf = (key: SeriesKey): BoxSeries => {
    const byBucket = new Map((s.series.get(seriesKeyOf(key)) ?? []).map((b) => [b.bucket, b]));
    const points = Array.from({ length: buckets }, (_, i): BoxPoint => {
      const at = new Date(from + i * bucketMs).toISOString();
      const b = byBucket.get(firstBucket + i);
      return b
        ? { at, kind: "value", mean: b.mean, max: b.max }
        : { at, kind: "unavailable", reason: "no_samples" };
    });
    const first = s.firstSeen.get(seriesKeyOf(key));
    return {
      points,
      since: first && first.getTime() >= from + bucketMs ? first.toISOString() : null,
    };
  };
  // A chart is a value only when the range holds at least one of its samples.
  const chart = <T>(
    g: Gate,
    key: SeriesKey,
    value: (series: BoxSeries) => T,
    missing: "no_samples" | "not_in_source" = "no_samples",
  ): Reading<T> => {
    if (!g.open) return g.reading;
    const smp = s.latest.get(seriesKeyOf(key));
    const series = seriesOf(key);
    if (!smp || !series.points.some((p) => p.kind === "value")) return noSamples(g, missing);
    return { kind: "value", ...provenance(g, smp.ts, s.now), value: value(series) };
  };

  const memory = gate(COLLECTOR.memory);
  const memoryChart: BoxResponse["charts"]["memory"] =
    card.memory.kind !== "value"
      ? card.memory
      : chart(memory, MEMORY_SERIES, (series) => ({
          ...series,
          totalBytes: (card.memory as Extract<typeof card.memory, { kind: "value" }>).value
            .totalBytes,
        }));

  let gpuChart: BoxResponse["charts"]["gpu"];
  if (card.gpu.kind !== "value") gpuChart = card.gpu;
  else {
    const drawn = card.gpu.value.cards.map((c) => ({
      card: c.card,
      totalBytes: c.totalBytes,
      ...seriesOf({
        subject: c.card === "card0" ? "host:gpu" : `host:gpu:${c.card}`,
        metric: HOST_METRIC.gpuMemUsedBytes,
      }),
    }));
    gpuChart = drawn.some((c) => c.points.some((p) => p.kind === "value"))
      ? { ...card.gpu, value: { cards: drawn } }
      : noSamples(gpu as Extract<Gate, { open: true }>);
  }

  const boardLine = (sensor: NamedSensor | undefined): Reading<BoxSeries> => {
    if (!temps.open) return temps.reading;
    return sensor
      ? chart(temps, { subject: sensor.subject, metric: HOST_METRIC.tempC }, (x) => x)
      : noSamples(temps, "not_in_source");
  };
  const lines: Array<{ line: BoxTempLine; reading: Reading<BoxSeries> }> = [
    { line: "cpu", reading: boardLine(cpuPackage(named)) },
    { line: "gpu", reading: chart(gpu, GPU_JUNCTION_SERIES, (x) => x) },
    { line: "nvme", reading: boardLine(firstNvme(named)) },
  ];

  // --- disks ----------------------------------------------------------------------------------
  const diskGrowth: BoxResponse["diskGrowth"] = {};
  for (const { mount, reading } of card.disks) {
    const base = s.growthBase.get(`host:${mount}`);
    // Under a day of history is noise, not growth.
    diskGrowth[mount] =
      reading.kind === "value" && base && s.now.getTime() - base.at.getTime() >= DAY_MS
        ? {
            kind: "value",
            bytes: reading.value.usedBytes - base.value,
            from: base.at.toISOString(),
          }
        : { kind: "unavailable", reason: "no_samples" };
  }

  return {
    generatedAt: s.now.toISOString(),
    range: s.range,
    from: new Date(from).toISOString(),
    to: new Date(from + buckets * bucketMs).toISOString(),
    now: {
      cpuPercent: one(system, CPU_SERIES.subject, CPU_SERIES.metric),
      load,
      uptime,
      gpuBusyPercent: one(gpu, "host:gpu", HOST_METRIC.gpuBusyPercent),
      gpuPowerW: one(gpu, "host:gpu", HOST_METRIC.gpuPowerW),
      gpuFanRpm: one(gpu, "host:gpu", HOST_METRIC.gpuFanRpm),
      hottest,
      drive,
    },
    memory: card.memory,
    gpu: card.gpu,
    backup: card.backup,
    disks: card.disks,
    diskGrowth,
    charts: {
      cpu: chart(system, CPU_SERIES, (x) => x),
      memory: memoryChart,
      gpu: gpuChart,
      temps: lines,
    },
    containers: containerRows(s, card.containerMemory),
    sensors: { board, gpu: gpuSensors },
    network: notWired(
      "The Satlink container sees only its own interfaces. Needs a host-side source.",
    ),
    diskIo: notWired("Nothing collects disk counters yet."),
    storageUse: notWired("Needs a host-side scan of volumes, images and directories."),
  };
}

function containerRows(
  s: BoxStoreSnapshot,
  memory: ReturnType<typeof buildBoxCard>["containerMemory"],
): BoxResponse["containers"] {
  if (memory.kind !== "value") return memory;
  const endHour = Math.floor(s.now.getTime() / HOUR_MS) + 1;
  const startHour = endHour - TREND_WINDOW_MS / HOUR_MS;
  const hoursPerPoint = TREND_WINDOW_MS / HOUR_MS / TREND_POINTS;
  const baseFrom = Math.floor((s.now.getTime() - TREND_WINDOW_MS) / HOUR_MS);

  const byName = new Map<string, BoxStoreSnapshot["containerHours"][number][]>();
  for (const h of s.containerHours) {
    const rows = byName.get(h.subject) ?? [];
    rows.push(h);
    byName.set(h.subject, rows);
  }

  const rows = memory.value.containers.map((c): BoxContainerRow => {
    const hours = byName.get(c.name) ?? [];
    const base = hours
      .filter((h) => h.hourIdx >= baseFrom && h.hourIdx < baseFrom + BASELINE_HOURS)
      .sort((a, b) => a.hourIdx - b.hourIdx)[0];
    const sums = Array.from({ length: TREND_POINTS }, () => ({ n: 0, sum: 0 }));
    for (const h of hours) {
      const slot = sums[Math.floor((h.hourIdx - startHour) / hoursPerPoint)];
      if (!slot) continue;
      slot.n += h.n;
      slot.sum += h.sum;
    }
    return {
      ...c,
      change7d: base
        ? { kind: "value", bytes: c.usedBytes - base.sum / base.n }
        : { kind: "unavailable", reason: "no_samples" },
      trend: sums.map((p) => (p.n === 0 ? null : p.sum / p.n)),
    };
  });
  return { ...memory, value: { rows } };
}
