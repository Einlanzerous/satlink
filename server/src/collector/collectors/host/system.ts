import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HOST_METRIC } from "@satlink/shared";
import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { Collector } from "../../types.js";

export const PROC_ROOT = "/proc";
const INTERVAL_MS = 60_000;
/** Past this the two counter readings no longer describe "the last minute". */
export const CPU_MAX_GAP_MS = 2 * INTERVAL_MS;

export interface CpuTimes {
  /** user, nice, system, irq, softirq, steal. Guest time is already inside user and nice. */
  busy: number[];
  /** idle plus iowait. */
  idle: number;
}

/** The aggregate `cpu` line of /proc/stat, in clock ticks since boot. */
export function parseCpuTimes(text: string): CpuTimes | undefined {
  const fields = /^cpu +(.*)$/m.exec(text)?.[1]?.trim().split(/ +/).slice(0, 8);
  if (fields?.length !== 8 || !fields.every((f) => /^\d+$/.test(f))) return undefined;
  const [user, nice, system, idle, iowait, irq, softirq, steal] = fields.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return { busy: [user, nice, system, irq, softirq, steal], idle: idle + iowait };
}

/**
 * The share of CPU time spent busy between two readings, over all CPUs. Undefined when the
 * pair supports no figure: a counter went backwards (a reset) or no time passed. Idle and
 * iowait are compared as one sum because the kernel lets iowait alone step back.
 */
export function cpuBusyPercent(before: CpuTimes, after: CpuTimes): number | undefined {
  const deltas = after.busy.map((v, i) => v - before.busy[i]!);
  const idle = after.idle - before.idle;
  if (idle < 0 || deltas.some((d) => d < 0)) return undefined;
  const busy = deltas.reduce((a, b) => a + b, 0);
  return busy + idle > 0 ? (100 * busy) / (busy + idle) : undefined;
}

export function parseLoadavg(text: string): [number, number, number] | undefined {
  const m = /^(\d+\.\d+) (\d+\.\d+) (\d+\.\d+) /.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function parseUptime(text: string): number | undefined {
  const m = /^(\d+\.\d+) /.exec(text);
  return m ? Number(m[1]) : undefined;
}

export interface SystemDeps {
  root?: string;
  readFile?: (path: string) => Promise<string>;
  now?: () => Date;
}

/**
 * CPU utilisation, load average and uptime. The three files are read independently: one
 * that fails adds nothing and the others are still written. Utilisation needs two readings,
 * kept in memory only, so the first run of a process stores none.
 */
export function createSystemCollector(deps: SystemDeps = {}): Collector {
  const root = deps.root ?? PROC_ROOT;
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  const now = deps.now ?? clock.now;
  let previous: { at: number; times: CpuTimes } | undefined;

  return {
    name: "host-system",
    intervalMs: INTERVAL_MS,
    timeoutMs: 5_000,
    async collect() {
      const failures: string[] = [];
      const source = async <T>(file: string, parse: (text: string) => T | undefined) => {
        const path = join(root, file);
        try {
          const parsed = parse(await read(path));
          if (parsed === undefined) failures.push(`cannot parse ${path}`);
          return parsed;
        } catch (err) {
          failures.push(`cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? err}`);
          return undefined;
        }
      };
      const times = await source("stat", parseCpuTimes);
      // Stamped here, next to the counters it times.
      const ts = now();
      const load = await source("loadavg", parseLoadavg);
      const uptime = await source("uptime", parseUptime);

      const values: [string, number | undefined][] = [
        [HOST_METRIC.load1m, load?.[0]],
        [HOST_METRIC.load5m, load?.[1]],
        [HOST_METRIC.load15m, load?.[2]],
        [HOST_METRIC.uptimeS, uptime],
      ];
      if (times) {
        const gap = previous ? ts.getTime() - previous.at : 0;
        if (previous && gap > 0 && gap <= CPU_MAX_GAP_MS) {
          values.push([HOST_METRIC.cpuBusyPercent, cpuBusyPercent(previous.times, times)]);
        }
        previous = { at: ts.getTime(), times };
      }

      const samples: SampleInput[] = values.flatMap(([metric, value]) =>
        value === undefined ? [] : [{ subject: "host:system", metric, ts, value }],
      );
      if (samples.length > 0) return { samples };
      // Nothing failed only when stat alone was readable and had no earlier reading to pair.
      return { unavailable: failures.join("; ") || "no earlier CPU reading to compare" };
    },
  };
}
