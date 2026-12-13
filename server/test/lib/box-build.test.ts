import { describe, expect, test } from "bun:test";
import { buildBox, FOLLOW_UP_TICKET } from "../../src/box/build";
import { cpuPackage, firstNvme, nameSensors, parseTempSubject } from "../../src/box/sensors";
import type { BoxStoreSnapshot } from "../../src/box/types";
import type { CollectorStatus } from "../../src/collector/status";
import { latestKey } from "../../src/overview/shape";
import { collectorStatus } from "../support";

const NOW = new Date("2026-06-01T12:30:00Z");
const HOUR = 3_600_000;
const FRESH = new Date(NOW.getTime() - 30_000);
const GIB = 1024 ** 3;

const COLLECTORS = [
  "host-system",
  "host-temps",
  "host-gpu",
  "host-memory",
  "host-disk:/data",
  "host-backup",
  "container-memory",
];
const CPU = "host:temp:coretemp/coretemp.0/Package id 0";
const NVME = "host:temp:nvme/0000:05:00.0/Composite";

const latest = (rows: Array<[string, string, number, Date?]>): BoxStoreSnapshot["latest"] =>
  new Map(
    rows.map(([subject, metric, value, ts = FRESH]) => [
      latestKey(subject, metric),
      { subject, metric, value, ts, labels: null },
    ]),
  );

function snapshot(
  over: Partial<BoxStoreSnapshot> = {},
  statuses: CollectorStatus[] = COLLECTORS.map((n) => collectorStatus(n)),
): BoxStoreSnapshot {
  return {
    now: NOW,
    range: "24h",
    statuses: new Map(statuses.map((s) => [s.name, s])),
    mounts: ["/data"],
    latest: new Map(),
    diskDaily: new Map(),
    tempMax: new Map(),
    series: new Map(),
    firstSeen: new Map(),
    growthBase: new Map(),
    containerHours: [],
    ...over,
  };
}

/** Every status, with one collector's run replaced. */
const broken = (name: string) =>
  COLLECTORS.map((n) =>
    collectorStatus(n, n === name ? { run: "unavailable", reason: "secret /private/path" } : {}),
  );

const bucketOf = (at: Date, seconds: number) => Math.floor(at.getTime() / 1000 / seconds);

const temps = latest([
  [CPU, "temp_c", 52],
  ["host:temp:coretemp/coretemp.0/Core 0", "temp_c", 49],
  [NVME, "temp_c", 44],
  ["host:gpu", "gpu_mem_used_bytes", 8 * GIB],
  ["host:gpu", "gpu_mem_total_bytes", 32 * GIB],
  ["host:gpu", "gpu_temp_junction_c", 68],
]);
const tempMax = new Map(
  [...temps.values()].map((r) => [latestKey(r.subject, r.metric), r.value + 10]),
);

describe("sensor names", () => {
  test("a subject is split at its last slash, since a chip has slashes of its own", () => {
    expect(parseTempSubject(CPU)).toEqual({
      subject: CPU,
      chip: "coretemp/coretemp.0",
      driver: "coretemp",
      sensor: "Package id 0",
    });
    expect(parseTempSubject("host:system")).toBeNull();
    expect(parseTempSubject("host:temp:lonely")).toBeNull();
  });

  test("drives are numbered by address, boards and cards are named, twins are told apart", () => {
    const named = nameSensors([
      "host:temp:nvme/0000:0a:00.0/Composite",
      NVME,
      "host:temp:nvme/0000:05:00.0/Sensor 1",
      CPU,
      "host:temp:coretemp/coretemp.0/Core 3",
      "host:temp:pch_cometlake/temp1",
      "host:temp:r8169_0_300:00/0000:03:00.0/temp1",
      "host:temp:acpitz/\\_TZ_.TZ00/temp1",
      "host:temp:acpitz/\\_TZ_.TZ01/temp1",
      "host:temp:newchip/temp1",
    ]);
    const labels = named.map((n) => n.label);
    for (const label of [
      "CPU package",
      "CPU core 3",
      "NVMe 1",
      "NVMe 1, Sensor 1",
      "NVMe 2",
      "Chipset",
      "Network card",
      "newchip",
    ]) {
      expect(labels).toContain(label);
    }
    expect(labels.filter((l) => l.startsWith("ACPI zone ("))).toHaveLength(2);
    expect(cpuPackage(named)?.subject).toBe(CPU);
    expect(firstNvme(named)?.subject).toBe(NVME);
    expect(named.find((n) => n.label === "Network card")?.source).toBe("nic");
  });
});

describe("buildBox current figures", () => {
  test("a measured 0% CPU is a value, and an absent one is not", () => {
    const zero = buildBox(
      snapshot({ latest: latest([["host:system", "cpu_busy_percent", 0]]) }),
    ).now;
    expect(zero.cpuPercent).toMatchObject({ kind: "value", value: 0 });
    const none = buildBox(snapshot()).now;
    expect(none.cpuPercent).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    expect(none.load).toMatchObject({ kind: "unavailable" });
    expect(none.uptime).toMatchObject({ kind: "unavailable" });
    expect(none.gpuFanRpm).toMatchObject({ kind: "unavailable" });
  });

  test("uptime gives the boot time from the sample's own clock", () => {
    const { uptime } = buildBox(
      snapshot({ latest: latest([["host:system", "uptime_s", 86_400]]) }),
    ).now;
    expect(uptime).toMatchObject({
      kind: "value",
      value: { seconds: 86_400, bootedAt: new Date(FRESH.getTime() - 86_400_000).toISOString() },
    });
  });

  test("a failed collector hides what it wrote earlier and carries no source text", () => {
    const body = buildBox(
      snapshot(
        { latest: latest([["host:system", "cpu_busy_percent", 40]]) },
        broken("host-system"),
      ),
    );
    expect(body.now.cpuPercent).toMatchObject({
      kind: "unavailable",
      reason: "collector_unavailable",
      lastGoodAt: FRESH.toISOString(),
    });
    expect(body.charts.cpu.kind).toBe("unavailable");
    expect(JSON.stringify(body)).not.toContain("private");
  });

  test("an unregistered collector is not wired and names its ticket", () => {
    const body = buildBox(snapshot({}, []));
    expect(body.now.cpuPercent).toMatchObject({ kind: "not_wired", ticket: "SATL-158" });
    expect(body.sensors.board).toMatchObject({ kind: "not_wired", ticket: "SATL-158" });
  });

  test("network, disk I/O and storage use are not wired", () => {
    const body = buildBox(snapshot());
    for (const r of [body.network, body.diskIo, body.storageUse]) {
      expect(r).toMatchObject({ kind: "not_wired", ticket: FOLLOW_UP_TICKET });
    }
  });
});

describe("buildBox sensors", () => {
  test("rows carry the latest and the 24 h max, and the hottest is named", () => {
    const body = buildBox(snapshot({ latest: temps, tempMax }));
    const board = body.sensors.board;
    if (board.kind !== "value") throw new Error("board");
    expect(board.value.map((r) => [r.label, r.celsius, r.max24h])).toEqual([
      ["CPU core 0", 49, 59],
      ["CPU package", 52, 62],
      ["NVMe 1", 44, 54],
    ]);
    expect(body.now.hottest).toMatchObject({
      kind: "value",
      value: { label: "GPU junction", celsius: 68 },
    });
    expect(body.now.drive).toMatchObject({ kind: "value", value: { label: "NVMe 1" } });
  });

  test("one group failing leaves the other, and a stale sensor does not outrank a current one", () => {
    const gpuDown = buildBox(snapshot({ latest: temps, tempMax }, broken("host-gpu")));
    expect(gpuDown.sensors.gpu.kind).toBe("unavailable");
    expect(gpuDown.now.hottest).toMatchObject({ value: { label: "CPU package" } });

    const old = new Map(temps);
    const junction = latestKey("host:gpu", "gpu_temp_junction_c");
    old.set(junction, { ...old.get(junction)!, ts: new Date(NOW.getTime() - HOUR) });
    const stale = buildBox(snapshot({ latest: old, tempMax }));
    expect(stale.now.hottest).toMatchObject({ stale: false, value: { label: "CPU package" } });
  });

  test("with no sensor at all the hottest is unavailable, never 0", () => {
    expect(buildBox(snapshot()).now.hottest).toMatchObject({ kind: "unavailable" });
  });
});

describe("buildBox charts", () => {
  const cpuKey = latestKey("host:system", "cpu_busy_percent");
  const base = { latest: latest([["host:system", "cpu_busy_percent", 18]]) };

  test("a bucket with no sample is a gap, and a measured 0 is not", () => {
    const at = bucketOf(NOW, 600);
    const body = buildBox(
      snapshot({
        ...base,
        series: new Map([
          [
            cpuKey,
            [
              { bucket: at - 2, mean: 0, max: 0 },
              { bucket: at, mean: 18, max: 30 },
            ],
          ],
        ]),
      }),
    );
    const cpu = body.charts.cpu;
    if (cpu.kind !== "value") throw new Error("cpu");
    expect(cpu.value.points).toHaveLength(144);
    expect(cpu.value.points.slice(-3)).toEqual([
      { at: new Date((at - 2) * 600_000).toISOString(), kind: "value", mean: 0, max: 0 },
      {
        at: new Date((at - 1) * 600_000).toISOString(),
        kind: "unavailable",
        reason: "no_samples",
      },
      { at: new Date(at * 600_000).toISOString(), kind: "value", mean: 18, max: 30 },
    ]);
  });

  test("`since` is set only when the history starts inside the range", () => {
    const series = new Map([[cpuKey, [{ bucket: bucketOf(NOW, 600), mean: 1, max: 1 }]]]);
    const since = (first: Date) => {
      const c = buildBox(snapshot({ ...base, series, firstSeen: new Map([[cpuKey, first]]) }))
        .charts.cpu;
      return c.kind === "value" ? c.value.since : "not a value";
    };
    const recent = new Date(NOW.getTime() - 3 * HOUR);
    expect(since(recent)).toBe(recent.toISOString());
    expect(since(new Date(NOW.getTime() - 100 * HOUR))).toBeNull();
  });

  test("a range with nothing in it is unavailable, not a flat line", () => {
    expect(buildBox(snapshot(base)).charts.cpu).toMatchObject({
      kind: "unavailable",
      reason: "no_samples",
    });
  });
});

describe("buildBox containers and disks", () => {
  const hourNow = Math.floor(NOW.getTime() / HOUR);
  const cm = latest([
    ["alpha", "container_mem_usage_bytes", 3 * GIB],
    ["beta", "container_mem_usage_bytes", GIB],
    ["beta", "container_mem_limit_bytes", 2 * GIB],
  ]);

  test("change is against the hour seven days ago, unavailable without it; the trend gaps stay null", () => {
    const body = buildBox(
      snapshot({
        latest: cm,
        containerHours: [
          { subject: "alpha", hourIdx: hourNow - 168, n: 60, sum: 60 * GIB },
          { subject: "alpha", hourIdx: hourNow - 167, n: 60, sum: 60 * GIB },
          { subject: "alpha", hourIdx: hourNow - 1, n: 30, sum: 90 * GIB },
          { subject: "beta", hourIdx: hourNow - 20, n: 60, sum: 60 * GIB },
        ],
      }),
    );
    if (body.containers.kind !== "value") throw new Error("containers");
    const [alpha, beta] = body.containers.value.rows;
    expect(alpha).toMatchObject({
      name: "alpha",
      limitBytes: null,
      change7d: { kind: "value", bytes: 2 * GIB },
    });
    expect(beta).toMatchObject({ limitBytes: 2 * GIB, change7d: { kind: "unavailable" } });
    expect(alpha!.trend).toHaveLength(28);
    expect(alpha!.trend[0]).toBe(GIB);
    expect(alpha!.trend[1]).toBeNull();
    expect(alpha!.trend.at(-1)).toBe(3 * GIB);
  });

  test("growth needs a day of history; a shrink is negative", () => {
    const disk = latest([
      ["host:/data", "disk_used_bytes", 100],
      ["host:/data", "disk_total_bytes", 1000],
    ]);
    const growth = (hoursAgo: number, value: number) =>
      buildBox(
        snapshot({
          latest: disk,
          growthBase: new Map([
            ["host:/data", { at: new Date(NOW.getTime() - hoursAgo * HOUR), value }],
          ]),
        }),
      ).diskGrowth["/data"];
    expect(growth(48, 130)).toMatchObject({ kind: "value", bytes: -30 });
    expect(growth(2, 130)).toEqual({ kind: "unavailable", reason: "no_samples" });
    expect(buildBox(snapshot({ latest: disk })).diskGrowth["/data"]?.kind).toBe("unavailable");
  });
});
