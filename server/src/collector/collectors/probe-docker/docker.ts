import { readFile, stat } from "node:fs/promises";

import { DOCKER_HEALTH_CODES, DOCKER_METRIC } from "@satlink/shared";

import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { CollectContext, CollectResult, Collector } from "../../types.js";
import { extractContainer, type ContainerState } from "./container-state.js";
import { readCapped } from "./read-capped.js";
import { readState, STATE_MAX_BYTES } from "./state-file.js";

export { extractContainer, type ContainerState };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const PER_REQUEST_TIMEOUT_MS = 5_000;
// An inspect body is a few KiB; the cap bounds a misbehaving proxy, not a real container.
const MAX_BODY_BYTES = 1024 * 1024;
export type DockerBase = { kind: "unix"; path: string } | { kind: "http"; origin: string };

/** `/var/run/docker.sock`, `unix:///var/run/docker.sock` or an http(s) URL of a GET-only proxy. */
export function parseDockerBase(raw: string): DockerBase {
  const v = raw.trim();
  if (v.startsWith("unix://")) return { kind: "unix", path: v.slice("unix://".length) };
  if (v.startsWith("/")) return { kind: "unix", path: v };
  if (/^https?:\/\/[^/\s?#@]+\/?$/.test(v)) return { kind: "http", origin: v.replace(/\/$/, "") };
  throw new Error("DOCKER_API_BASE must be a socket path, unix:// path or http(s) URL");
}

// The whole API surface this collector may touch. A proxy that only allows these two
// reads can be put in front of the socket (SATL-16), and nothing here can ask for more.
const LIST_PATH = "/containers/json?all=true";
const INSPECT_PATH = /^\/containers\/[0-9a-f]{12,64}\/json$/;

type Fetch = (url: string, init: RequestInit & { unix?: string }) => Promise<Response>;

async function dockerGet(
  base: DockerBase,
  path: string,
  signal: AbortSignal,
  fetchImpl: Fetch,
): Promise<unknown> {
  if (path !== LIST_PATH && !INSPECT_PATH.test(path)) {
    throw new Error("docker path is not on the allowlist");
  }
  const res = await fetchImpl(
    base.kind === "unix" ? `http://docker${path}` : `${base.origin}${path}`,
    {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(PER_REQUEST_TIMEOUT_MS)]),
      ...(base.kind === "unix" ? { unix: base.path } : {}),
    },
  );
  if (res.status !== 200) throw new Error(`docker answered HTTP ${res.status}`);
  const text = await readCapped(res, MAX_BODY_BYTES);
  if (text === null) throw new Error("docker response too large");
  try {
    return JSON.parse(text);
  } catch {
    // Deliberately not the parser's message: it can quote a slice of the body.
    throw new Error("docker response is not JSON");
  }
}

/** Samples for one container; a field that could not be read gets no sample. */
export function containerSamples(c: ContainerState, ts: Date): SampleInput[] {
  // The id rides on every sample: compose recreating a container resets its restart
  // count, and only a changed id tells that apart from a real zero.
  const labels = {
    container_id: c.id,
    ...(c.imageRevision ? { image_revision: c.imageRevision } : {}),
  };
  const out: SampleInput[] = [];
  if (c.startedAtS !== null) {
    out.push({
      subject: c.name,
      metric: DOCKER_METRIC.startedAtS,
      ts,
      value: c.startedAtS,
      labels,
    });
  }
  if (c.restartCount !== null) {
    out.push({
      subject: c.name,
      metric: DOCKER_METRIC.restartCount,
      ts,
      value: c.restartCount,
      labels,
    });
  }
  if (c.health !== null) {
    out.push({
      subject: c.name,
      metric: DOCKER_METRIC.health,
      ts,
      value: DOCKER_HEALTH_CODES[c.health],
      labels: { ...labels, health: c.health },
    });
  }
  return out;
}

/** The file's text, null when it is missing; anything else unreadable throws. A size cap first. */
async function readStateText(path: string): Promise<string | null> {
  try {
    if ((await stat(path)).size > STATE_MAX_BYTES) throw new Error("too large");
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * The exporter option: read the host timer's projection instead of a Docker API (SATL-16 ruling 6).
 * A missing, unreadable, truncated, malformed, stale or future-dated file is `unavailable` with a
 * fixed reason, never the last containers it held; the reasons carry no content and no path.
 */
async function collectFromFile(
  path: string,
  read: (path: string) => Promise<string | null>,
  now: () => Date,
): Promise<CollectResult> {
  let text: string | null;
  try {
    text = await read(path);
  } catch {
    return { unavailable: "docker state file is unreadable" };
  }
  if (text === null) return { unavailable: "docker state file is missing" };
  const t = now();
  const state = readState(text, t);
  if (!state.ok) return { unavailable: state.reason };
  const samples = state.containers.flatMap((c) => containerSamples(c, t));
  if (samples.length === 0) {
    return { unavailable: `no container could be read (${state.containers.length} listed)` };
  }
  return { samples };
}

export function createDockerCollector(
  env: { DOCKER_API_BASE?: string | undefined; DOCKER_STATE_FILE?: string | undefined },
  opts: {
    fetch?: Fetch;
    /** The state file's text, or null when it does not exist. Injectable for tests. */
    readFile?: (path: string) => Promise<string | null>;
    now?: () => Date;
  } = {},
): Collector {
  const fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
  const readFile = opts.readFile ?? readStateText;
  const now = opts.now ?? (() => clock.now());
  return {
    name: "docker",
    intervalMs: 60_000,
    timeoutMs: 15_000,
    async collect(ctx: CollectContext): Promise<CollectResult> {
      // Boot refuses both being set (env.ts); a caller that gets here with both is not trusted.
      if (env.DOCKER_STATE_FILE && env.DOCKER_API_BASE) {
        return { unavailable: "DOCKER_API_BASE and DOCKER_STATE_FILE are both set" };
      }
      if (env.DOCKER_STATE_FILE) return collectFromFile(env.DOCKER_STATE_FILE, readFile, now);
      if (!env.DOCKER_API_BASE) return { unavailable: "DOCKER_API_BASE is not set" };
      let base: DockerBase;
      try {
        base = parseDockerBase(env.DOCKER_API_BASE);
      } catch (err) {
        return { unavailable: (err as Error).message };
      }

      let ids: string[];
      try {
        const list = await dockerGet(base, LIST_PATH, ctx.signal, fetchImpl);
        if (!Array.isArray(list)) return { unavailable: "docker container list is not an array" };
        ids = list.flatMap((c) => (isRecord(c) && typeof c.Id === "string" ? [c.Id] : []));
      } catch (err) {
        return { unavailable: `docker endpoint unreadable: ${(err as Error).message}` };
      }

      const ts = clock.now();
      const containers = await Promise.all(
        ids.map(async (id) => {
          try {
            // Reduced to six fields before it leaves this function.
            return extractContainer(
              await dockerGet(base, `/containers/${id}/json`, ctx.signal, fetchImpl),
              id,
            );
          } catch {
            return null;
          }
        }),
      );
      const samples = containers.flatMap((c) => (c ? containerSamples(c, ts) : []));
      if (samples.length === 0) {
        return { unavailable: `no container could be read (${ids.length} listed)` };
      }
      return { samples };
    },
  };
}
