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

export * from "./host";
