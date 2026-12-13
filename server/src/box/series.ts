import { HOST_METRIC } from "@satlink/shared";
import { latestKey } from "../overview/shape.js";
import type { Latest } from "../overview/types.js";
import { cpuPackage, firstNvme, nameSensors, TEMP_PREFIX, type NamedSensor } from "./sensors.js";

// Which stored series the box draws. The read asks for exactly these and the assembly looks
// them up by the same names, so the two cannot drift.

export interface SeriesKey {
  subject: string;
  metric: string;
}

export const CPU_SERIES: SeriesKey = { subject: "host:system", metric: HOST_METRIC.cpuBusyPercent };
export const MEMORY_SERIES: SeriesKey = {
  subject: "host:memory",
  metric: HOST_METRIC.memUsedBytes,
};
export const GPU_JUNCTION_SERIES: SeriesKey = {
  subject: "host:gpu",
  metric: HOST_METRIC.gpuTempJunctionC,
};

const GPU_SUBJECT = /^host:gpu(?::card\d+)?$/;

/** The subjects of the GPU cards with a VRAM sample in the read window. */
export const gpuSubjects = (latest: Latest): string[] =>
  [...latest.values()]
    .filter((r) => r.metric === HOST_METRIC.gpuMemUsedBytes && GPU_SUBJECT.test(r.subject))
    .map((r) => r.subject)
    .sort();

export const boardSensors = (latest: Latest): NamedSensor[] =>
  nameSensors(
    [...latest.values()]
      .filter((r) => r.metric === HOST_METRIC.tempC && r.subject.startsWith(TEMP_PREFIX))
      .map((r) => r.subject),
  );

/** The CPU and NVMe temperature series, when those sensors reported in the read window. */
export function tempSeries(latest: Latest): { cpu?: SeriesKey; nvme?: SeriesKey } {
  const sensors = boardSensors(latest);
  const key = (s: NamedSensor | undefined) =>
    s && { subject: s.subject, metric: HOST_METRIC.tempC };
  return { cpu: key(cpuPackage(sensors)), nvme: key(firstNvme(sensors)) };
}

export function chartSeries(latest: Latest): SeriesKey[] {
  const temps = tempSeries(latest);
  return [
    CPU_SERIES,
    MEMORY_SERIES,
    ...gpuSubjects(latest).map((subject) => ({ subject, metric: HOST_METRIC.gpuMemUsedBytes })),
    GPU_JUNCTION_SERIES,
    ...(temps.cpu ? [temps.cpu] : []),
    ...(temps.nvme ? [temps.nvme] : []),
  ];
}

export const seriesKeyOf = (k: SeriesKey): string => latestKey(k.subject, k.metric);
