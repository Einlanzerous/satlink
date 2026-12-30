import type {
  CollectorStatus,
  CollectorStatusSource,
  CollectorSummary,
} from "../src/collector/status";
import type { OverviewSource } from "../src/overview/index";
import type { ServiceSource } from "../src/services/index";
import type { PracticesSource } from "../src/practices/index";
import type { EvalsSource } from "../src/evals/index";
import type { BoxSource } from "../src/box/index";
import type { DeliverySource } from "../src/delivery/index";
import type { AlertsSource } from "../src/alerts/read";

export const EMPTY_SUMMARY: CollectorSummary = {
  total: 0,
  ok: 0,
  unavailable: 0,
  error: 0,
  stale: 0,
};

/** A status source with nothing registered, for tests that are not about collectors. */
export const noCollectors: CollectorStatusSource = {
  list: async () => [],
  summary: async () => EMPTY_SUMMARY,
};

/** An overview source for tests that are not about the overview: it must never be reached. */
export const noOverview: OverviewSource = async () => {
  throw new Error("overview not under test");
};

/** A delivery source for tests that are not about it: it must never be reached. */
export const noDelivery: DeliverySource = async () => {
  throw new Error("delivery not under test");
};

/** A collector's run status as `createCollectorStatus` would report it, for a hand-built overview. */
export function collectorStatus(
  name: string,
  over: {
    intervalMs?: number;
    run?: "ok" | "unavailable" | "error" | "never";
    reason?: string;
    stale?: boolean;
    finishedAt?: Date;
  } = {},
): CollectorStatus {
  const run = over.run ?? "ok";
  const finishedAt = (over.finishedAt ?? new Date("2026-06-01T12:29:30Z")).toISOString();
  return {
    name,
    kind: "collector",
    intervalMs: over.intervalMs ?? 60_000,
    lastRun:
      run === "never"
        ? null
        : {
            status: run,
            reason: run === "ok" ? null : (over.reason ?? "boom"),
            samplesWritten: run === "ok" ? 1 : 0,
            startedAt: finishedAt,
            finishedAt,
          },
    stale: over.stale ?? false,
    running: false,
    skippedTicks: 0,
    lastSkippedAt: null,
  };
}

/** A service source for tests that are not about the drill-down: it knows nothing and must never be read. */
export const noServices: ServiceSource = {
  known: () => false,
  cache: { size: () => 0, limit: 0 },
  get: async () => {
    throw new Error("services not under test");
  },
};

/** A practices source for tests that are not about practices: it must never be reached. */
export const noPractices: PracticesSource = async () => {
  throw new Error("practices not under test");
};

/** An evals source for tests that are not about evals: it must never be reached. */
export const noEvals: EvalsSource = async () => {
  throw new Error("evals not under test");
};

/** A box source for tests that are not about the box: it must never be reached. */
export const noBox: BoxSource = async () => {
  throw new Error("box not under test");
};

/** An alerts source for tests that are not about it: it must never be reached. */
export const noAlerts: AlertsSource = async () => {
  throw new Error("alerts not under test");
};
