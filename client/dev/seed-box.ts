// A SYNTHETIC `GET /api/box` for screenshots, tests and the mock API: invented containers,
// sensors and numbers, nothing copied from the real estate (Trestle is public and permanent).
// `degraded` draws the other states: a failed collector, a card with no fan reading, a stale sensor.
import {
  BOX_RANGE_SPECS,
  type BoxPoint,
  type BoxRange,
  type BoxResponse,
  type BoxSeries,
  type NotWired,
  type Reading,
  type SensorRow,
  type Unavailable,
} from "@satlink/shared";
import { syntheticOverview } from "./seed";

export const BOX_SCENARIOS = ["default", "degraded"] as const;
export type BoxScenario = (typeof BOX_SCENARIOS)[number];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

const value = <T>(v: T, now: Date, source: string): Reading<T> => ({
  kind: "value",
  value: v,
  source,
  asOf: now.toISOString(),
  stale: false,
});

const failed = (source: string, now: Date): Unavailable => ({
  kind: "unavailable",
  source,
  reason: "collector_unavailable",
  asOf: now.toISOString(),
  lastGoodAt: new Date(now.getTime() - 3 * HOUR).toISOString(),
  stale: false,
});

const later = (note: string): NotWired => ({ kind: "not_wired", ticket: "SATL-176", note });

/** A made-up daily rhythm around `base`, with a gap, and nothing before `historyDays` ago. */
function series(
  now: Date,
  range: BoxRange,
  base: number,
  swing: number,
  phase: number,
  historyDays = 20,
): BoxSeries {
  const { bucketSeconds, buckets } = BOX_RANGE_SPECS[range];
  const bucket = bucketSeconds * 1000;
  const first = Math.floor(now.getTime() / bucket) - buckets + 1;
  const since = now.getTime() - historyDays * DAY;
  const points = Array.from({ length: buckets }, (_, i): BoxPoint => {
    const at = (first + i) * bucket;
    const iso = new Date(at).toISOString();
    const gap = i >= Math.floor(buckets * 0.8) && i < Math.floor(buckets * 0.8) + 3;
    if (gap || at + bucket <= since) return { at: iso, kind: "unavailable", reason: "no_samples" };
    const mean =
      base + swing * Math.sin((at / DAY) * 2 * Math.PI + phase) + (swing / 3) * Math.sin(i / 5);
    return { at: iso, kind: "value", mean, max: mean + swing / 4 };
  });
  return { points, since: since > first * bucket + bucket ? new Date(since).toISOString() : null };
}

const sensor = (
  label: string,
  source: SensorRow["source"],
  celsius: number,
  max24h: number,
  now: Date,
  stale = false,
): SensorRow => ({
  id: label,
  label,
  source,
  celsius,
  max24h,
  stale,
  asOf: new Date(now.getTime() - (stale ? HOUR : 0)).toISOString(),
});

const CONTAINERS: Array<[string, number, number | null, number | null]> = [
  ["svc-alpha", 9.4, null, 0.3],
  ["svc-bravo", 5.2, 8, 0.4],
  ["svc-charlie", 3.1, 16, -0.2],
  ["svc-delta", 1.2, 2, 0.3],
  ["svc-echo", 0.8, 2, 0],
  ["svc-foxtrot", 0.6, 4, null],
  ["svc-golf", 0.4, null, 0.1],
  ["svc-hotel", 0.3, 1, -0.1],
  ["svc-india", 0.2, null, 0],
];

export function syntheticBox(
  range: BoxRange = "7d",
  scenario: BoxScenario = "default",
  now: Date = new Date(),
): BoxResponse {
  const overview = syntheticOverview("prod", now);
  const { bucketSeconds, buckets } = BOX_RANGE_SPECS[range];
  const bucket = bucketSeconds * 1000;
  const from = (Math.floor(now.getTime() / bucket) - buckets + 1) * bucket;
  const degraded = scenario === "degraded";

  const board = [
    sensor("CPU core 0", "cpu", 47, 66, now),
    sensor("CPU core 1", "cpu", 49, 69, now),
    sensor("CPU package", "cpu", 51, 70, now),
    sensor("NVMe 1", "drive", 43, 50, now),
    sensor("NVMe 2", "drive", 39, 45, now),
    sensor("Network card", "nic", 54, 57, now, degraded),
    sensor("Chipset", "board", 48, 52, now),
  ];
  const gpuSensors = [
    sensor("GPU edge", "gpu", 55, 70, now),
    sensor("GPU junction", "gpu", 66, 83, now),
    sensor("GPU memory", "gpu", 61, 76, now),
  ];

  const hourly = (base: number, i: number) =>
    base * GIB * (1 + 0.08 * Math.sin(i / 3 + base) + 0.02 * Math.sin(i));

  return {
    generatedAt: now.toISOString(),
    range,
    from: new Date(from).toISOString(),
    to: new Date(from + buckets * bucket).toISOString(),
    now: {
      cpuPercent: degraded ? failed("host-system", now) : value(21, now, "host-system"),
      load: degraded
        ? failed("host-system", now)
        : value({ load1: 1.8, load5: 2.2, load15: 2.6 }, now, "host-system"),
      uptime: degraded
        ? failed("host-system", now)
        : value(
            {
              seconds: 17 * 86_400,
              bootedAt: new Date(now.getTime() - 17 * DAY).toISOString(),
            },
            now,
            "host-system",
          ),
      gpuBusyPercent: value(34, now, "host-gpu"),
      gpuPowerW: value(72, now, "host-gpu"),
      gpuFanRpm: degraded
        ? {
            kind: "unavailable",
            source: "host-gpu",
            reason: "no_samples",
            asOf: null,
            stale: false,
          }
        : value(1180, now, "host-gpu"),
      hottest: value({ label: "GPU junction", celsius: 66 }, now, "host-gpu"),
      drive: value({ label: "NVMe 1", celsius: 43 }, now, "host-temps"),
    },
    memory: overview.box.memory,
    gpu: overview.box.gpu,
    backup: overview.box.backup,
    disks: overview.box.disks,
    diskGrowth: Object.fromEntries(
      overview.box.disks.map((d, i) => [
        d.mount,
        {
          kind: "value",
          bytes: (i === 0 ? 38 : 4) * GIB,
          from: new Date(now.getTime() - (i === 0 ? 30 : 12) * DAY).toISOString(),
        },
      ]),
    ),
    charts: {
      cpu: degraded
        ? failed("host-system", now)
        : value(series(now, range, 24, 12, 0, 11), now, "host-system"),
      memory: value(
        { ...series(now, range, 24 * GIB, 4 * GIB, 1), totalBytes: 48 * GIB },
        now,
        "host-memory",
      ),
      gpu: value(
        {
          cards: [
            {
              card: "gpu0",
              ...series(now, range, 11 * GIB, 6 * GIB, 2, 13),
              totalBytes: 24 * GIB,
            },
          ],
        },
        now,
        "host-gpu",
      ),
      temps: [
        { line: "cpu", reading: value(series(now, range, 52, 6, 0, 11), now, "host-temps") },
        { line: "gpu", reading: value(series(now, range, 66, 11, 1, 13), now, "host-gpu") },
        { line: "nvme", reading: value(series(now, range, 42, 3, 3, 11), now, "host-temps") },
      ],
    },
    containers: value(
      {
        rows: CONTAINERS.map(([name, used, limit, change]) => ({
          name,
          usedBytes: used * GIB,
          limitBytes: limit === null ? null : limit * GIB,
          change7d:
            change === null
              ? { kind: "unavailable", reason: "no_samples" }
              : { kind: "value", bytes: change * GIB },
          trend: Array.from({ length: 28 }, (_, i) =>
            change === null && i < 20 ? null : hourly(used, i),
          ),
        })),
      },
      now,
      "container-memory",
    ),
    sensors: {
      board: value(board, now, "host-temps"),
      gpu: value(gpuSensors, now, "host-gpu"),
    },
    network: later("The Satlink container sees only its own interfaces. Needs a host-side source."),
    diskIo: later("Nothing collects disk counters yet."),
    storageUse: later("Needs a host-side scan of volumes, images and directories."),
  };
}
