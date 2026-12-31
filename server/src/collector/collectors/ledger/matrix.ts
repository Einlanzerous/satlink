import { DELIVERY_STATE_CODES, type DeliveryState } from "@satlink/shared";
import { z } from "zod";
import { summarizeAhead, type AheadInput } from "../../../ledger";
import type { SampleInput } from "../../../store/samples";
import type { CollectResult } from "../../types";

// Only the fields the boards need. Zod objects strip unknown keys, so a field Switchyard adds
// later is ignored, not fatal. A field we rely on that goes missing or changes type fails the
// parse, and the run is `unavailable`: a matrix we cannot read is not an empty one.
const Deployment = z.object({
  status: z.enum(["running", "succeeded", "failed", "rolled_back"]),
  deployed_at: z.string().nullable(),
  created_at: z.string(),
});
const Observation = z.object({
  version: z.string().nullable(),
  sha: z.string().nullable(),
});
const Cell = z.object({
  environment_key: z.string(),
  probe_state: z.enum(["not_probed", "never_observed", "observed", "unreachable", "no_version"]),
  confirmed: Observation.nullable(),
  claimed: Deployment.nullable(),
  claimed_not_confirmed: z.boolean(),
});
const Row = z.object({
  service: z.object({ name: z.string() }),
  cells: z.array(Cell),
  drift: z
    .object({
      ahead_env: z.string(),
      releases_ahead: z.number(),
      ahead_since: z.string().nullable(),
    })
    .nullable(),
});
const Environment = z.object({ key: z.string(), is_production: z.boolean() });
export const DeliveryMatrix = z.object({
  environments: z.array(Environment),
  rows: z.array(Row),
});
export type DeliveryMatrix = z.infer<typeof DeliveryMatrix>;
type Cell = z.infer<typeof Cell>;

export const METRICS = {
  state: "delivery_state",
  lastReportedDeployTs: "delivery_last_reported_deploy_ts",
  releasesAhead: "delivery_releases_ahead",
  aheadSinceTs: "delivery_ahead_since_ts",
  devAhead: "dev_ahead_of_prod",
  services: "delivery_services",
} as const;

/**
 * A copy of Switchyard's `STOPPED_REPORTING_AFTER_MS` (server/src/lib/delivery-history.ts), a plain
 * constant that is not in the response, so it cannot be read. If Switchyard changes it, change this:
 * a `running` claim this old (from ingest time) went quiet.
 */
export const STOPPED_REPORTING_AFTER_MS = 90 * 60 * 1000;
/** The dev tier, by key. Prod is whichever environment the matrix flags `is_production`. */
const DEV_KEY = "dev";

/**
 * The state of one pair. A claim's failure or in-flight status outranks the probe, and
 * `claimed_not_confirmed` outranks a bare observation, because those are exactly what the
 * board exists to surface; otherwise the probe state is the answer.
 */
export function cellState(cell: Cell, nowMs: number): DeliveryState {
  const claim = cell.claimed;
  if (claim?.status === "failed" || claim?.status === "rolled_back") return claim.status;
  if (claim?.status === "running") {
    // Measured from created_at (ingest time), as Switchyard does: deployed_at is the reporter's time when sent, so it is not an ingest clock.
    return nowMs - Date.parse(claim.created_at) >= STOPPED_REPORTING_AFTER_MS
      ? "stopped_reporting"
      : "in_flight";
  }
  if (cell.claimed_not_confirmed) return "claimed_not_confirmed";
  return cell.probe_state;
}

const epochS = (iso: string | null): number | null => {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
};

/**
 * Turns one matrix into samples, or says why it cannot. Two answers that parse but are not a
 * measurement are refused: no services or environments (Switchyard answers `rows: []` for an
 * empty or reset ledger, so zero services would be a claim about a ledger that has some), and no
 * production environment (nothing could be compared).
 */
export function matrixToSamples(matrix: DeliveryMatrix, ts: Date): CollectResult {
  if (matrix.rows.length === 0 || matrix.environments.length === 0) {
    return { unavailable: "matrix has no services" };
  }
  if (!matrix.environments.some((e) => e.is_production)) {
    return { unavailable: "no production environment in the matrix" };
  }
  const nowMs = ts.getTime();
  const prodKeys = new Set(matrix.environments.filter((e) => e.is_production).map((e) => e.key));
  const out: SampleInput[] = [];
  const aheadInputs: AheadInput[] = [];

  for (const row of matrix.rows) {
    const service = row.service.name;
    for (const cell of row.cells) {
      const env = cell.environment_key;
      const labels: Record<string, unknown> = { service, env };
      // Reported as Switchyard gives them: no trimming, no `v` stripping, no parsing.
      if (cell.confirmed?.version) labels.version = cell.confirmed.version;
      if (cell.confirmed?.sha) labels.sha = cell.confirmed.sha;
      out.push({
        subject: `${service}:${env}`,
        metric: METRICS.state,
        ts,
        value: DELIVERY_STATE_CODES[cellState(cell, nowMs)],
        labels,
      });
    }

    // A CLAIM, hence the name: a report's stored `deployed_at` (the reporter's time when sent, the ingest time when omitted), corroborated or not.
    // An observation's time is when a poll first saw the change, never a deploy time. The matrix
    // carries only each pair's newest deploy, so while that is running or failed an older success
    // is invisible and the series gaps (the limit of not reading /v1/delivery/history).
    const deploys = row.cells
      .filter((c) => c.claimed?.status === "succeeded")
      .map((c) => epochS(c.claimed?.deployed_at ?? null))
      .filter((t): t is number => t !== null);
    if (deploys.length > 0) {
      out.push({
        subject: service,
        metric: METRICS.lastReportedDeployTs,
        ts,
        value: Math.max(...deploys),
        labels: { service },
      });
    }

    const dev = row.cells.find((c) => c.environment_key === DEV_KEY);
    const prod = row.cells.find((c) => prodKeys.has(c.environment_key));
    const comparable = !!dev?.confirmed && !!prod?.confirmed;
    // Switchyard picks ONE leading non-production environment per service. Only when that is dev
    // is its drift dev's; when another tier leads, dev's own position is unknown, so it is not
    // comparable. No drift with both observed means equal or dev behind: a real zero. Not
    // comparable writes nothing, so unknown never reads as "not ahead".
    const drift = row.drift;
    const devDrift = drift === null || drift.ahead_env === DEV_KEY;
    if (comparable && devDrift) {
      const releasesAhead = drift?.releases_ahead ?? 0;
      const aheadSinceTs = releasesAhead > 0 ? epochS(drift?.ahead_since ?? null) : null;
      aheadInputs.push({ comparable: true, releasesAhead, aheadSinceTs });
      out.push({
        subject: service,
        metric: METRICS.releasesAhead,
        ts,
        value: releasesAhead,
        labels: { service },
      });
      if (aheadSinceTs !== null) {
        out.push({
          subject: service,
          metric: METRICS.aheadSinceTs,
          ts,
          value: aheadSinceTs,
          labels: { service },
        });
      }
    }
  }

  const summary = summarizeAhead(aheadInputs, Math.floor(nowMs / 1000));
  out.push({
    subject: "ledger",
    metric: METRICS.devAhead,
    ts,
    value: summary.ahead,
    labels: { comparable: summary.comparable, of: matrix.rows.length },
  });
  out.push({ subject: "ledger", metric: METRICS.services, ts, value: matrix.rows.length });
  return { samples: out };
}
