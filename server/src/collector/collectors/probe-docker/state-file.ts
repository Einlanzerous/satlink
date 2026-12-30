import type { ContainerState } from "./container-state.js";
import { CONTAINER_ID, extractContainer, parseContainerState } from "./container-state.js";
import {
  memoryReading,
  parseMemoryEntry,
  type MemoryEntry,
  type MemoryFile,
} from "./container-memory.js";

// The host exporter's file (SATL-16 ruling 6, exporter option 0): a projection of `docker inspect`
// that holds the seven stored fields per container and a `generatedAt`, and nothing else. Satlink
// reads it instead of a Docker API, so it never sees an environment variable at all.

/** A file whose `generatedAt` is older than this reads `unavailable`, never unchanged containers. */
export const STATE_STALE_MS = 90_000;
/** A `generatedAt` this far ahead of the clock is not a believable timestamp. */
export const STATE_FUTURE_SLACK_MS = 5_000;
/** The size of a state file the collector will read; the real one is a few KiB per container. */
export const STATE_MAX_BYTES = 1024 * 1024;

/**
 * `memory` (SATL-45) is optional: a file from an exporter older than that has none, and an older
 * Satlink reading a newer file ignores it. The `containers` list gains one field (SATL-181), which an older Satlink ignores.
 */
export type DockerStateFile = {
  generatedAt: string;
  containers: ContainerState[];
  /**
   * SATL-181: every container the exporter listed is in `containers`. Only then does a container's
   * absence mean it is gone; a file without it (an older exporter) claims nothing about absence.
   */
  complete?: boolean;
  memory?: MemoryFile;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Project the full `docker inspect` array (every body carries `Config.Env`) to the state file.
 * Each container goes through `extractContainer`, the collector's own projection, with its own
 * `Id` as the requested id once that matches the hex pattern the collector's inspect path allows;
 * a body that fails is dropped. The return value is built from the seven fields only: no part of a
 * body is copied.
 *
 * `stats` (container id to the `stats?stream=false` body, absent for a call that failed) makes the
 * file carry a `memory` section; without it the file is the pre-SATL-45 shape. A running container
 * with no entry in `stats` is `failed`, never zero.
 */
export function projectInspect(
  bodies: unknown,
  now: Date,
  stats?: ReadonlyMap<string, unknown>,
): DockerStateFile {
  const list = Array.isArray(bodies) ? bodies : [];
  const containers: ContainerState[] = [];
  const memory: MemoryEntry[] = [];
  for (const body of list) {
    const id = isRecord(body) ? body.Id : undefined;
    if (typeof id !== "string" || !CONTAINER_ID.test(id)) continue;
    const c = extractContainer(body, id);
    if (c === null) continue;
    containers.push(c);
    if (stats) memory.push({ id, name: c.name, ...memoryReading(body, stats.get(id)) });
  }
  return {
    generatedAt: now.toISOString(),
    containers,
    complete: containers.length === list.length,
    ...(stats ? { memory: { containers: memory } } : {}),
  };
}

export type StateRead =
  | {
      ok: true;
      containers: ContainerState[];
      generatedAt: Date;
      listed: number;
      /**
       * The exporter says it projected everything it listed (`complete: true`) and every entry read
       * back valid and distinct. False for an older exporter's file: absence then says nothing.
       */
      complete: boolean;
      /** Null: the file has no memory section (an older exporter), which is not "no containers". */
      memory: MemoryEntry[] | null;
    }
  | { ok: false; reason: string };

/**
 * Parse and judge a state file's text. The reasons are fixed strings: they are stored as the run's
 * reason, and a parser's own message can quote the content.
 */
export function readState(text: string, now: Date): StateRead {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, reason: "docker state file is not JSON (truncated or malformed)" };
  }
  if (!isRecord(doc) || typeof doc.generatedAt !== "string" || !Array.isArray(doc.containers)) {
    return { ok: false, reason: "docker state file is not the expected shape" };
  }
  const generatedAt = new Date(doc.generatedAt);
  // The exporter writes toISOString(); anything else is not its file.
  if (Number.isNaN(generatedAt.getTime()) || generatedAt.toISOString() !== doc.generatedAt) {
    return { ok: false, reason: "docker state file has no readable generatedAt" };
  }
  const age = now.getTime() - generatedAt.getTime();
  if (age > STATE_STALE_MS) return { ok: false, reason: "docker state file is stale" };
  if (age < -STATE_FUTURE_SLACK_MS) {
    return { ok: false, reason: "docker state file is dated in the future" };
  }
  const seen = new Set<string>();
  const containers = doc.containers.flatMap((c) => {
    const parsed = parseContainerState(c);
    // One entry per id: the exporter never writes a duplicate, and two samples for one series at
    // one instant would only be noise.
    if (parsed === null || seen.has(parsed.id)) return [];
    seen.add(parsed.id);
    return [parsed];
  });
  // A present but malformed section reads as absent: it is not this exporter's, so it claims nothing.
  const mem = isRecord(doc.memory) && Array.isArray(doc.memory.containers) ? doc.memory : null;
  const memSeen = new Set<string>();
  const memory =
    mem === null
      ? null
      : (mem.containers as unknown[]).flatMap((e) => {
          const parsed = parseMemoryEntry(e);
          if (parsed === null || memSeen.has(parsed.id)) return [];
          memSeen.add(parsed.id);
          return [parsed];
        });
  const complete = doc.complete === true && containers.length === doc.containers.length;
  return { ok: true, containers, generatedAt, listed: doc.containers.length, complete, memory };
}
