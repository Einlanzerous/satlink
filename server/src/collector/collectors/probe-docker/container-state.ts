import {
  CONTAINER_STATE_CODES,
  DOCKER_HEALTH_CODES,
  type ContainerStatus,
  type DockerHealthState,
} from "@satlink/shared";

// The seven stored fields of a container and how each is validated. Kept free of the store and the
// collector runtime so the host exporter (src/host/docker-state-export.ts) can bundle it alone:
// the exporter and the collector must agree on this projection, so there is one copy.

const REVISION_LABEL = "org.opencontainers.image.revision";

// Docker's own container-name rule; anything else is not a name Docker would have given.
export const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
// An OCI revision label is a commit sha. Anything else is not stored: the label is free text
// set by whoever built the image, and a label is the one place a long value would persist.
const COMMIT_SHA = /^[0-9a-f]{40}$/;
export const MAX_COUNT = 1e15;

const NEVER_STARTED = /^0001-01-01/;

export interface ContainerState {
  name: string;
  id: string;
  imageRevision: string | null;
  startedAtS: number | null;
  restartCount: number | null;
  health: DockerHealthState | null;
  /**
   * Docker's `State.Status` (SATL-181). Null is unknown: an exporter older than this has no such
   * field, and a value this build does not know is not guessed at.
   */
  status: ContainerStatus | null;
}

const isStatus = (y: unknown): y is ContainerStatus =>
  typeof y === "string" && y !== "absent" && Object.hasOwn(CONTAINER_STATE_CODES, y);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Pick the seven fields this collector stores out of a `docker inspect` body, and nothing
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

  const status = isRecord(State) && isStatus(State.Status) ? State.Status : null;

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
    status,
  };
}

/** What Docker's list and inspect ids look like (the collector's inspect path allows the same). */
export const CONTAINER_ID = /^[0-9a-f]{12,64}$/;

/**
 * Validate one container as read back from a state file, and rebuild it from its seven fields. The
 * file is written by a host process and read by this one, so nothing in it is trusted: an id or
 * name that fails the same rules `extractContainer` applies, or a field of the wrong type, drops
 * the container (a field the exporter could not read is an explicit null; a key that is missing altogether is not that file, so the container is dropped). Extra keys are never
 * copied, so a file that carried more than seven fields could not widen what is stored.
 */
export function parseContainerState(v: unknown): ContainerState | null {
  if (!isRecord(v)) return null;
  const { name, id, imageRevision, startedAtS, restartCount, health } = v;
  if (typeof id !== "string" || !CONTAINER_ID.test(id)) return null;
  if (typeof name !== "string" || !CONTAINER_NAME.test(name)) return null;
  const nullable = <T>(x: unknown, ok: (y: unknown) => y is T): T | null | undefined =>
    x === null ? null : ok(x) ? x : undefined;
  const rev = nullable(
    imageRevision,
    (y): y is string => typeof y === "string" && COMMIT_SHA.test(y),
  );
  const started = nullable(
    startedAtS,
    (y): y is number => typeof y === "number" && Number.isSafeInteger(y) && y >= 0,
  );
  const restarts = nullable(
    restartCount,
    (y): y is number =>
      typeof y === "number" && Number.isSafeInteger(y) && y >= 0 && y <= MAX_COUNT,
  );
  const h = nullable(
    health,
    (y): y is DockerHealthState => typeof y === "string" && Object.hasOwn(DOCKER_HEALTH_CODES, y),
  );
  if (rev === undefined || started === undefined || restarts === undefined || h === undefined) {
    return null;
  }
  // Optional on read, unlike the other six: a file from an exporter older than SATL-181 has no
  // `status` and stays valid. An unrecognised one is unknown, not a reason to drop the container
  // (its health and restart count are still good).
  return {
    name,
    id,
    imageRevision: rev,
    startedAtS: started,
    restartCount: restarts,
    health: h,
    status: isStatus(v.status) ? v.status : null,
  };
}
