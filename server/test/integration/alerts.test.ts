import { PROBE_METRIC, PROBE_STATE_CODES } from "@satlink/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import { dbAlertStore } from "../../src/alerts/store";
import { createAlertTask } from "../../src/alerts/task";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { insertSamples } from "../../src/store/samples";

const url = process.env.DATABASE_URL_TEST!;
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;
const wipe = () => db.execute(sql`TRUNCATE samples, alert_state`);

// A stand-in Catenary that dedups on client_id, as the real one does.
const messages = new Map<string, string>();
let status = 200;
const catenary = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (status !== 200) return new Response(null, { status });
    if (new URL(req.url).pathname === "/conversations/direct") {
      return Response.json({ id: "6f1c2f64-1f0f-4c1e-9b5d-0a1b2c3d4e5f" });
    }
    const body = (await req.json()) as { client_id: string; text: string };
    messages.set(body.client_id, body.text);
    return Response.json({});
  },
});

beforeAll(async () => {
  await runMigrations(url);
});
beforeEach(async () => {
  await wipe();
  messages.clear();
  status = 200;
});
afterAll(async () => {
  await wipe();
  await catenary.stop(true);
  await database.shutdown();
});

/** A new task each time, as after a restart: everything it knows is in the database. */
const run = () =>
  createAlertTask({
    env: {
      CATENARY_URL: `http://127.0.0.1:${catenary.port}`,
      SATLINK_CATENARY_BOT_TOKEN: "test-token",
      CATENARY_ALERT_HANDLE: "someone",
    },
    store: dbAlertStore(db),
  }).run(new AbortController().signal);

/** Probe samples ending now, one a minute, oldest first. */
async function probe(subject: string, ...values: number[]) {
  const now = Date.now();
  await db.execute(sql`DELETE FROM samples WHERE subject = ${subject}`);
  await insertSamples(
    db,
    values.map((value, i) => ({
      subject,
      metric: PROBE_METRIC.state,
      ts: new Date(now - (values.length - 1 - i) * 60_000),
      value,
    })),
  );
}

const { healthy: UP, unreachable: GONE } = PROBE_STATE_CODES;

describe("alerts over the real store", () => {
  test("down posts once, recovery posts once, across restarts and a Catenary outage", async () => {
    await probe("lyceum", GONE, GONE, GONE);
    status = 503;
    await expect(run()).rejects.toThrow("HTTP 503");
    status = 200;
    expect(await run()).toMatchObject({ status: "ok", note: "1 posted" });
    expect(await run()).toEqual({ status: "ok", samplesWritten: 0 });
    expect([...messages.values()]).toEqual([expect.stringMatching(/^DOWN: lyceum /)]);

    await probe("lyceum", UP, UP);
    await run();
    await run();
    expect([...messages.values()][1]).toMatch(/^RECOVERED: lyceum /);
    expect(messages.size).toBe(2);
  });

  test("an unwatched service never posts", async () => {
    await probe("argosy-dev", GONE, GONE, GONE);
    expect(await run()).toEqual({ status: "ok", samplesWritten: 0 });
    expect(messages.size).toBe(0);
  });
});
