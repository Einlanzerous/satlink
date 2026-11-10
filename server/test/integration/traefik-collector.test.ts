import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import {
  LAG_SUBJECT,
  traefikCollector,
  TRAEFIK_COLLECTOR,
} from "../../src/collector/collectors/traefik";
import { dbRollupStore } from "../../src/collector/collectors/traefik/state";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { recordRun } from "../../src/store/runs";
import { insertSamples } from "../../src/store/samples";
import { clock } from "../../src/store/types";

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

const realNow = clock.now;
let dir: string;
beforeAll(() => runMigrations(url));
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs, collector_state restart identity`;
  dir = mkdtempSync(join(tmpdir(), "satlink-traefik-int-"));
});
afterEach(() => {
  clock.now = realNow;
  rmSync(dir, { recursive: true, force: true });
});
afterAll(async () => {
  await sql.end();
  await database.shutdown();
});

const T0 = Date.parse("2026-11-09T12:00:00Z");
const MIN = 60_000;

function log(from: number, to: number): string {
  let text = "";
  for (let t = 0; t < to; t += 7) {
    if (t < from) continue;
    const o = {
      DownstreamStatus: t % 41 === 0 ? 503 : t % 119 === 0 ? 0 : 200,
      Duration: (((t * 13) % 97) + 1) * 1e6,
      RouterName: ["a@file", "b@file", "c@file"][(t / 7) % 3],
      time: new Date(T0 + t * 1000).toISOString().replace(".000Z", "Z"),
    };
    text += JSON.stringify(o) + "\n";
  }
  return text;
}

/** What the scheduler does with a collector: collect, write, record the run. */
async function tick(c: ReturnType<typeof traefikCollector>): Promise<number> {
  const startedAt = new Date();
  const r = await c.collect({ signal: new AbortController().signal });
  if ("unavailable" in r) throw new Error(r.unavailable);
  const done = await insertSamples(db, r.samples);
  await recordRun(db, {
    collector: TRAEFIK_COLLECTOR,
    startedAt,
    finishedAt: new Date(),
    status: "ok",
    samplesWritten: done.inserted,
  });
  return done.inserted;
}

const fresh = (opts: Partial<Parameters<typeof traefikCollector>[0]> = {}) =>
  traefikCollector({
    path: join(dir, "access.log"),
    store: dbRollupStore(db, TRAEFIK_COLLECTOR, clock.now),
    ...opts,
  });

/** The lag series is a property of when each run happened, not of the log. */
async function table() {
  return sql<{ subject: string; metric: string; ts: Date; value: number }[]>`
    select subject, metric, ts, value from samples where subject <> ${LAG_SUBJECT} order by subject, metric, ts`;
}

describe("collector_state", () => {
  test("persists a position across collector instances (a restart) and upserts", async () => {
    writeFileSync(join(dir, "access.log"), log(0, 20 * 60));
    clock.now = () => new Date(T0 + 30 * MIN);
    await tick(fresh({ maxParseBytes: 4096 }));
    expect(await sql`select 1 from collector_state`).toHaveLength(0); // not committed until confirmed
    const a = fresh({ maxParseBytes: 4096 });
    await tick(a); // loads nothing, rebuilds the same chunk, writes it again (ignored)
    await tick(a); // confirms the previous run: the state lands
    const rows = await sql<{ value: { lastCompleteMinute: number | null } }[]>`
      select value from collector_state where collector = ${TRAEFIK_COLLECTOR}`;
    expect(rows).toHaveLength(1);
    const first = rows[0]!.value.lastCompleteMinute;
    expect(first).not.toBeNull();
    // a brand new instance resumes from the stored position, not from the file's start
    const b = fresh({ maxParseBytes: 4096 });
    await tick(b);
    await tick(b);
    const [after] = await sql<{ value: { lastCompleteMinute: number } }[]>`
      select value from collector_state where collector = ${TRAEFIK_COLLECTOR}`;
    expect(after!.value.lastCompleteMinute).toBeGreaterThan(first!);
    expect(await sql`select 1 from collector_state`).toHaveLength(1);
  });

  test("an unreadable stored value is ignored, not trusted", async () => {
    await sql`insert into collector_state values (${TRAEFIK_COLLECTOR}, 'access-log-position', '{"x":1}', now())`;
    expect(await dbRollupStore(db, TRAEFIK_COLLECTOR, clock.now).load()).toBeNull();
  });

  test("an error run is not a confirmed write", async () => {
    const store = dbRollupStore(db, TRAEFIK_COLLECTOR, clock.now);
    const since = new Date();
    await recordRun(db, {
      collector: TRAEFIK_COLLECTOR,
      startedAt: since,
      finishedAt: new Date(since.getTime() + 1),
      status: "error",
      reason: "boom",
    });
    expect(await store.wroteSince(since)).toBe(false);
  });
});

describe("a resumed run", () => {
  test("produces the same samples as a single pass", async () => {
    writeFileSync(join(dir, "access.log"), log(0, 40 * 60));
    clock.now = () => new Date(T0 + 50 * MIN);

    const single = fresh();
    await tick(single);
    const expected = await table();
    expect(expected.length).toBeGreaterThan(100);

    await sql`truncate samples, collector_state, collector_runs`;
    // small chunks, and a new instance every few runs, as restarts would be
    let c = fresh({ maxParseBytes: 4096, maxScanBytes: 8192 });
    for (let i = 0; i < 40; i++) {
      if (i % 5 === 4) c = fresh({ maxParseBytes: 4096, maxScanBytes: 8192 });
      await tick(c);
    }
    expect(await table()).toEqual(expected);
  });
});
