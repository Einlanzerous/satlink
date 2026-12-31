import { describe, expect, test } from "bun:test";

import {
  buildAlerts,
  catenaryConfigured,
  rulesInForce,
  type AlertsInput,
} from "../../src/alerts/read";
import type { EventLog, Incident } from "../../src/alerts/store";
import { collectorStatus } from "../support";

const NOW = new Date("2026-12-12T12:00:00.000Z");
const at = (min: number) => new Date(NOW.getTime() - min * 60_000);

const incident = (over: Partial<Incident> = {}): Incident => ({
  id: "i-1",
  subject: "svc-a",
  signal: "probe",
  state: "detected",
  openedAt: at(30),
  resolvedAt: null,
  ...over,
});

const ran = (name: string, over: Parameters<typeof collectorStatus>[1] = {}) => ({
  ...collectorStatus(name, { intervalMs: 60_000, finishedAt: at(0), ...over }),
  kind: "maintenance" as const,
});

const input = (over: Partial<AlertsInput> = {}): AlertsInput => ({
  now: NOW,
  statuses: new Map([
    ["alerts-evaluate", ran("alerts-evaluate")],
    ["alerts-post", ran("alerts-post")],
  ]),
  configured: true,
  incidents: [],
  log: [],
  lastPostOk: null,
  owed: 0,
  open: 0,
  ...over,
});

const event = (over: Partial<EventLog[number]> = {}): EventLog[number] => ({
  incidentId: "i-1",
  kind: "detected",
  ts: at(28),
  text: "DOWN: svc-a is failing: unhealthy. Failing since at least 2026-12-12 11:30 UTC.",
  postedAt: null,
  failures: 0,
  lastFailedAt: null,
  gaveUpAt: null,
  retired: false,
  ...over,
});

describe("the open-alerts reading", () => {
  test("a measured 0 is a value while the evaluator is running", () => {
    const r = buildAlerts(input({ open: 0 }));
    expect(r.evaluator).toMatchObject({ kind: "value", value: { open: 0 }, stale: false });
  });

  test("the count is every open incident, not only the listed ones", () => {
    expect(buildAlerts(input({ open: 3 })).evaluator).toMatchObject({ value: { open: 3 } });
  });

  test("an evaluator that never ran, failed or stopped is unavailable, never 0", () => {
    const never = new Map([["alerts-evaluate", ran("alerts-evaluate", { run: "never" })]]);
    const failed = new Map([["alerts-evaluate", ran("alerts-evaluate", { run: "error" })]]);
    const stale = new Map([["alerts-evaluate", ran("alerts-evaluate", { stale: true })]]);
    expect(buildAlerts(input({ statuses: never })).evaluator).toMatchObject({
      kind: "unavailable",
      reason: "collector_not_run",
    });
    expect(buildAlerts(input({ statuses: failed })).evaluator).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
    });
    expect(buildAlerts(input({ statuses: stale })).evaluator).toMatchObject({
      kind: "unavailable",
      reason: "collector_stale",
    });
  });

  test("an unregistered evaluator is not wired", () => {
    expect(buildAlerts(input({ statuses: new Map() })).evaluator).toMatchObject({
      kind: "not_wired",
      ticket: "SATL-40",
    });
  });
});

describe("the Catenary channel", () => {
  test("not configured says so and carries nothing about the destination", () => {
    const r = buildAlerts(input({ configured: false }));
    expect(r.channels.catenary).toEqual({ kind: "not_configured" });
  });

  test("configured needs the URL, the token and the handle", () => {
    const all = {
      CATENARY_URL: "http://catenary:4012",
      SATLINK_CATENARY_BOT_TOKEN: "t",
      CATENARY_ALERT_HANDLE: "h",
    };
    expect(catenaryConfigured(all)).toBe(true);
    for (const k of Object.keys(all) as (keyof typeof all)[]) {
      expect(catenaryConfigured({ ...all, [k]: undefined })).toBe(false);
    }
  });

  test("a channel that never posted has a null last post, not an old date", () => {
    const c = buildAlerts(input()).channels.catenary;
    expect(c).toMatchObject({ kind: "configured", lastPostOkAt: null });
  });

  test("a failing poster is unavailable and the last good post stays visible", () => {
    const statuses = new Map([["alerts-post", ran("alerts-post", { run: "error" })]]);
    const c = buildAlerts(input({ statuses, lastPostOk: at(90), owed: 2 })).channels.catenary;
    expect(c).toMatchObject({
      kind: "configured",
      lastPostOkAt: at(90).toISOString(),
      poster: { kind: "unavailable", reason: "collector_error" },
    });
  });

  test("a running poster reports what is owed", () => {
    const c = buildAlerts(input({ owed: 2 })).channels.catenary;
    expect(c).toMatchObject({ poster: { kind: "value", value: { owed: 2 } } });
  });
});

describe("incidents and their posts", () => {
  test("each event says whether it was posted, is owed, or was given up", () => {
    const r = buildAlerts(
      input({
        open: 0,
        incidents: [incident({ state: "resolved", resolvedAt: at(5) })],
        log: [
          event({ postedAt: at(27) }),
          event({ kind: "resolved", ts: at(5), postedAt: null, failures: 3, lastFailedAt: at(1) }),
        ],
      }),
    );
    const [inc] = r.incidents;
    expect(inc).toMatchObject({ state: "resolved", subject: "svc-a" });
    expect(inc!.events.map((e) => e.post)).toEqual([
      { kind: "posted", at: at(27).toISOString() },
      { kind: "owed", failures: 3, lastFailedAt: at(1).toISOString() },
    ]);
  });

  test("a given-up event is not owed", () => {
    const r = buildAlerts(
      input({
        incidents: [incident()],
        log: [event({ gaveUpAt: at(2), failures: 9 })],
      }),
    );
    expect(r.incidents[0]!.events[0]!.post).toEqual({ kind: "gave_up", at: at(2).toISOString() });
  });

  test("an unknown signal is passed through as stored", () => {
    const r = buildAlerts(input({ incidents: [incident({ signal: "a-newer-signal" })] }));
    expect(r.incidents[0]!.signal).toBe("a-newer-signal");
  });

  test("more than the page holds is flagged, not silently dropped", () => {
    const many = Array.from({ length: 31 }, (_, n) => incident({ id: `i-${n}`, subject: `s${n}` }));
    const r = buildAlerts(input({ incidents: many }));
    expect(r.incidents).toHaveLength(30);
    expect(r.moreIncidents).toBe(true);
  });

  test("the response carries no client id, no handle and no conversation", () => {
    const r = buildAlerts(input({ incidents: [incident()], log: [event({ postedAt: at(27) })] }));
    expect(JSON.stringify(r)).not.toMatch(/client|handle|conversation|token|http/i);
  });
});

describe("the rules in force", () => {
  test("only the down and recovery rule, with the evaluator's own numbers", () => {
    const rules = rulesInForce();
    expect(rules).toHaveLength(1);
    expect(rules[0]!.when).toContain("3 checks in a row");
    expect(rules[0]!.how).toContain("2 good checks");
    expect(rules[0]!.how).toContain("24 hours");
  });
});
