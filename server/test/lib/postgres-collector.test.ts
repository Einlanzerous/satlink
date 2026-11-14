import { describe, expect, test } from "bun:test";
import {
  ACTIVITY_SQL,
  HIDDEN_ROWS_REASON,
  NOT_MONITOR_REASON,
  createPostgresCollector,
  readActivity,
  toResult,
  type ActivityRow,
} from "../../src/collector/collectors/postgres/index";
import { buildCollectors } from "../../src/collector/registry";
import { parseEnv } from "../../src/env";
import { ACCESS_ENV } from "../access-fixture";

const TS = new Date("2026-06-01T12:00:00Z");
const row = (
  datname: string,
  connections: number,
  over: Partial<ActivityRow> = {},
): ActivityRow => ({
  datname,
  connections,
  nonIdle: 0,
  canSeeAll: true,
  hiddenRows: 0,
  maxConnections: 100,
  ...over,
});
const ctx = { signal: new AbortController().signal };

describe("the activity query", () => {
  test.each(["query", "usename", "client_addr", "client_hostname", "application_name"])(
    "does not mention %s",
    (column) => {
      expect(ACTIVITY_SQL).not.toMatch(new RegExp(`\\b${column}\\b`, "i"));
    },
  );

  test("selects aggregates and the role check, nothing per-session", () => {
    expect(ACTIVITY_SQL).toMatch(/count\(a\.pid\)/);
    // Only client backends are connections someone opened; this pins the filter, since
    // dropping it would otherwise break no other unit test.
    expect(ACTIVITY_SQL).toMatch(/a\.backend_type = 'client backend'/);
    // Visibility follows INHERITED privileges, so membership ('member') is the wrong test.
    expect(ACTIVITY_SQL).toMatch(/pg_has_role\(current_user, 'pg_read_all_stats', 'usage'\)/);
    expect(ACTIVITY_SQL).not.toMatch(/'member'/);
    expect(ACTIVITY_SQL).toMatch(/GROUP BY d\.datname/);
  });
});

describe("toResult", () => {
  test("one pair per database plus the server limit, and a real 0 is kept", () => {
    const r = toResult([row("app", 7, { nonIdle: 2 }), row("quiet", 0)], TS);
    expect(r).toEqual({
      samples: [
        { subject: "pg", metric: "pg_max_connections", ts: TS, value: 100 },
        { subject: "pg:app", metric: "pg_connections", ts: TS, value: 7 },
        { subject: "pg:app", metric: "pg_connections_non_idle", ts: TS, value: 2 },
        { subject: "pg:quiet", metric: "pg_connections", ts: TS, value: 0 },
        { subject: "pg:quiet", metric: "pg_connections_non_idle", ts: TS, value: 0 },
      ],
    });
  });

  test("a role outside pg_monitor is unavailable, never an undercount", () => {
    expect(toResult([row("app", 1, { canSeeAll: false })], TS)).toEqual({
      unavailable: NOT_MONITOR_REASON,
    });
    expect(toResult([row("a", 1), row("b", 1, { canSeeAll: false })], TS)).toEqual({
      unavailable: NOT_MONITOR_REASON,
    });
  });

  test("hidden rows seen by the same query are unavailable even when the role check passed", () => {
    expect(toResult([row("app", 0, { hiddenRows: 3 })], TS)).toEqual({
      unavailable: HIDDEN_ROWS_REASON,
    });
  });

  test("no rows is unavailable, not an empty or zero batch", () => {
    expect(toResult([], TS)).toHaveProperty("unavailable");
  });
});

describe("the collector", () => {
  test("PG_MONITOR_URL unset is unavailable with a reason and never reads", async () => {
    let reads = 0;
    const c = createPostgresCollector({
      url: undefined,
      read: async () => {
        reads++;
        return [];
      },
    });
    const r = await c.collect(ctx);
    expect(r).toEqual({ unavailable: expect.stringContaining("PG_MONITOR_URL is not set") });
    expect(reads).toBe(0);
  });

  test("a failed read propagates (an error run), it is not turned into a 0", async () => {
    const c = createPostgresCollector({
      url: "postgres://x@h/db",
      read: async () => {
        throw new Error("boom");
      },
    });
    await expect(c.collect(ctx)).rejects.toThrow("boom");
  });

  test("a successful read becomes samples stamped with the injected clock", async () => {
    const c = createPostgresCollector({
      url: "postgres://x@h/db",
      read: async () => [row("app", 3)],
      now: () => TS,
    });
    const r = await c.collect(ctx);
    expect("samples" in r && r.samples.every((s) => s.ts === TS)).toBe(true);
  });

  test("is registered at 60 s, and unset config still registers it", () => {
    const env = parseEnv({
      ...ACCESS_ENV,
      DATABASE_URL: "postgres://u@db:5432/satlink",
      PG_MONITOR_URL: "",
    });
    const list = buildCollectors({ env, db: {} as never });
    expect(list.map((c) => [c.name, c.intervalMs])).toContainEqual(["postgres", 60_000]);
  });
});

describe("readActivity against a server that accepts and never answers", () => {
  test("hits its deadline and rejects without echoing the URL", async () => {
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    try {
      const url = `postgres://mon:hunter2secret@127.0.0.1:${server.port}/db`;
      const started = Date.now();
      const err = await readActivity(url, 300).then(
        () => null,
        (e: Error) => e,
      );
      expect(err?.message).toMatch(/timed out after 300ms/);
      expect(err?.message).not.toContain("hunter2secret");
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      server.stop(true);
    }
  });
});

describe("a malformed URL", () => {
  test("is an error run whose message does not echo it", async () => {
    const err = await readActivity("postgres://u:topsecret@[bad/db", 300).then(
      () => null,
      (e: Error) => e,
    );
    expect(err?.message).toMatch(/PG_MONITOR_URL/);
    expect(err?.message).not.toContain("topsecret");
  });
});

describe("PG_MONITOR_URL", () => {
  test("blank is unset, a URL is kept, junk fails boot", () => {
    const base = { DATABASE_URL: "postgres://u@db:5432/satlink" };
    expect(
      parseEnv({ ...ACCESS_ENV, ...base, PG_MONITOR_URL: " " }).PG_MONITOR_URL,
    ).toBeUndefined();
    expect(
      parseEnv({ ...ACCESS_ENV, ...base, PG_MONITOR_URL: "postgres://m@db:5432/postgres" })
        .PG_MONITOR_URL,
    ).toBe("postgres://m@db:5432/postgres");
    expect(() => parseEnv({ ...ACCESS_ENV, ...base, PG_MONITOR_URL: "nope" })).toThrow(
      /PG_MONITOR_URL/,
    );
  });
});
