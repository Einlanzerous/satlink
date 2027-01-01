import type { AlertsResponse } from "@satlink/shared";
import { bool, list, num, reading, rec, str } from "./overview-shape";

// A structural check of exactly what the Alerts board dereferences (same stance as
// overview-shape.ts): a body it would crash on or draw a blank from is refused. A `signal` the
// build does not know is NOT refused: it is drawn in words (lib/alerts.ts).

// A time the board does arithmetic on: an unreadable one would print as NaN.
const time = (x: unknown): boolean => str(x) && !Number.isNaN(Date.parse(x));
const nullableTime = (x: unknown): boolean => x === null || time(x);

const post = (p: unknown): boolean =>
  rec(p) &&
  ((p.kind === "posted" && time(p.at) && (p.threadUrl === null || str(p.threadUrl))) ||
    (p.kind === "owed" && num(p.failures) && nullableTime(p.lastFailedAt)) ||
    (p.kind === "gave_up" && time(p.at)));

const event = (e: unknown): boolean =>
  rec(e) &&
  (e.kind === "detected" || e.kind === "resolved") &&
  time(e.at) &&
  str(e.text) &&
  post(e.post);

const incident = (i: unknown): boolean =>
  rec(i) &&
  str(i.id) &&
  str(i.subject) &&
  str(i.signal) &&
  (i.state === "open" || i.state === "resolved") &&
  time(i.openedAt) &&
  nullableTime(i.resolvedAt) &&
  // The two columns of the log must agree: an open incident has no end.
  (i.state === "open") === (i.resolvedAt === null) &&
  list(i.events, event);

const PROBLEM_KINDS = ["missing", "malformed", "unreachable", "token_refused"];
const problem = (p: unknown): boolean =>
  rec(p) && str(p.setting) && str(p.problem) && PROBLEM_KINDS.includes(p.problem);

const warningReading = (r: unknown): boolean =>
  rec(r) &&
  (r.kind === "no_reading" ||
    (r.kind === "reading" &&
      time(r.asOf) &&
      bool(r.stale) &&
      (r.state === "warn" || r.state === "ok") &&
      list(r.problems, problem) &&
      num(r.more)));

const warning = (w: unknown): boolean =>
  rec(w) &&
  str(w.id) &&
  str(w.service) &&
  str(w.feature) &&
  (w.state === "open" || w.state === "resolved") &&
  time(w.openedAt) &&
  nullableTime(w.resolvedAt) &&
  (w.state === "open") === (w.resolvedAt === null) &&
  // An open warning has a reading (maybe `no_reading`) and no ending; a resolved one the reverse.
  (w.state === "open"
    ? w.ending === null && warningReading(w.reading)
    : (w.ending === "fixed" || w.ending === "retired") && w.reading === null) &&
  list(w.events, event);

const watchedFeature = (w: unknown): boolean =>
  rec(w) &&
  str(w.service) &&
  str(w.feature) &&
  rec(w.last) &&
  (w.last.kind === "never_reported" ||
    (w.last.kind === "reported" &&
      time(w.last.asOf) &&
      bool(w.last.stale) &&
      (w.last.state === "warn" || w.last.state === "ok")));

const span = (s: unknown): boolean => rec(s) && time(s.openedAt) && nullableTime(s.resolvedAt);

const summary = (s: unknown): boolean =>
  rec(s) &&
  num(s.watched) &&
  num(s.recoveryChecks) &&
  rec(s.week) &&
  time(s.week.since) &&
  bool(s.week.truncated) &&
  list(s.week.spans, span);

const catenary = (c: unknown): boolean =>
  rec(c) &&
  (c.kind === "not_configured" ||
    (c.kind === "configured" &&
      nullableTime(c.lastPostOkAt) &&
      reading(c.poster, (v) => rec(v) && num(v.owed))));

const rule = (r: unknown): boolean =>
  rec(r) &&
  (r.severity === "err" || r.severity === "warn") &&
  str(r.when) &&
  str(r.goesTo) &&
  str(r.how);

const notWired = (x: unknown): boolean => reading(x) && rec(x) && x.kind === "not_wired";

export function isAlerts(body: unknown): body is AlertsResponse {
  if (!rec(body) || !time(body.generatedAt)) return false;
  const { channels } = body;
  return (
    reading(body.evaluator, (v) => rec(v) && num(v.open)) &&
    rec(channels) &&
    catenary(channels.catenary) &&
    notWired(channels.directPush) &&
    notWired(channels.offBoxHeartbeat) &&
    notWired(channels.switchyardFiling) &&
    list(body.rules, rule) &&
    list(body.incidents, incident) &&
    bool(body.moreIncidents) &&
    summary(body.summary) &&
    rec(body.warnings) &&
    list(body.warnings.incidents, warning) &&
    bool(body.warnings.more) &&
    list(body.warnings.watched, watchedFeature)
  );
}
