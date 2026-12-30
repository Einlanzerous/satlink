import {
  PEOPLE_MEASURES,
  UNAVAILABLE_REASONS,
  type OverviewEnv,
  type OverviewResponse,
} from "@satlink/shared";
import { prReviewerEval } from "./evals-shape";

// A structural check of exactly the parts the Overview board dereferences, so a payload with a
// missing nested field is `invalid` at the boundary instead of a render error half way down the
// page. It does not re-validate the server's contract (the views switch on `kind` exhaustively);
// it refuses a body the views would crash on.
export type Rec = Record<string, unknown>;

export const rec = (x: unknown): x is Rec =>
  typeof x === "object" && x !== null && !Array.isArray(x);
export const str = (x: unknown): x is string => typeof x === "string";
export const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const bool = (x: unknown): x is boolean => typeof x === "boolean";
export const list = (x: unknown, each: (item: unknown) => boolean): boolean =>
  Array.isArray(x) && x.every(each);

export const STATES = ["healthy", "unhealthy", "unreachable"];
const SEVERITIES = ["ok", "degraded", "down", "unknown"];
const CELL_KINDS = ["value", "unprobed", "unavailable"];
const FORECASTS = ["days_to_full", "not_filling", "not_enough_history", "not_forecastable"];

export function reading(x: unknown, inner: (v: unknown) => boolean = () => true, unprobed = false) {
  if (!rec(x)) return false;
  switch (x.kind) {
    case "value":
      return str(x.asOf) && bool(x.stale) && inner(x.value);
    case "unprobed":
      return unprobed && str(x.asOf) && bool(x.stale);
    case "not_wired":
      return str(x.ticket) && str(x.note);
    case "unavailable":
      return (
        UNAVAILABLE_REASONS.some((r) => r === x.reason) &&
        (x.asOf === null || str(x.asOf)) &&
        (x.lastGoodAt === undefined || str(x.lastGoodAt)) &&
        bool(x.stale)
      );
    default:
      return false;
  }
}

const block = (b: unknown): boolean =>
  rec(b) &&
  (b.env === "prod" || b.env === "dev") &&
  reading(b.status, (v) => rec(v) && STATES.includes(v.state as string), true) &&
  reading(b.identity, (v) => rec(v)) &&
  reading(b.restarts, num) &&
  reading(b.startedAt, str) &&
  reading(b.p95, (v) => rec(v) && num(v.ms) && num(v.windowMinutes)) &&
  reading(b.requestRate, (v) => rec(v) && num(v.perMinute) && num(v.windowMinutes)) &&
  str(b.coverage) &&
  list(b.series24h, (c) => rec(c) && str(c.hour) && CELL_KINDS.includes(c.kind as string));

export const activeCount = (v: unknown): boolean =>
  rec(v) && PEOPLE_MEASURES.some((m) => m === v.measure) && num(v.count);

// The panel draws each row by its kind, so a body that lies about the kind is refused here.
const coverageRow = (r: unknown): boolean =>
  rec(r) &&
  str(r.id) &&
  str(r.column) &&
  ((r.kind === "value" && num(r.present) && num(r.of) && r.of > 0 && num(r.unreadable)) ||
    (r.kind === "not_measured" &&
      ["not_defined", "not_implemented", "unreadable", "not_applicable"].includes(
        r.why as string,
      ) &&
      (r.decidedBy === null || str(r.decidedBy))));

const coverage = (v: unknown): boolean =>
  rec(v) &&
  list(v.columns, coverageRow) &&
  (v.scanStatus === "ok" || v.scanStatus === "partial") &&
  num(v.reposUnreadable);

// The LLM usage card draws every figure by its own kind, and the error rate is fixed to not wired.
const llmUsage = (v: unknown): boolean =>
  rec(v) &&
  reading(v.calls, num) &&
  rec(v.notionalUsd) &&
  reading(v.notionalUsd.today, num) &&
  reading(v.notionalUsd.sevenDay, num) &&
  bool(v.notionalUsd.floor) &&
  reading(v.inputTokens, num) &&
  reading(v.outputTokens, num) &&
  reading(v.turnP95Ms, num) &&
  list(
    v.models,
    (m) =>
      rec(m) &&
      str(m.name) &&
      str(m.provider) &&
      num(m.tokens) &&
      bool(m.unpriced) &&
      (m.folded === undefined || num(m.folded)),
  ) &&
  str(v.producerSweepAt) &&
  str(v.lastRunAt) &&
  rec(v.errorRate) &&
  v.errorRate.kind === "not_wired";

const mem = (v: unknown): boolean => rec(v) && num(v.usedBytes) && num(v.totalBytes);

const service = (s: unknown): boolean =>
  rec(s) &&
  str(s.name) &&
  (s.prod === undefined || block(s.prod)) &&
  (s.dev === undefined || block(s.dev)) &&
  reading(s.devChip, (v) => rec(v) && num(v.releasesAhead));

const disk = (d: unknown): boolean =>
  rec(d) &&
  str(d.mount) &&
  reading(
    d.reading,
    (v) =>
      rec(v) &&
      mem(v) &&
      num(v.usedFraction) &&
      (v.deviceId === null || num(v.deviceId)) &&
      rec(v.forecast) &&
      FORECASTS.includes(v.forecast.kind as string),
  );

const banner = (b: unknown): boolean =>
  reading(
    b,
    (v) =>
      rec(v) &&
      SEVERITIES.includes(v.severity as string) &&
      str(v.text) &&
      rec(v.counts) &&
      ["healthy", "unhealthy", "unreachable", "unprobed", "noData", "probed", "stale"].every((k) =>
        num((v.counts as Rec)[k]),
      ) &&
      (v.worst === undefined || (rec(v.worst) && str(v.worst.service) && str(v.worst.state))),
  );

export function isOverview(body: unknown, env: OverviewEnv): body is OverviewResponse {
  if (!rec(body) || !str(body.generatedAt) || body.env !== env) return false;
  const { kpis, panels, box } = body;
  return (
    banner(body.banner) &&
    rec(kpis) &&
    reading(
      kpis.servicesHealthy,
      (v) =>
        rec(v) &&
        num(v.healthy) &&
        num(v.probed) &&
        list(v.trend, (p) => rec(p) && CELL_KINDS.includes(p.kind as string)),
    ) &&
    reading(
      kpis.devAhead,
      (v) =>
        rec(v) && num(v.ahead) && num(v.comparable) && (v.oldestAgeS === null || num(v.oldestAgeS)),
    ) &&
    reading(kpis.openAlerts, (v) => rec(v) && num(v.open)) &&
    reading(kpis.mtta) &&
    rec(panels) &&
    reading(panels.practiceCoverage, coverage) &&
    reading(panels.evals, prReviewerEval) &&
    reading(panels.llmUsage, llmUsage) &&
    rec(kpis.activeUsers) &&
    reading(kpis.activeUsers.argosy, activeCount) &&
    reading(kpis.activeUsers.lyceum, activeCount) &&
    list(body.services, service) &&
    rec(box) &&
    list(box.disks, disk) &&
    reading(box.memory, mem) &&
    reading(box.gpu, (v) => rec(v) && list(v.cards, (c) => rec(c) && str(c.card) && mem(c))) &&
    reading(
      box.backup,
      (v) => rec(v) && list(v.destinations, (d) => rec(d) && str(d.destination) && str(d.result)),
    ) &&
    reading(
      box.containerMemory,
      (v) =>
        rec(v) &&
        list(
          v.containers,
          (c) =>
            rec(c) &&
            str(c.name) &&
            num(c.usedBytes) &&
            (c.limitBytes === null || num(c.limitBytes)),
        ),
    )
  );
}
