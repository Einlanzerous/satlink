import {
  PRACTICE_REPO_KINDS,
  PRACTICE_SCAN_STATUSES,
  PRACTICE_STATES,
  PRACTICES_UNAVAILABLE_REASONS,
  type PracticesResponse,
} from "@satlink/shared";

// A structural check of exactly what the Practices board dereferences, so a payload with a missing
// nested field is `invalid` at the boundary, not a render error half way down the page. Same
// stance as overview-shape.ts: it refuses a body the board would crash on, it does not re-validate
// the server's contract.
type Rec = Record<string, unknown>;

const rec = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === "string";
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const bool = (x: unknown): x is boolean => typeof x === "boolean";
const oneOf = (set: readonly string[], x: unknown) => str(x) && set.includes(x);
const list = (x: unknown, each: (item: unknown) => boolean): boolean =>
  Array.isArray(x) && x.every(each);

const column = (c: unknown): boolean =>
  rec(c) &&
  str(c.id) &&
  str(c.column) &&
  oneOf(["defined", "not_defined", "not_implemented"], c.state) &&
  (c.fix === null || (rec(c.fix) && str(c.fix.path) && str(c.fix.wording))) &&
  (c.decidedBy === null || str(c.decidedBy)) &&
  num(c.missingCells) &&
  num(c.unreadableCells);

const cell = (c: unknown): boolean =>
  rec(c) && oneOf(PRACTICE_STATES, c.state) && str(c.evidence) && str(c.observedAt);

const row = (r: unknown): boolean =>
  rec(r) &&
  str(r.repo) &&
  (r.kind === null || oneOf(PRACTICE_REPO_KINDS, r.kind)) &&
  list(r.composeServices, str) &&
  rec(r.cells) &&
  Object.values(r.cells).every(cell);

const trend = (t: unknown): boolean => {
  if (!rec(t)) return false;
  const point = (p: unknown) => rec(p) && str(p.day) && num(p.coveragePct);
  if (t.kind === "value") return num(t.deltaPoints) && point(t.from) && point(t.to);
  return (
    t.kind === "not_enough_history" &&
    oneOf(["short_history", "no_baseline_in_window"], t.reason) &&
    num(t.daysOfHistory) &&
    num(t.daysNeeded)
  );
};

const kpis = (k: unknown): boolean =>
  rec(k) &&
  rec(k.fullyCovered) &&
  num(k.fullyCovered.count) &&
  num(k.fullyCovered.of) &&
  num(k.fullyCovered.undetermined) &&
  list(k.fullyCovered.excludedColumns, str) &&
  rec(k.biggestGap) &&
  (k.biggestGap.kind === "none" ||
    (k.biggestGap.kind === "gap" &&
      str(k.biggestGap.practice) &&
      str(k.biggestGap.column) &&
      num(k.biggestGap.repos))) &&
  num(k.staleCells) &&
  num(k.unreadableCells) &&
  trend(k.coverageTrend);

const scan = (s: unknown): boolean =>
  rec(s) &&
  str(s.scannedAt) &&
  oneOf(PRACTICE_SCAN_STATUSES, s.status) &&
  num(s.reposTotal) &&
  num(s.reposUnreadable) &&
  bool(s.stale) &&
  bool(s.datedInFuture) &&
  oneOf(["ok", "unavailable", "error", "never"], s.latestRun);

export function isPractices(body: unknown): body is PracticesResponse {
  if (!rec(body) || !str(body.generatedAt)) return false;
  switch (body.kind) {
    case "ok":
      return (
        scan(body.scan) && list(body.columns, column) && list(body.rows, row) && kpis(body.kpis)
      );
    case "unavailable":
      return oneOf(PRACTICES_UNAVAILABLE_REASONS, body.reason);
    case "not_wired":
      return str(body.ticket);
    default:
      return false;
  }
}
