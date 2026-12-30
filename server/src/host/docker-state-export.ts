// The host half of the Docker state exporter (SATL-16 ruling 6, option 0: a systemd USER unit).
//
//   bun docker-state-export.js <output-file>
//
// Runs on the host under Bun, never in a container (which would recreate the socket mount). It asks
// the local `docker` for every container (`docker ps -aq`, `docker inspect`), projects each full
// inspect body, `Config.Env` included, to the seven fields the collector stores (the collector's own
// `extractContainer`), and writes `{ generatedAt, containers }` atomically with mode 0644 so the
// container's user can read it. The body is never printed or logged. On any failure it exits
// non-zero and leaves the previous file alone: an old `generatedAt` reads `unavailable` in Satlink
// after 90 s, where a file rewritten empty on error would read as "no containers".
//
// Per-container memory (SATL-45) is read here too, from the local Docker socket the user already
// reaches through `docker`: GET `/containers/{id}/stats?stream=false&one-shot=true` for each RUNNING
// container only (the stopped ones are never asked), a bounded number at a time, each call and the
// whole phase on a deadline. A call that fails or times out leaves that container `failed` in the
// file, never zero, and never fails the run: the health fields do not depend on it. Two numbers per
// body are kept (container-memory.ts); the body itself is dropped.
//
// install.sh in host/docker-state bundles this file and its imports into one file.
import { chmod, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, basename, join } from "node:path";
import { projectInspect } from "../collector/collectors/probe-docker/state-file.js";
import { CONTAINER_ID } from "../collector/collectors/probe-docker/container-state.js";
import { isRunning } from "../collector/collectors/probe-docker/container-memory.js";

/** One call; the unit's TimeoutStartSec (25 s) is the bound on the whole run. */
const DOCKER_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

// The stats phase. The unit's TimeoutStartSec is 25 s and docker ps + inspect are normally well
// under a second, so the phase gets what is left of RUN_BUDGET_MS, at most STATS_PHASE_MS: a slow
// stats call can cost memory readings, never the timer's cadence.
const RUN_BUDGET_MS = 20_000;
const STATS_PHASE_MS = 10_000;
const STATS_CALL_TIMEOUT_MS = 4_000;
const STATS_CONCURRENCY = 6;
const STATS_MAX_BYTES = 1024 * 1024;
const DOCKER_SOCKET = process.env.SATLINK_DOCKER_SOCKET || "/var/run/docker.sock";

type Fetch = (url: string, init: RequestInit & { unix?: string }) => Promise<Response>;

/**
 * Stats bodies for the given running container ids; an id whose call failed, timed out, answered
 * non-200, or came back oversized or non-JSON is simply not in the map.
 */
export async function readStats(
  ids: readonly string[],
  phaseMs: number,
  fetchImpl: Fetch = (url, init) => fetch(url, init),
  socket = DOCKER_SOCKET,
): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>();
  const phase = AbortSignal.timeout(Math.max(0, phaseMs));
  const queue = [...ids];
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      if (phase.aborted) return;
      try {
        const res = await fetchImpl(
          `http://docker/containers/${id}/stats?stream=false&one-shot=true`,
          {
            method: "GET",
            redirect: "manual",
            signal: AbortSignal.any([phase, AbortSignal.timeout(STATS_CALL_TIMEOUT_MS)]),
            unix: socket,
          },
        );
        if (res.status !== 200) continue;
        const text = await res.text();
        if (text.length > STATS_MAX_BYTES) continue;
        out.set(id, JSON.parse(text) as unknown);
      } catch {
        // failed is the answer; the reason could quote a body or a path and is not kept
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STATS_CONCURRENCY, ids.length) }, worker));
  return out;
}
async function docker(args: string[]): Promise<string> {
  const proc = Bun.spawn(["docker", ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore", // docker's own messages can name containers; the journal gets ours
    timeout: DOCKER_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  const out = await new Response(proc.stdout).text();
  const code = await proc.exited;
  if (code !== 0) throw new Error(`docker ${args[0]} exited ${code}`);
  if (out.length > MAX_OUTPUT_BYTES) throw new Error("docker output too large");
  return out;
}

export async function exportState(
  outFile: string,
  statsOf: typeof readStats = readStats,
): Promise<number> {
  const started = Date.now();
  const ids = (await docker(["ps", "-aq", "--no-trunc"]))
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (!ids.every((id) => CONTAINER_ID.test(id))) throw new Error("docker ps gave a non-id line");
  // `docker inspect` with no ids is an error, and no containers is not something to claim.
  if (ids.length === 0) throw new Error("docker lists no containers");
  // A container removed between ps and inspect (a `run --rm`, a build) makes inspect exit 1; one
  // retry with a fresh list is cheap and keeps a busy host from failing every other tick.
  let raw: string;
  try {
    raw = await docker(["inspect", ...ids]);
  } catch {
    const again = (await docker(["ps", "-aq", "--no-trunc"]))
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "");
    if (again.length === 0 || !again.every((id) => CONTAINER_ID.test(id))) {
      throw new Error("docker ps gave no usable ids");
    }
    raw = await docker(["inspect", ...again]);
  }
  const inspected = JSON.parse(raw) as unknown;
  const runningIds = (Array.isArray(inspected) ? inspected : []).flatMap((b: unknown) => {
    const id = (b as { Id?: unknown } | null)?.Id;
    return isRunning(b) && typeof id === "string" && CONTAINER_ID.test(id) ? [id] : [];
  });
  const stats = await statsOf(
    runningIds,
    Math.min(STATS_PHASE_MS, RUN_BUDGET_MS - (Date.now() - started)),
  );
  // Taken after the docker calls: generatedAt is the age of the data, not of the run's start.
  const state = projectInspect(inspected, new Date(), stats);
  if (state.containers.length === 0) throw new Error("no container could be projected");

  // A run killed between write and rename (the unit's TimeoutStartSec) leaves its tmp file.
  for (const f of await readdir(dirname(outFile))) {
    if (f.startsWith(`.${basename(outFile)}.`) && f.endsWith(".tmp")) {
      await rm(join(dirname(outFile), f), { force: true });
    }
  }
  // Same directory, so the rename is atomic; a reader sees the old file or the new one, whole.
  const tmp = join(dirname(outFile), `.${basename(outFile)}.${process.pid}.tmp`);
  try {
    await writeFile(tmp, `${JSON.stringify(state)}\n`, { mode: 0o644 });
    await chmod(tmp, 0o644); // the mode above is masked by the umask
    await rename(tmp, outFile);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return state.containers.length;
}

if (import.meta.main) {
  const out = process.argv[2];
  if (out === undefined || !out.startsWith("/")) {
    console.error("usage: docker-state-export <absolute output file>");
    process.exit(2);
  }
  try {
    const n = await exportState(out);
    console.log(`docker-state-export: wrote ${n} containers`);
  } catch (err) {
    // The message is ours (a fixed string or an exit code), never a body or a parser's text.
    const known = err instanceof Error && /^(docker |no container)/.test(err.message);
    console.error(`docker-state-export: failed${known ? `: ${(err as Error).message}` : ""}`);
    process.exit(1);
  }
}
