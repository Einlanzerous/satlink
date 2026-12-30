import type { AlertsResponse, EvalsResponse, PracticesResponse } from "@satlink/shared";
import type { CollectorStatus } from "../collector/status.js";
import type { DailyDiskPoint } from "../forecast.js";

/** One stored sample as the overview reads it. */
export interface LatestSample {
  ts: Date;
  value: number;
  labels: Record<string, unknown> | null;
}
/** The newest sample per (subject, metric), keyed by `latestKey`. */
export type Latest = Map<string, LatestSample & { subject: string; metric: string }>;

export interface ProbeHour {
  subject: string;
  /** Whole hours since the epoch (UTC). */
  hourIdx: number;
  value: number;
  n: number;
}

/** A router's samples of one metric over the hour of data ending at `last`. */
export interface TrafficRow {
  subject: string;
  metric: string;
  n: number;
  max: number;
  sum: number;
  last: Date;
}

export type LedgerRow = {
  subject: string;
  metric: string;
  value: number;
  labels: Record<string, unknown> | null;
};

/** The newest `llm-usage` run's samples: one run, so the model set and the p95 cannot mix runs. */
export interface LlmUsageRun {
  ts: Date;
  rows: LedgerRow[];
}

/**
 * Everything the pure assembly reads: store contents plus the registered collectors' status.
 * Built by `readSnapshot` in production and by hand in unit tests.
 */
export interface Snapshot {
  now: Date;
  statuses: ReadonlyMap<string, CollectorStatus>;
  /** Probe target names, prod and dev variants alike. */
  targets: readonly string[];
  mounts: readonly string[];
  latest: Latest;
  probeHistory: ProbeHour[];
  traffic: TrafficRow[];
  /** The checked-in router alias table (`router-aliases.json`). */
  routerAliases: ReadonlyMap<string, string>;
  /** The checked-in intentional routers (router to declared backend); counted, never attributed. */
  intentionalRouters: ReadonlyMap<string, string>;
  /** The newest ledger run, or null when no ledger sample exists in the window. */
  ledger: { ts: Date; rows: LedgerRow[] } | null;
  /** The newest `llm-usage` run, or null when none exists in the window. */
  llmUsage: LlmUsageRun | null;
  diskDaily: ReadonlyMap<string, DailyDiskPoint[]>;
  /** The practices board's own answer, so the tile cannot differ from it; null when its read failed. */
  practices: PracticesResponse | null;
  /** The evals source's own answer, for the same reason; null when its read failed. */
  evals: EvalsResponse | null;
  /** The alerts source's own answer (the open-alerts tile); null when its read failed. */
  alerts: AlertsResponse | null;
}
