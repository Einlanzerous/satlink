export const SERVICE_NAME = "satlink";

// Stored states, spelled as the collectors will store them. Absence is a value:
// `unprobed` and `unreadable` are states of their own, never folded into a
// healthy or present reading (docs/design.md).
export const SERVICE_HEALTH_STATES = ["healthy", "unhealthy", "unreachable", "unprobed"] as const;
export type ServiceHealthState = (typeof SERVICE_HEALTH_STATES)[number];

export const PRACTICE_CELL_STATES = [
  "present",
  "stale",
  "missing",
  "not_applicable",
  "unreadable",
] as const;
export type PracticeCellState = (typeof PRACTICE_CELL_STATES)[number];

// Stored numeric codes for service state. A collector's sample value must be a number,
// and 0 is a claim ("measured, and none"), so no state may be 0 and no state's absence
// may be written as one. The order carries no meaning: compare codes for equality only.
export const PROBE_STATE_CODES = {
  unprobed: 1,
  unreachable: 2,
  unhealthy: 3,
  healthy: 4,
} as const satisfies Record<ServiceHealthState, number>;

// Docker's own `State.Health.Status`, plus `none` for a container with no healthcheck
// (the field is absent then, which is a state and not a gap).
export const DOCKER_HEALTH_CODES = {
  none: 1,
  starting: 2,
  healthy: 3,
  unhealthy: 4,
} as const;
export type DockerHealthState = keyof typeof DOCKER_HEALTH_CODES;

// Metric names written by the probe and Docker collectors (SATL-19); readers use these.
// A probe subject is the service name, a Docker subject the container name.
export const PROBE_METRIC = {
  state: "probe_state",
  latencyMs: "probe_latency_ms",
} as const;

export const DOCKER_METRIC = {
  startedAtS: "container_started_at_s",
  restartCount: "container_restart_count",
  health: "container_health",
} as const;
