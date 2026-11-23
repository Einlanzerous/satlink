import {
  PEOPLE_MEASURES,
  UNAVAILABLE_REASONS,
  type OverviewEnv,
  type OverviewResponse,
} from "@satlink/shared";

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

const dayPct = (d: unknown): boolean => rec(d) && str(d.day) && num(d.coveragePct);

// trendView reads these fields by kind, so a body that lies about the kind is refused here.
const trend = (t: unknown): boolean =>
  rec(t) &&
  ((t.kind === "value" && num(t.deltaPoints) && dayPct(t.from) && dayPct(t.to)) ||
    (t.kind === "not_enough_history" &&
      (t.reason === "short_history" || t.reason === "no_baseline_in_window") &&
      num(t.daysOfHistory) &&
      num(t.daysNeeded)));

const practicesTile = (v: unknown): boolean =>
  rec(v) &&
  rec(v.fullyCovered) &&
  num(v.fullyCovered.count) &&
  num(v.fullyCovered.of) &&
  num(v.fullyCovered.undetermined) &&
  list(v.fullyCovered.excludedColumns, str) &&
  trend(v.coverageTrend) &&
  (v.scanStatus === "ok" || v.scanStatus === "partial") &&
  num(v.reposUnreadable);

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
  const { kpis, box } = body;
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
    ["openAlerts", "mtta", "evals"].every((k) => reading(kpis[k])) &&
    reading(kpis.practices, practicesTile) &&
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
