import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKUP_RESULT, HOST_METRIC } from "@satlink/shared";
import {
  createBackupCollector,
  parseBackupState,
} from "../../src/collector/collectors/host/backup";
import { createDiskCollector, parseFsStats } from "../../src/collector/collectors/host/disk";
import {
  createGpuCollector,
  parseApertureResources,
  parseRocmSmi,
} from "../../src/collector/collectors/host/gpu";
import { createHostCollectors } from "../../src/collector/collectors/host/index";
import { createMemoryCollector, parseMeminfo } from "../../src/collector/collectors/host/memory";
import { buildCollectors } from "../../src/collector/registry";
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

describe("gpu", () => {
  const base = { rocmSmiBin: "rocm-smi", apertureUrl: undefined, now };
  test("rocm-smi fixture parses to per-card bytes", () => {
    expect(parseRocmSmi(fx("rocm-smi-vram.json"))).toEqual({
      readings: [{ subject: "host:gpu", used: 4294967296, total: 17163091968 }],
    });
  });
  test("rocm-smi garbage is unreadable", () => {
    for (const s of [
      "",
      "not json",
      "[]",
      "{}",
      '{"card0":{"VRAM Total Memory (B)":"0","VRAM Total Used Memory (B)":"0"}}',
      '{"card0":{"VRAM Total Memory (B)":"x","VRAM Total Used Memory (B)":"1"}}',
    ])
      expect(parseRocmSmi(s)).toHaveProperty("unreadable");
  });
  test("aperture fixture parses; unavailable or null gpu does not", () => {
    expect(parseApertureResources(JSON.parse(fx("aperture-resources.json")))).toEqual({
      readings: [{ subject: "host:gpu", used: 4294967296, total: 17163091968 }],
    });
    expect(parseApertureResources({ gpu: null })).toHaveProperty("unreadable");
    expect(
      parseApertureResources({ gpu: { available: false, vramUsed: 0, vramTotal: 0 } }),
    ).toHaveProperty("unreadable");
    expect(parseApertureResources(null)).toHaveProperty("unreadable");
  });
  test("rocm-smi wins and Aperture is not called", async () => {
    let called = false;
    const r = await createGpuCollector({
      ...base,
      apertureUrl: "http://aperture",
      runRocmSmi: async () => fx("rocm-smi-vram.json"),
      fetchJson: async () => {
        called = true;
        return {};
      },
    }).collect(ctx);
    expect(called).toBe(false);
    expect(r).toMatchObject({
      samples: [{ subject: "host:gpu", metric: HOST_METRIC.gpuMemUsedBytes }, {}],
    });
  });
  test("missing rocm-smi falls back to Aperture with a GET of the resources path", async () => {
    let url = "";
    const r = await createGpuCollector({
      ...base,
      apertureUrl: "http://aperture:8888/",
      runRocmSmi: async () => {
        throw errno("ENOENT");
      },
      fetchJson: async (u) => {
        url = u;
        return JSON.parse(fx("aperture-resources.json"));
      },
    }).collect(ctx);
    expect(url).toBe("http://aperture:8888/api/system/resources");
    expect(r).toMatchObject({ samples: [{ subject: "host:gpu" }, { subject: "host:gpu" }] });
  });
  test("neither source: unavailable naming both, nothing written", async () => {
    const enoent = async () => {
      throw errno("ENOENT");
    };
    const unconfigured = await createGpuCollector({ ...base, runRocmSmi: enoent }).collect(ctx);
    expect(unconfigured).toEqual({
      unavailable: "rocm-smi: not installed; aperture fallback not configured",
    });
    const down = await createGpuCollector({
      ...base,
      apertureUrl: "http://aperture",
      runRocmSmi: enoent,
      fetchJson: async () => {
        throw new Error("HTTP 503");
      },
    }).collect(ctx);
    expect(down).toEqual({ unavailable: "rocm-smi: not installed; aperture: HTTP 503" });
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
  test("defaults register disk per mount, memory, gpu and backup with their cadences", () => {
    const cs = createHostCollectors(env);
    expect(cs.map((c) => [c.name, c.intervalMs])).toEqual([
      ["host-disk:/mnt/ssd_storage", 60_000],
      ["host-disk:/data", 60_000],
      ["host-disk:/", 60_000],
      ["host-memory", 60_000],
      ["host-gpu", 60_000],
      ["host-backup", 300_000],
    ]);
    expect(cs.every((c) => c.timeoutMs <= 10_000)).toBe(true);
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

describe("gpu series identity and hung child", () => {
  const card = (t: string) => `{"VRAM Total Memory (B)":"${t}","VRAM Total Used Memory (B)":"1"}`;
  test("rocm-smi and Aperture write the same subject for the first card; later cards are suffixed", () => {
    const rocm = parseRocmSmi(`{"card0":${card("100")},"card1":${card("50")}}`);
    expect(rocm).toMatchObject({
      readings: [{ subject: "host:gpu" }, { subject: "host:gpu:card1" }],
    });
    const aperture = parseApertureResources(JSON.parse(fx("aperture-resources.json")));
    expect((aperture as { readings: { subject: string }[] }).readings[0]!.subject).toBe("host:gpu");
  });
  test("an aborted rocm-smi that ignores SIGTERM is killed, not left running", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rocm-"));
    const bin = join(dir, "rocm-smi");
    writeFileSync(bin, "#!/bin/sh\ntrap '' TERM\nwhile :; do :; done\n", { mode: 0o755 });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const started = Date.now();
    const r = await createGpuCollector({ rocmSmiBin: bin, apertureUrl: undefined, now }).collect({
      signal: ac.signal,
    });
    rmSync(dir, { recursive: true });
    expect(r).toHaveProperty("unavailable");
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
