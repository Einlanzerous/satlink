import {
  PROBE_METRIC,
  PROBE_STATE_CODES,
  featureMetric,
  type AlertsResponse,
} from "@satlink/shared";
import type { OverviewResponse } from "@satlink/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import { FEATURES, closedMessage } from "../../src/alerts/features";
import type { Watched } from "../../src/alerts/judge";
import { createAlerts } from "../../src/alerts/read";
import { dbAlertStore } from "../../src/alerts/store";
import { createEvaluateTask, createPostTask } from "../../src/alerts/task";
import { createApp } from "../../src/app";
import { createProbeCollector } from "../../src/collector/collectors/probe-docker/probe";
import type { CollectorStatus } from "../../src/collector/status";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { createOverview } from "../../src/overview";
import { insertSamples } from "../../src/store/samples";
import { clock } from "../../src/store/types";
import { passingAccess } from "../access-fixture";
import {
  collectorStatus,
  noBox,
  noCollectors,
  noDelivery,
  noEvals,
  noPractices,
  noServices,
} from "../support";

// SATL-200: a warning about an optional feature of a service that is up, end to end through the
// probe collector, the evaluator, the poster and the reads, against a real database.

const { access: ACCESS, headers: ASSERTION } = await passingAccess();
const url = process.env.DATABASE_URL_TEST!;
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;
const store = dbAlertStore(db);
const wipe = () =>
  db.execute(sql`TRUNCATE samples, incident_events, incidents, alert_state CASCADE`);

const attempts: { clientId: string; text: string; ok: boolean; replyTo: string | null }[] = [];
const delivered = new Map<string, string>();
/** The id this Catenary gave each delivered message (a UUID, as the real one does). */
const messageIds = new Map<string, string>();
/** The first word of each delivered post's first line, which names its state in any time zone. */
const states = () => [...delivered.values()].map((t) => t.split(" ")[0]);
let catenaryStatus = 200;
const catenary = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (new URL(req.url).pathname === "/conversations/direct") {
      return Response.json({ id: "6f1c2f64-1f0f-4c1e-9b5d-0a1b2c3d4e5f" });
    }
    const body = (await req.json()) as {
      client_id: string;
      text: string;
      reply_to_message_id?: string;
    };
    attempts.push({
      clientId: body.client_id,
      text: body.text,
      ok: catenaryStatus === 200,
      replyTo: body.reply_to_message_id ?? null,
    });
    if (catenaryStatus !== 200) return new Response(null, { status: catenaryStatus });
    delivered.set(body.client_id, body.text);
    if (!messageIds.has(body.client_id)) messageIds.set(body.client_id, crypto.randomUUID());
    return Response.json({ id: messageIds.get(body.client_id) });
  },
});
const ENV = {
  CATENARY_URL: `http://127.0.0.1:${catenary.port}`,
  SATLINK_CATENARY_BOT_TOKEN: "test-token",
  CATENARY_ALERT_HANDLE: "someone",
};

const realNow = clock.now;
const realLog = console.log;
beforeAll(async () => {
  await runMigrations(url);
});
beforeEach(async () => {
  await wipe();
  attempts.length = 0;
  delivered.clear();
  messageIds.clear();
  catenaryStatus = 200;
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  console.log = realLog;
  await wipe();
  await catenary.stop(true);
  await database.shutdown();
});

const SWY_URL = "http://switchyard:4002/healthz";
const SWY: Watched = { subject: "switchyard", sources: ["probe"] };
const abort = () => new AbortController().signal;
const MIN = 60_000;
const T0 = Math.floor((Date.now() - 60 * MIN) / MIN) * MIN;
const at = (minute: number) => new Date(T0 + minute * MIN);
const PROBLEM = { setting: "DRYDOCK_BASE_URL", problem: "unreachable" };

const body = (drydock?: unknown) =>
  JSON.stringify({
    status: "ok",
    version: "5.1.1",
    sha: "abc",
    ...(drydock === undefined ? {} : { subsystems: { drydock } }),
  });
const WARN_BODY = body({ state: "on", warn: true, problems: [PROBLEM] });
const FINE_BODY = body({ state: "on", warn: false, problems: [] });
const DOWN = Symbol("down");

/** One minute: the real probe collector reads `/healthz` (or fails), its samples are stored, then both tasks run. */
async function minute(
  m: number,
  reply: string | typeof DOWN,
  opts: { features?: typeof FEATURES; env?: Partial<typeof ENV>; post?: boolean } = {},
) {
  clock.now = () => at(m);
  const collector = createProbeCollector(
    { PROBE_TARGETS: JSON.stringify([{ name: "switchyard", url: SWY_URL }]) },
    {
      fetch: async () => {
        if (reply === DOWN) throw new Error("ECONNREFUSED");
        return new Response(reply, { headers: { "content-type": "application/json" } });
      },
    },
  );
  const result = await collector.collect({ signal: abort() });
  if (!("samples" in result)) throw new Error("expected samples");
  await insertSamples(db, result.samples);
  await createEvaluateTask({
    store,
    watched: [SWY],
    ...(opts.features ? { features: opts.features } : {}),
  }).run(abort());
  // A refused post throws (the scheduler records it); the event stays owed.
  if (opts.post !== false) {
    await createPostTask({ env: opts.env ?? ENV, store })
      .run(abort())
      .catch(() => {});
  }
}
/** The evaluator and poster alone, with no new sample (a quiet minute). */
async function quiet(m: number, opts: { features?: typeof FEATURES } = {}) {
  clock.now = () => at(m);
  await createEvaluateTask({
    store,
    watched: [SWY],
    ...(opts.features ? { features: opts.features } : {}),
  }).run(abort());
  await createPostTask({ env: ENV, store })
    .run(abort())
    .catch(() => {});
}

const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) =>
  (await db.execute(q)) as unknown as T[];
const incidentsOf = () =>
  rows<{ subject: string; signal: string; state: string }>(
    sql`SELECT subject, signal, state FROM incidents ORDER BY opened_at, subject`,
  );
const events = () =>
  rows<{ kind: string; detail: string; client_id: string }>(
    sql`SELECT kind, detail, client_id FROM incident_events ORDER BY id`,
  );
const probeStates = async () =>
  (
    await rows<{ value: number }>(
      sql`SELECT value FROM samples WHERE subject = 'switchyard' AND metric = ${PROBE_METRIC.state} ORDER BY ts`,
    )
  ).map((r) => Number(r.value));

describe("a warning on a service that is up", () => {
  test("posts exactly one warning, then exactly one clearing, with stable client ids and a retry that reuses its id", async () => {
    await minute(0, WARN_BODY);
    await minute(1, WARN_BODY);
    expect(await incidentsOf()).toEqual([]);
    // Catenary refuses the first attempt, as an outage of it would.
    catenaryStatus = 503;
    await minute(2, WARN_BODY);
    expect(await incidentsOf()).toEqual([
      { subject: "switchyard/drydock", signal: "feature:drydock", state: "detected" },
    ]);
    expect(delivered.size).toBe(0);
    catenaryStatus = 200;
    await quiet(10); // past the first back-off; the same event again
    await minute(11, WARN_BODY);
    await minute(12, WARN_BODY);
    expect([...delivered.values()]).toHaveLength(1);
    const [warning] = [...delivered.values()];
    expect(warning).toStartWith(
      "🟡 switchyard drydock warning\nDRYDOCK_BASE_URL unreachable · since ",
    );

    await minute(13, FINE_BODY);
    await minute(14, FINE_BODY);
    await minute(15, FINE_BODY);
    expect([...delivered.values()]).toHaveLength(2);
    expect([...delivered.values()][1]).toStartWith("🟢 switchyard drydock cleared · warned ");
    // The clearing answers its warning, whose id came back from its own send.
    const [warnId, clearId] = [...delivered.keys()];
    expect(attempts.find((a) => a.clientId === clearId)!.replyTo).toBe(messageIds.get(warnId!)!);

    const ids = [...delivered.keys()];
    expect(new Set(ids).size).toBe(2);
    // The failed first attempt and its retry carry one id.
    const first = attempts.filter((a) => a.text.startsWith("🟡"));
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(new Set(first.map((a) => a.clientId)).size).toBe(1);
    expect(first.some((a) => !a.ok)).toBe(true);
    expect((await events()).filter((e) => e.kind === "post_ok")).toHaveLength(2);

    // Throughout: the service is healthy, and no incident ever existed for the service itself.
    expect((await probeStates()).every((v) => v === PROBE_STATE_CODES.healthy)).toBe(true);
    expect((await incidentsOf()).map((i) => i.subject)).toEqual(["switchyard/drydock"]);
  });

  test("unconfigured Catenary records the warning and posts nothing", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { env: {} });
    expect((await incidentsOf()).map((i) => i.state)).toEqual(["detected"]);
    expect(attempts).toEqual([]);
    expect((await events()).map((e) => e.kind)).toEqual(["detected"]);
  });

  test("an outage opens beside an open warning and resolves on its own; the warning only on its own ok samples", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY);
    for (const m of [3, 4, 5]) await minute(m, DOWN);
    expect(states()).toEqual(["🟡", "🔴"]);
    for (const m of [6, 7]) await minute(m, WARN_BODY);
    expect(states()).toEqual(["🟡", "🔴", "🟢"]);
    const state = Object.fromEntries((await incidentsOf()).map((i) => [i.subject, i.state]));
    expect(state).toEqual({ switchyard: "resolved", "switchyard/drydock": "detected" });
    await minute(8, FINE_BODY);
    await minute(9, FINE_BODY);
    expect((await incidentsOf()).every((i) => i.state === "resolved")).toBe(true);
    expect([...delivered.values()].at(-1)).toStartWith("🟢 switchyard drydock cleared");
  });

  test("the database refuses a second unresolved warning for the same subject", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    await expect(
      (async () => {
        await db.execute(sql`INSERT INTO incidents (subject, signal, state, opened_at)
          VALUES ('switchyard/drydock', 'feature:drydock', 'detected', now())`);
      })(),
    ).rejects.toThrow();
  });

  test("removing the entry closes the warning with CLOSED and one post, never cleared", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY);
    await minute(3, FINE_BODY, { features: [] });
    await quiet(4, { features: [] });
    expect([...delivered.values()].map((t) => t.split(" ")[0])).toEqual(["🟡", "CLOSED:"]);
    const log = await events();
    expect(log.filter((e) => e.kind === "resolved").map((e) => e.detail)).toEqual([
      closedMessage("switchyard", "drydock"),
    ]);
    expect(log.some((e) => e.detail.includes(" cleared · "))).toBe(false);
    // A reader tells the retirement from a fix by a flag, not by text.
    const [incident] = await store.recentIncidents(5, "warnings");
    const logged = await store.eventLog([incident!.id]);
    expect(logged.map((e) => [e.kind, e.retired])).toEqual([
      ["detected", false],
      ["resolved", true],
    ]);
  });

  test("a confirmed fix is not flagged retired", async () => {
    for (const m of [0, 1, 2, 3, 4]) await minute(m, m < 3 ? WARN_BODY : FINE_BODY);
    const [incident] = await store.recentIncidents(5, "warnings");
    expect((await store.eventLog([incident!.id])).map((e) => e.retired)).toEqual([false, false]);
  });

  test("with the entry listed and the field gone for an hour, the warning stays open and nothing more is posted", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY);
    // An older build after a rollback: healthy, with no `subsystems`.
    for (const m of [3, 4, 5]) await minute(m, body());
    await quiet(65);
    expect((await incidentsOf()).map((i) => i.state)).toEqual(["detected"]);
    expect([...delivered.values()]).toHaveLength(1);
  });
});

describe("warnings are not outages in the reads", () => {
  const NOW = at(30);
  const statuses: CollectorStatus[] = ["alerts-evaluate", "alerts-post"].map((n) => ({
    ...collectorStatus(n, { intervalMs: 60_000, finishedAt: NOW }),
    kind: "maintenance" as const,
  }));
  function appFor() {
    const collectors = { ...noCollectors, list: async () => statuses };
    const alerts = createAlerts({ store, collectors, env: ENV, cacheTtlMs: 0 });
    return createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: database.ping,
      collectors,
      overview: createOverview({
        db,
        collectors,
        targets: ["switchyard"],
        mounts: [],
        practices: noPractices,
        evals: noEvals,
        alerts,
        cacheTtlMs: 0,
      }),
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts,
      access: ACCESS,
    });
  }
  const get = async <T>(path: string) => {
    const res = await appFor().request(path, { headers: ASSERTION });
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  test("the store separates warnings from outages: each open incident lands in its own group", async () => {
    clock.now = () => at(0);
    await store.open({
      subject: "lyceum",
      signal: "probe",
      since: at(-3),
      message: "DOWN: lyceum",
    });
    await store.open({
      subject: "switchyard/drydock",
      signal: "feature:drydock",
      since: at(-3),
      message: "🟡 x",
    });
    const groups = await store.openIncidentGroups();
    expect(groups.outages.map((i) => i.subject)).toEqual(["lyceum"]);
    expect(groups.warnings.map((i) => i.subject)).toEqual(["switchyard/drydock"]);
    expect((await store.recentIncidents(10)).map((i) => i.subject)).toEqual(["lyceum"]);
    expect((await store.recentIncidents(10, "warnings")).map((i) => i.subject)).toEqual([
      "switchyard/drydock",
    ]);
    // A resolved warning is still a warning, and the evaluator still sees both.
    expect(await store.openIncidents()).toHaveLength(2);
    const [w] = groups.warnings;
    await store.resolve(w!.id, "🟢 x cleared");
    expect((await store.openIncidentGroups()).warnings).toEqual([]);
    expect((await store.recentIncidents(10, "warnings")).map((i) => i.state)).toEqual(["resolved"]);
  });

  test("an open warning is not counted as an open alert and is not drawn in the outage list", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    expect((await incidentsOf()).map((i) => i.subject)).toEqual(["switchyard/drydock"]);
    clock.now = () => NOW;
    const alerts = await get<AlertsResponse>("/api/alerts");
    expect(alerts.incidents).toEqual([]);
    expect(alerts.evaluator).toMatchObject({ kind: "value", value: { open: 0 } });
    const overview = await get<OverviewResponse>("/api/overview");
    expect(overview.kpis.openAlerts).toMatchObject({ kind: "value", value: { open: 0 } });

    // With a real outage beside it, only the outage counts.
    clock.now = () => at(3);
    await store.open({ subject: "lyceum", signal: "probe", since: at(0), message: "DOWN: lyceum" });
    clock.now = () => NOW;
    expect((await get<AlertsResponse>("/api/alerts")).incidents.map((i) => i.subject)).toEqual([
      "lyceum",
    ]);
    expect((await get<OverviewResponse>("/api/overview")).kpis.openAlerts).toMatchObject({
      value: { open: 1 },
    });
  });

  test("GET /api/alerts lists an open warning with its problems, since and asOf, and fails if it is absent", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    clock.now = () => at(3);
    const { warnings, incidents } = await get<AlertsResponse>("/api/alerts");
    expect(incidents).toEqual([]);
    expect(warnings.incidents).toHaveLength(1);
    const [w] = warnings.incidents;
    expect(w).toMatchObject({
      service: "switchyard",
      feature: "drydock",
      state: "open",
      ending: null,
      reading: {
        kind: "reading",
        stale: false,
        state: "warn",
        asOf: at(2).toISOString(),
        problems: [PROBLEM],
        more: 0,
      },
    });
    expect(w!.openedAt).toBe(at(0).toISOString());
    expect(w!.events[0]!.text).toStartWith("🟡 switchyard drydock warning");
    expect(warnings.watched).toEqual([
      {
        service: "switchyard",
        feature: "drydock",
        last: { kind: "reported", asOf: at(2).toISOString(), stale: false, state: "warn" },
      },
    ]);
  });

  test("with no feature sample for longer than the stale limit the warning is shown stale, not dropped and not fine", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    clock.now = () => at(2 + 61);
    const { warnings } = await get<AlertsResponse>("/api/alerts");
    expect(warnings.incidents).toHaveLength(1);
    expect(warnings.incidents[0]!.reading).toMatchObject({
      kind: "reading",
      stale: true,
      state: "warn",
      asOf: at(2).toISOString(),
    });
    expect(warnings.watched[0]!.last).toMatchObject({ kind: "reported", stale: true });
  });

  test("an open warning whose samples have aged out says no reading and keeps its detected text", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    await db.execute(sql`DELETE FROM samples WHERE metric = ${featureMetric("drydock")}`);
    clock.now = () => NOW;
    const { warnings } = await get<AlertsResponse>("/api/alerts");
    expect(warnings.incidents).toHaveLength(1);
    expect(warnings.incidents[0]!.reading).toEqual({ kind: "no_reading" });
    expect(warnings.incidents[0]!.events[0]!.text).toContain("DRYDOCK_BASE_URL unreachable");
    expect(warnings.watched[0]!.last).toEqual({ kind: "never_reported" });
  });

  test("a listed feature that never reported is listed as never reported", async () => {
    await minute(0, body());
    clock.now = () => at(1);
    const { warnings } = await get<AlertsResponse>("/api/alerts");
    expect(warnings.incidents).toEqual([]);
    expect(warnings.watched).toEqual([
      { service: "switchyard", feature: "drydock", last: { kind: "never_reported" } },
    ]);
  });

  test("a resolved warning says whether it was fixed or retired", async () => {
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    for (const m of [3, 4]) await minute(m, FINE_BODY, { post: false });
    clock.now = () => at(5);
    expect((await get<AlertsResponse>("/api/alerts")).warnings.incidents[0]).toMatchObject({
      state: "resolved",
      ending: "fixed",
      reading: null,
    });
    await wipe();
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    await minute(3, FINE_BODY, { post: false, features: [] });
    clock.now = () => at(5);
    expect((await get<AlertsResponse>("/api/alerts")).warnings.incidents[0]).toMatchObject({
      state: "resolved",
      ending: "retired",
    });
  });

  test("the warnings group is behind the Access gate", async () => {
    const res = await appFor().request("/api/alerts");
    expect(res.status).toBe(403);
  });

  test("the Overview is identical with and without a warn sample, and /healthz stays 200 with a failing post", async () => {
    const strip = (o: OverviewResponse) => ({ ...o, generatedAt: null });
    for (const m of [0, 1, 2]) await minute(m, FINE_BODY, { post: false });
    clock.now = () => NOW;
    const without = strip(await get<OverviewResponse>("/api/overview"));

    await wipe();
    for (const m of [0, 1, 2]) await minute(m, WARN_BODY, { post: false });
    clock.now = () => NOW;
    catenaryStatus = 500;
    await createPostTask({ env: ENV, store })
      .run(abort())
      .catch(() => {});
    const withWarn = strip(await get<OverviewResponse>("/api/overview"));
    // The warn run really wrote a warning sample and an open incident.
    expect(
      (
        await rows(
          sql`SELECT 1 FROM samples WHERE metric = ${featureMetric("drydock")} AND value = 2`,
        )
      ).length,
    ).toBe(3);
    expect((await incidentsOf()).length).toBe(1);
    expect(withWarn).toEqual(without);

    const res = await appFor().request("/healthz");
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object).sort()).toEqual([
      "collectors",
      "sha",
      "status",
      "version",
    ]);
  });
});
