import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BACKUP_RESULT, HOST_METRIC } from "@satlink/shared";
import {
  createBackupCollector,
  parseBackupState,
} from "../../src/collector/collectors/host/backup";
import { createDiskCollector, parseFsStats } from "../../src/collector/collectors/host/disk";
import {
  createGpuCollector,
  GPU_SYSFS_ROOT,
  type GpuDeps,
} from "../../src/collector/collectors/host/gpu";
import { createHostCollectors } from "../../src/collector/collectors/host/index";
import { createMemoryCollector, parseMeminfo } from "../../src/collector/collectors/host/memory";
import { buildCollectors } from "../../src/collector/registry";
import type { Collector } from "../../src/collector/types";
import { parseEnv } from "../../src/env";
import { ACCESS_ENV } from "../access-fixture";

const fx = (n: string) => readFileSync(new URL(`./fixtures/host/${n}`, import.meta.url), "utf8");
const NOW = new Date("2026-01-10T04:00:00Z");
const now = () => NOW;
const ctx = { signal: new AbortController().signal };
const errno = (code: string) => Object.assign(new Error(code), { code });

describe("disk", () => {
  test("used is blocks minus free, total is blocks (df)", () => {
    expect(parseFsStats({ bsize: 4096, blocks: 1000, bfree: 250 })).toEqual({
      used: 750 * 4096,
      total: 1000 * 4096,
    });
  });
  test("zero-size and inconsistent stats are unreadable, not 0 used", () => {
    expect(parseFsStats({ bsize: 4096, blocks: 0, bfree: 0 })).toHaveProperty("unreadable");
    expect(parseFsStats({ bsize: 4096, blocks: 10, bfree: 11 })).toHaveProperty("unreadable");
    expect(parseFsStats({ bsize: NaN, blocks: 10, bfree: 1 })).toHaveProperty("unreadable");
  });
  test("subject carries the mount, one pair of samples per read", async () => {
    const c = createDiskCollector("/mnt/ssd_storage", {
      statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 250 }),
      deviceOf: async () => 2049,
      now,
    });
    expect(c.name).toBe("host-disk:/mnt/ssd_storage");
    expect(await c.collect(ctx)).toEqual({
      samples: [
        { subject: "host:/mnt/ssd_storage", metric: "disk_used_bytes", ts: NOW, value: 750 * 4096 },
        {
          subject: "host:/mnt/ssd_storage",
          metric: "disk_total_bytes",
          ts: NOW,
          value: 1000 * 4096,
        },
        { subject: "host:/mnt/ssd_storage", metric: "disk_device_id", ts: NOW, value: 2049 },
      ],
    });
  });
  test("an unreadable or zero device id is left out; the reading still stands", async () => {
    const base = { statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 250 }), now };
    const metrics = async (deviceOf: () => Promise<number>) => {
      const r = await createDiskCollector("/d", { ...base, deviceOf }).collect(ctx);
      if (!("samples" in r)) throw new Error("expected samples");
      return r.samples.map((x) => x.metric);
    };
    const two = ["disk_used_bytes", "disk_total_bytes"];
    expect(
      await metrics(async () => {
        throw errno("EACCES");
      }),
    ).toEqual(two);
    expect(await metrics(async () => 0)).toEqual(two);
    expect(await metrics(async () => NaN)).toEqual(two);
  });
  test("a missing mount is unavailable with the reason and writes nothing", async () => {
    const c = createDiskCollector("/nope", {
      statfs: async () => {
        throw errno("ENOENT");
      },
    });
    const r = await c.collect(ctx);
    expect(r).toEqual({ unavailable: "cannot statfs /nope: ENOENT" });
  });
});

describe("disk overlap guard (SATL-155)", () => {
  test("a statfs that never settles is not stacked; the next read waits for it, never zero", async () => {
    let calls = 0;
    let settle!: (s: { bsize: number; blocks: number; bfree: number }) => void;
    const c = createDiskCollector("/stale", {
      statfs: () => {
        calls++;
        return new Promise((resolve) => {
          settle = resolve;
        });
      },
      deviceOf: async () => 2049,
      now,
    });
    // The first run is abandoned at its deadline, as collectorTask does.
    void c.collect(ctx);
    for (let i = 0; i < 3; i++) {
      expect(await c.collect(ctx)).toEqual({
        unavailable: "previous statfs of /stale still pending",
      });
    }
    expect(calls).toBe(1);
    settle({ bsize: 4096, blocks: 1000, bfree: 250 });
    await new Promise((r) => setTimeout(r, 0));
    const again = c.collect(ctx);
    settle({ bsize: 4096, blocks: 1000, bfree: 250 });
    expect(await again).toHaveProperty("samples");
    expect(calls).toBe(2);
  });
  test("a rejected statfs also releases the guard", async () => {
    let calls = 0;
    const c = createDiskCollector("/d", {
      statfs: async () => {
        calls++;
        throw errno("EIO");
      },
    });
    expect(await c.collect(ctx)).toEqual({ unavailable: "cannot statfs /d: EIO" });
    expect(await c.collect(ctx)).toEqual({ unavailable: "cannot statfs /d: EIO" });
    expect(calls).toBe(2);
  });
});

describe("memory", () => {
  test("used is MemTotal - MemAvailable, in bytes", () => {
    expect(parseMeminfo(fx("meminfo.txt"))).toEqual({
      used: (16384000 - 10240000) * 1024,
      total: 16384000 * 1024,
    });
  });
  test("a missing MemAvailable is unreadable, never a MemFree fallback", () => {
    expect(parseMeminfo("MemTotal: 100 kB\nMemFree: 50 kB\n")).toEqual({
      unreadable: "MemAvailable missing from meminfo",
    });
    expect(parseMeminfo("")).toHaveProperty("unreadable");
    expect(parseMeminfo("MemTotal: 10 kB\nMemAvailable: 20 kB\n")).toHaveProperty("unreadable");
  });
  test("collector samples and unavailable path", async () => {
    const ok = await createMemoryCollector({ read: async () => fx("meminfo.txt"), now }).collect(
      ctx,
    );
    expect(ok).toMatchObject({
      samples: [
        { subject: "host:memory", metric: "mem_used_bytes" },
        { metric: "mem_total_bytes" },
      ],
    });
    const bad = await createMemoryCollector({
      read: async () => {
        throw errno("EACCES");
      },
    }).collect(ctx);
    expect(bad).toHaveProperty("unavailable");
    expect(bad).not.toHaveProperty("samples");
  });
});

describe("backup", () => {
  test("fixture: a succeeded destination is ok with an epoch", () => {
    expect(parseBackupState(fx("backup-state.json"))).toEqual({
      destinations: [
        {
          name: "offsite-a",
          lastSuccessEpochS: Date.parse("2026-01-10T03:41:07Z") / 1000,
          result: BACKUP_RESULT.ok,
        },
      ],
    });
  });
  const dest = (d: object) => JSON.stringify({ destinations: { x: d } });
  test("result codes are distinct and none is 0", () => {
    const codes = Object.values(BACKUP_RESULT);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((c) => c > 0)).toBe(true);
    const of = (d: object) =>
      (parseBackupState(dest(d)) as { destinations: { result: number }[] }).destinations[0]!.result;
    const t = "2026-01-10T03:41:07Z";
    expect(of({ last_attempt_at: t, last_success_at: t, consecutive_misses: 2 })).toBe(
      BACKUP_RESULT.missed,
    );
    expect(of({ last_attempt_at: t, last_success_at: null, consecutive_misses: 0 })).toBe(
      BACKUP_RESULT.attemptNotSucceeded,
    );
    // A killed or in-flight run: attempt newer than the last success, no miss recorded.
    expect(
      of({ last_attempt_at: "2026-01-11T03:00:00Z", last_success_at: t, consecutive_misses: 0 }),
    ).toBe(BACKUP_RESULT.attemptNotSucceeded);
    expect(of({ last_attempt_at: t, last_success_at: t, consecutive_misses: 0 })).toBe(
      BACKUP_RESULT.ok,
    );
    expect(of({ last_attempt_at: null, last_success_at: null, consecutive_misses: 0 })).toBe(
      BACKUP_RESULT.neverRun,
    );
  });
  test("malformed state is unreadable", () => {
    for (const s of [
      "",
      "{",
      "[]",
      "{}",
      '{"destinations":{}}',
      dest({ last_success_at: "yesterday", consecutive_misses: 0 }),
      dest({ last_success_at: null, consecutive_misses: "1" }),
    ])
      expect(parseBackupState(s)).toHaveProperty("unreadable");
  });
  test("collector: never-succeeded writes a result and no timestamp", async () => {
    const r = await createBackupCollector({
      statePath: "/s",
      read: async () =>
        dest({ last_attempt_at: null, last_success_at: null, consecutive_misses: 0 }),
      now,
    }).collect(ctx);
    expect(r).toEqual({
      samples: [
        { subject: "backup:x", metric: "backup_result", ts: NOW, value: BACKUP_RESULT.neverRun },
      ],
    });
  });
  test("collector: success writes epoch seconds and result", async () => {
    const r = await createBackupCollector({
      statePath: "/s",
      read: async () => fx("backup-state.json"),
      now,
    }).collect(ctx);
    expect(r).toMatchObject({
      samples: [
        { metric: "backup_result" },
        { metric: "backup_last_success_epoch_s", value: 1768016467 },
      ],
    });
  });
  test("unreadable file is unavailable with the reason and writes nothing", async () => {
    const r = await createBackupCollector({
      statePath: "/var/lib/x/state.json",
      read: async () => {
        throw errno("ENOENT");
      },
    }).collect(ctx);
    expect(r).toEqual({ unavailable: "cannot read /var/lib/x/state.json: ENOENT" });
  });
});

describe("registration", () => {
  const env = parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://localhost/x" });
  test("defaults register every host collector with its cadence", () => {
    const cs = createHostCollectors(env);
    expect(cs.map((c) => [c.name, c.intervalMs])).toEqual([
      ["host-disk:/mnt/ssd_storage", 60_000],
      ["host-disk:/data", 60_000],
      ["host-disk:/", 60_000],
      ["host-memory", 60_000],
      ["host-system", 60_000],
      ["host-temps", 60_000],
      ["host-gpu", 60_000],
      ["host-backup", 300_000],
    ]);
    expect(cs.every((c) => c.timeoutMs <= 5_000)).toBe(true);
    const registered = buildCollectors({ env, db: {} as never }).map((c) => c.name);
    for (const c of cs) expect(registered).toContain(c.name);
  });
  test("env: blank mounts use the default, bad ones fail boot", () => {
    expect(
      parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://l/x", HOST_DISK_MOUNTS: " " })
        .HOST_DISK_MOUNTS,
    ).toHaveLength(3);
    expect(() =>
      parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://l/x", HOST_DISK_MOUNTS: "data" }),
    ).toThrow();
    expect(() =>
      parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://l/x", HOST_DISK_MOUNTS: "/a,/a" }),
    ).toThrow();
  });
  test("a missing backup file is registered and unavailable, not absent", async () => {
    const c = createHostCollectors({
      ...env,
      HOST_BACKUP_STATE_PATH: "/definitely/not/here.json",
    }).at(-1)!;
    expect(await c.collect(ctx)).toHaveProperty("unavailable");
  });
});

describe("gpu", () => {
  const VRAM = { total: "34208743424", used: "1587302400" };
  const SENSORS: Record<string, string> = {
    gpu_busy_percent: "3",
    // Index order differs from the real card's, so a reader going by index would mislabel.
    "hwmon/hwmon7/temp1_label": "mem",
    "hwmon/hwmon7/temp1_input": "30000",
    "hwmon/hwmon7/temp2_label": "edge",
    "hwmon/hwmon7/temp2_input": "29000",
    "hwmon/hwmon7/temp3_label": "junction",
    "hwmon/hwmon7/temp3_input": "0",
    "hwmon/hwmon7/power1_average": "13000000",
    "hwmon/hwmon7/fan1_input": "891",
  };
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "drm-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A card as sysfs shows it: `cardN` is a symlink and every file ends in a newline. */
  function card(name: string, pci: string | null, files: Record<string, string>) {
    const device = join(root, "devices", name, "device");
    const uevent = pci === null ? "DRIVER=amdgpu" : `DRIVER=amdgpu\nPCI_SLOT_NAME=${pci}`;
    for (const [file, value] of Object.entries({ uevent, ...files })) {
      mkdirSync(dirname(join(device, file)), { recursive: true });
      writeFileSync(join(device, file), `${value}\n`);
    }
    symlinkSync(join(root, "devices", name), join(root, name));
  }
  const vram = (total = VRAM.total, used = VRAM.used) => ({
    mem_info_vram_total: total,
    mem_info_vram_used: used,
  });
  const gpu = (deps: GpuDeps = {}) => createGpuCollector({ root, now, ...deps });
  const real = (path: string) => readFile(path, "utf8");
  /** Reads the fake tree, except that paths ending in `suffix` do what `instead` does. */
  const except = (suffix: string, instead: () => Promise<string>) => (path: string) =>
    path.endsWith(suffix) ? instead() : real(path);
  const denied = async () => {
    throw errno("EACCES");
  };
  const samplesOf = async (c: Collector) => {
    const r = await c.collect(ctx);
    if (!("samples" in r)) throw new Error(r.unavailable);
    return r.samples;
  };
  const byMetric = async (c: Collector) =>
    Object.fromEntries((await samplesOf(c)).map((s) => [s.metric, s.value]));
  const vramPair = (subject = "host:gpu", total = VRAM.total, used = VRAM.used) => [
    { subject, metric: HOST_METRIC.gpuMemUsedBytes, ts: NOW, value: Number(used) },
    { subject, metric: HOST_METRIC.gpuMemTotalBytes, ts: NOW, value: Number(total) },
  ];

  test("the default root is the kernel's", () => {
    expect(GPU_SYSFS_ROOT).toBe("/sys/class/drm");
  });

  test("two samples from the one card with VRAM; connectors and render nodes are not cards", async () => {
    card("card0", "0000:00:02.0", {});
    card("card1", "0000:03:00.0", vram());
    // Both carry figures that would be read, or fail the run, if they matched.
    card("card1-DP-3", "0000:09:00.0", vram("1", "1"));
    card("renderD128", null, vram("x", "x"));
    expect(await gpu().collect(ctx)).toEqual({ samples: vramPair() });
  });

  test("subjects follow PCI address order, not the sysfs card number", async () => {
    card("card0", "0000:0a:00.0", vram("200", "20"));
    card("card1", "0000:03:00.0", vram("100", "10"));
    expect(await gpu().collect(ctx)).toEqual({
      samples: [...vramPair("host:gpu", "100", "10"), ...vramPair("host:gpu:card1", "200", "20")],
    });
  });

  test("used 0 with a positive total is a measurement and is stored", async () => {
    card("card0", "0000:03:00.0", vram("100", "0"));
    expect(await gpu().collect(ctx)).toEqual({ samples: vramPair("host:gpu", "100", "0") });
  });

  const unavailable = async (reason: RegExp, deps: GpuDeps = {}) => {
    const r = await gpu(deps).collect(ctx);
    expect(r).not.toHaveProperty("samples");
    expect((r as { unavailable: string }).unavailable).toMatch(reason);
  };
  test("a missing root is unavailable", async () => {
    await unavailable(/^cannot list .*: ENOENT$/, { root: join(root, "absent") });
  });
  test("no card with a VRAM total is unavailable", async () => {
    card("card0", "0000:00:02.0", {});
    await unavailable(/^no card under .* reports VRAM$/);
  });
  test.each<[string, Record<string, string>, RegExp]>([
    ["used file missing", { mem_info_vram_total: "100" }, /0000:03:00\.0: ENOENT$/],
    ["a non-digit total", vram("12a", "1"), /0000:03:00\.0 is not a byte count/],
    ["a non-digit used", vram("100", "-1"), /is not a byte count/],
    ["an empty used", vram("100", ""), /is not a byte count/],
    ["two trailing newlines", vram("100", "1\n"), /is not a byte count/],
    ["total 0", vram("0", "0"), /total of 0000:03:00\.0 is 0/],
    ["used above total", vram("100", "101"), /exceeds its total/],
  ])("%s is unavailable", async (_name, files, reason) => {
    card("card0", "0000:03:00.0", files);
    await unavailable(reason);
  });
  test.each(["EACCES", "EPERM", "EINVAL"])(
    "%s reading the total is unavailable, not a skipped card",
    async (code) => {
      card("card0", "0000:03:00.0", vram());
      await unavailable(new RegExp(`mem_info_vram_total: ${code}$`), {
        readFile: except("mem_info_vram_total", async () => {
          throw errno(code);
        }),
      });
    },
  );
  test("EACCES reading used is unavailable", async () => {
    card("card0", "0000:03:00.0", vram());
    await unavailable(/^cannot read VRAM of 0000:03:00\.0: EACCES$/, {
      readFile: except("mem_info_vram_used", denied),
    });
  });
  test("no PCI address, or an unreadable uevent, is unavailable", async () => {
    card("card0", null, vram());
    await unavailable(/names no PCI address/);
    await unavailable(/uevent: EACCES$/, { readFile: except("uevent", denied) });
  });
  test("one good card beside one bad card writes nothing", async () => {
    card("card0", "0000:03:00.0", vram());
    card("card1", "0000:0a:00.0", vram("100", "x"));
    await unavailable(/0000:0a:00\.0/);
  });

  test("a blocked VRAM read is not joined by another; once it settles the next call reads", async () => {
    card("card0", "0000:03:00.0", vram());
    const blocked = Promise.withResolvers<string>();
    const started = Promise.withResolvers<void>();
    let totalReads = 0;
    const c = gpu({
      readFile: except("mem_info_vram_total", () => {
        if (++totalReads > 1) return Promise.resolve(`${VRAM.total}\n`);
        started.resolve();
        return blocked.promise;
      }),
    });
    const first = c.collect(ctx);
    await started.promise;
    expect(await c.collect(ctx)).toEqual({ unavailable: "previous GPU read still pending" });
    expect(await c.collect(ctx)).toEqual({ unavailable: "previous GPU read still pending" });
    expect(totalReads).toBe(1);
    blocked.resolve(`${VRAM.total}\n`);
    expect(await first).toHaveProperty("samples");
    expect(await c.collect(ctx)).toEqual({ samples: vramPair() });
    expect(totalReads).toBe(2);
  });

  const ALL = {
    [HOST_METRIC.gpuMemUsedBytes]: Number(VRAM.used),
    [HOST_METRIC.gpuMemTotalBytes]: Number(VRAM.total),
    [HOST_METRIC.gpuBusyPercent]: 3,
    [HOST_METRIC.gpuTempEdgeC]: 29,
    [HOST_METRIC.gpuTempJunctionC]: 0,
    [HOST_METRIC.gpuTempMemC]: 30,
    [HOST_METRIC.gpuPowerW]: 13,
    [HOST_METRIC.gpuFanRpm]: 891,
  };
  const withSensors = (over: Record<string, string> = {}) =>
    card("card0", "0000:03:00.0", { ...vram(), ...SENSORS, ...over });

  test("sensors are converted to their units, temperatures by label, a read 0 included", async () => {
    withSensors();
    const samples = await samplesOf(gpu());
    expect(samples).toHaveLength(8);
    expect(samples.every((s) => s.subject === "host:gpu" && s.ts === NOW)).toBe(true);
    expect(await byMetric(gpu())).toEqual(ALL);
  });

  const sensorFiles: [string, string][] = [
    ["gpu_busy_percent", HOST_METRIC.gpuBusyPercent],
    ["temp1_input", HOST_METRIC.gpuTempMemC],
    ["temp2_input", HOST_METRIC.gpuTempEdgeC],
    ["temp3_input", HOST_METRIC.gpuTempJunctionC],
    ["temp2_label", HOST_METRIC.gpuTempEdgeC],
    ["power1_average", HOST_METRIC.gpuPowerW],
    ["fan1_input", HOST_METRIC.gpuFanRpm],
  ];
  const without = (...metrics: string[]) =>
    Object.fromEntries(Object.entries(ALL).filter(([m]) => !metrics.includes(m)));
  test.each(sensorFiles)("%s missing or unreadable drops only %s", async (file, metric) => {
    withSensors();
    for (const code of ["ENOENT", "EACCES"]) {
      const readFile = except(file, async () => {
        throw errno(code);
      });
      expect(await byMetric(gpu({ readFile }))).toEqual(without(metric));
    }
  });
  test.each(sensorFiles)("%s holding garbage drops only %s", async (file, metric) => {
    withSensors();
    // The last would pass a digit check and get the whole batch, VRAM included, refused by the store.
    for (const bad of ["", "n/a", "1.5", "9".repeat(30)]) {
      const readFile = except(file, async () => `${bad}\n`);
      expect(await byMetric(gpu({ readFile }))).toEqual(without(metric));
    }
  });
  test("utilisation above 100 and negative power are dropped; a negative temperature is kept", async () => {
    withSensors({
      gpu_busy_percent: "101",
      "hwmon/hwmon7/power1_average": "-1",
      "hwmon/hwmon7/temp2_input": "-5000",
    });
    const got = await byMetric(gpu());
    expect(got).not.toHaveProperty(HOST_METRIC.gpuBusyPercent);
    expect(got).not.toHaveProperty(HOST_METRIC.gpuPowerW);
    expect(got[HOST_METRIC.gpuTempEdgeC]).toBe(-5);
  });

  test("a stopped fan is a measurement; a negative speed is dropped", async () => {
    withSensors({ "hwmon/hwmon7/fan1_input": "0" });
    expect((await byMetric(gpu()))[HOST_METRIC.gpuFanRpm]).toBe(0);
    const readFile = except("fan1_input", async () => "-1\n");
    expect(await byMetric(gpu({ readFile }))).toEqual(without(HOST_METRIC.gpuFanRpm));
  });

  test("a sensor read that never settles still yields VRAM, on that call and the next", async () => {
    withSensors();
    const blocked = Promise.withResolvers<string>();
    let powerReads = 0;
    const c = gpu({
      sensorTimeoutMs: 20,
      readFile: except("power1_average", () => {
        powerReads += 1;
        return blocked.promise;
      }),
    });
    const first = await samplesOf(c);
    // What was read before the blocked file is kept.
    expect(first.map((s) => s.metric).sort()).toEqual(
      Object.keys(without(HOST_METRIC.gpuPowerW, HOST_METRIC.gpuFanRpm)).sort(),
    );
    expect(await c.collect(ctx)).toEqual({ samples: vramPair() });
    expect(powerReads).toBe(1);
    blocked.resolve("13000000\n");
    await Bun.sleep(0);
    // A late value is not added to a batch already returned.
    expect(first).toHaveLength(6);
    expect(first.map((s) => s.metric)).not.toContain(HOST_METRIC.gpuFanRpm);
    expect(await byMetric(c)).toEqual(ALL);
    expect(powerReads).toBe(2);
  });
});
