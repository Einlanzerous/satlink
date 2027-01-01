// The restart reading over the real store and the real evaluator (SATL-196). Run only with
// DATABASE_URL_TEST. Samples are written minute by minute and the evaluator runs after each, with the
// store clock moved along; nothing is posted (no poster runs, no Catenary is contacted).

import {
  CONTAINER_STATE_CODES,
  CONTAINER_STATE_METRIC,
  DOCKER_HEALTH_CODES,
  DOCKER_METRIC,
  PROBE_METRIC,
  PROBE_STATE_CODES,
} from "@satlink/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import {
  RESTART_LOOKBACK_MS,
  RESTART_SAMPLE_CAP,
  judge,
  type Watched,
} from "../../src/alerts/judge";
import { dbAlertStore } from "../../src/alerts/store";
import { createEvaluateTask } from "../../src/alerts/task";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { insertSamples } from "../../src/store/samples";
import { clock } from "../../src/store/types";

const url = process.env.DATABASE_URL_TEST!;
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;
// Awaited by every caller: a query is lazy and runs only when it is awaited.
const wipe = async () =>
  void (await db.execute(sql`TRUNCATE samples, incident_events, incidents, alert_state CASCADE`));
const store = dbAlertStore(db);

const realNow = clock.now;
beforeAll(async () => {
  await runMigrations(url);
});
beforeEach(async () => {
  await wipe();
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  await wipe();
  await database.shutdown();
});

const BASE = Date.now() - 6 * 3_600_000;
const at = (minute: number) => new Date(BASE + minute * 60_000);
const CONTAINER_ONLY: Watched = { subject: "loopy", sources: ["container"] };
const PROBED: Watched = { subject: "probed", sources: ["probe", "container"] };

/** What one docker pass stores for a container at `minute`. */
async function dockerPass(
  subject: string,
  minute: number,
  count: number,
  id: string,
  opts: { state?: number; health?: number; offsetS?: number } = {},
) {
  // The store refuses a sample from the future, so the clock is already past it.
  clock.now = () => new Date(at(minute).getTime() + 30_000);
  const ts = new Date(at(minute).getTime() + (opts.offsetS ?? 0) * 1000);
  const labels = { container_id: id };
  await insertSamples(db, [
    { subject, metric: DOCKER_METRIC.restartCount, ts, value: count, labels },
    {
      subject,
      metric: DOCKER_METRIC.health,
      ts,
      value: opts.health ?? DOCKER_HEALTH_CODES.healthy,
      labels,
    },
    ...(opts.state === undefined
      ? []
      : [{ subject, metric: CONTAINER_STATE_METRIC, ts, value: opts.state, labels }]),
  ]);
}
async function probePass(subject: string, minute: number, value: number) {
  clock.now = () => new Date(at(minute).getTime() + 30_000);
  await insertSamples(db, [{ subject, metric: PROBE_METRIC.state, ts: at(minute), value }]);
}

const evaluateAt = async (minute: number, watched: readonly Watched[] = [CONTAINER_ONLY]) => {
  clock.now = () => new Date(at(minute).getTime() + 30_000);
  // A new task each time, as after a restart: the tables are all it knows.
  return createEvaluateTask({ store: dbAlertStore(db), watched, features: [] }).run(
    new AbortController().signal,
  );
};
const events = async (subject?: string) =>
  (await db.execute(
    sql`SELECT e.kind, e.detail, i.signal, i.subject FROM incident_events e JOIN incidents i ON i.id = e.incident_id
          WHERE e.kind IN ('detected','resolved') ${subject ? sql`AND i.subject = ${subject}` : sql``} ORDER BY e.id`,
  )) as unknown as { kind: string; detail: string; signal: string; subject: string }[];
const kinds = async (subject?: string) => (await events(subject)).map((e) => e.kind);
const resolvedMinute = async () => {
  const r = (await db.execute(
    sql`SELECT resolved_at FROM incidents WHERE resolved_at IS NOT NULL ORDER BY resolved_at`,
  )) as unknown as { resolved_at: Date }[];
  return r.map((x) => (new Date(x.resolved_at).getTime() - BASE) / 60_000);
};

/** A loop of one restart every `period` minutes from minute 0 for `until` minutes; `withState` alternates the state. */
async function runLoop(
  subject: string,
  period: number,
  until: number,
  opts: {
    withState?: boolean;
    restartsFrom?: number;
    restartsUntil?: number;
    watched?: readonly Watched[];
    redeployAt?: number;
  } = {},
) {
  let count = 0;
  let id = "c1";
  for (let m = 0; m <= until; m += 1) {
    if (opts.redeployAt !== undefined && m === opts.redeployAt) {
      count = 0;
      id = "c2";
    } else if (
      m >= (opts.restartsFrom ?? 0) &&
      m <= (opts.restartsUntil ?? Infinity) &&
      m % period === 0 &&
      m > 0
    )
      count += 1;
    await dockerPass(
      subject,
      m,
      count,
      id,
      opts.withState ? { state: CONTAINER_STATE_CODES.running } : {},
    );
    await evaluateAt(m, opts.watched ?? [CONTAINER_ONLY]);
  }
}

describe("a loop over the real store and evaluator", () => {
  for (const period of [1, 7]) {
    for (const withState of [true, false]) {
      test(`period ${period} min ${withState ? "with" : "without"} a state series: one DOWN with its count and window, no RECOVERED while it continues`, async () => {
        await runLoop("loopy", period, period === 1 ? 20 : 45, { withState });
        expect(await kinds()).toEqual(["detected"]);
        const [down] = await events();
        expect(down!.signal).toBe("restarts");
        expect(down!.detail).toMatch(
          /^🔴 loopy is DOWN\nContainer keeps restarting \(\d+ restarts in the last 15 min\) · since /,
        );
      });
    }
  }

  test("an unfixed redeploy (new container_id, count 0) does not resolve it", async () => {
    await runLoop("loopy", 4, 70, { redeployAt: 40 });
    expect(await kinds()).toEqual(["detected"]);
  });

  test("a loop fixed in place posts one RECOVERED, 10 to 13 minutes after its last restart", async () => {
    await runLoop("loopy", 2, 40, { restartsUntil: 12 });
    expect(await kinds()).toEqual(["detected", "resolved"]);
    const [m] = await resolvedMinute();
    expect(m! - 12).toBeGreaterThanOrEqual(10);
    expect(m! - 12).toBeLessThanOrEqual(13.5);
  });

  test("an incident another reading opened over a running loop does not resolve while the loop continues", async () => {
    // A loop of one restart every 3 minutes has run for 40 minutes while the evaluator was not looking.
    let count = 0;
    for (let m = 0; m <= 40; m += 1) {
      if (m > 0 && m % 3 === 0) count += 1;
      await dockerPass("probed", m, count, "c1");
      await probePass("probed", m, PROBE_STATE_CODES.healthy);
    }
    // The probe's check then fails for a moment and opens an incident of its own.
    clock.now = () => new Date(at(40).getTime() + 30_000);
    expect(
      await dbAlertStore(db).open({
        subject: "probed",
        signal: "probe",
        since: at(38),
        message: "m",
      }),
    ).toBe(true);
    for (let m = 41; m <= 75; m += 1) {
      if (m % 3 === 0) count += 1;
      await dockerPass("probed", m, count, "c1");
      await probePass("probed", m, PROBE_STATE_CODES.healthy);
      await evaluateAt(m, [PROBED]);
    }
    expect(await kinds("probed")).toEqual(["detected"]);
    expect((await events("probed"))[0]!.signal).toBe("probe");
  });
});

describe("an outage with no loop in it resolves as it does without the restart reading", () => {
  test("the RECOVERED text and time are those of the probe alone, with two restarts older than the RECOVERED", async () => {
    const run = async (withCounts: boolean) => {
      await wipe();
      for (let m = 0; m <= 16; m += 1) {
        await probePass(
          "probed",
          m,
          m >= 4 && m <= 8 ? PROBE_STATE_CODES.unreachable : PROBE_STATE_CODES.healthy,
        );
        if (withCounts)
          await dockerPass("probed", m, m >= 6 ? 2 : m >= 5 ? 1 : 0, "c1", {
            offsetS: 40,
            health: DOCKER_HEALTH_CODES.none,
          });
        await evaluateAt(m, [PROBED]);
      }
      return (await events("probed")).map((e) => `${e.kind}|${e.detail}`);
    };
    const without = await run(false);
    expect(without.map((x) => x.split("|")[0])).toEqual(["detected", "resolved"]);
    const withCounts = await run(true);
    expect(withCounts).toEqual(without);
  });

  test("a silent docker collector does not block that RECOVERED", async () => {
    for (let m = 0; m <= 16; m += 1) {
      await probePass(
        "probed",
        m,
        m >= 4 && m <= 8 ? PROBE_STATE_CODES.unreachable : PROBE_STATE_CODES.healthy,
      );
      if (m <= 2) await dockerPass("probed", m, 0, "c1", { health: DOCKER_HEALTH_CODES.none });
      await evaluateAt(m, [PROBED]);
    }
    expect(await kinds("probed")).toEqual(["detected", "resolved"]);
  });
});

describe("one fault posts once", () => {
  test("a loop verdict over an open DOWN writes no second detected event; a later exited state opens nothing", async () => {
    await runLoop("loopy", 1, 12, { withState: true });
    expect(await kinds()).toEqual(["detected"]);
    // The container is then stopped by hand: the state reading says exited, the incident stays the one it is.
    for (let m = 13; m <= 20; m += 1) {
      await dockerPass("loopy", m, 12, "c1", { state: CONTAINER_STATE_CODES.exited });
      await evaluateAt(m);
    }
    expect(await kinds()).toEqual(["detected"]);
    expect(
      await store.open({ subject: "loopy", signal: "restarts", since: new Date(), message: "x" }),
    ).toBe(false);
  });

  test("running the evaluator twice over the same samples changes nothing, and neither does a new task after the incident resolved", async () => {
    await runLoop("loopy", 2, 40, { restartsUntil: 12 });
    const before = await kinds();
    expect(before).toEqual(["detected", "resolved"]);
    await evaluateAt(40);
    await evaluateAt(40);
    expect(await kinds()).toEqual(before);
    // The resolved time comes from the table: restarts before it do not count after a restart of Satlink.
    await dockerPass("loopy", 41, 8, "c1");
    await evaluateAt(41);
    await dockerPass("loopy", 42, 8, "c1");
    await evaluateAt(42);
    expect(await kinds()).toEqual(before);
  });

  test("a held restart reading does not hide another reading's down, and does not change its `since`", async () => {
    const samples = async (state: number) => {
      const out = [];
      for (let m = 0; m <= 20; m += 1) {
        // Three rises (minutes 1, 4 and 7) that are in the lookback but no longer in the window.
        const count = (m >= 1 ? 1 : 0) + (m >= 4 ? 1 : 0) + (m >= 7 ? 1 : 0);
        out.push({
          subject: "loopy",
          metric: DOCKER_METRIC.restartCount,
          ts: at(m),
          value: count,
          labels: { container_id: "c1" },
        });
        out.push({
          subject: "loopy",
          metric: DOCKER_METRIC.health,
          ts: at(m),
          value: DOCKER_HEALTH_CODES.healthy,
        });
        out.push({
          subject: "loopy",
          metric: CONTAINER_STATE_METRIC,
          ts: at(m),
          value: m >= 18 ? state : CONTAINER_STATE_CODES.running,
        });
      }
      return out;
    };
    clock.now = () => new Date(at(20).getTime() + 30_000);
    await insertSamples(db, await samples(CONTAINER_STATE_CODES.exited));
    const reads = await Promise.all(
      (["container", "state", "restarts"] as const).map(async (source) => ({
        source,
        samples: await store.newestSamples(
          "loopy",
          {
            container: DOCKER_METRIC.health,
            state: CONTAINER_STATE_METRIC,
            restarts: DOCKER_METRIC.restartCount,
          }[source],
          source === "restarts" ? RESTART_SAMPLE_CAP : 3,
        ),
      })),
    );
    // Held by the three rises in the lookback, yet the state reading's down comes through, at its own time.
    const v = judge(reads, clock.now(), { openSignal: "probe", resolvedAt: null });
    expect(v).toMatchObject({ kind: "down", source: "state", since: at(18) });
  });
});

describe("the two store reads", () => {
  test("newestSamples takes an optional `since` and a row cap", async () => {
    for (let m = 0; m < 60; m += 1) await dockerPass("loopy", m, m, "c1");
    const all = await store.newestSamples("loopy", DOCKER_METRIC.restartCount, 100);
    expect(all).toHaveLength(60);
    const since = at(45);
    const bounded = await store.newestSamples("loopy", DOCKER_METRIC.restartCount, 100, since);
    expect(bounded.map((s) => s.value)).toEqual(Array.from({ length: 15 }, (_, i) => 59 - i)); // minute 45 is inside
    expect(bounded.at(-1)!.ts.getTime()).toBe(since.getTime());
    expect(await store.newestSamples("loopy", DOCKER_METRIC.restartCount, 4, since)).toHaveLength(
      4,
    );
    expect(await store.newestSamples("loopy", DOCKER_METRIC.restartCount, 100, at(100))).toEqual(
      [],
    );
    expect(RESTART_LOOKBACK_MS).toBe(30 * 60_000);
  });

  test("lastResolved: open incidents and older ones are left out; the later of two is returned; a warning's subject is its own", async () => {
    const resolveAt = async (
      subject: string,
      openedMin: number,
      resolvedMin: number,
      signal = "probe",
    ) => {
      clock.now = () => at(openedMin);
      await store.open({ subject, signal, since: at(openedMin), message: "m" });
      clock.now = () => at(resolvedMin);
      const [i] = (await store.openIncidents()).filter((x) => x.subject === subject);
      await store.resolve(i!.id, "r");
    };
    await resolveAt("old", 0, 5);
    await resolveAt("twice", 10, 20);
    await resolveAt("twice", 30, 40);
    await resolveAt("edge", 35, 50);
    await resolveAt("svc/feature", 35, 55, "feature:x");
    clock.now = () => at(60);
    await store.open({ subject: "still-open", signal: "probe", since: at(58), message: "m" });
    clock.now = () => at(45);
    await resolveAt("was-open-too", 20, 45);
    clock.now = () => at(60);
    await store.open({ subject: "was-open-too", signal: "probe", since: at(59), message: "m" });

    const map = await store.lastResolved(at(50));
    expect([...map.keys()].sort()).toEqual(["edge", "svc/feature"]);
    expect(map.get("edge")!.getTime()).toBe(at(50).getTime()); // at or after `since` is in
    expect(map.get("svc/feature")!.getTime()).toBe(at(55).getTime());
    expect(map.has("svc")).toBe(false); // a warning's subject is kept apart from its service's
    const wide = await store.lastResolved(at(0));
    expect(wide.get("twice")!.getTime()).toBe(at(40).getTime());
    expect(wide.get("old")!.getTime()).toBe(at(5).getTime());
    expect(wide.has("still-open")).toBe(false);
    // A subject that was resolved and is open again still reports the RECOVERED before its reopening.
    expect(wide.get("was-open-too")!.getTime()).toBe(at(45).getTime());
  });

  test("a lastResolved that throws fails the run; it is never read as 'no RECOVERED'", async () => {
    const broken = {
      ...dbAlertStore(db),
      lastResolved: async () => {
        throw new Error("db down");
      },
    };
    clock.now = () => at(0);
    await expect(
      createEvaluateTask({ store: broken, watched: [CONTAINER_ONLY], features: [] }).run(
        new AbortController().signal,
      ),
    ).rejects.toThrow("db down");
  });
});
