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
  // The optional self-report fields of the health contract: written only for a well-formed one.
  startedAtS: "probe_started_at_s",
  migrationsApplied: "probe_migrations_applied",
} as const;

// A watched optional feature of a service that is up (SATL-193): its own reading beside
// `probe_state`, never folded into it. `ok` means the service said `warn: false`; a service that
// does not say writes nothing, so unknown is never `ok`. Codes start at 1 as everywhere.
export const FEATURE_STATE_CODES = { ok: 1, warn: 2 } as const;
export type FeatureState = keyof typeof FEATURE_STATE_CODES;
export const FEATURE_METRIC_PREFIX = "probe_feature_";
export const featureMetric = (feature: string): string => `${FEATURE_METRIC_PREFIX}${feature}`;

export const DOCKER_METRIC = {
  startedAtS: "container_started_at_s",
  restartCount: "container_restart_count",
  health: "container_health",
} as const;

// Whether a container is running (SATL-181), from Docker's `State.Status`, written by the `docker`
// collector. A separate metric from the three above, which other readers take the newest of: this one
// is read by the alerts only. `absent` is not a Docker status: it is written for a watched container
// that a fresh, complete export does not list at all (removed). Nothing is written for a status the
// collector could not read, and codes start at 1 as everywhere.
export const CONTAINER_STATE_METRIC = "container_state";
export const CONTAINER_STATE_CODES = {
  running: 1,
  restarting: 2,
  paused: 3,
  created: 4,
  exited: 5,
  dead: 6,
  removing: 7,
  absent: 8,
} as const;
export type ContainerStatus = Exclude<keyof typeof CONTAINER_STATE_CODES, "absent">;

// Reachability of the third-party services with no health contract (SATL-183), written by the
// `reach` collector. Read by the alerts only, not the boards. 0 is a failed check, a measurement.
export const CHECK_METRIC = { state: "check_state" } as const;
export const CHECK_STATE_CODES = { bad: 0, good: 1 } as const;

// Per-container memory (SATL-45), written by the `container-memory` collector from the host exporter's
// state file. Usage is the cache-free working set; a limit sample exists only for a container that
// has one (no limit is an absent sample, never 0 and never the host total).
export const CONTAINER_MEMORY_METRIC = {
  usageBytes: "container_mem_usage_bytes",
  limitBytes: "container_mem_limit_bytes",
} as const;

// One numeric code per delivery state of a (service, environment) pair, stored as the
// `delivery_state` sample value. Defined once so the collector that writes it and the
// boards that read it cannot drift. Codes start at 1: 0 is never a state, so a stray
// zero cannot read as one (docs/design.md, absence is a value). The names mirror
// Switchyard's matrix (`probe_state`, `claimed_not_confirmed`, a claim's `status`).
// Append only: a stored code must keep its meaning.
export const DELIVERY_STATE_CODES = {
  observed: 1,
  claimed_not_confirmed: 2,
  in_flight: 3,
  stopped_reporting: 4,
  failed: 5,
  rolled_back: 6,
  unreachable: 7,
  no_version: 8,
  never_observed: 9,
  not_probed: 10,
} as const;
export type DeliveryState = keyof typeof DELIVERY_STATE_CODES;
export * from "./host";
export * from "./overview";
export * from "./services";
export * from "./practices";
export * from "./evals";
export * from "./box";
export * from "./delivery";
export * from "./alerts";
