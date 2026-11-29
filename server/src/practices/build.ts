// `GET /api/practices` assembled from what was read: a pure function, so the honesty rules are
// known-answer tests. Nothing here queries or reads a clock.
import {
  APPLICABLE_STATES,
  type PracticeRepoKind,
  type PracticesColumn,
  type PracticesResponse,
  type PracticesRow,
  type PracticesUnavailableReason,
} from "@satlink/shared";

import { columnState, computeKpis, coverageTrend, type DailySnapshot } from "./kpi.js";
import { PRACTICES, type Practice } from "./registry.js";
import { composeServicesOf } from "./repo-scope.js";
import { SCAN_INTERVAL_MS, type LatestScan } from "./store.js";

/** The scan task's latest run as the status source reports it. */
export type TaskRun = "ok" | "unavailable" | "error" | "never" | "unregistered";

export const STALE_AFTER_INTERVALS = 2;

export interface PracticesInput {
  now: Date;
  scan: LatestScan | null;
  snapshots: readonly DailySnapshot[];
  task: TaskRun;
  /** The repo list now in force, in board order: gives each row its kind and compose services. */
  repos: readonly { name: string; kind: PracticeRepoKind; derivation?: readonly string[] }[];
  /** The columns, in board order. Defaults to the registry; a test passes its own to hold a made-up undecided practice. */
  practices?: readonly Practice[];
}

const UNAVAILABLE: Record<Exclude<TaskRun, "unregistered">, PracticesUnavailableReason> = {
  unavailable: "scanner_unavailable",
  error: "scanner_error",
  never: "no_scan_yet",
  ok: "no_scan_yet",
};

export function buildPractices(input: PracticesInput): PracticesResponse {
  const generatedAt = input.now.toISOString();
  if (input.task === "unregistered") return { kind: "not_wired", generatedAt, ticket: "SATL-35" };
  const { scan } = input;
  // No scan is never an empty board of zeros: it is `unavailable`, with the class of why.
  if (!scan) return { kind: "unavailable", generatedAt, reason: UNAVAILABLE[input.task] };

  const countIn = (practice: string, state: string) =>
    scan.cells.filter((c) => c.practice === practice && c.state === state).length;
  const columns: PracticesColumn[] = (input.practices ?? PRACTICES).map((p) => ({
    id: p.id,
    column: p.column,
    state: columnState(p.id, scan.cells, p.check.defined),
    fix: p.fix,
    decidedBy: p.check.defined ? null : p.check.decidedBy,
    missingCells: countIn(p.id, "missing"),
    unreadableCells: countIn(p.id, "unreadable"),
    presentCells: countIn(p.id, "present"),
    applicableCells: APPLICABLE_STATES.reduce((n, st) => n + countIn(p.id, st), 0),
  }));

  const listed = new Map(input.repos.map((r) => [r.name, r]));
  const byRepo = new Map<string, PracticesRow>();
  for (const c of scan.cells) {
    const entry = listed.get(c.repo);
    const row = byRepo.get(c.repo) ?? {
      repo: c.repo,
      kind: entry?.kind ?? null,
      composeServices: composeServicesOf(entry?.derivation ?? []),
      cells: {},
    };
    row.cells[c.practice] = {
      state: c.state,
      evidence: c.evidence,
      observedAt: c.observedAt.toISOString(),
    };
    byRepo.set(c.repo, row);
  }
  const order = new Map(input.repos.map((r, i) => [r.name, i]));
  const rows = [...byRepo.values()].sort(
    (a, b) =>
      (order.get(a.repo) ?? Infinity) - (order.get(b.repo) ?? Infinity) ||
      a.repo.localeCompare(b.repo),
  );

  // Negative: a scan dated ahead of the clock was written under a skewed one. It is never fresh.
  const age = input.now.getTime() - scan.finishedAt.getTime();
  return {
    kind: "ok",
    generatedAt,
    scan: {
      scannedAt: scan.finishedAt.toISOString(),
      status: scan.status,
      reposTotal: scan.reposTotal,
      reposUnreadable: scan.reposUnreadable,
      stale: age < 0 || age > STALE_AFTER_INTERVALS * SCAN_INTERVAL_MS,
      datedInFuture: age < 0,
      latestRun: input.task,
    },
    columns,
    rows,
    kpis: { ...computeKpis(scan.cells, columns), coverageTrend: coverageTrend(input.snapshots) },
  };
}
