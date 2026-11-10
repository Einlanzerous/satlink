import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { collectorTask } from "../../src/collector/run";
import {
  HIDDEN_ROWS_REASON,
  NOT_MONITOR_REASON,
  createPostgresCollector,
} from "../../src/collector/collectors/postgres/index";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { insertSamples, latestSample } from "../../src/store/samples";

// Everything here happens on the throwaway server DATABASE_URL_TEST points at (the guard
// has already refused anything not named *_test). Roles are cluster-wide, so they carry a
// unique suffix and are dropped afterwards.
const adminUrl = process.env.DATABASE_URL_TEST!;
const admin = postgres(adminUrl, { max: 1 });
const database = createDatabase(adminUrl, { pingTimeoutMs: 2000 });

const suffix = Math.random().toString(36).slice(2, 8);
const MON = `sat23_mon_${suffix}`;
const PLAIN = `sat23_plain_${suffix}`;
const NOINH = `sat23_noinherit_${suffix}`;
const STATS_ONLY = `sat23_stats_${suffix}`;
const PARENT = `sat23_parent_${suffix}`;
const CHILD = `sat23_child_${suffix}`;
const BUSY_DB = `sat23_busy_${suffix}_test`;
const IDLE_DB = `sat23_idle_${suffix}_test`;
const PW = "pw-" + suffix;

const urlFor = (user: string, dbname?: string) => {
  const u = new URL(adminUrl);
  u.username = user;
  u.password = PW;
  if (dbname) u.pathname = `/${dbname}`;
  return u.toString();
};
const adminDbName = new URL(adminUrl).pathname.slice(1);
const busyUrl = () => {
  const u = new URL(adminUrl);
  u.pathname = `/${BUSY_DB}`;
  return u.toString();
};
const monitorUrl = urlFor(MON);
const sessionsOf = async (role: string) => {
  const [r] = await admin<{ n: number }[]>`
    select count(*)::int as n from pg_stat_activity where usename = ${role}`;
  return r!.n;
};

const held: postgres.Sql[] = [];

beforeAll(async () => {
  await runMigrations(adminUrl);
  await admin.unsafe(`create role ${MON} login password '${PW}'`);
  await admin.unsafe(`grant pg_monitor to ${MON}`);
  await admin.unsafe(`create role ${PLAIN} login password '${PW}'`);
  // The role shapes pg_has_role(..., 'member') cannot tell apart from a working monitor.
  await admin.unsafe(`create role ${NOINH} login noinherit password '${PW}' in role pg_monitor`);
  await admin.unsafe(`create role ${STATS_ONLY} login password '${PW}' in role pg_read_all_stats`);
  await admin.unsafe(`create role ${PARENT} nologin in role pg_monitor`);
  await admin.unsafe(`create role ${CHILD} login password '${PW}' in role ${PARENT}`);
  await admin.unsafe(`create database ${BUSY_DB}`);
  await admin.unsafe(`create database ${IDLE_DB}`);
  await admin`create table if not exists sat23_secret (v int)`;
  await admin`insert into sat23_secret values (42)`;
  // Exactly three live sessions on the busy database, held open for the whole file.
  const busy = postgres(busyUrl(), { max: 3 });
  held.push(busy);
  await Promise.all([1, 2, 3].map(() => busy`select pg_sleep(0.3)`));
});

afterAll(async () => {
  await Promise.all(held.map((h) => h.end({ timeout: 2 })));
  await admin`drop table if exists sat23_secret`;
  await admin.unsafe(`drop database if exists ${BUSY_DB} with (force)`);
  await admin.unsafe(`drop database if exists ${IDLE_DB} with (force)`);
  await admin.unsafe(`drop role if exists ${MON}`);
  for (const r of [PLAIN, NOINH, STATS_ONLY, CHILD, PARENT]) {
    await admin.unsafe(`drop role if exists ${r}`);
  }
  await admin.end();
  await database.shutdown();
});

const ctx = { signal: new AbortController().signal };
const collect = (url: string | undefined) => createPostgresCollector({ url }).collect(ctx);
const valueOf = (r: Awaited<ReturnType<typeof collect>>, subject: string, metric: string) => {
  if (!("samples" in r)) throw new Error("expected samples, got " + JSON.stringify(r));
  return r.samples.find((s) => s.subject === subject && s.metric === metric)?.value;
};

describe("postgres connection sampler", () => {
  test("the monitor role reads known counts, a real 0, and the server limit", async () => {
    const r = await collect(monitorUrl);
    expect(valueOf(r, `pg:${BUSY_DB}`, "pg_connections")).toBe(3);
    expect(valueOf(r, `pg:${IDLE_DB}`, "pg_connections")).toBe(0);
    expect(valueOf(r, `pg:${IDLE_DB}`, "pg_connections_non_idle")).toBe(0);
    // The sampler's own session is on its login database and is counted.
    expect(valueOf(r, `pg:${adminDbName}`, "pg_connections")).toBeGreaterThanOrEqual(1);
    const [m] = await admin<{ max_connections: string }[]>`show max_connections`;
    expect(valueOf(r, "pg", "pg_max_connections")).toBe(Number(m!.max_connections));
  });

  test("samples are written through the runtime and read back", async () => {
    const written: number[] = [];
    const task = collectorTask(createPostgresCollector({ url: monitorUrl }), {
      insertSamples: async (batch) => {
        const done = await insertSamples(database.db, batch);
        written.push(done.inserted);
        return done;
      },
      onTouched: () => {},
    });
    const outcome = await task.run(new AbortController().signal);
    expect(outcome).toMatchObject({ status: "ok" });
    expect(written[0]).toBeGreaterThan(0);
    const stored = await latestSample(database.db, `pg:${BUSY_DB}`, "pg_connections");
    expect(stored?.value).toBe(3);
  });

  test("the monitor role cannot read table data", async () => {
    const mon = postgres(monitorUrl, { max: 1 });
    try {
      await expect(mon`select v from sat23_secret`).rejects.toMatchObject({ code: "42501" });
    } finally {
      await mon.end({ timeout: 2 });
    }
    // Control: the admin reads it, so the refusal above is the role and not a missing table.
    expect((await admin`select v from sat23_secret`)[0]?.v).toBe(42);
  });

  // The matrix a membership check gets wrong: NOINHERIT passes it and sees hidden rows (a
  // false 0 against a real 3), a pg_read_all_stats-only role fails it and sees everything.
  test.each([
    ["plain role", PLAIN, "unavailable"],
    ["NOINHERIT member of pg_monitor", NOINH, "unavailable"],
    ["only pg_read_all_stats", STATS_ONLY, "counts"],
    ["pg_monitor inherited through a parent role", CHILD, "counts"],
    ["pg_monitor itself", MON, "counts"],
  ] as const)("role matrix: %s", async (_name, role, expected) => {
    const r = await collect(urlFor(role));
    if (expected === "unavailable") {
      expect(r).toEqual({ unavailable: NOT_MONITOR_REASON });
    } else {
      expect(valueOf(r, `pg:${BUSY_DB}`, "pg_connections")).toBe(3);
    }
  });

  test("a superuser sees every session and gets counts", async () => {
    expect(valueOf(await collect(adminUrl), `pg:${BUSY_DB}`, "pg_connections")).toBe(3);
  });

  test("the hidden-rows premise: a plain role's own view of client backends has sessions it cannot inspect", async () => {
    const plain = postgres(urlFor(PLAIN), { max: 1 });
    try {
      const [h] = await plain<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity
        where backend_type is null and datid is not null`;
      expect(h!.n).toBeGreaterThan(0);
    } finally {
      await plain.end({ timeout: 2 });
    }
  });

  test("the hidden-rows guard stands alone: refused when the role check is bypassed", async () => {
    // Same SQL, but the role check forced true, as a lying or mis-specified check would
    // return it. The plain role still sees hidden rows, and the result must be refused.
    const { ACTIVITY_SQL, toResult } =
      await import("../../src/collector/collectors/postgres/index");
    const forced = ACTIVITY_SQL.replace(
      /pg_has_role\(current_user, 'pg_read_all_stats', 'usage'\)/,
      "true",
    );
    expect(forced).not.toBe(ACTIVITY_SQL);
    const plain = postgres(urlFor(PLAIN), { max: 1 });
    try {
      const rows = await plain.unsafe(forced);
      const result = toResult(
        rows.map((r) => ({
          datname: r.datname,
          connections: r.connections,
          nonIdle: r.non_idle,
          canSeeAll: r.can_see_all,
          hiddenRows: r.hidden_rows,
          maxConnections: r.max_connections,
        })),
        new Date(),
      );
      expect(result).toEqual({ unavailable: HIDDEN_ROWS_REASON });
    } finally {
      await plain.end({ timeout: 2 });
    }
  });

  test("a non-client backend on a database is not counted as a connection", async () => {
    // A walsender attached to the busy database has a non-null datid, so only the
    // backend_type filter keeps it out of the count.
    const walsender = postgres(busyUrl(), {
      max: 1,
      fetch_types: false,
      connection: { replication: "database" },
    });
    try {
      await walsender.unsafe("IDENTIFY_SYSTEM").simple();
      const [w] = await admin<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity
        where backend_type = 'walsender' and datname = ${BUSY_DB}`;
      expect(w!.n).toBe(1);
      expect(valueOf(await collect(monitorUrl), `pg:${BUSY_DB}`, "pg_connections")).toBe(3);
    } finally {
      await walsender.end({ timeout: 2 });
    }
  });

  test("an unreachable server is an error, not unavailable and not a 0", async () => {
    // Port 1 on loopback refuses (or black-holes); either way the read must reject.
    const bad = createPostgresCollector({ url: `postgres://m:x@127.0.0.1:1/db` });
    await expect(bad.collect(ctx)).rejects.toThrow(/postgres sampler/);
  });

  test("repeated runs leave no sessions behind", async () => {
    const before = await sessionsOf(MON);
    for (let i = 0; i < 5; i++) await collect(monitorUrl);
    // The server reaps a closed client's backend asynchronously.
    await Bun.sleep(300);
    expect(before).toBe(0);
    expect(await sessionsOf(MON)).toBe(before);
  });
});
