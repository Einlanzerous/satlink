import {
  DEPLOY_MARKER_BASIS,
  DELIVERY_STATE_CODES,
  SERVICE_RANGES,
  type OverviewEnv,
  type ServiceResponse,
} from "@satlink/shared";
import { activeCount, list, num, rec, reading, STATES, str, type Rec } from "./overview-shape";

// The Service board's boundary check, in the style of overview-shape.ts: it refuses a body the
// board would crash on (a missing nested field) so that is the "unreadable" state, never half a
// page. The views still switch on `kind` and `result` exhaustively; this does not re-validate the
// server's contract.

const RESULTS = ["percent", "insufficient_history", "insufficient_coverage"];
const maybeStr = (x: unknown): boolean => x === null || str(x);

const availability = (v: unknown): boolean => {
  if (!rec(v) || !RESULTS.includes(v.result as string)) return false;
  if (v.result === "percent") {
    return num(v.percent) && num(v.coverage) && num(v.probedSamples) && num(v.expectedSamples);
  }
  if (v.result === "insufficient_history") return num(v.daysAvailable) && num(v.windowDays);
  return num(v.coverage) && num(v.probedSamples) && num(v.expectedSamples);
};

// A point is a value (with its numbers) or a gap; anything else cannot be drawn.
const pointOf = (p: unknown, inner: (v: Rec) => boolean): boolean =>
  rec(p) && (p.kind === "unavailable" || (p.kind === "value" && inner(p)));

const trafficPoint = (p: unknown): boolean =>
  rec(p) &&
  str(p.hour) &&
  pointOf(p.p95, (v) => num(v.ms) && num(v.minutes)) &&
  pointOf(p.requestRate, (v) => num(v.perMinute) && num(v.minutes)) &&
  pointOf(p.errors5xx, (v) => num(v.count));

// A chart bucket's member is a value or nothing (a gap, or not settled yet).
const bucketOf = (p: unknown, inner: (v: Rec) => boolean): boolean =>
  rec(p) &&
  ((p.kind === "unavailable" && (p.reason === "no_samples" || p.reason === "pending")) ||
    (p.kind === "value" && inner(p)));

const chartPoint = (p: unknown): boolean =>
  rec(p) &&
  str(p.at) &&
  bucketOf(p.p95, (v) => num(v.ms) && num(v.minutes)) &&
  bucketOf(p.requestRate, (v) => num(v.perMinute) && num(v.minutes) && num(v.of)) &&
  bucketOf(p.errors5xx, (v) => num(v.count));

const chartWindow = (w: unknown): boolean =>
  rec(w) &&
  SERVICE_RANGES.includes(w.range as never) &&
  str(w.from) &&
  str(w.to) &&
  num(w.bucketSeconds);

const block = (b: unknown): boolean => {
  if (!rec(b) || !(b.env === "prod" || b.env === "dev") || !str(b.target)) return false;
  const { availability: a, traffic: t } = b;
  return (
    reading(b.status, (v) => rec(v) && STATES.includes(v.state as string), true) &&
    reading(b.identity, (v) => rec(v) && maybeStr(v.version) && maybeStr(v.sha)) &&
    rec(a) &&
    (["h24", "d7", "d30"] as const).every((w) => reading(a[w], availability, true)) &&
    rec(t) &&
    reading(t.p95, (v) => rec(v) && num(v.ms) && num(v.windowMinutes)) &&
    reading(t.requestRate, (v) => rec(v) && num(v.perMinute) && num(v.windowMinutes)) &&
    reading(t.series24h, (v) => list(v, trafficPoint)) &&
    reading(t.chart, (v) => list(v, chartPoint)) &&
    reading(
      t.errorRate,
      (v) => rec(v) && num(v.percent) && num(v.errors) && num(v.requests) && num(v.windowHours),
    ) &&
    reading(
      t.wsUpgrades,
      (v) =>
        rec(v) &&
        num(v.count) &&
        num(v.windowHours) &&
        num(v.coveredMinutes) &&
        num(v.windowMinutes),
    ) &&
    str(t.coverage) &&
    reading(b.restarts, (v) => rec(v) && num(v.count) && v.scope === "since_recreate") &&
    reading(b.uptime, (v) => rec(v) && num(v.seconds) && str(v.startedAt))
  );
};

const pair = (v: unknown, each: (x: unknown) => boolean): boolean =>
  rec(v) && each(v.prod) && each(v.dev);

const claim = (v: unknown): boolean =>
  rec(v) && str(v.reportedAt) && v.scope === "service" && v.basis === DEPLOY_MARKER_BASIS;

const comparison = (v: unknown): boolean =>
  rec(v) &&
  pair(v.health, (h) => STATES.includes(h as string)) &&
  pair(v.version, maybeStr) &&
  pair(v.sha, maybeStr) &&
  reading(v.imageRevision, (p) => pair(p, maybeStr)) &&
  reading(v.lastReportedDeploy, claim);

const delivery = (v: unknown): boolean =>
  rec(v) &&
  list(
    v.environments,
    (e) =>
      rec(e) &&
      str(e.env) &&
      Object.keys(DELIVERY_STATE_CODES).includes(e.state as string) &&
      maybeStr(e.version) &&
      maybeStr(e.sha),
  ) &&
  reading(v.drift, (d) => rec(d) && num(d.releasesAhead) && maybeStr(d.devVersion));

export function isService(body: unknown, name: string, env: OverviewEnv): body is ServiceResponse {
  if (!rec(body) || !str(body.generatedAt) || body.name !== name || body.env !== env) return false;
  return (
    (body.prod === undefined || block(body.prod)) &&
    (body.dev === undefined || block(body.dev)) &&
    reading(
      body.deploys,
      (v) =>
        rec(v) &&
        num(v.windowHours) &&
        list(v.markers, (m) => rec(m) && str(m.reportedAt) && m.basis === DEPLOY_MARKER_BASIS),
    ) &&
    chartWindow(body.chartWindow) &&
    reading(
      body.chartDeploys,
      (v) =>
        rec(v) &&
        list(v.markers, (m) => rec(m) && str(m.reportedAt) && m.basis === DEPLOY_MARKER_BASIS),
    ) &&
    reading(body.comparison, comparison) &&
    reading(body.delivery, delivery) &&
    reading(body.people, activeCount)
  );
}
