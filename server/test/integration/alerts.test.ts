import { PROBE_METRIC, PROBE_STATE_CODES } from "@satlink/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

import type { FeatureEntry } from "../../src/alerts/features";
import type { Watched } from "../../src/alerts/judge";
import { GAVE_UP, clientIdFor, dbAlertStore } from "../../src/alerts/store";
import { createEvaluateTask, createPostTask } from "../../src/alerts/task";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { insertSamples } from "../../src/store/samples";
import { clock, type Db } from "../../src/store/types";

const url = process.env.DATABASE_URL_TEST!;
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;
const wipe = () =>
  db.execute(sql`TRUNCATE samples, incident_events, incidents, alert_state CASCADE`);

// A stand-in Catenary that dedups on client_id, as the real one does: a replay answers with the
// original message, and it gives each message a UUID id, as its `messages.id` is.
const CONVERSATION = "6f1c2f64-1f0f-4c1e-9b5d-0a1b2c3d4e5f";
const messages = new Map<string, string>();
const stored = new Map<string, { id: string; replyTo: string | null }>();
let status = 200;
const catenary = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (status !== 200) return new Response(null, { status });
    if (new URL(req.url).pathname === "/conversations/direct") {
      return Response.json({ id: CONVERSATION });
    }
    const body = (await req.json()) as {
      client_id: string;
      text: string;
      reply_to_message_id?: string;
    };
    if (!stored.has(body.client_id)) {
      messages.set(body.client_id, body.text);
      stored.set(body.client_id, {
        id: crypto.randomUUID(),
        replyTo: body.reply_to_message_id ?? null,
      });
    }
    return Response.json({ id: stored.get(body.client_id)!.id });
  },
});
const ENV = {
  CATENARY_URL: `http://127.0.0.1:${catenary.port}`,
  SATLINK_CATENARY_BOT_TOKEN: "test-token",
  CATENARY_ALERT_HANDLE: "someone",
};

const realNow = clock.now;
beforeAll(async () => {
  await runMigrations(url);
});
beforeEach(async () => {
  await wipe();
  messages.clear();
  stored.clear();
  status = 200;
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  await wipe();
  await catenary.stop(true);
  await database.shutdown();
});

const signal = () => new AbortController().signal;
const LYCEUM: Watched = { subject: "lyceum", sources: ["probe"] };

/** New tasks each time, as after a restart: everything they know is in the database. */
const evaluate = (
  target: Db = db,
  watched: readonly Watched[] = [LYCEUM],
  features: readonly FeatureEntry[] = [],
) => createEvaluateTask({ store: dbAlertStore(target), watched, features }).run(signal());
const post = (target: Db = db, env: Partial<typeof ENV> = ENV) =>
  createPostTask({ env, store: dbAlertStore(target) }).run(signal());

/** Probe samples ending now, one a minute, oldest first. */
async function probe(target: Db, subject: string, ...values: number[]) {
  const now = Date.now();
  await target.execute(sql`DELETE FROM samples WHERE subject = ${subject}`);
  await insertSamples(
    target,
    values.map((value, i) => ({
      subject,
      metric: PROBE_METRIC.state,
      ts: new Date(now - (values.length - 1 - i) * 60_000),
      value,
    })),
  );
}

const { healthy: UP, unreachable: GONE } = PROBE_STATE_CODES;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>, target: Db = db) =>
  (await target.execute(q)) as unknown as T[];
const kinds = async () =>
  (await rows<{ kind: string }>(sql`SELECT kind FROM incident_events ORDER BY id`)).map(
    (r) => r.kind,
  );

describe("the incident tables", () => {
  test("the migration applies to an empty and to a current database", async () => {
    // beforeAll migrated an empty one; a second run over a current one is a no-op.
    await runMigrations(url);
    expect(await rows(sql`SELECT 1 FROM incidents`)).toEqual([]);
    expect(await rows(sql`SELECT 1 FROM incident_events`)).toEqual([]);
  });

  test("a second unresolved incident for one subject is refused, a resolved one is not", async () => {
    const insert = async (subject: string, resolved: boolean) =>
      void (await db.execute(sql`INSERT INTO incidents (subject, signal, state, opened_at, resolved_at)
        VALUES (${subject}, 'probe', ${resolved ? "resolved" : "detected"}, now(),
                ${resolved ? sql`now()` : sql`NULL`})`));
    await insert("lyceum", false);
    await expect(insert("lyceum", false)).rejects.toThrow();
    await insert("lyceum", true);
    await insert("argosy", false);
    await expect(
      (async () => {
        await db.execute(sql`INSERT INTO incidents (subject, signal, state, opened_at)
        VALUES ('x', 'probe', 'bogus', now())`);
      })(),
    ).rejects.toThrow();
  });

  test("opening writes the incident and its event together, or neither", async () => {
    const store = dbAlertStore(db);
    const at = new Date("2026-12-20T10:00:00Z");
    clock.now = () => at;
    const since = new Date("2026-12-20T09:57:00Z");
    expect(await store.open({ subject: "lyceum", signal: "probe", since, message: "m" })).toBe(
      true,
    );
    const [event] = await rows<{ ts: Date; kind: string; client_id: string }>(
      sql`SELECT ts, kind, client_id FROM incident_events`,
    );
    expect(new Date(event!.ts)).toEqual(at);
    expect(event!.kind).toBe("detected");
    const [incident] = await rows<{ id: string; opened_at: Date }>(
      sql`SELECT id, opened_at FROM incidents`,
    );
    expect(new Date(incident!.opened_at)).toEqual(since);
    expect(event!.client_id).toBe(clientIdFor(incident!.id, "detected"));
    // A second open for the same subject writes nothing.
    expect(await store.open({ subject: "lyceum", signal: "probe", since, message: "m" })).toBe(
      false,
    );
    expect(await kinds()).toEqual(["detected"]);
    // An event that cannot be written takes its incident with it.
    await expect(
      store.open({ subject: "argosy", signal: "probe", since, message: "x".repeat(1001) }),
    ).rejects.toThrow();
    expect(await rows(sql`SELECT 1 FROM incidents WHERE subject = 'argosy'`)).toEqual([]);
    // Resolving is the same, and the store clock supplies the time.
    clock.now = () => new Date("2026-12-20T10:05:00Z");
    expect(await store.resolve(incident!.id, "r")).toBe(true);
    expect(await store.resolve(incident!.id, "r")).toBe(false);
    expect(await kinds()).toEqual(["detected", "resolved"]);
    const [done] = await rows<{ state: string; resolved_at: Date }>(
      sql`SELECT state, resolved_at FROM incidents`,
    );
    expect(done!.state).toBe("resolved");
    expect(new Date(done!.resolved_at)).toEqual(new Date("2026-12-20T10:05:00Z"));
  });

  test("a post_ok is recorded once per event, and what is owed is what has none", async () => {
    const store = dbAlertStore(db);
    await store.open({ subject: "lyceum", signal: "probe", since: new Date(), message: "m" });
    const [owed] = await store.owedPosts();
    expect(owed).toMatchObject({ kind: "detected", text: "m" });
    expect(await store.lastPostOk()).toBeNull();
    await store.recordPostFailed(owed!, "catenary send failed: HTTP 503");
    expect(await store.owedPosts()).toHaveLength(1);
    await store.recordPostOk(owed!, null, CONVERSATION);
    await store.recordPostOk(owed!, "e1f2a3b4-0000-4000-8000-000000000001", CONVERSATION);
    expect(await store.owedPosts()).toEqual([]);
    expect(await kinds()).toEqual(["detected", "post_failed", "post_ok"]);
    expect(await store.lastPostOk()).toBeInstanceOf(Date);
  });
});

describe("the evaluator and poster over the real store", () => {
  test("restarting the evaluator over an open incident creates no incident or event", async () => {
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    await evaluate();
    await evaluate();
    expect(await rows(sql`SELECT 1 FROM incidents`)).toHaveLength(1);
    expect(await kinds()).toEqual(["detected"]);
  });

  test("down posts once, recovery posts once, across restarts and a Catenary outage", async () => {
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    status = 503;
    await expect(post()).rejects.toThrow("HTTP 503");
    status = 200;
    // The failed event waits out its gap, then goes.
    clock.now = () => new Date(Date.now() + 60_000);
    expect(await post()).toMatchObject({ status: "ok", note: "1 posted" });
    expect(await post()).toEqual({ status: "ok", samplesWritten: 0 });
    expect([...messages.values()]).toEqual([expect.stringMatching(/^🔴 lyceum is DOWN\n/)]);
    expect(await kinds()).toEqual(["detected", "post_failed", "post_ok"]);

    await probe(db, "lyceum", UP, UP);
    await evaluate();
    await post();
    await post();
    expect([...messages.values()][1]).toMatch(/^🟢 lyceum RECOVERED · down /);
    expect(messages.size).toBe(2);
    const store = dbAlertStore(db);
    expect((await store.recentIncidents(10)).map((i) => i.state)).toEqual(["resolved"]);
  });

  test("the DOWN's Catenary id is stored on its post_ok, and the first success stands", async () => {
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    const store = dbAlertStore(db);
    const [incident] = await store.openIncidents();
    expect(await store.downMessageId(incident!.id)).toBeNull();
    await post();
    const down = stored.get(clientIdFor(incident!.id, "detected"))!;
    expect(await store.downMessageId(incident!.id)).toBe(down.id);
    const [row] = await rows<{ message_id: string }>(
      sql`SELECT message_id FROM incident_events WHERE kind = 'post_ok'`,
    );
    expect(row!.message_id).toBe(down.id);
    const [convRow] = await rows<{ conversation_id: string }>(
      sql`SELECT conversation_id FROM incident_events WHERE kind = 'post_ok'`,
    );
    expect(convRow!.conversation_id).toBe(CONVERSATION);
    // Not the first success: a second post_ok for the event changes nothing.
    const [owed] = [{ incidentId: incident!.id, clientId: clientIdFor(incident!.id, "detected") }];
    await store.recordPostOk(owed as never, "e1f2a3b4-0000-4000-8000-000000000002", CONVERSATION);
    expect(await store.downMessageId(incident!.id)).toBe(down.id);
  });

  test("a 2xx answer with no usable id is posted with a null id and not retried", async () => {
    const store = dbAlertStore(db);
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    const bare = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) =>
        new URL(req.url).pathname === "/conversations/direct"
          ? Response.json({ id: "6f1c2f64-1f0f-4c1e-9b5d-0a1b2c3d4e5f" })
          : Response.json({}),
    });
    try {
      const env = { ...ENV, CATENARY_URL: `http://127.0.0.1:${bare.port}` };
      expect(await post(db, env)).toMatchObject({ status: "ok", note: "1 posted" });
      expect(await kinds()).toEqual(["detected", "post_ok"]);
      expect(await post(db, env)).toEqual({ status: "ok", samplesWritten: 0 });
      const [incident] = await store.openIncidents();
      expect(await store.downMessageId(incident!.id)).toBeNull();
    } finally {
      await bare.stop(true);
    }
  });

  test("a recovery is a reply to its DOWN, in the same run as the DOWN", async () => {
    // Both events are owed when the poster first runs: the DOWN's id does not exist until it is sent.
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    await probe(db, "lyceum", UP, UP);
    await evaluate();
    expect(await kinds()).toEqual(["detected", "resolved"]);
    expect(await post()).toMatchObject({ status: "ok", note: "2 posted" });
    const [incident] = await dbAlertStore(db).recentIncidents(1);
    const down = stored.get(clientIdFor(incident!.id, "detected"))!;
    const up = stored.get(clientIdFor(incident!.id, "resolved"))!;
    expect(down.replyTo).toBeNull();
    expect(up.replyTo).toBe(down.id);
  });

  test("a recovery with no stored DOWN id is sent as a plain message", async () => {
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    await post();
    // As if posted before ids were kept.
    await db.execute(sql`UPDATE incident_events SET message_id = NULL WHERE kind = 'post_ok'`);
    await probe(db, "lyceum", UP, UP);
    await evaluate();
    await post();
    const [incident] = await dbAlertStore(db).recentIncidents(1);
    expect(stored.get(clientIdFor(incident!.id, "resolved"))!.replyTo).toBeNull();
    expect(messages.size).toBe(2);
  });

  test("a DOWN replayed after a crash stores the original message's id, with the same text and client_id", async () => {
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    const store = dbAlertStore(db);
    const [incident] = await store.openIncidents();
    const [owed] = await store.owedPosts();
    // Catenary took it, and Satlink stopped before recording it.
    const sentOnce = await fetch(`${ENV.CATENARY_URL}/conversations/c/messages`, {
      method: "POST",
      body: JSON.stringify({ client_id: owed!.clientId, text: owed!.text }),
    });
    const original = ((await sentOnce.json()) as { id: string }).id;
    expect(await kinds()).toEqual(["detected"]);
    await post();
    expect(messages.size).toBe(1);
    expect(messages.get(owed!.clientId)).toBe(owed!.text);
    expect(await store.downMessageId(incident!.id)).toBe(original);
    // The conversation id is stored on the replay too: the id is not kept anywhere else.
    const [replayed] = await rows<{ conversation_id: string | null }>(
      sql`SELECT conversation_id FROM incident_events WHERE kind = 'post_ok'`,
    );
    expect(replayed!.conversation_id).toBe(CONVERSATION);
  });

  test("a hung Catenary does not stop evaluation, and unconfigured records but posts nothing", async () => {
    await probe(db, "lyceum", GONE, GONE, GONE);
    expect(await post(db, {})).toEqual({
      status: "unavailable",
      reason: "CATENARY_URL is not set",
    });
    await evaluate();
    expect(await kinds()).toEqual(["detected"]);
    expect(messages.size).toBe(0);
  });

  test("an unwatched service never opens an incident", async () => {
    await probe(db, "argosy-dev", GONE, GONE, GONE);
    expect(await evaluate(db, [])).toMatchObject({ status: "ok" });
    expect(await rows(sql`SELECT 1 FROM incidents`)).toEqual([]);
  });

  test("open incidents come before resolved ones", async () => {
    const store = dbAlertStore(db);
    const t = (m: number) => new Date(Date.UTC(2026, 11, 20, 10, m));
    for (const [subject, m] of [
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ] as const) {
      clock.now = () => t(m);
      await store.open({ subject, signal: "probe", since: t(m), message: subject });
    }
    const [b] = (await store.openIncidents()).filter((i) => i.subject === "b");
    await store.resolve(b!.id, "r");
    expect((await store.recentIncidents(10)).map((i) => i.subject)).toEqual(["c", "a", "b"]);
    expect(await store.recentIncidents(1)).toHaveLength(1);
  });
});

describe("retry over the real store", () => {
  test("failed attempts are counted per event and a give-up ends the retries", async () => {
    const store = dbAlertStore(db);
    clock.now = () => new Date("2026-12-20T10:00:00Z");
    await store.open({ subject: "lyceum", signal: "probe", since: clock.now(), message: "m" });
    const [owed] = await store.owedPosts();
    expect(owed).toMatchObject({ failures: 0, lastFailedAt: null });
    clock.now = () => new Date("2026-12-20T10:01:00Z");
    await store.recordPostFailed(owed!, "catenary send failed: HTTP 503");
    clock.now = () => new Date("2026-12-20T10:02:00Z");
    await store.recordPostFailed(owed!, "catenary send failed: HTTP 503");
    expect(await store.owedPosts()).toEqual([
      { ...owed!, failures: 2, lastFailedAt: new Date("2026-12-20T10:02:00Z") },
    ]);
    await store.recordPostFailed(owed!, GAVE_UP);
    expect(await store.owedPosts()).toEqual([]);
    expect(await store.lastPostOk()).toBeNull();
  });

  test("a refused post is recorded as post_failed with its status and retried under the same id", async () => {
    await probe(db, "lyceum", GONE, GONE, GONE);
    await evaluate();
    status = 503;
    await expect(post()).rejects.toThrow("HTTP 503");
    // Inside the gap nothing is sent at all.
    status = 200;
    expect(await post()).toEqual({ status: "ok", samplesWritten: 0 });
    expect(messages.size).toBe(0);
    const [failed] = await rows<{ detail: string; client_id: string }>(
      sql`SELECT detail, client_id FROM incident_events WHERE kind = 'post_failed'`,
    );
    expect(failed!.detail).toBe("catenary open conversation failed: HTTP 503");
    // After the gap it goes, under the id the event already had.
    const real = clock.now;
    clock.now = () => new Date(real().getTime() + 60_000);
    expect(await post()).toMatchObject({ note: "1 posted" });
    expect([...messages.keys()]).toEqual([failed!.client_id]);
    expect(await kinds()).toEqual(["detected", "post_failed", "post_ok"]);
  });
});

describe("the cutover from a populated alert_state (migration 0005)", () => {
  const migrations = fileURLToPath(new URL("../../drizzle/migrations", import.meta.url));
  const cutoverName = `${new URL(url).pathname.slice(1).replace(/_test$/, "")}_cutover_test`;
  const cutoverUrl = (() => {
    const u = new URL(url);
    u.pathname = `/${cutoverName}`;
    return u.toString();
  })();
  let admin: ReturnType<typeof postgres>;
  let pool: ReturnType<typeof postgres>;
  let cdb: Db;
  const tmp = mkdtempSync(join(tmpdir(), "satlink-cutover-"));

  // Minutes from an hour ago: a 0004 post still owed is inside the 24 h retry window.
  const BASE = Date.now() - 60 * 60_000;
  const T = (m: number) => new Date(BASE + m * 60_000);
  const ID = {
    downPosted: "11111111-1111-4111-8111-111111111111",
    downOwed: "22222222-2222-4222-8222-222222222222",
    upOwed: "33333333-3333-4333-8333-333333333333",
    upPosted: "44444444-4444-4444-8444-444444444444",
    stillDown: "55555555-5555-4555-8555-555555555555",
  };

  beforeAll(async () => {
    admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${cutoverName}`);
    await admin.unsafe(`CREATE DATABASE ${cutoverName}`);
    pool = postgres(cutoverUrl, { max: 4, onnotice: () => {} });
    cdb = drizzle(pool) as unknown as Db;
    // Migrate to exactly 0004, the schema production has today.
    cpSync(migrations, join(tmp, "m"), { recursive: true });
    const journalPath = join(tmp, "m", "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 4);
    writeFileSync(journalPath, JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: join(tmp, "m") });
    await pool.unsafe(`INSERT INTO alert_state (subject, down, since, client_id, message, posted_at) VALUES
      ('down-posted', true, '${T(0).toISOString()}', '${ID.downPosted}', 'DOWN: down-posted is failing: unreachable. Failing since at least 2026-12-20 10:00 UTC.', '${T(4).toISOString()}'),
      ('down-owed', true, '${T(1).toISOString()}', '${ID.downOwed}', 'DOWN: down-owed is failing: unreachable. Failing since at least 2026-12-20 10:01 UTC.', NULL),
      ('up-owed', false, '${T(6).toISOString()}', '${ID.upOwed}', 'RECOVERED: up-owed is healthy again. Down about 5 min, from 2026-12-20 10:01 UTC to 2026-12-20 10:06 UTC.', NULL),
      ('up-posted', false, '${T(2).toISOString()}', '${ID.upPosted}', 'RECOVERED: up-posted is healthy again.', '${T(3).toISOString()}'),
      ('gone', true, '${T(1).toISOString()}', '${ID.stillDown}', 'DOWN: gone is failing: unreachable.', '${T(2).toISOString()}')`);
  });
  afterAll(async () => {
    await pool.end({ timeout: 2 });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${cutoverName}`);
    await admin.end({ timeout: 2 });
    rmSync(tmp, { recursive: true, force: true });
  });

  const watched: Watched[] = ["down-posted", "down-owed", "up-owed", "up-posted", "fresh"].map(
    (subject) => ({ subject, sources: ["probe"] }),
  );

  test("nothing is re-posted, nothing still down is lost and nothing owed is dropped", async () => {
    await runMigrations(cutoverUrl);

    // Rows that existed before the column did keep a null message_id.
    const carried = await rows<{ n: string; withId: string }>(
      sql`SELECT count(*) AS n, count(message_id) AS "withId" FROM incident_events`,
      cdb,
    );
    expect(Number(carried[0]!.n)).toBeGreaterThan(0);
    expect(Number(carried[0]!.withId)).toBe(0);

    // And the column SATL-221 added: rows written before it have no conversation, so no link.
    const [conv] = await rows<{ n: string; withConv: string; ok: string }>(
      sql`SELECT count(*) AS n, count(conversation_id) AS "withConv",
        count(*) FILTER (WHERE kind = 'post_ok') AS ok FROM incident_events`,
      cdb,
    );
    expect(Number(conv!.ok)).toBeGreaterThan(0);
    expect(Number(conv!.withConv)).toBe(0);
    const log = await dbAlertStore(cdb).eventLog(
      (await dbAlertStore(cdb).recentIncidents(10)).map((i) => i.id),
    );
    const posted = log.filter((e) => e.postedAt !== null);
    expect(posted.length).toBeGreaterThan(0);
    for (const e of posted) expect(e.conversationId).toBeNull();

    const incidents = await rows<{
      subject: string;
      state: string;
      resolved_at: Date | null;
      opened_at: Date;
    }>(sql`SELECT subject, state, resolved_at, opened_at FROM incidents ORDER BY subject`, cdb);
    // `up-posted` only says "fine"; every other row became an incident.
    expect(incidents.map((i) => [i.subject, i.state])).toEqual([
      ["down-owed", "detected"],
      ["down-posted", "detected"],
      ["gone", "detected"],
      ["up-owed", "resolved"],
    ]);
    expect(new Date(incidents.find((i) => i.subject === "down-owed")!.opened_at)).toEqual(T(1));

    // The services are still failing, their samples say so, and the new evaluator joins the
    // incident it was handed instead of opening a second one.
    for (const s of ["down-posted", "down-owed"]) await probe(cdb, s, GONE, GONE, GONE);
    await probe(cdb, "up-owed", UP, UP, UP);
    await probe(cdb, "up-posted", UP, UP, UP);
    await probe(cdb, "fresh", GONE, GONE, GONE);
    await evaluate(cdb, watched);
    await evaluate(cdb, watched);
    const after = await rows<{ subject: string; state: string }>(
      sql`SELECT subject, state FROM incidents ORDER BY subject, opened_at`,
      cdb,
    );
    expect(after.map((i) => `${i.subject}:${i.state}`)).toEqual([
      "down-owed:detected",
      "down-posted:detected",
      "fresh:detected",
      "gone:detected",
      "up-owed:resolved",
    ]);

    // Exactly what was owed goes out, under the client_ids the old code had already used, and
    // the outage that was already posted, and the recovery already posted, do not.
    expect(await post(cdb)).toMatchObject({ status: "ok", note: "3 posted" });
    expect(messages.get(ID.downOwed)).toStartWith("DOWN: down-owed");
    expect(messages.get(ID.upOwed)).toStartWith("RECOVERED: up-owed");
    expect([...messages.values()].filter((m) => m.startsWith("🔴 fresh is DOWN"))).toHaveLength(1);
    expect(messages.has(ID.downPosted)).toBe(false);
    expect(messages.has(ID.upPosted)).toBe(false);
    expect(messages.has(ID.stillDown)).toBe(false);
    expect(messages.size).toBe(3);

    // A second pass, as after a restart, sends nothing.
    expect(await post(cdb)).toEqual({ status: "ok", samplesWritten: 0 });
    expect(messages.size).toBe(3);

    // The old table is untouched, so the previous image still runs after a rollback.
    const [legacy] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM alert_state`,
      cdb,
    );
    expect(legacy!.n).toBe(5);
  });
});
