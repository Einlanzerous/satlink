import type { ContainerState } from "./container-state.js";
import { CONTAINER_ID, extractContainer, parseContainerState } from "./container-state.js";

// The host exporter's file (SATL-16 ruling 6, exporter option 0): a projection of `docker inspect`
// that holds the six stored fields per container and a `generatedAt`, and nothing else. Satlink
// reads it instead of a Docker API, so it never sees an environment variable at all.

/** A file whose `generatedAt` is older than this reads `unavailable`, never unchanged containers. */
export const STATE_STALE_MS = 90_000;
/** A `generatedAt` this far ahead of the clock is not a believable timestamp. */
export const STATE_FUTURE_SLACK_MS = 5_000;
/** The size of a state file the collector will read; the real one is a few KiB per container. */
export const STATE_MAX_BYTES = 1024 * 1024;

export type DockerStateFile = { generatedAt: string; containers: ContainerState[] };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Project the full `docker inspect` array (every body carries `Config.Env`) to the state file.
 * Each container goes through `extractContainer`, the collector's own projection, with its own
 * `Id` as the requested id once that matches the hex pattern the collector's inspect path allows;
 * a body that fails is dropped. The return value is built from the six fields only: no part of a
 * body is copied.
 */
export function projectInspect(bodies: unknown, now: Date): DockerStateFile {
  const list = Array.isArray(bodies) ? bodies : [];
  const containers: ContainerState[] = [];
  for (const body of list) {
    const id = isRecord(body) ? body.Id : undefined;
    if (typeof id !== "string" || !CONTAINER_ID.test(id)) continue;
    const c = extractContainer(body, id);
    if (c !== null) containers.push(c);
  }
  return { generatedAt: now.toISOString(), containers };
}

export type StateRead =
  | { ok: true; containers: ContainerState[]; generatedAt: Date; listed: number }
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
  return { ok: true, containers, generatedAt, listed: doc.containers.length };
}
