import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_METRIC } from "@satlink/shared";
import {
  CPU_MAX_GAP_MS,
  cpuBusyPercent,
  createSystemCollector,
  parseCpuTimes,
  PROC_ROOT,
  type SystemDeps,
} from "../../src/collector/collectors/host/system";

const ctx = { signal: new AbortController().signal };
/** user nice system idle iowait irq softirq steal guest guest_nice */
const stat = (...f: number[]) => `cpu  ${f.join(" ")}\ncpu0 1 1 1 1 1 1 1 1 0 0\nintr 5\n`;
const FIRST = stat(100, 10, 50, 800, 40, 0, 0, 0, 90, 5);
// Busy +30 (user 20, system 10), idle +60, iowait +10. Guest moves too and is not added again.
const SECOND = stat(120, 10, 60, 860, 50, 0, 0, 0, 110, 5);

let root: string;
let at: number;
const now = () => new Date(at);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "proc-"));
  at = Date.parse("2026-01-10T04:00:00Z");
  write("stat", FIRST);
  write("loadavg", "2.03 0.00 1.50 3/5386 404881\n");
  write("uptime", "4015875.35 55987010.95\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const write = (file: string, text: string) => writeFileSync(join(root, file), text);

const system = (deps: SystemDeps = {}) => createSystemCollector({ root, now, ...deps });
const values = async (c: ReturnType<typeof system>) => {
  const r = await c.collect(ctx);
  if (!("samples" in r)) throw new Error(r.unavailable);
  expect(r.samples.every((s) => s.subject === "host:system" && s.ts.getTime() === at)).toBe(true);
  return Object.fromEntries(r.samples.map((s) => [s.metric, s.value]));
};
const STEADY = {
  [HOST_METRIC.load1m]: 2.03,
  [HOST_METRIC.load5m]: 0,
  [HOST_METRIC.load15m]: 1.5,
  [HOST_METRIC.uptimeS]: 4015875.35,
};

test("the default root is the kernel's", () => {
  expect(PROC_ROOT).toBe("/proc");
});

describe("utilisation", () => {
  test("none on the first run, then the busy share since the previous run", async () => {
    const c = system();
    expect(await values(c)).toEqual(STEADY);
    at += 60_000;
    write("stat", SECOND);
    expect(await values(c)).toEqual({ ...STEADY, [HOST_METRIC.cpuBusyPercent]: 30 });
  });

  test("a new process starts with no previous reading", async () => {
    await values(system());
    at += 60_000;
    write("stat", SECOND);
    expect(await values(system())).not.toHaveProperty(HOST_METRIC.cpuBusyPercent);
  });

  test("an idle interval is a measured 0", async () => {
    const c = system();
    await values(c);
    at += 60_000;
    write("stat", stat(100, 10, 50, 900, 40, 0, 0, 0, 90, 5));
    expect((await values(c))[HOST_METRIC.cpuBusyPercent]).toBe(0);
  });

  test.each([
    ["every counter reset", stat(1, 0, 1, 5, 0, 0, 0, 0, 0, 0)],
    ["one busy counter backwards", stat(99, 10, 200, 900, 40, 0, 0, 0, 90, 5)],
    ["idle plus iowait backwards", stat(200, 10, 50, 790, 40, 0, 0, 0, 90, 5)],
    ["no ticks passed", FIRST],
  ])("%s writes no figure, and the next pair does", async (_name, text) => {
    const c = system();
    await values(c);
    at += 60_000;
    write("stat", text);
    expect(await values(c)).toEqual(STEADY);
    at += 60_000;
    const next = parseCpuTimes(text)!;
    const [u, ...rest] = next.busy;
    write("stat", stat(u! + 25, rest[0]!, rest[1]!, next.idle + 75, 0, ...rest.slice(2), 0, 0));
    expect((await values(c))[HOST_METRIC.cpuBusyPercent]).toBe(25);
  });

  test("iowait stepping back inside a growing idle sum still gives a figure", () => {
    const a = parseCpuTimes(stat(0, 0, 0, 100, 50, 0, 0, 0, 0, 0))!;
    const b = parseCpuTimes(stat(50, 0, 0, 160, 40, 0, 0, 0, 0, 0))!;
    expect(cpuBusyPercent(a, b)).toBe(50);
  });

  test.each([
    ["at the limit", CPU_MAX_GAP_MS, true],
    ["past the limit", CPU_MAX_GAP_MS + 1, false],
    ["a clock stepped back", -60_000, false],
    ["no time on the clock", 0, false],
  ])("a previous reading %s", async (_name, gap, stored) => {
    const c = system();
    await values(c);
    at += gap;
    write("stat", SECOND);
    expect(HOST_METRIC.cpuBusyPercent in (await values(c))).toBe(stored);
  });

  test("a failed stat read is not paired across the gap it leaves", async () => {
    const c = system();
    await values(c);
    for (let i = 0; i < 2; i++) {
      at += 60_000;
      write("stat", "garbage\n");
      expect(await values(c)).toEqual(STEADY);
    }
    at += 60_000;
    write("stat", SECOND);
    expect(await values(c)).toEqual(STEADY);
  });

  test("a short, non-numeric or absent cpu line is unreadable", () => {
    for (const text of ["", "cpu 1 2 3\n", "cpu  1 2 3 x 5 6 7 8\n", "cpu0 1 2 3 4 5 6 7 8\n"]) {
      expect(parseCpuTimes(text)).toBeUndefined();
    }
  });
});

describe("independence", () => {
  const without = (...metrics: string[]) =>
    Object.fromEntries(Object.entries(STEADY).filter(([m]) => !metrics.includes(m)));

  test("a missing or garbled file drops only its own readings", async () => {
    rmSync(join(root, "loadavg"));
    expect(await values(system())).toEqual(
      without(HOST_METRIC.load1m, HOST_METRIC.load5m, HOST_METRIC.load15m),
    );
    write("loadavg", "2.03 0.00 1.50 3/5386 404881\n");
    write("uptime", "\n");
    expect(await values(system())).toEqual(without(HOST_METRIC.uptimeS));
  });

  test("nothing readable is unavailable with every reason and no samples", async () => {
    const r = await system({ root: join(root, "absent") }).collect(ctx);
    expect(r).not.toHaveProperty("samples");
    expect((r as { unavailable: string }).unavailable).toMatch(
      /stat: ENOENT; .*loadavg: ENOENT; .*uptime: ENOENT$/,
    );
  });

  test("only stat readable, on the first run, says why nothing is stored", async () => {
    rmSync(join(root, "loadavg"));
    rmSync(join(root, "uptime"));
    const r = await system({ readFile: async (p) => readFileSync(p, "utf8") }).collect(ctx);
    expect((r as { unavailable: string }).unavailable).toContain("loadavg: ENOENT");
  });
});
