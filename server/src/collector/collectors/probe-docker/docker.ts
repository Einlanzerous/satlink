import { DOCKER_HEALTH_CODES, DOCKER_METRIC, type DockerHealthState } from "@satlink/shared";

import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { CollectContext, CollectResult, Collector } from "../../types.js";
import { readCapped } from "./read-capped.js";

const PER_REQUEST_TIMEOUT_MS = 5_000;
// An inspect body is a few KiB; the cap bounds a misbehaving proxy, not a real container.
const MAX_BODY_BYTES = 1024 * 1024;
const REVISION_LABEL = "org.opencontainers.image.revision";

/** Docker's zero time, reported for a container that was created and never started. */
// Docker's own container-name rule; anything else is not a name Docker would have given.
const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
// An OCI revision label is a commit sha. Anything else is not stored: the label is free text
// set by whoever built the image, and a label is the one place a long value would persist.
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const MAX_COUNT = 1e15;

const NEVER_STARTED = /^0001-01-01/;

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

export interface ContainerState {
  name: string;
  id: string;
  imageRevision: string | null;
  startedAtS: number | null;
  restartCount: number | null;
  health: DockerHealthState | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Pick the six fields this collector stores out of a `docker inspect` body, and nothing
 * else. The body also carries `Config.Env` (every secret the container was started with)
 * so the caller keeps only this return value: no field of the body is copied, logged or
 * spread, and an unreadable field is null (absent), never a default.
 * Returns null (the container is dropped) when the body's Id is not the id the request was
 * validated with, or its name is not one Docker could have assigned: both end up as stored
 * strings, so neither is taken on trust from the body.
 */
export function extractContainer(body: unknown, requestedId: string): ContainerState | null {
  if (!isRecord(body)) return null;
  const { Name, Id, RestartCount, State, Config } = body;
  if (typeof Name !== "string" || Id !== requestedId) return null;
  const name = Name.replace(/^\//, "");
  if (!CONTAINER_NAME.test(name)) return null;

  const startedAt = isRecord(State) && typeof State.StartedAt === "string" ? State.StartedAt : null;
  const startedMs = startedAt && !NEVER_STARTED.test(startedAt) ? Date.parse(startedAt) : NaN;

  // `State.Health` is absent for a container with no healthcheck: that is `none`.
  let health: DockerHealthState | null = null;
  if (isRecord(State)) {
    const status = isRecord(State.Health) ? State.Health.Status : "none";
    if (typeof status === "string" && Object.hasOwn(DOCKER_HEALTH_CODES, status)) {
      health = status as DockerHealthState;
    }
  }

  const labels = isRecord(Config) && isRecord(Config.Labels) ? Config.Labels : null;
  const revision = labels?.[REVISION_LABEL];

  return {
    name,
    id: requestedId,
    imageRevision: typeof revision === "string" && COMMIT_SHA.test(revision) ? revision : null,
    startedAtS: Number.isFinite(startedMs) ? Math.floor(startedMs / 1000) : null,
    restartCount:
      typeof RestartCount === "number" &&
      Number.isSafeInteger(RestartCount) &&
      RestartCount >= 0 &&
      RestartCount <= MAX_COUNT
        ? RestartCount
        : null,
    health,
  };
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

export function createDockerCollector(
  env: { DOCKER_API_BASE?: string | undefined },
  opts: { fetch?: Fetch } = {},
): Collector {
  const fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
  return {
    name: "docker",
    intervalMs: 60_000,
    timeoutMs: 15_000,
    async collect(ctx: CollectContext): Promise<CollectResult> {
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
