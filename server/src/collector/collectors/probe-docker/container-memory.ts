import { CONTAINER_ID, CONTAINER_NAME } from "./container-state.js";

// Per-container memory (SATL-45): what the host exporter writes beside the six container fields,
// and how the collector validates it on read. Free of the store and the runtime so the exporter
// can bundle it alone, like container-state.ts.
//
// Three outcomes per container, kept apart on purpose because they mean different things:
//   sampled  a stats body was read: usage (cache-free) and the limit, or null when there is none
//   stopped  not running: it holds no memory worth a sample, and is never written as zero
//   failed   it was running but its stats could not be read (error, timeout, empty body)
// A file with no `memory` section at all is an exporter older than this, a fourth case that is
// the collector's to report, not a container's.

/** A byte count this large is not a memory figure (2^50 = 1 PiB); it is a corrupt reading. */
export const MAX_MEMORY_BYTES = 2 ** 50;

export type MemoryReading =
  | { state: "sampled"; usageBytes: number; limitBytes: number | null }
  | { state: "stopped" }
  | { state: "failed" };

export type MemoryEntry = { id: string; name: string } & MemoryReading;

export interface MemoryFile {
  containers: MemoryEntry[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const byteCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_MEMORY_BYTES;

/**
 * Whether an inspect body is a container that holds memory now. A restarting container is between
 * processes and a created or exited one holds none; none of them gets a sample.
 */
export function isRunning(inspectBody: unknown): boolean {
  if (!isRecord(inspectBody) || !isRecord(inspectBody.State)) return false;
  return inspectBody.State.Running === true && inspectBody.State.Restarting !== true;
}

/**
 * The container's memory limit from its inspect body: `HostConfig.Memory`, 0 meaning none. The
 * stats body's own `memory_stats.limit` is NOT used: with no limit Docker reports the host's total
 * memory there, which would be a made-up limit. `undefined` is a field that cannot be read.
 */
export function limitOf(inspectBody: unknown): number | null | undefined {
  if (!isRecord(inspectBody) || !isRecord(inspectBody.HostConfig)) return undefined;
  const m = inspectBody.HostConfig.Memory;
  if (m === 0) return null;
  return byteCount(m) ? m : undefined;
}

/**
 * Usage minus cache from one `GET /containers/{id}/stats?stream=false` body, the way `docker
 * stats` computes it: cgroup v2 reports `stats.inactive_file`, v1 `stats.total_inactive_file`. With
 * neither (a body that does not break its usage down) the raw usage stands. Null when the body has
 * no usable `memory_stats.usage`: an empty body is a failed read, never a container using 0 bytes.
 * Reads two numbers; nothing else in the body is copied.
 */
export function usageOf(statsBody: unknown): number | null {
  if (!isRecord(statsBody) || !isRecord(statsBody.memory_stats)) return null;
  const { usage, stats } = statsBody.memory_stats;
  if (!byteCount(usage)) return null;
  const cache = isRecord(stats)
    ? [stats.inactive_file, stats.total_inactive_file].find(byteCount)
    : undefined;
  return cache !== undefined && cache <= usage ? usage - cache : usage;
}

/**
 * One container's reading from its inspect body and its stats body (undefined when the stats call
 * failed or was never made). Stopped is decided from inspect first, so a stopped container's stats
 * body (all zeros) is never looked at.
 */
export function memoryReading(inspectBody: unknown, statsBody: unknown): MemoryReading {
  if (!isRunning(inspectBody)) return { state: "stopped" };
  const usageBytes = usageOf(statsBody);
  const limitBytes = limitOf(inspectBody);
  if (usageBytes === null || limitBytes === undefined) return { state: "failed" };
  return { state: "sampled", usageBytes, limitBytes };
}

/** Validate one entry read back from the state file; extra keys are never copied. */
export function parseMemoryEntry(v: unknown): MemoryEntry | null {
  if (!isRecord(v)) return null;
  const { id, name, state } = v;
  if (typeof id !== "string" || !CONTAINER_ID.test(id)) return null;
  if (typeof name !== "string" || !CONTAINER_NAME.test(name)) return null;
  if (state === "stopped" || state === "failed") return { id, name, state };
  if (state !== "sampled" || !byteCount(v.usageBytes)) return null;
  const limit = v.limitBytes;
  if (limit !== null && !(byteCount(limit) && limit > 0)) return null;
  return { id, name, state, usageBytes: v.usageBytes, limitBytes: limit };
}
