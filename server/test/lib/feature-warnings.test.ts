import { FEATURE_STATE_CODES, featureMetric } from "@satlink/shared";
import { afterEach, describe, expect, test } from "bun:test";

import {
  RETIRED_PREFIX,
  clearedMessage,
  closedMessage,
  describeProblems,
  featureSignal,
  featureSubject,
  judgeFeature,
  warningMessage,
  type FeatureEntry,
} from "../../src/alerts/features";
import type { JudgedSample } from "../../src/alerts/judge";
import type { AlertStore, Incident } from "../../src/alerts/store";
import { createEvaluateTask } from "../../src/alerts/task";
import { clock } from "../../src/store/types";

const E: FeatureEntry = { service: "switchyard", feature: "drydock", settingPrefix: "DRYDOCK_" };
const { ok: OK, warn: WARN } = FEATURE_STATE_CODES;
const NOW = new Date("2026-12-30T12:00:00Z");
const realNow = clock.now;
afterEach(() => {
  clock.now = realNow;
});

/** Samples one a minute, oldest first, the last one `agoMin` minutes before now; returned newest first. */
function series(agoMin: number, ...values: number[]): JudgedSample[] {
  return values
    .map((value, i) => ({
      ts: new Date(NOW.getTime() - (agoMin + values.length - 1 - i) * 60_000),
      value,
      labels:
        value === WARN ? { feature: "drydock", problems: [], more: 0 } : { feature: "drydock" },
    }))
    .reverse();
}

describe("judging a feature", () => {
  test("3 fresh warn samples open, 2 do not", () => {
    expect(judgeFeature(series(0, WARN, WARN, WARN), NOW).kind).toBe("down");
    expect(judgeFeature(series(0, WARN, WARN), NOW).kind).toBe("unknown");
    expect(judgeFeature(series(0, OK, WARN, WARN), NOW).kind).toBe("unknown");
  });
  test("2 fresh ok samples resolve, 1 does not", () => {
    expect(judgeFeature(series(0, WARN, OK, OK), NOW).kind).toBe("up");
    expect(judgeFeature(series(0, WARN, WARN, OK), NOW).kind).toBe("unknown");
  });
  test("no sample, a stale sample and a hole neither open nor resolve", () => {
    expect(judgeFeature([], NOW).kind).toBe("unknown");
    expect(judgeFeature(series(3, WARN, WARN, WARN), NOW).kind).toBe("unknown");
    expect(judgeFeature(series(3, OK, OK), NOW).kind).toBe("unknown");
    const hole = series(0, WARN, WARN, WARN);
    hole[2] = { ...hole[2]!, ts: new Date(hole[2]!.ts.getTime() - 3 * 60_000) };
    expect(judgeFeature(hole, NOW).kind).toBe("unknown");
  });
});

/** A store with only what the evaluator reads and writes, per-metric samples and a shared incident log. */
function fakeStore() {
  const incidents: (Incident & { events: string[] })[] = [];
  const history = new Map<string, JudgedSample[]>();
  const store = {
    newestSamples: async (subject: string, metric: string, limit: number) =>
      (history.get(`${subject}/${metric}`) ?? []).slice(0, limit),
    openIncidents: async () => incidents.filter((i) => i.resolvedAt === null),
    open: async (i: { subject: string; signal: string; since: Date; message: string }) => {
      if (incidents.some((x) => x.subject === i.subject && x.resolvedAt === null)) return false;
      incidents.push({
        id: `i${incidents.length}`,
        subject: i.subject,
        signal: i.signal,
        state: "detected",
        openedAt: i.since,
        resolvedAt: null,
        events: [i.message],
      });
      return true;
    },
    resolve: async (id: string, message: string) => {
      const i = incidents.find((x) => x.id === id && x.resolvedAt === null);
      if (!i) return false;
      Object.assign(i, { state: "resolved", resolvedAt: clock.now() });
      i.events.push(message);
      return true;
    },
  } as unknown as AlertStore;
  const feed = (...s: JudgedSample[]) => history.set(`${E.service}/${featureMetric(E.feature)}`, s);
  return { store, incidents, feed };
}
const tick = (store: AlertStore, features: readonly FeatureEntry[] = [E]) => {
  clock.now = () => NOW;
  // New task every time, as after a restart: the incident row is the only memory.
  return createEvaluateTask({ store, watched: [], features }).run(new AbortController().signal);
};

describe("the evaluator's feature source", () => {
  test("opens exactly one incident for switchyard/drydock with signal feature:drydock", async () => {
    const m = fakeStore();
    m.feed(...series(0, WARN, WARN));
    await tick(m.store);
    expect(m.incidents).toHaveLength(0);
    m.feed(...series(0, WARN, WARN, WARN));
    await tick(m.store);
    await tick(m.store); // the same samples read twice, and a restart in between
    expect(m.incidents).toHaveLength(1);
    expect(m.incidents[0]).toMatchObject({
      subject: "switchyard/drydock",
      signal: "feature:drydock",
    });
    expect(m.incidents[0]!.subject).not.toBe("switchyard");
    expect(m.incidents[0]!.events).toHaveLength(1);
  });

  test("a duplicate timestamp counts once", async () => {
    const m = fakeStore();
    const [a, b] = series(0, WARN, WARN);
    m.feed(a!, a!, b!);
    await tick(m.store);
    expect(m.incidents).toHaveLength(0);
  });

  test("2 fresh ok samples resolve it; silence, staleness and a hole do not", async () => {
    const m = fakeStore();
    m.feed(...series(0, WARN, WARN, WARN));
    await tick(m.store);
    for (const quiet of [[], series(5, OK, OK, OK)]) {
      m.feed(...quiet);
      await tick(m.store);
      expect(m.incidents[0]!.resolvedAt).toBeNull();
    }
    m.feed(...series(0, WARN, OK, OK));
    await tick(m.store);
    expect(m.incidents[0]!.resolvedAt).not.toBeNull();
    expect(m.incidents[0]!.events[1]).toStartWith("CLEARED:");
  });

  test("removing the entry closes the open warning as CLOSED, never CLEARED", async () => {
    const m = fakeStore();
    m.feed(...series(0, WARN, WARN, WARN));
    await tick(m.store);
    m.feed(...series(0, OK, OK, OK));
    await tick(m.store, []);
    expect(m.incidents[0]!.resolvedAt).not.toBeNull();
    expect(m.incidents[0]!.events[1]).toBe(closedMessage("switchyard", "drydock"));
    expect(m.incidents[0]!.events[1]).toStartWith(RETIRED_PREFIX);
    expect(m.incidents[0]!.events[1]).not.toContain("CLEARED");
  });

  test("an outage incident for the service is untouched by the retire path", async () => {
    const m = fakeStore();
    await m.store.open({ subject: "switchyard", signal: "probe", since: NOW, message: "DOWN: x" });
    await tick(m.store, []);
    expect(m.incidents[0]!.resolvedAt).toBeNull();
  });
});

describe("the three texts", () => {
  const labels = (problems: unknown, more: unknown = 0) => ({ feature: "drydock", problems, more });
  const warn = (l: Record<string, unknown> | null) =>
    warningMessage(E, new Date("2026-12-30T03:40:00Z"), l);

  test("WARNING says the service is up and names only allowlisted settings and words", () => {
    const m = warn(
      labels([
        { setting: "DRYDOCK_BASE_URL", problem: "unreachable" },
        { setting: "DRYDOCK_READ_TOKEN", problem: "token_refused" },
      ]),
    );
    expect(m).toBe(
      "WARNING: switchyard is up, but its drydock feature reports a problem: DRYDOCK_BASE_URL unreachable, DRYDOCK_READ_TOKEN token_refused. Since at least 2026-12-30 03:40 UTC.",
    );
    expect(m).toContain(" up,");
    expect(m).not.toMatch(/^(DOWN|RECOVERED):/);
  });

  test("more above 0 appends the count; nothing kept reads a problem it did not name", () => {
    const one = [{ setting: "DRYDOCK_A", problem: "missing" }];
    expect(describeProblems(labels(one, 3), E)).toBe("DRYDOCK_A missing, and 3 more not named");
    expect(describeProblems(labels(one, 0), E)).toBe("DRYDOCK_A missing");
    for (const l of [
      labels([]),
      labels(undefined),
      labels("x"),
      labels({}),
      labels([{ setting: "OTHER_X", problem: "missing" }]),
      null,
    ]) {
      expect(describeProblems(l, E)).toBe("a problem it did not name");
    }
    expect(describeProblems(labels([], 4), E)).toBe("a problem it did not name");
  });

  test("a hostile stored label reaches no message, and the longest message fits the 1000 limit", () => {
    const canary = "DRYDOCK_READ_TOKEN=canary-secret-value";
    const m = warn(
      labels([
        { setting: canary, problem: "malformed" },
        { setting: "DRYDOCK_OK", problem: "canary-secret-value" },
        { setting: "DRYDOCK_OK", problem: "missing" },
      ]),
    );
    expect(m).not.toContain("canary");
    const full = Array.from({ length: 8 }, (_, i) => ({
      setting: `DRYDOCK_${String(i).repeat(56)}`,
      problem: "token_refused",
    }));
    expect(warn(labels(full, 99)).length).toBeLessThan(1000);
  });

  test("CLEARED and CLOSED words", () => {
    const a = new Date("2026-12-30T03:40:00Z");
    const b = new Date("2026-12-30T03:52:00Z");
    expect(clearedMessage(E, a, b)).toBe(
      "CLEARED: switchyard's drydock feature is fine again. Warned about 12 min, from 2026-12-30 03:40 UTC to 2026-12-30 03:52 UTC.",
    );
    expect(closedMessage("switchyard", "drydock")).toBe(
      "CLOSED: switchyard's drydock warning is no longer watched; it was not confirmed fixed.",
    );
    expect(featureSignal(E)).toBe("feature:drydock");
    expect(featureSubject(E)).toBe("switchyard/drydock");
  });
});
