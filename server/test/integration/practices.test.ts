import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  PRACTICE_SCAN_STATUSES,
  PRACTICE_STATES,
  type PracticeState,
  type PracticesResponse,
} from "@satlink/shared";
import postgres from "postgres";
import { createApp } from "../../src/app";
import {
  practicesTasks,
  RETENTION_TASK,
  SCAN_TASK,
} from "../../src/collector/collectors/practices";
import { CHECKS } from "../../src/practices/checks";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import type { GithubReader } from "../../src/practices/github";
import { createOverview } from "../../src/overview/index";
import { createPractices } from "../../src/practices";
import type { RepoEntry } from "../../src/practices/repo-scope";
import { PRACTICES } from "../../src/practices/registry";
import type { ScannedCell } from "../../src/practices/scan-repos";
import type { CheckFn } from "../../src/practices/scan";
import {
  FINE_SCANS_KEPT,
  SCAN_INTERVAL_MS,
  pruneScans,
  readDailySnapshots,
  readLatestScan,
  writeScan,
} from "../../src/practices/store";
import { clock } from "../../src/store/types";
import {
  collectorStatus,
  noOverview,
  noServices,
  noEvals,
  noBox,
  noDelivery,
  noAlerts,
} from "../support";
import { passingAccess } from "../access-fixture";

const { access: ACCESS, headers: ASSERTION } = await passingAccess();

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 2 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

beforeAll(() => runMigrations(url));
beforeEach(async () => {
  await sql`truncate practice_cells, practice_scans, collector_runs restart identity`;
});
const realNow = clock.now;
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  await sql.end();
  await database.shutdown();
});

const DAY = 86_400_000;
const T0 = new Date("2026-03-01T03:00:00Z");
const at = (days: number, hours = 0) => new Date(T0.getTime() + days * DAY + hours * 3_600_000);
const REPOS = ["alpha", "beta", "gamma"];

/** A scan's cells: every repo against every practice, `state` decided per repo and practice. */
function cellsOf(
  finishedAt: Date,
  state: (repo: string, practice: string) => PracticeState,
): ScannedCell[] {
  return REPOS.flatMap((repo) =>
    PRACTICES.map((p) => ({
      repo,
      practice: p.id,
      state: p.check.defined ? state(repo, p.id) : ("not_defined" as const),
      evidence: `evidence for ${p.id}`,
      observedAt: finishedAt,
    })),
  );
}
const allPresent = () => "present" as const;
const scanAt = (finishedAt: Date, state = allPresent as Parameters<typeof cellsOf>[1]) =>
  writeScan(db, { startedAt: finishedAt, finishedAt, cells: cellsOf(finishedAt, state) });

const count = async (table: "practice_scans" | "practice_cells") =>
  Number((await sql`select count(*)::int as n from ${sql(table)}`)[0]!.n);

describe("the atomic scan write", () => {
  test("a scan and its cells land together", async () => {
    const stored = await scanAt(at(0));
    expect(stored).toMatchObject({ status: "ok", reposTotal: 3, reposUnreadable: 0 });
    expect(await count("practice_scans")).toBe(1);
    expect(await count("practice_cells")).toBe(3 * PRACTICES.length);
  });

  test("a cell the database refuses rolls the whole scan back", async () => {
    const cells = cellsOf(at(0), allPresent);
    cells[cells.length - 1] = { ...cells.at(-1)!, state: "bogus" as PracticeState };
    await expect(writeScan(db, { startedAt: at(0), finishedAt: at(0), cells })).rejects.toThrow();
    expect(await count("practice_scans")).toBe(0);
    expect(await count("practice_cells")).toBe(0);
  });

  test("killing the connection mid-write leaves no readable partial scan", async () => {
    const victim = postgres(url, { max: 1 });
    try {
      const pid = Number((await victim`select pg_backend_pid() as pid`)[0]!.pid);
      const dying = victim.begin(async (tx) => {
        const [scan] = await tx`
          insert into practice_scans (started_at, finished_at, status, repos_total, repos_unreadable, present_cells, applicable_cells)
          values (now(), now(), 'ok', 1, 0, 1, 1) returning id`;
        await tx`insert into practice_cells (scan_id, repo, practice, state, evidence, observed_at)
          values (${scan!.id}, 'alpha', 'pr', 'present', 'e', now())`;
        // Half written, from the writer's side: its scan row and one cell exist in its own view.
        expect(await count("practice_scans")).toBe(0);
        await sql`select pg_terminate_backend(${pid})`;
        await new Promise((r) => setTimeout(r, 1500));
        await tx`insert into practice_cells (scan_id, repo, practice, state, evidence, observed_at)
          values (${scan!.id}, 'alpha', 'wiki', 'present', 'e', now())`;
      });
      await expect(dying).rejects.toThrow();
    } finally {
      await victim.end({ timeout: 1 }).catch(() => {});
    }
    expect(await count("practice_scans")).toBe(0);
    expect(await count("practice_cells")).toBe(0);
    expect(await readLatestScan(db)).toBeNull();
  });

  test("a scan with no readable cell is refused and writes nothing", async () => {
    const cells = cellsOf(at(0), () => "unreadable");
    await expect(writeScan(db, { startedAt: at(0), finishedAt: at(0), cells })).rejects.toThrow(
      /no readable cell/,
    );
    expect(await count("practice_scans")).toBe(0);
  });

  test("evidence is cut to 300 characters, and the table refuses longer", async () => {
    const cells = cellsOf(at(0), allPresent).map((c) => ({ ...c, evidence: "x".repeat(1000) }));
    await writeScan(db, { startedAt: at(0), finishedAt: at(0), cells });
    const max = await sql`select max(char_length(evidence))::int as n from practice_cells`;
    expect(max[0]!.n).toBe(300);
    await expect(
      sql`insert into practice_cells (scan_id, repo, practice, state, evidence, observed_at)
        select id, 'z', 'pr', 'present', ${"y".repeat(301)}, now() from practice_scans limit 1`,
    ).rejects.toThrow();
  });

  test("the table knows not_defined and not_implemented but no other state", async () => {
    await scanAt(at(0));
    for (const state of ["not_defined", "not_implemented"]) {
      await sql`insert into practice_cells (scan_id, repo, practice, state, evidence, observed_at)
        select id, 'z', ${state}, ${state}, 'e', now() from practice_scans limit 1`;
    }
    await expect(
      sql`insert into practice_cells (scan_id, repo, practice, state, evidence, observed_at)
        select id, 'z', 'q', 'healthy', 'e', now() from practice_scans limit 1`,
    ).rejects.toThrow();
  });
});

describe("write hardening", () => {
  test("a finish before the start (a clock stepped back) is clamped, not lost to the CHECK", async () => {
    const stored = await writeScan(db, {
      startedAt: at(0, 2),
      finishedAt: at(0, 1),
      cells: cellsOf(at(0), allPresent),
    });
    expect(stored!.finishedAt).toEqual(at(0, 2));
    expect(await count("practice_scans")).toBe(1);
  });

  test("a NUL in evidence is stripped instead of failing the whole scan", async () => {
    const cells = cellsOf(at(0), allPresent).map((c) => ({ ...c, evidence: "a\u0000b" }));
    await writeScan(db, { startedAt: at(0), finishedAt: at(0), cells });
    const rows = await sql`select distinct evidence from practice_cells`;
    expect(rows.map((r) => r.evidence)).toEqual(["ab"]);
  });

  test("a scan dated more than an hour ahead of the store clock is refused", async () => {
    const future = new Date(Date.now() + 2 * 3_600_000);
    await expect(
      writeScan(db, { startedAt: future, finishedAt: future, cells: cellsOf(future, allPresent) }),
    ).rejects.toThrow(/ahead of the store clock/);
    expect(await count("practice_scans")).toBe(0);
  });

  test("the CHECK lists are exactly the shared states and statuses: a new state needs a migration", async () => {
    const defs = await sql`
      select conname, pg_get_constraintdef(oid) as def from pg_constraint
      where conname in ('practice_cells_state', 'practice_scans_status')`;
    const quoted = (name: string) =>
      [...defs.find((d) => d.conname === name)!.def.matchAll(/'([a-z_]+)'::text/g)].map(
        (m) => m[1],
      );
    expect(quoted("practice_cells_state").sort()).toEqual([...PRACTICE_STATES].sort());
    expect(quoted("practice_scans_status").sort()).toEqual([...PRACTICE_SCAN_STATUSES].sort());
  });
});

describe("a partial scan", () => {
  test("is stored as partial with its unreadable cells as unreadable, never missing", async () => {
    const stored = await scanAt(at(0), (repo, p) =>
      repo === "beta" && p === "runner" ? "unreadable" : p === "wiki" ? "missing" : "present",
    );
    expect(stored).toMatchObject({ status: "partial", reposTotal: 3, reposUnreadable: 1 });
    const latest = await readLatestScan(db);
    const beta = latest!.cells.find((c) => c.repo === "beta" && c.practice === "runner");
    expect(beta!.state).toBe("unreadable");
    expect(latest!.cells.filter((c) => c.state === "missing")).toHaveLength(3);
  });

  test("the table refuses a status that disagrees with its counts", async () => {
    await expect(
      sql`insert into practice_scans (started_at, finished_at, status, repos_total, repos_unreadable, present_cells, applicable_cells)
        values (now(), now(), 'ok', 3, 1, 5, 6)`,
    ).rejects.toThrow();
  });

  test("is left out of the trend's daily snapshots; a complete scan of that day is used", async () => {
    await scanAt(at(0)); // ok, 03:00
    await scanAt(at(0, 10), (r, p) => (r === "alpha" && p === "pr" ? "unreadable" : "present")); // partial, later
    const snaps = await readDailySnapshots(db);
    expect(snaps).toHaveLength(1);
    expect(snaps[0]!.day).toBe("2026-03-01");
    expect(snaps[0]!.presentCells).toBe(3 * 7);
  });
});

describe("retention", () => {
  async function seedDays(days: number) {
    // two scans a day: a complete one at 03:00 and a partial one at 15:00
    for (let d = 0; d < days; d++) {
      await scanAt(at(d));
      await scanAt(at(d, 12), (r, p) => (r === "alpha" && p === "pr" ? "unreadable" : "present"));
    }
  }

  test("keeps cells for the newest scans only and one scan row per day, a complete one preferred", async () => {
    await seedDays(45);
    expect(await count("practice_scans")).toBe(90);
    const done = await pruneScans(db);
    // the newest 30 scans (15 days, both scans) in full, then one row for each of the 30 older days
    expect(await count("practice_scans")).toBe(60);
    expect(done.scansDeleted).toBe(30);
    const withCells = Number(
      (await sql`select count(distinct scan_id)::int as n from practice_cells`)[0]!.n,
    );
    expect(withCells).toBeLessThanOrEqual(FINE_SCANS_KEPT);
    // an old day keeps its complete scan, not the later partial one
    const old = await sql`select status from practice_scans where finished_at = ${at(2)}`;
    expect(old.map((r) => r.status)).toEqual(["ok"]);
    const oldPartial = await sql`select 1 from practice_scans where finished_at = ${at(2, 12)}`;
    expect(oldPartial).toHaveLength(0);
    // the daily snapshots the trend reads are all still there
    expect(await readDailySnapshots(db)).toHaveLength(45);
  });

  test("is idempotent and never touches the newest scan", async () => {
    await seedDays(3);
    await pruneScans(db);
    const again = await pruneScans(db);
    expect(again).toEqual({ scansDeleted: 0, cellsDeleted: 0 });
    expect((await readLatestScan(db))!.cells).toHaveLength(3 * PRACTICES.length);
  });

  test("the retention task runs it", async () => {
    await seedDays(20);
    const tasks = practicesTasks({ env: { PRACTICES_GITHUB_TOKEN: undefined }, db });
    const retention = tasks.find((t) => t.name === RETENTION_TASK)!;
    const out = await retention.run(new AbortController().signal);
    expect(out.status).toBe("ok");
    expect(await count("practice_scans")).toBe(35); // 30 newest scans + 5 older days
  });
});

describe("the scan task", () => {
  const repos: RepoEntry[] = REPOS.map((name) => ({ name, kind: "service", derivation: [] }));
  const reader: GithubReader = {
    readFile: async () => ({ state: "unreadable", evidence: "stub" }),
    readApi: async () => ({ state: "unreadable", evidence: "stub" }),
    readRepo: async () => ({ state: "unreadable", evidence: "stub" }),
  };
  const checks = (f: (repo: string, id: string) => PracticeState): Record<string, CheckFn> =>
    Object.fromEntries(
      Object.keys(CHECKS).map((id) => [
        id,
        (async (repo) => ({
          state: f(repo.name, id),
          evidence: "stubbed",
        })) as CheckFn,
      ]),
    );
  const scanTask = (over: Parameters<typeof practicesTasks>[0]) =>
    practicesTasks(over).find((t) => t.name === SCAN_TASK)!;
  const signal = () => new AbortController().signal;
  const withToken = { PRACTICES_GITHUB_TOKEN: "test-token-not-real" };

  test("without a token it is unavailable and writes nothing", async () => {
    const out = await scanTask({ env: { PRACTICES_GITHUB_TOKEN: undefined }, db, repos }).run(
      signal(),
    );
    expect(out).toEqual({
      status: "unavailable",
      reason: "PRACTICES_GITHUB_TOKEN is not set",
    });
    expect(await count("practice_scans")).toBe(0);
    expect(await count("practice_cells")).toBe(0);
  });

  test("a scan where every repo is unreadable is unavailable, not 21 unreadable rows", async () => {
    const out = await scanTask({
      env: withToken,
      db,
      repos,
      reader,
      checks: checks(() => "unreadable"),
    }).run(signal());
    expect(out.status).toBe("unavailable");
    expect(out.status === "unavailable" && out.reason).toMatch(/nothing stored/);
    expect(await count("practice_scans")).toBe(0);
    expect(await count("practice_cells")).toBe(0);
  });

  test("some repos unreadable: stored as partial, the unreadable cells stay unreadable", async () => {
    const out = await scanTask({
      env: withToken,
      db,
      repos,
      reader,
      checks: checks((repo) => (repo === "gamma" ? "unreadable" : "present")),
    }).run(signal());
    expect(out).toMatchObject({ status: "ok", samplesWritten: 3 * PRACTICES.length });
    const latest = await readLatestScan(db);
    expect(latest).toMatchObject({ status: "partial", reposTotal: 3, reposUnreadable: 1 });
    const gamma = latest!.cells.filter((c) => c.repo === "gamma");
    expect(gamma.filter((c) => c.state === "unreadable")).toHaveLength(7);
    expect(gamma.filter((c) => c.state === "not_defined")).toHaveLength(0);
    expect(latest!.cells.some((c) => c.state === "missing")).toBe(false);
  });

  test("a complete scan is ok, and an immediate rerun is skipped without reading", async () => {
    let reads = 0;
    const counting = checks(() => "present");
    const spy = Object.fromEntries(
      Object.entries(counting).map(([id, fn]) => [
        id,
        ((...a: Parameters<CheckFn>) => (reads++, fn(...a))) as CheckFn,
      ]),
    );
    const task = scanTask({ env: withToken, db, repos, reader, checks: spy });
    expect((await task.run(signal())).status).toBe("ok");
    expect((await readLatestScan(db))!.status).toBe("ok");
    const first = reads;
    const second = await task.run(signal());
    expect(second).toMatchObject({ status: "ok", samplesWritten: 0 });
    expect(reads).toBe(first);
    expect(await count("practice_scans")).toBe(1);
  });

  test("a scan older than half the interval is repeated", async () => {
    const task = scanTask({ env: withToken, db, repos, reader, checks: checks(() => "present") });
    clock.now = () => at(0);
    await task.run(signal());
    clock.now = () => new Date(at(0).getTime() + SCAN_INTERVAL_MS / 2 + 1);
    await task.run(signal());
    expect(await count("practice_scans")).toBe(2);
  });

  test("two concurrent runs write one scan", async () => {
    const make = () =>
      scanTask({ env: withToken, db, repos, reader, checks: checks(() => "present") });
    const [a, b] = await Promise.all([make().run(signal()), make().run(signal())]);
    expect([a.status, b.status]).toEqual(["ok", "ok"]);
    expect(await count("practice_scans")).toBe(1);
    expect(await count("practice_cells")).toBe(3 * PRACTICES.length);
  });

  test("a scan dated in the future does not block scanning, and reads as stale", async () => {
    // written by a skewed clock: raw, because writeScan refuses such a scan now
    await sql`insert into practice_scans (started_at, finished_at, status, repos_total, repos_unreadable, present_cells, applicable_cells)
      values (now() + interval '40 days', now() + interval '40 days', 'ok', 3, 0, 5, 5)`;
    const task = scanTask({ env: withToken, db, repos, reader, checks: checks(() => "present") });
    const out = await task.run(signal());
    expect(out).toMatchObject({ status: "ok", samplesWritten: 3 * PRACTICES.length });
    expect(await count("practice_scans")).toBe(2);
    const source = createPractices({
      db,
      collectors: { list: async () => [collectorStatus(SCAN_TASK)] },
      cacheTtlMs: 0,
    });
    const body = await source();
    if (body.kind !== "ok") throw new Error("expected ok");
    expect(body.scan).toMatchObject({ stale: true, datedInFuture: true });
  });

  test("a hung read ends at the scan deadline and writes nothing", async () => {
    const hung = Object.fromEntries(
      Object.keys(CHECKS).map((id) => [id, (() => new Promise(() => {})) as CheckFn]),
    );
    const task = scanTask({ env: withToken, db, repos, reader, checks: hung, scanTimeoutMs: 50 });
    await expect(task.run(signal())).rejects.toThrow(/timed out/);
    expect(await count("practice_scans")).toBe(0);
  });

  test("a result that outlived the scheduler's deadline is dropped, not written", async () => {
    const controller = new AbortController();
    const slow = checks(() => "present");
    const aborting = Object.fromEntries(
      Object.entries(slow).map(([id, fn]) => [
        id,
        (async (...a: Parameters<CheckFn>) => {
          controller.abort(new Error("deadline"));
          return fn(...a);
        }) as CheckFn,
      ]),
    );
    const task = scanTask({ env: withToken, db, repos, reader, checks: aborting });
    await expect(task.run(controller.signal)).rejects.toThrow();
    expect(await count("practice_scans")).toBe(0);
  });
});

describe("GET /api/practices", () => {
  const listing = (run: "ok" | "unavailable" | "error" | "never" | "absent") => ({
    list: async () =>
      run === "absent"
        ? []
        : [collectorStatus(SCAN_TASK, { run: run === "never" ? "never" : run })],
  });
  const appFor = (run: Parameters<typeof listing>[0] = "ok", repos = REPOS) =>
    createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: async () => true,
      collectors: {
        ...listing(run),
        summary: async () => ({ total: 0, ok: 0, unavailable: 0, error: 0, stale: 0 }),
      },
      overview: noOverview,
      services: noServices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      practices: createPractices({
        db,
        collectors: listing(run),
        repos: repos.map((name) => ({ name, kind: "service" as const })),
        cacheTtlMs: 0,
      }),
      access: ACCESS,
    });
  const get = async (app = appFor(), headers: Record<string, string> | null = ASSERTION) =>
    app.request("/api/practices", headers ? { headers } : {});

  test("is behind the gate: 403 with no assertion or a bearer instead", async () => {
    expect((await get(appFor(), null)).status).toBe(403);
    expect((await get(appFor(), { authorization: "Bearer wrong" })).status).toBe(403);
    await scanAt(at(0));
    expect(await (await get(appFor(), null)).text()).not.toContain("alpha");
  });

  test("no scan yet: unavailable with a fixed class, no matrix, no KPI, no number", async () => {
    for (const [run, reason] of [
      ["never", "no_scan_yet"],
      ["unavailable", "scanner_unavailable"],
      ["error", "scanner_error"],
    ] as const) {
      const body = (await (await get(appFor(run))).json()) as PracticesResponse;
      expect(body).toMatchObject({ kind: "unavailable", reason });
      expect(Object.keys(body).sort()).toEqual(["generatedAt", "kind", "reason"]);
    }
  });

  test("a task that is not registered is not_wired", async () => {
    expect(((await (await get(appFor("absent"))).json()) as PracticesResponse).kind).toBe(
      "not_wired",
    );
  });

  test("a stored scan: matrix, columns, KPIs and scan metadata with known answers", async () => {
    // alpha: all present. beta: PR missing. gamma: runner stale, wiki missing.
    await scanAt(at(0), (repo, p) =>
      repo === "beta" && p === "pr"
        ? "missing"
        : repo === "gamma" && p === "runner"
          ? "stale"
          : repo === "gamma" && p === "wiki"
            ? "missing"
            : "present",
    );
    clock.now = () => at(0, 1);
    const res = await get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Extract<PracticesResponse, { kind: "ok" }>;
    expect(body.kind).toBe("ok");
    expect(body.scan).toEqual({
      scannedAt: at(0).toISOString(),
      status: "ok",
      reposTotal: 3,
      reposUnreadable: 0,
      stale: false,
      datedInFuture: false,
      latestRun: "ok",
    });
    expect(body.rows.map((r) => r.repo)).toEqual(REPOS);
    expect(body.rows[1]!.cells.pr).toMatchObject({ state: "missing", evidence: "evidence for pr" });
    expect(body.columns.find((c) => c.id === "plan")).toMatchObject({
      column: "Plan doctrine",
      state: "defined",
      decidedBy: null,
      fix: { path: "REVIEW.md" },
    });
    expect(body.kpis.fullyCovered).toEqual({
      count: 1,
      of: 3,
      undetermined: 0,
      excludedColumns: [],
    });
    // pr: 1 missing (beta); wiki: 1 missing (gamma); a tie goes to the earlier column
    expect(body.kpis.biggestGap).toEqual({ kind: "gap", practice: "pr", column: "PR", repos: 1 });
    expect(body.kpis.staleCells).toBe(1);
    expect(body.kpis.unreadableCells).toBe(0);
    expect(body.kpis.coverageTrend).toEqual({
      kind: "not_enough_history",
      reason: "short_history",
      daysOfHistory: 0,
      daysNeeded: 30,
    });
  });

  test("a partial latest scan shows unreadable cells and counts them apart from missing", async () => {
    await scanAt(at(0), (repo, p) =>
      repo === "beta" && p === "runner" ? "unreadable" : "present",
    );
    clock.now = () => at(0, 1);
    const body = (await (await get()).json()) as Extract<PracticesResponse, { kind: "ok" }>;
    expect(body.scan).toMatchObject({ status: "partial", reposUnreadable: 1 });
    expect(body.kpis.unreadableCells).toBe(1);
    expect(body.kpis.fullyCovered).toMatchObject({ count: 2, undetermined: 1 });
    expect(body.kpis.biggestGap).toEqual({ kind: "none" });
    expect(body.rows[1]!.cells.runner!.state).toBe("unreadable");
  });

  test("a scan older than 2x the interval is stale, still shown with its date", async () => {
    await scanAt(at(0));
    clock.now = () => new Date(at(0).getTime() + 2 * SCAN_INTERVAL_MS + 1);
    const body = (await (await get(appFor("error"))).json()) as Extract<
      PracticesResponse,
      { kind: "ok" }
    >;
    expect(body.scan).toMatchObject({
      stale: true,
      scannedAt: at(0).toISOString(),
      latestRun: "error",
    });
    expect(body.rows).toHaveLength(3);
  });

  test("a 31-day history gives the trend; a partial scan on top does not disturb it", async () => {
    // coverage rises: day d has present = d for the first repo's practices... use a counter of
    // missing cells that shrinks: day 0 has 6 missing of 21, day 30 has none.
    for (let d = 0; d <= 30; d++) {
      let budget = Math.max(0, 6 - Math.floor(d / 5));
      await scanAt(at(d), () => (budget-- > 0 ? "missing" : "present"));
    }
    await scanAt(at(30, 12), (repo, p) =>
      repo === "beta" && p === "pr" ? "unreadable" : "present",
    );
    clock.now = () => at(30, 13);
    const body = (await (await get()).json()) as Extract<PracticesResponse, { kind: "ok" }>;
    expect(body.scan.status).toBe("partial");
    // day 0: 15/21 = 71.4%, day 30: 21/21 = 100% (the partial scan of day 30 is not the snapshot)
    expect(body.kpis.coverageTrend).toEqual({
      kind: "value",
      deltaPoints: 28.6,
      from: { day: "2026-03-01", coveragePct: 71.4 },
      to: { day: "2026-03-31", coveragePct: 100 },
    });
  });

  test("a 30-day history is not a trend", async () => {
    for (let d = 0; d < 30; d++) await scanAt(at(d));
    clock.now = () => at(29, 1);
    const body = (await (await get()).json()) as Extract<PracticesResponse, { kind: "ok" }>;
    expect(body.kpis.coverageTrend).toEqual({
      kind: "not_enough_history",
      reason: "short_history",
      daysOfHistory: 29,
      daysNeeded: 30,
    });
    expect(JSON.stringify(body.kpis.coverageTrend)).not.toContain("deltaPoints");
  });

  test("concurrent requests share one build and a failed build is not cached", async () => {
    await scanAt(at(0));
    let lists = 0;
    const source = createPractices({
      db,
      collectors: {
        list: async () => {
          lists++;
          return [collectorStatus(SCAN_TASK)];
        },
      },
      cacheTtlMs: 60_000,
    });
    clock.now = () => at(0, 1);
    await Promise.all([source(), source(), source()]);
    await source();
    expect(lists).toBe(1);

    let fail = true;
    const flaky = createPractices({
      db,
      collectors: {
        list: async () => {
          if (fail) throw new Error("boom");
          return [collectorStatus(SCAN_TASK)];
        },
      },
      cacheTtlMs: 60_000,
    });
    await expect(flaky()).rejects.toThrow();
    fail = false;
    expect((await flaky()).kind).toBe("ok");
  });

  test("a store failure is a 503 with no cause", async () => {
    const broken = createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: async () => true,
      collectors: {
        ...listing("ok"),
        summary: async () => ({ total: 0, ok: 0, unavailable: 0, error: 0, stale: 0 }),
      },
      overview: noOverview,
      services: noServices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      practices: async () => {
        throw new Error("password authentication failed for user x");
      },
      access: ACCESS,
    });
    const res = await get(broken);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "practices unavailable" });
  });
});

describe("the Overview's Practice coverage panel", () => {
  const listing = (run: "ok" | "unavailable" | "error" | "absent") => ({
    list: async () => (run === "absent" ? [] : [collectorStatus(SCAN_TASK, { run })]),
    summary: async () => ({ total: 0, ok: 0, unavailable: 0, error: 0, stale: 0 }),
  });
  const both = (run: Parameters<typeof listing>[0] = "ok") => {
    const collectors = listing(run);
    const practices = createPractices({
      db,
      collectors,
      repos: REPOS.map((name) => ({ name, kind: "service" as const })),
      cacheTtlMs: 0,
    });
    return {
      evals: noEvals,
      box: noBox,
      practices,
      overview: createOverview({
        alerts: noAlerts,
        db,
        collectors,
        targets: [],
        mounts: [],
        practices,
        evals: noEvals,
      }),
    };
  };

  test("reads the board's own per-column figures for the same stored scan", async () => {
    // beta lacks one practice, so the figure is neither 0 nor all.
    await scanAt(at(0), (repo, id) => (repo === "beta" && id === "wiki" ? "missing" : "present"));
    clock.now = () => at(0, 1);
    const { practices, overview } = both();
    const board = await practices();
    const tile = (await overview("prod")).panels.practiceCoverage;
    if (board.kind !== "ok" || tile.kind !== "value") throw new Error("expected ok and value");
    const pr = board.columns.find((c) => c.id === "wiki")!;
    expect(pr).toMatchObject({ presentCells: 2, applicableCells: 3 });
    // Every column's n/of is the board's own figure for the scan, in the board's order.
    expect(tile.value.columns.map((c) => c.id)).toEqual(board.columns.map((c) => c.id));
    for (const col of board.columns) {
      expect(tile.value.columns.find((c) => c.id === col.id)).toMatchObject(
        col.state === "defined"
          ? { kind: "value", present: col.presentCells, of: col.applicableCells }
          : { kind: "not_measured" },
      );
    }
    expect(tile).toMatchObject({ source: "practices", asOf: board.scan.scannedAt, stale: false });
  });

  test("no scan yet is unavailable, a failed latest run hides the scan, an unregistered task is not_wired", async () => {
    clock.now = () => at(0, 1);
    expect((await both("ok").overview("prod")).panels.practiceCoverage).toMatchObject({
      kind: "unavailable",
      reason: "collector_not_run",
    });
    expect((await both("absent").overview("prod")).panels.practiceCoverage).toMatchObject({
      kind: "not_wired",
      ticket: "SATL-35",
    });
    await scanAt(at(0));
    expect((await both("error").overview("prod")).panels.practiceCoverage).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
      lastGoodAt: at(0).toISOString(),
    });
  });

  test("a scan older than 2x the interval is still a value, flagged stale with its asOf", async () => {
    await scanAt(at(0));
    clock.now = () => new Date(at(0).getTime() + 2 * SCAN_INTERVAL_MS + 1);
    expect((await both().overview("prod")).panels.practiceCoverage).toMatchObject({
      kind: "value",
      stale: true,
      asOf: at(0).toISOString(),
    });
  });

  test("a failed practices read costs the panel, not the Overview", async () => {
    const overview = createOverview({
      alerts: noAlerts,
      db,
      collectors: listing("ok"),
      targets: [],
      mounts: [],
      evals: noEvals,
      practices: async () => {
        throw new Error("password authentication failed for user x");
      },
    });
    const res = await overview("prod");
    expect(res.panels.practiceCoverage).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
    });
    expect(JSON.stringify(res)).not.toContain("password");
  });
});
