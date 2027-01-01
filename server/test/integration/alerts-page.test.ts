import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { AlertsResponse, OverviewResponse } from "@satlink/shared";
import { sql } from "drizzle-orm";

import { createAlerts } from "../../src/alerts/read";
import { GAVE_UP, dbAlertStore } from "../../src/alerts/store";
import { createApp } from "../../src/app";
import type { CollectorStatus } from "../../src/collector/status";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { createOverview } from "../../src/overview";
import { clock } from "../../src/store/types";
import {
  collectorStatus,
  noBox,
  noCollectors,
  noDelivery,
  noEvals,
  noPractices,
  noServices,
} from "../support";
import { passingAccess } from "../access-fixture";

// The incident log through the real reads, `GET /api/alerts` and the Overview's open-alerts tile.

const { access: ACCESS, headers: ASSERTION } = await passingAccess();

const url = process.env.DATABASE_URL_TEST!;
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;
const store = dbAlertStore(db);

const NOW = new Date("2026-12-12T12:00:00.000Z");
const MIN = 60_000;
const realNow = clock.now;
const realLog = console.log;

const CONVERSATION = "6f1c2f64-1f0f-4c1e-9b5d-0a1b2c3d4e5f";
const PUBLIC = "https://catenary.example.com";
const SECRETS = {
  CATENARY_URL: "http://catenary-secret-host:4012",
  SATLINK_CATENARY_BOT_TOKEN: "tok-secret-value",
  CATENARY_ALERT_HANDLE: "handle-secret-value",
};

beforeAll(async () => {
  console.log = () => {};
  await runMigrations(url);
});
beforeEach(async () => {
  await db.execute(sql`TRUNCATE samples, incident_events, incidents, alert_state CASCADE`);
  clock.now = () => NOW;
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  console.log = realLog;
  await database.shutdown();
});

const task = (name: string, over: Parameters<typeof collectorStatus>[1] = {}): CollectorStatus => ({
  ...collectorStatus(name, { intervalMs: 60_000, finishedAt: NOW, ...over }),
  kind: "maintenance",
});
const running = [task("alerts-evaluate"), task("alerts-post")];

function appFor(statuses: CollectorStatus[], env: Record<string, string> = SECRETS) {
  const collectors = { ...noCollectors, list: async () => statuses };
  const alerts = createAlerts({ store, collectors, env, cacheTtlMs: 0 });
  return createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: database.ping,
    collectors,
    overview: createOverview({
      db,
      collectors,
      targets: [],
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

async function alertsOf(statuses = running, env?: Record<string, string>) {
  const res = await appFor(statuses, env).request("/api/alerts", { headers: ASSERTION });
  expect(res.status).toBe(200);
  return { body: (await res.json()) as AlertsResponse };
}

async function overviewOf(statuses = running) {
  const res = await appFor(statuses).request("/api/overview", { headers: ASSERTION });
  expect(res.status).toBe(200);
  return (await res.json()) as OverviewResponse;
}

/** An incident opened `ago` minutes back, with its detected event. */
async function down(
  subject: string,
  ago: number,
  signal: "probe" | "reach" | "container" = "probe",
) {
  clock.now = () => new Date(NOW.getTime() - ago * MIN);
  await store.open({
    subject,
    signal,
    since: new Date(NOW.getTime() - (ago + 3) * MIN),
    message: `DOWN: ${subject} is failing: unhealthy.`,
  });
  clock.now = () => NOW;
  const [inc] = (await store.openIncidents()).filter((i) => i.subject === subject);
  return inc!;
}

describe("GET /api/alerts: the gate", () => {
  test("answers 403 without an Access assertion", async () => {
    const res = await appFor(running).request("/api/alerts");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  test("no non-GET route exists under /api, and a POST is refused", async () => {
    const app = appFor(running);
    expect(
      app.routes.filter(
        (r) => r.path.startsWith("/api") && r.method !== "GET" && r.method !== "ALL",
      ),
    ).toEqual([]);
    const res = await app.request("/api/alerts", { method: "POST", headers: ASSERTION });
    expect(res.status).toBe(404);
  });
});

describe("GET /api/alerts: the log", () => {
  test("a posted event links to the thread only with the public origin and a stored id (SATL-221)", async () => {
    const inc = await down("svc-a", 20);
    const posts = await store.owedPosts();
    await store.recordPostOk(posts[0]!, "e1f2a3b4-0000-4000-8000-000000000001", CONVERSATION);
    const withOrigin = { ...SECRETS, CATENARY_PUBLIC_URL: PUBLIC };
    const link = `${PUBLIC}/#/c/${CONVERSATION}`;

    const linked = await alertsOf(running, withOrigin);
    expect(linked.body.incidents[0]!.events[0]!.post).toMatchObject({
      kind: "posted",
      threadUrl: link,
    });

    // The origin unset: the same row, no link.
    const unset = await alertsOf(running, SECRETS);
    expect(unset.body.incidents[0]!.events[0]!.post).toMatchObject({
      kind: "posted",
      threadUrl: null,
    });

    // A row posted before the id was kept: no link, even with the origin set.
    await db.execute(sql`UPDATE incident_events SET conversation_id = NULL WHERE kind = 'post_ok'`);
    const old = await alertsOf(running, withOrigin);
    expect(old.body.incidents[0]!.events[0]!.post).toMatchObject({
      kind: "posted",
      threadUrl: null,
    });
    expect(inc.id).toBe(old.body.incidents[0]!.id);
  });

  test("failed and pending posts carry no link even when an id is stored on the incident's other rows (SATL-221)", async () => {
    await down("svc-pending", 30);
    await down("svc-failed", 20);
    await down("svc-gone", 10);
    const posts = await store.owedPosts();
    const by = (s: string) => posts.find((p) => p.text.includes(s))!;
    await store.recordPostFailed(by("svc-failed"), "catenary send failed: HTTP 502");
    await store.recordPostFailed(by("svc-gone"), GAVE_UP);
    const { body } = await alertsOf(running, { ...SECRETS, CATENARY_PUBLIC_URL: PUBLIC });
    const kinds = Object.fromEntries(body.incidents.map((i) => [i.subject, i.events[0]!.post]));
    expect(kinds["svc-pending"]).toMatchObject({ kind: "owed", failures: 0 });
    expect(kinds["svc-failed"]).toMatchObject({ kind: "owed", failures: 1 });
    expect(kinds["svc-gone"]).toMatchObject({ kind: "gave_up" });
    for (const p of Object.values(kinds)) expect("threadUrl" in p).toBe(false);
    expect(JSON.stringify(body)).not.toContain("/#/c/");
  });

  test("an empty log is empty incidents and a measured 0, with the evaluator running", async () => {
    const { body } = await alertsOf();
    expect(body.incidents).toEqual([]);
    expect(body.moreIncidents).toBe(false);
    expect(body.evaluator).toMatchObject({ kind: "value", value: { open: 0 } });
  });

  test("open incidents come first, each event carries what became of its post", async () => {
    const old = await down("svc-old", 120);
    await store.resolve(old.id, "RECOVERED: svc-old is healthy again.");
    const posts = await store.owedPosts();
    // Posted: the detected event of the old incident. Failed twice: its resolved event.
    await store.recordPostOk(
      posts.find((p) => p.incidentId === old.id && p.kind === "detected")!,
      null,
      CONVERSATION,
    );
    const resolved = posts.find((p) => p.incidentId === old.id && p.kind === "resolved")!;
    await store.recordPostFailed(resolved, "catenary send failed: HTTP 502");
    await store.recordPostFailed(resolved, "catenary send failed: HTTP 502");
    await down("svc-new", 10, "container");
    const fresh = (await store.owedPosts()).find((p) => p.kind === "detected")!;
    await store.recordPostFailed(fresh, GAVE_UP);

    const { body } = await alertsOf();
    expect(body.incidents.map((i) => [i.subject, i.state, i.signal])).toEqual([
      ["svc-new", "open", "container"],
      ["svc-old", "resolved", "probe"],
    ]);
    const [newer, older] = body.incidents;
    expect(newer!.events.map((e) => e.post.kind)).toEqual(["gave_up"]);
    expect(older!.events.map((e) => [e.kind, e.post.kind])).toEqual([
      ["detected", "posted"],
      ["resolved", "owed"],
    ]);
    expect(older!.events[1]!.post).toMatchObject({ kind: "owed", failures: 2 });
    expect(body.evaluator).toMatchObject({ kind: "value", value: { open: 1 } });
    expect(body.channels.catenary).toMatchObject({
      kind: "configured",
      lastPostOkAt: NOW.toISOString(),
    });
  });

  test("the week's spans hold outages open in the last 7 days, never a warning or an older one", async () => {
    const DAY = 24 * 60;
    const recent = await down("svc-recent", 90);
    await store.resolve(recent.id, "RECOVERED: svc-recent is healthy again.");
    await down("svc-open", 20);
    // Resolved 8 days ago: outside the window. Still open 9 days ago is in it.
    const ancient = await down("svc-ancient", 9 * DAY);
    clock.now = () => new Date(NOW.getTime() - 8 * DAY * MIN);
    await store.resolve(ancient.id, "RECOVERED: svc-ancient is healthy again.");
    clock.now = () => NOW;
    await store.open({
      subject: "svc-w/drydock",
      signal: "feature:drydock",
      since: new Date(NOW.getTime() - 30 * MIN),
      message: "WARNING: svc-w is up, but its drydock feature reports a problem.",
    });

    const { body } = await alertsOf();
    const week = body.summary.week;
    expect(week.since).toBe(new Date(NOW.getTime() - 7 * DAY * MIN).toISOString());
    expect(week.truncated).toBe(false);
    // Newest opened first; the warning and the 8-day-old one are not in it.
    expect(week.spans.map((x) => x.resolvedAt === null)).toEqual([true, false]);
    expect(week.spans).toHaveLength(2);
  });

  test("nothing about the destination, the token or the dedup key is in the body", async () => {
    await down("svc-a", 5);
    const res = await appFor(running).request("/api/alerts", { headers: ASSERTION });
    const raw = await res.text();
    for (const secret of Object.values(SECRETS)) expect(raw).not.toContain(secret);
    expect(raw).not.toContain("catenary-secret");
    expect(raw).not.toMatch(/client_?id|conversation|Bearer/i);
    const stored = await db.execute<{ client_id: string }>(
      sql`SELECT client_id FROM incident_events`,
    );
    for (const r of stored) expect(raw).not.toContain(r.client_id);
  });

  test("the link is the only trace of the conversation: no internal URL, handle, token or message id (SATL-221)", async () => {
    await down("svc-a", 5);
    const [post] = await store.owedPosts();
    const messageId = "e1f2a3b4-0000-4000-8000-000000000009";
    await store.recordPostOk(post!, messageId, CONVERSATION);
    const env = { ...SECRETS, CATENARY_PUBLIC_URL: PUBLIC };
    const raw = await (
      await appFor(running, env).request("/api/alerts", { headers: ASSERTION })
    ).text();
    const link = `${PUBLIC}/#/c/${CONVERSATION}`;
    expect(raw).toContain(link);
    // Take the one sanctioned link out, and nothing else names the conversation.
    const rest = raw.replaceAll(link, "");
    for (const secret of Object.values(SECRETS)) expect(rest).not.toContain(secret);
    expect(rest).not.toContain("catenary-secret");
    expect(rest).not.toContain(CONVERSATION);
    expect(rest).not.toContain(messageId);
    expect(rest).not.toMatch(/client_?id|conversation|Bearer/i);
    // The internal address is not what the link is built from.
    expect(link).not.toContain("catenary-secret");
  });

  test("unconfigured, incidents are still listed and the channel says it is not configured", async () => {
    await down("svc-a", 5);
    const { body } = await alertsOf(running, {});
    expect(body.channels.catenary).toEqual({ kind: "not_configured" });
    expect(body.incidents).toHaveLength(1);
    expect(body.incidents[0]!.events[0]!.post).toMatchObject({ kind: "owed", failures: 0 });
  });

  test("a signal this build does not know is passed through as stored", async () => {
    await down("svc-a", 5);
    await db.execute(sql`UPDATE incidents SET signal = 'from-the-future'`);
    const { body } = await alertsOf();
    expect(body.incidents[0]!.signal).toBe("from-the-future");
  });

  test("a failed read is a bare 503", async () => {
    const broken = createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: database.ping,
      collectors: noCollectors,
      overview: createOverview({
        db,
        collectors: noCollectors,
        targets: [],
        mounts: [],
        practices: noPractices,
        evals: noEvals,
        alerts: async () => {
          throw new Error("secret detail");
        },
      }),
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: async () => {
        throw new Error("secret detail");
      },
      access: ACCESS,
    });
    const res = await broken.request("/api/alerts", { headers: ASSERTION });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"error":"alerts unavailable"}');
  });
});

describe("the Overview's open-alerts tile", () => {
  test("a measured 0 while the evaluator is running and nothing is open", async () => {
    const o = await overviewOf();
    expect(o.kpis.openAlerts).toMatchObject({ kind: "value", value: { open: 0 }, stale: false });
    expect(o.kpis.mtta.kind).toBe("not_wired");
  });

  test("counts the open incidents", async () => {
    await down("svc-a", 5);
    await down("svc-b", 5);
    const o = await overviewOf();
    expect(o.kpis.openAlerts).toMatchObject({ kind: "value", value: { open: 2 } });
  });

  test("unavailable, never 0, when the evaluator has not succeeded recently", async () => {
    await down("svc-a", 5);
    const never = [task("alerts-evaluate", { run: "never" }), task("alerts-post")];
    const failed = [task("alerts-evaluate", { run: "error" }), task("alerts-post")];
    const stale = [task("alerts-evaluate", { stale: true }), task("alerts-post")];
    for (const [statuses, reason] of [
      [never, "collector_not_run"],
      [failed, "collector_error"],
      [stale, "collector_stale"],
    ] as const) {
      const o = await overviewOf(statuses);
      expect(o.kpis.openAlerts).toMatchObject({ kind: "unavailable", reason });
      expect(JSON.stringify(o.kpis.openAlerts)).not.toMatch(/"open"/);
    }
  });

  test("unavailable when the incident log cannot be read", async () => {
    const collectors = { ...noCollectors, list: async () => running };
    const overview = createOverview({
      db,
      collectors,
      targets: [],
      mounts: [],
      practices: noPractices,
      evals: noEvals,
      alerts: async () => {
        throw new Error("down");
      },
      cacheTtlMs: 0,
    });
    const o = await overview("prod");
    expect(o.kpis.openAlerts).toMatchObject({ kind: "unavailable", reason: "source_unreadable" });
  });
});
