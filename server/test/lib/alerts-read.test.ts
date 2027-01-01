import { describe, expect, test } from "bun:test";

import {
  buildAlerts,
  catenaryConfigured,
  rulesInForce,
  type AlertsInput,
} from "../../src/alerts/read";
import type { EventLog, Incident } from "../../src/alerts/store";
import { FEATURE_STATE_CODES } from "@satlink/shared";
import type { FeatureEntry } from "../../src/alerts/features";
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
  week: [],
  warnings: { incidents: [], watched: [] },
  ...over,
});

const event = (over: Partial<EventLog[number]> = {}): EventLog[number] => ({
  incidentId: "i-1",
  kind: "detected",
  ts: at(28),
  text: "DOWN: svc-a is failing: unhealthy. Failing since at least 2026-12-12 11:30 UTC.",
  postedAt: null,
  conversationId: null,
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
      { kind: "posted", at: at(27).toISOString(), threadUrl: null },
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
  test("the down and recovery rule, with the evaluator's own numbers, then the warning rule", () => {
    const rules = rulesInForce();
    expect(rules.map((r) => r.severity)).toEqual(["err", "warn"]);
    expect(rules[1]!.when).toContain("3 checks in a row");
    expect(rules[0]!.when).toContain("3 checks in a row");
    expect(rules[0]!.when).toContain("3 separate times within 15 minutes");
    expect(rules[0]!.how).toContain("2 good checks");
    expect(rules[0]!.how).toContain("10 minutes without a restart");
    expect(rules[0]!.how).toContain("24 hours");
  });
});

describe("warnings (SATL-201)", () => {
  const ENTRY: FeatureEntry = {
    service: "switchyard",
    feature: "drydock",
    settingPrefix: "DRYDOCK_",
  };
  const warning = (over: Partial<Incident> = {}) =>
    incident({ id: "w-1", subject: "switchyard/drydock", signal: "feature:drydock", ...over });
  const sample = (min: number, value: number, labels: Record<string, unknown> | null = null) => ({
    ts: at(min),
    value,
    labels,
  });
  const PROBLEMS = {
    feature: "drydock",
    more: 2,
    problems: [{ setting: "DRYDOCK_BASE_URL", problem: "unreachable" }],
  };
  const withWarning = (
    inc: Incident,
    newest: ReturnType<typeof sample> | null,
    log: EventLog = [],
  ) =>
    buildAlerts(
      input({ warnings: { incidents: [inc], watched: [{ entry: ENTRY, newest }] }, log }),
    );

  test("an open warning is listed with its problems, since and asOf, apart from the outages", () => {
    const r = withWarning(warning(), sample(1, FEATURE_STATE_CODES.warn, PROBLEMS));
    expect(r.incidents).toEqual([]);
    expect(r.warnings.incidents).toHaveLength(1);
    expect(r.warnings.incidents[0]).toMatchObject({
      service: "switchyard",
      feature: "drydock",
      state: "open",
      ending: null,
      openedAt: at(30).toISOString(),
      reading: {
        kind: "reading",
        asOf: at(1).toISOString(),
        stale: false,
        state: "warn",
        problems: [{ setting: "DRYDOCK_BASE_URL", problem: "unreachable" }],
        more: 2,
      },
    });
  });

  test("an old sample is shown stale with its own asOf, never dropped and never fine", () => {
    const r = withWarning(warning(), sample(40, FEATURE_STATE_CODES.warn, PROBLEMS));
    expect(r.warnings.incidents).toHaveLength(1);
    expect(r.warnings.incidents[0]!.reading).toMatchObject({
      kind: "reading",
      stale: true,
      asOf: at(40).toISOString(),
    });
    expect(r.warnings.watched[0]!.last).toMatchObject({ kind: "reported", stale: true });
  });

  test("an open warning whose samples have aged out says no reading and keeps its detected text", () => {
    const text =
      "WARNING: switchyard is up, but its drydock feature reports a problem: DRYDOCK_BASE_URL unreachable.";
    const r = withWarning(warning(), null, [event({ incidentId: "w-1", text })]);
    expect(r.warnings.incidents[0]!.reading).toEqual({ kind: "no_reading" });
    expect(r.warnings.incidents[0]!.events[0]!.text).toBe(text);
  });

  test("a sample code this build does not know is no reading, not a guess", () => {
    const r = withWarning(warning(), sample(1, 9));
    expect(r.warnings.incidents[0]!.reading).toEqual({ kind: "no_reading" });
    expect(r.warnings.watched[0]!.last).toEqual({ kind: "never_reported" });
  });

  test("a listed feature that never reported is said, not drawn as fine", () => {
    const r = buildAlerts(
      input({ warnings: { incidents: [], watched: [{ entry: ENTRY, newest: null }] } }),
    );
    expect(r.warnings.incidents).toEqual([]);
    expect(r.warnings.watched).toEqual([
      { service: "switchyard", feature: "drydock", last: { kind: "never_reported" } },
    ]);
  });

  test("a hostile stored label reaches the response only through the filter", () => {
    const labels = {
      problems: [{ setting: "DRYDOCK_READ_TOKEN=canary-secret-value", problem: "malformed" }, "x"],
      more: 0,
    };
    const r = withWarning(warning(), sample(1, FEATURE_STATE_CODES.warn, labels));
    expect(JSON.stringify(r)).not.toContain("canary");
    expect(r.warnings.incidents[0]!.reading).toMatchObject({ problems: [], more: 2 });
  });

  test("a retired watch is told from a fix by the store's flag, not by the text", () => {
    const resolved = warning({ state: "resolved", resolvedAt: at(5) });
    const text = "CLEARED: looks like a fix";
    const fixed = withWarning(resolved, null, [
      event({ incidentId: "w-1", kind: "resolved", text }),
    ]);
    expect(fixed.warnings.incidents[0]).toMatchObject({ ending: "fixed", reading: null });
    const retired = withWarning(resolved, null, [
      event({ incidentId: "w-1", kind: "resolved", text, retired: true }),
    ]);
    expect(retired.warnings.incidents[0]!.ending).toBe("retired");
  });

  test("the outage count never includes a warning", () => {
    const r = buildAlerts(
      input({
        open: 0,
        warnings: { incidents: [warning()], watched: [{ entry: ENTRY, newest: null }] },
      }),
    );
    expect(r.evaluator).toMatchObject({ kind: "value", value: { open: 0 } });
  });
});

describe("the summary strip's inputs (SATL-215)", () => {
  test("the week's spans, the window, the watched count and the recovery checks are said", () => {
    const r = buildAlerts(
      input({
        week: [
          { openedAt: at(30), resolvedAt: null },
          { openedAt: at(2_000), resolvedAt: at(1_990) },
        ],
      }),
    );
    expect(r.summary.week.since).toBe(new Date(NOW.getTime() - 7 * 86_400_000).toISOString());
    expect(r.summary.week.spans).toEqual([
      { openedAt: at(30).toISOString(), resolvedAt: null },
      { openedAt: at(2_000).toISOString(), resolvedAt: at(1_990).toISOString() },
    ]);
    expect(r.summary.week.truncated).toBe(false);
    expect(r.summary.watched).toBeGreaterThan(0);
    expect(r.summary.recoveryChecks).toBe(2);
  });

  test("more spans than are listed is said, and the extra one is not sent", () => {
    const many = Array.from({ length: 501 }, (_, n) => ({
      openedAt: at(10 + n * 2),
      resolvedAt: at(9 + n * 2),
    }));
    const r = buildAlerts(input({ week: many }));
    expect(r.summary.week.spans).toHaveLength(500);
    expect(r.summary.week.truncated).toBe(true);
  });
});

describe("the thread link on a posted event (SATL-221)", () => {
  const CONV = "6f1c2f64-1f0f-4c1e-9b5d-0a1b2c3d4e5f";
  const PUBLIC = "https://catenary.example.com";
  const build = (log: EventLog, origin: string | null = PUBLIC) =>
    buildAlerts(
      input({ incidents: [incident()], log, catenaryPublicUrl: origin ?? undefined }),
    ).incidents[0]!.events.map((e) => e.post);

  test("a posted event with a stored id and a public origin links to the thread", () => {
    expect(build([event({ postedAt: at(27), conversationId: CONV })])).toEqual([
      { kind: "posted", at: at(27).toISOString(), threadUrl: `${PUBLIC}/#/c/${CONV}` },
    ]);
  });

  test("no public origin, or no stored id, means no link", () => {
    const posted = event({ postedAt: at(27), conversationId: CONV });
    expect(build([posted], null)).toEqual([
      { kind: "posted", at: at(27).toISOString(), threadUrl: null },
    ]);
    expect(build([event({ postedAt: at(27), conversationId: null })])).toEqual([
      { kind: "posted", at: at(27).toISOString(), threadUrl: null },
    ]);
  });

  test("owed and given-up posts carry no link, even when an id is stored", () => {
    const posts = build([
      event({ failures: 2, lastFailedAt: at(1), conversationId: CONV }),
      event({ kind: "resolved", gaveUpAt: at(2), conversationId: CONV }),
    ]);
    expect(posts.map((p) => p.kind)).toEqual(["owed", "gave_up"]);
    for (const p of posts) expect("threadUrl" in p).toBe(false);
    expect(JSON.stringify(posts)).not.toContain(CONV);
  });
});
