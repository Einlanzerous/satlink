import { readFile } from "node:fs/promises";
import { HOST_METRIC } from "@satlink/shared";
import { clock } from "../../../store/types.js";
import type { Collector } from "../../types.js";

export type MemParse = { used: number; total: number } | { unreadable: string };

/**
 * "Used" is MemTotal - MemAvailable, not `free`'s used column: MemAvailable is the
 * kernel's own estimate of what can be given to a new workload without swapping, so
 * page cache that can be dropped (large on a box that reads media and models) does
 * not read as pressure. Both fields are required: falling back to MemFree would
 * report the cache as used, a confident wrong value. /proc/meminfo is in kB (1024).
 */
export function parseMeminfo(text: string): MemParse {
  const kb = (field: string): number | undefined => {
    const m = new RegExp(`^${field}:\\s+(\\d+) kB$`, "m").exec(text);
    return m ? Number(m[1]) * 1024 : undefined;
  };
  const total = kb("MemTotal");
  const available = kb("MemAvailable");
  if (total === undefined) return { unreadable: "MemTotal missing from meminfo" };
  if (available === undefined) return { unreadable: "MemAvailable missing from meminfo" };
  if (total === 0) return { unreadable: "MemTotal is zero" };
  if (available > total) return { unreadable: "MemAvailable exceeds MemTotal" };
  return { used: total - available, total };
}

export interface MemoryDeps {
  read?: () => Promise<string>;
  now?: () => Date;
}

export function createMemoryCollector(deps: MemoryDeps = {}): Collector {
  const read = deps.read ?? (() => readFile("/proc/meminfo", "utf8"));
  const now = deps.now ?? clock.now;
  return {
    name: "host-memory",
    intervalMs: 60_000,
    timeoutMs: 5_000,
    async collect() {
      let text: string;
      try {
        text = await read();
      } catch (err) {
        return { unavailable: `cannot read /proc/meminfo: ${(err as Error).message}` };
      }
      const parsed = parseMeminfo(text);
      if ("unreadable" in parsed) return { unavailable: parsed.unreadable };
      const ts = now();
      const subject = "host:memory";
      return {
        samples: [
          { subject, metric: HOST_METRIC.memUsedBytes, ts, value: parsed.used },
          { subject, metric: HOST_METRIC.memTotalBytes, ts, value: parsed.total },
        ],
      };
    },
  };
}
