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
