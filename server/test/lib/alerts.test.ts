import {
  CONTAINER_STATE_CODES,
  CONTAINER_STATE_METRIC,
  DOCKER_HEALTH_CODES,
  DOCKER_METRIC,
  PROBE_STATE_CODES,
} from "@satlink/shared";
import { afterEach, describe, expect, test } from "bun:test";

import { createCatenaryClient, type CatenaryClient } from "../../src/alerts/catenary";
import { judge, type JudgedSample, type Source, type Watched } from "../../src/alerts/judge";
import { GAVE_UP, clientIdFor, type AlertStore, type Incident } from "../../src/alerts/store";
import {
  RETRY_WINDOW_MS,
  backoffMs,
  createEvaluateTask,
  createPostTask,
} from "../../src/alerts/task";
import { clock } from "../../src/store/types";

const WEB: Watched = { subject: "lyceum", sources: ["probe"] };
const T0 = new Date("2026-12-13T19:00:00Z").getTime();
const at = (minute: number) => new Date(T0 + minute * 60_000);

const realNow = clock.now;
afterEach(() => {
  clock.now = realNow;
});

const { healthy: UP, unreachable: GONE, unhealthy: SICK, unprobed: NONE } = PROBE_STATE_CODES;

/** One sample a minute, oldest first in the argument; returned newest first, as the store does. */
const series = (...values: number[]): JudgedSample[] =>
  values.map((value, i) => ({ ts: at(i), value, labels: { cause: "connect-error" } })).reverse();

describe("judge", () => {
  const one = (source: Source, samples: JudgedSample[], now: Date) =>
    judge([{ source, samples }], now).kind;
  const verdict = (values: number[], source: Source = "probe") =>
    one(source, series(...values), at(values.length - 1));

  test("three bad checks in a row are down, two are not", () => {
    expect(verdict([UP, GONE, SICK])).toBe("unknown");
    expect(verdict([GONE, GONE, SICK])).toBe("down");
  });

  test("two good checks in a row are up, one is not", () => {
    expect(verdict([GONE, UP])).toBe("unknown");
    expect(verdict([GONE, UP, UP])).toBe("up");
  });

  test("absence and unprobed are neither down nor up", () => {
    expect(one("probe", [], at(0))).toBe("unknown");
    expect(verdict([NONE, NONE, NONE])).toBe("unknown");
    expect(verdict([GONE, GONE])).toBe("unknown");
  });

  test("a stale newest sample and a hole in the series count for nothing", () => {
    expect(one("probe", series(GONE, GONE, GONE), at(5))).toBe("unknown");
    const holed = series(GONE, GONE, GONE);
    holed[2] = { ...holed[2]!, ts: at(-30) };
    expect(one("probe", holed, at(2))).toBe("unknown");
  });

  test("a container is down only on `unhealthy`; starting and no healthcheck say nothing", () => {
    const c = DOCKER_HEALTH_CODES;
    expect(verdict([c.unhealthy, c.unhealthy, c.unhealthy], "container")).toBe("down");
    expect(verdict([c.healthy, c.healthy], "container")).toBe("up");
    expect(verdict([c.starting, c.starting, c.starting], "container")).toBe("unknown");
    expect(verdict([c.none, c.none, c.none], "container")).toBe("unknown");
  });
});

describe("judge over several sources", () => {
  const now = at(2);
  const http = (...v: number[]) => ({ source: "probe" as const, samples: series(...v) });
  const health = (...v: number[]) => ({ source: "container" as const, samples: series(...v) });
  const { healthy, unhealthy, none } = DOCKER_HEALTH_CODES;

  test("any source down is down", () => {
    const v = judge([http(UP, UP, UP), health(unhealthy, unhealthy, unhealthy)], now);
    expect(v).toMatchObject({ kind: "down", detail: "Container healthcheck unhealthy" });
  });

  test("up needs every source that applies", () => {
    expect(judge([http(UP, UP, UP), health(healthy, healthy, healthy)], now).kind).toBe("up");
    expect(judge([http(UP, UP, UP), health(unhealthy, unhealthy, healthy)], now).kind).toBe(
      "unknown",
    );
  });

  test("a stale source blocks recovery", () => {
    const old = { source: "container" as const, samples: series(unhealthy) };
    expect(judge([http(UP, UP, UP, UP, UP, UP), old], at(5)).kind).toBe("unknown");
  });

  test("no healthcheck and never sampled have no say", () => {
    expect(judge([http(UP, UP, UP), health(none, none, none)], now).kind).toBe("up");
    expect(judge([http(UP, UP, UP), health()], now).kind).toBe("up");
    expect(judge([health(none, none, none)], now).kind).toBe("unknown");
  });
});

interface MemEvent {
  incidentId: string;
  ts: Date;
  kind: "detected" | "resolved" | "post_ok" | "post_failed";
  clientId: string;
  detail: string;
  messageId?: string | null;
}

/** An in-memory incident log with the same contract as the database store. */
function memoryStore() {
  const incidents: Incident[] = [];
  const events: MemEvent[] = [];
  const history: JudgedSample[] = [];
  let ids = 0;
  const store: AlertStore = {
    newestSamples: async (_s, _m, limit) => history.slice(0, limit),
    openIncidents: async () => incidents.filter((i) => i.resolvedAt === null),
    // Not a contract test: the query is proven against the database in integration/alerts.test.ts.
    lastResolved: async (since) => {
      const out = new Map<string, Date>();
      for (const i of incidents) {
        if (!i.resolvedAt || i.resolvedAt < since) continue;
        const had = out.get(i.subject);
        if (!had || had < i.resolvedAt) out.set(i.subject, i.resolvedAt);
      }
      return out;
    },
    // Not a contract test: the grouping is proven against the database in integration/alerts.test.ts.
    openIncidentGroups: async () => {
      throw new Error("not used by the memory store");
    },
    open: async ({ subject, signal, since, message }) => {
      if (incidents.some((i) => i.subject === subject && i.resolvedAt === null)) return false;
      const id = `incident-${(ids += 1)}`;
      incidents.push({
        id,
        subject,
        signal,
        state: "detected",
        openedAt: since,
        resolvedAt: null,
      });
      events.push({
        incidentId: id,
        ts: clock.now(),
        kind: "detected",
        clientId: clientIdFor(id, "detected"),
        detail: message,
      });
      return true;
    },
    resolve: async (id, message) => {
      const i = incidents.find((x) => x.id === id && x.resolvedAt === null);
      if (!i) return false;
      Object.assign(i, { state: "resolved", resolvedAt: clock.now() });
      events.push({
        incidentId: id,
        ts: clock.now(),
        kind: "resolved",
        clientId: clientIdFor(id, "resolved"),
        detail: message,
      });
      return true;
    },
    owedPosts: async () =>
      events
        .filter(
          (e) =>
            (e.kind === "detected" || e.kind === "resolved") &&
            !events.some(
              (p) =>
                p.clientId === e.clientId &&
                (p.kind === "post_ok" || (p.kind === "post_failed" && p.detail === GAVE_UP)),
            ),
        )
        .map((e) => {
          const failed = events.filter(
            (p) => p.kind === "post_failed" && p.clientId === e.clientId,
          );
          return {
            incidentId: e.incidentId,
            kind: e.kind as "detected" | "resolved",
            ts: e.ts,
            clientId: e.clientId,
            text: e.detail,
            failures: failed.length,
            lastFailedAt: failed.at(-1)?.ts ?? null,
          };
        }),
    recordPostOk: async (p, messageId) => {
      events.push({
        incidentId: p.incidentId,
        ts: clock.now(),
        kind: "post_ok",
        clientId: p.clientId,
        detail: "posted",
        messageId,
      });
    },
    downMessageId: async (incidentId) =>
      events.find(
        (e) =>
          e.kind === "post_ok" &&
          e.incidentId === incidentId &&
          e.clientId === clientIdFor(incidentId, "detected"),
      )?.messageId ?? null,
    recordPostFailed: async (p, reason) => {
      events.push({
        incidentId: p.incidentId,
        ts: clock.now(),
        kind: "post_failed",
        clientId: p.clientId,
        detail: reason,
      });
    },
    recentIncidents: async () => incidents,
    outageSpansSince: async () => [],
    lastPostOk: async () => events.filter((e) => e.kind === "post_ok").at(-1)?.ts ?? null,
    eventLog: async () => [],
  };
  return { store, incidents, events, history };
}

/** A sample series that grows a minute at a time, evaluated and posted after each sample. */
function harness(env: Record<string, string> = FULL_ENV) {
  const mem = memoryStore();
  const delivered = new Map<string, string>();
  const attempts: string[] = [];
  /** What each attempt replied to, by client_id (null: a plain message). */
  const replies = new Map<string, string | null>();
  /** The id Catenary gave each delivered message. */
  const messageIds = new Map<string, string>();
  let online = true;
  /** Answers `send` with this failure instead of delivering, while set. */
  let sendFails: { reason: string; status?: number } | null = null;
  const client: CatenaryClient = {
    openDirect: async () =>
      online ? { ok: true, value: "conv" } : { ok: false, reason: "catenary down" },
    send: async (_c, clientId, text, replyTo) => {
      attempts.push(clientId);
      replies.set(clientId, replyTo);
      if (sendFails) return { ok: false, ...sendFails };
      delivered.set(clientId, text);
      // Catenary answers a replayed client_id with the original message.
      if (!messageIds.has(clientId)) messageIds.set(clientId, `msg-${messageIds.size + 1}`);
      return { ok: true, value: messageIds.get(clientId)! };
    },
  };
  const evaluate = createEvaluateTask({ store: mem.store, watched: [WEB], features: [] });
  const post = createPostTask({ env, store: mem.store, client });
  let minute = 0;
  const signal = () => new AbortController().signal;
  return {
    ...mem,
    delivered,
    attempts,
    replies,
    messageIds,
    evaluate: () => evaluate.run(signal()),
    post: () => post.run(signal()),
    setOnline: (v: boolean) => (online = v),
    failSends: (f: { reason: string; status?: number } | null) => (sendFails = f),
    /** Moves the store clock to this many ms after the last sample, without a new sample. */
    later(ms: number) {
      clock.now = () => new Date(at(minute - 1).getTime() + ms);
    },
    /** One minute passes with this reading, then the evaluator runs (and only it). */
    async sample(value: number) {
      const t = at(minute);
      mem.history.unshift({ ts: t, value, labels: { cause: "http-503" } });
      clock.now = () => t;
      minute += 1;
      return evaluate.run(signal());
    },
    /** One reading, the evaluator, then the poster. */
    async check(value: number) {
      await this.sample(value);
      return post.run(signal());
    },
  };
}

const FULL_ENV = {
  CATENARY_URL: "http://catenary:4012",
  SATLINK_CATENARY_BOT_TOKEN: "test-token",
  CATENARY_ALERT_HANDLE: "someone",
};

describe("the evaluator", () => {
  test("3 consecutive bad samples open exactly one incident, 2 bad samples open nothing", async () => {
    const h = harness();
    await h.sample(GONE);
    await h.sample(GONE);
    expect(h.incidents).toHaveLength(0);
    await h.sample(GONE);
    expect(h.incidents).toHaveLength(1);
    expect(h.events.map((e) => e.kind)).toEqual(["detected"]);
    for (let i = 0; i < 5; i += 1) await h.sample(GONE);
    expect(h.incidents).toHaveLength(1);
    expect(h.events).toHaveLength(1);
  });

  test("2 consecutive good samples resolve it, 1 does not", async () => {
    const h = harness();
    for (const v of [GONE, GONE, GONE, UP]) await h.sample(v);
    expect(h.incidents[0]).toMatchObject({ state: "detected", resolvedAt: null });
    await h.sample(UP);
    expect(h.incidents[0]).toMatchObject({ state: "resolved" });
    expect(h.incidents[0]!.resolvedAt).not.toBeNull();
    expect(h.events.map((e) => e.kind)).toEqual(["detected", "resolved"]);
  });

  test("missing and stale samples, and an unprobed source, neither open nor resolve", async () => {
    const h = harness();
    await h.evaluate();
    expect(h.incidents).toHaveLength(0);
    for (const v of [GONE, GONE, GONE]) await h.sample(v);
    // The samples stop arriving: ten minutes later they are stale, and the incident stays open.
    clock.now = () => at(12);
    await h.evaluate();
    expect(h.incidents[0]!.resolvedAt).toBeNull();
    // `unprobed` is not a recovery either.
    for (const v of [NONE, NONE, NONE]) await h.sample(v);
    expect(h.incidents[0]!.resolvedAt).toBeNull();
    expect(h.events).toHaveLength(1);
  });

  test("one sample read twice counts once", async () => {
    const h = harness();
    await h.sample(GONE);
    await h.sample(GONE);
    // The evaluator runs again over the same two samples: still not three.
    await h.evaluate();
    await h.evaluate();
    expect(h.incidents).toHaveLength(0);
  });

  test("it records incidents with Catenary unconfigured, and the poster says why it posts nothing", async () => {
    const h = harness({});
    for (const v of [GONE, GONE]) await h.check(v);
    expect(await h.check(GONE)).toEqual({
      status: "unavailable",
      reason: "CATENARY_URL is not set",
    });
    expect(h.incidents).toHaveLength(1);
    expect(h.attempts).toEqual([]);
  });
});

describe("the post task", () => {
  test("one down and one recovery make two requests with stable, distinct client_ids", async () => {
    const h = harness();
    for (const v of [UP, UP, SICK, SICK, SICK, SICK, SICK, SICK]) await h.check(v);
    expect([...h.delivered.values()]).toEqual([
      "🔴 lyceum is DOWN\nUnhealthy (http-503) · since Dec 13 13:02",
    ]);
    for (const v of [UP, UP, UP, UP]) await h.check(v);
    expect([...h.delivered.values()][1]).toBe(
      "🟢 lyceum RECOVERED · down 6 min\nDec 13 13:02 → 13:08",
    );
    expect(h.attempts).toHaveLength(2);
    expect(new Set(h.attempts).size).toBe(2);
    const id = h.incidents[0]!.id;
    expect(h.attempts).toEqual([clientIdFor(id, "detected"), clientIdFor(id, "resolved")]);
    expect(clientIdFor(id, "detected")).toBe(clientIdFor(id, "detected"));
    expect(clientIdFor(id, "detected")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test("a recovery is a reply to its DOWN, even when both are sent in the same run", async () => {
    const h = harness();
    // The evaluator alone: the DOWN and its recovery are both owed when the poster first runs.
    for (const v of [GONE, GONE, GONE, UP, UP]) await h.sample(v);
    expect(h.events.map((e) => e.kind)).toEqual(["detected", "resolved"]);
    await h.post();
    const id = h.incidents[0]!.id;
    const down = h.messageIds.get(clientIdFor(id, "detected"))!;
    expect(down).toBeTruthy();
    // Fails if the target is loaded with the owed posts: no id exists then.
    expect(h.replies.get(clientIdFor(id, "detected"))).toBeNull();
    expect(h.replies.get(clientIdFor(id, "resolved"))).toBe(down);
  });

  test("a recovery whose DOWN has no stored id is sent as a plain message", async () => {
    const h = harness();
    for (const v of [GONE, GONE, GONE]) await h.check(v);
    // Posted before ids were kept, or answered without one.
    h.events.find((e) => e.kind === "post_ok")!.messageId = null;
    for (const v of [UP, UP]) await h.check(v);
    expect(h.delivered.size).toBe(2);
    expect(h.replies.get(clientIdFor(h.incidents[0]!.id, "resolved"))).toBeNull();
  });

  test("a recovery that waits behind a failing DOWN goes as a reply once the DOWN is through", async () => {
    const h = harness();
    for (const v of [GONE, GONE, GONE]) await h.sample(v);
    h.failSends({ reason: "catenary send failed: HTTP 400", status: 400 });
    await expect(h.post()).rejects.toThrow();
    for (const v of [UP, UP]) await h.sample(v);
    h.failSends(null);
    h.later(backoffMs(1) + 1);
    await h.post();
    const id = h.incidents[0]!.id;
    expect(h.replies.get(clientIdFor(id, "resolved"))).toBe(
      h.messageIds.get(clientIdFor(id, "detected")),
    );
  });

  test("a blip shorter than the threshold posts nothing", async () => {
    const h = harness();
    for (const v of [UP, GONE, GONE, UP, UP, GONE, UP]) await h.check(v);
    expect(h.attempts).toEqual([]);
    expect(h.incidents).toHaveLength(0);
  });

  test("a post that cannot get through is recorded as failed and retried with the same client_id", async () => {
    const h = harness();
    h.setOnline(false);
    for (const v of [GONE, GONE]) await h.check(v);
    await expect(h.check(GONE)).rejects.toThrow("catenary down");
    await expect(h.check(GONE)).rejects.toThrow("catenary down");
    expect(h.events.filter((e) => e.kind === "post_failed")).toHaveLength(2);
    h.setOnline(true);
    expect(await h.check(GONE)).toMatchObject({ status: "ok", note: "1 posted" });
    expect(h.attempts).toEqual([clientIdFor(h.incidents[0]!.id, "detected")]);
    await h.check(GONE);
    expect(h.attempts).toHaveLength(1);
  });

  test("a recovery does not replace a down post that never got through: both are sent in order", async () => {
    const h = harness();
    h.setOnline(false);
    for (const v of [GONE, GONE]) await h.check(v);
    await h.check(GONE).catch(() => {});
    await h.check(UP).catch(() => {});
    await h.check(UP).catch(() => {});
    h.setOnline(true);
    await h.sample(UP);
    h.later(20 * 60_000);
    await h.post();
    expect([...h.delivered.values()].map((t) => t.slice(0, 2))).toEqual(["🔴", "🟢"]);
  });

  test("a failed event waits out a growing gap, then goes again with the same client_id", async () => {
    const h = harness();
    for (const v of [GONE, GONE, GONE]) await h.sample(v);
    h.failSends({ reason: "catenary send failed: HTTP 503", status: 503 });
    const id = clientIdFor(h.incidents[0]!.id, "detected");
    await expect(h.post()).rejects.toThrow("HTTP 503");
    expect(h.attempts).toEqual([id]);
    // Too soon after the failure: nothing is sent, nothing is recorded.
    h.later(backoffMs(1) - 1);
    expect(await h.post()).toEqual({ status: "ok", samplesWritten: 0 });
    expect(h.attempts).toHaveLength(1);
    h.later(backoffMs(1));
    await expect(h.post()).rejects.toThrow();
    h.later(backoffMs(1) + backoffMs(2) - 1);
    await h.post();
    expect(h.attempts).toEqual([id, id]);
    h.failSends(null);
    h.later(backoffMs(1) + backoffMs(2) + backoffMs(3));
    expect(await h.post()).toMatchObject({ note: "1 posted" });
    expect(h.attempts).toEqual([id, id, id]);
    expect(h.events.filter((e) => e.kind === "post_failed")).toHaveLength(2);
    expect(backoffMs(40)).toBe(15 * 60_000);
  });

  test("after 24 hours the event is recorded as failed once and never tried again", async () => {
    const h = harness();
    h.failSends({ reason: "catenary send failed: no answer" });
    for (const v of [GONE, GONE, GONE]) await h.sample(v);
    await expect(h.post()).rejects.toThrow();
    h.later(RETRY_WINDOW_MS - 1_000);
    await expect(h.post()).rejects.toThrow();
    h.failSends(null);
    h.later(RETRY_WINDOW_MS + 1_000);
    expect(await h.post()).toEqual({ status: "ok", samplesWritten: 0, note: "1 given up" });
    expect(await h.post()).toEqual({ status: "ok", samplesWritten: 0 });
    expect(h.delivered.size).toBe(0);
    expect(h.events.filter((e) => e.detail === GAVE_UP)).toHaveLength(1);
  });

  test("Catenary being down ends the tick; one event refused for itself does not", async () => {
    const h = harness();
    const second: Watched = { subject: "argosy", sources: ["probe"] };
    const evaluateBoth = createEvaluateTask({
      store: h.store,
      watched: [WEB, second],
      features: [],
    });
    for (const v of [GONE, GONE, GONE]) await h.sample(v);
    h.history.length = 0;
    // The two incidents share the history: both subjects read the same samples.
    h.history.push(...[2, 1, 0].map((m) => ({ ts: at(m + 3), value: GONE, labels: null })));
    clock.now = () => at(5);
    await evaluateBoth.run(new AbortController().signal);
    expect(h.incidents).toHaveLength(2);
    h.failSends({ reason: "catenary send failed: HTTP 503", status: 503 });
    await expect(h.post()).rejects.toThrow();
    expect(h.attempts).toHaveLength(1);
    h.later(5 * 60_000);
    h.failSends({ reason: "catenary send failed: HTTP 400", status: 400 });
    await expect(h.post()).rejects.toThrow("400");
    // The first event was tried again and refused, and the second was still tried in the same tick.
    expect(h.attempts).toHaveLength(3);
  });

  test("a recovery never overtakes the down post of its own incident", async () => {
    const h = harness();
    for (const v of [GONE, GONE, GONE]) await h.sample(v);
    h.failSends({ reason: "catenary send failed: HTTP 400", status: 400 });
    await expect(h.post()).rejects.toThrow();
    for (const v of [UP, UP]) await h.sample(v);
    expect(h.events.map((e) => e.kind)).toContain("resolved");
    // The down post fails again and the recovery behind it is not even tried.
    await expect(h.post()).rejects.toThrow();
    expect(h.attempts).toHaveLength(2);
    h.failSends(null);
    // Still inside the gap after the second failure: nothing goes, in either order.
    h.later(backoffMs(2) - 1);
    expect(await h.post()).toEqual({ status: "ok", samplesWritten: 0 });
    expect(h.delivered.size).toBe(0);
    h.later(backoffMs(2));
    expect(await h.post()).toMatchObject({ note: "2 posted" });
    expect([...h.delivered.values()].map((t) => t.slice(0, 2))).toEqual(["🔴", "🟢"]);
  });

  test("a hung Catenary does not delay evaluation", async () => {
    const mem = memoryStore();
    let release: () => void = () => {};
    const hung: CatenaryClient = {
      openDirect: () => new Promise(() => {}),
      send: () => new Promise((resolve) => (release = () => resolve({ ok: true, value: "m" }))),
    };
    const post = createPostTask({ env: FULL_ENV, store: mem.store, client: hung });
    const evaluate = createEvaluateTask({ store: mem.store, watched: [WEB], features: [] });
    clock.now = () => at(2);
    mem.history.unshift(...series(GONE, GONE, GONE));
    // An event is owed, so the poster has something to hang on.
    await mem.store.open({ subject: "x", signal: "probe", since: at(0), message: "m" });
    const stuck = post.run(new AbortController().signal);
    const started = Date.now();
    await evaluate.run(new AbortController().signal);
    expect(Date.now() - started).toBeLessThan(500);
    expect(mem.incidents.map((i) => i.subject)).toEqual(["x", "lyceum"]);
    release();
    void stuck;
  });

  test("unconfigured is unavailable with the reason, and the incident is still recorded", async () => {
    for (const missing of Object.keys(FULL_ENV)) {
      const h = harness(
        Object.fromEntries(Object.entries(FULL_ENV).filter(([k]) => k !== missing)),
      );
      for (const v of [GONE, GONE]) await h.check(v);
      expect(await h.check(GONE)).toEqual({
        status: "unavailable",
        reason: `${missing} is not set`,
      });
      expect(h.incidents).toHaveLength(1);
      expect(h.events.map((e) => e.kind)).toEqual(["detected"]);
    }
  });
});

describe("the Catenary client", () => {
  const CONV = "6f1c2f64-1f0f-4c1e-9b5d-0a1b2c3d4e5f";
  const signal = () => new AbortController().signal;

  function client(answer: (url: string) => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const c = createCatenaryClient({
      url: "http://catenary:4012/",
      token: "test-token",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return answer(url);
      },
    });
    return { c, calls };
  }

  test("opens the direct conversation and sends client_id and text with the bearer", async () => {
    const { c, calls } = client(() => Response.json({ id: CONV }));
    expect(await c.openDirect("someone", signal())).toEqual({ ok: true, value: CONV });
    expect(await c.send(CONV, "cid", "hello", null, signal())).toEqual({ ok: true, value: CONV });
    expect(calls.map((x) => [x.url, JSON.parse(x.init.body as string)])).toEqual([
      ["http://catenary:4012/conversations/direct", { handle: "someone" }],
      [`http://catenary:4012/conversations/${CONV}/messages`, { client_id: "cid", text: "hello" }],
    ]);
    for (const { init } of calls) {
      expect(init.method).toBe("POST");
      expect(init.redirect).toBe("manual");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-token");
    }
  });

  test("a reply names its target; the message id comes back, or null when the answer has none", async () => {
    const TARGET = "0b5f3a38-6a0e-4d53-8c0e-6d2e1f0a9b11";
    const { c, calls } = client(() => Response.json({ id: CONV }));
    await c.send(CONV, "cid", "hello", TARGET, signal());
    await c.send(CONV, "cid", "hello", null, signal());
    expect(calls.map((x) => JSON.parse(x.init.body as string))).toEqual([
      { client_id: "cid", text: "hello", reply_to_message_id: TARGET },
      { client_id: "cid", text: "hello" },
    ]);
    for (const body of [{}, { id: 4 }, { id: "not-a-uuid" }]) {
      const odd = client(() => Response.json(body));
      expect(await odd.c.send(CONV, "cid", "x", null, signal())).toEqual({ ok: true, value: null });
    }
    const empty = client(() => new Response(null, { status: 204 }));
    expect(await empty.c.send(CONV, "cid", "x", null, signal())).toEqual({ ok: true, value: null });
  });

  test("a failure is a fixed phrase: no body, token or error text", async () => {
    const refused = client(() => new Response("secret detail", { status: 401 }));
    expect(await refused.c.send(CONV, "cid", "x", null, signal())).toEqual({
      ok: false,
      reason: "catenary send failed: HTTP 401",
      status: 401,
    });
    const redirected = client(() => new Response(null, { status: 302 }));
    expect(await redirected.c.send(CONV, "cid", "x", null, signal())).toMatchObject({ ok: false });
    const thrown = client(() => {
      throw new Error("Bearer test-token is not a legal header");
    });
    expect(await thrown.c.openDirect("someone", signal())).toEqual({
      ok: false,
      reason: "catenary open conversation failed: no answer",
    });
    const odd = client(() => Response.json({ id: 4 }));
    expect(await odd.c.openDirect("someone", signal())).toMatchObject({ ok: false });
  });
});

describe("a container's running state (SATL-181)", () => {
  const C = CONTAINER_STATE_CODES;
  // The container's health series says it was once observed (`none`: no healthcheck, no say).
  const seen = { source: "container" as const, samples: series(DOCKER_HEALTH_CODES.none) };
  const state = (...values: number[]) =>
    judge([seen, { source: "state", samples: series(...values) }], at(values.length - 1)).kind;

  test("stopped, never started, dead and removed are down after three; running is up after two", () => {
    for (const code of [C.exited, C.dead, C.created, C.absent]) {
      expect(state(code, code, code)).toBe("down");
      expect(state(code, code)).toBe("unknown");
    }
    expect(state(C.exited, C.running, C.running)).toBe("up");
  });

  test("a deploy recreating a container (a gap of one or two samples) posts nothing", () => {
    expect(state(C.running, C.absent, C.absent)).toBe("unknown");
    expect(state(C.absent, C.absent, C.running)).toBe("unknown");
  });

  test("restarting, paused and removing say nothing either way", () => {
    for (const code of [C.restarting, C.paused, C.removing])
      expect(state(code, code, code)).toBe("unknown");
  });

  test("no state samples (an old exporter) and stale ones are never down", () => {
    expect(judge([seen, { source: "state", samples: [] }], at(0)).kind).toBe("unknown");
    expect(
      judge([seen, { source: "state", samples: series(C.exited, C.exited, C.exited) }], at(9)).kind,
    ).toBe("unknown");
  });

  test("a stopped container is down although its health still says healthy; recovery needs both", () => {
    const h = DOCKER_HEALTH_CODES.healthy;
    const both = (stateVals: number[], healthVals: number[], minute: number) =>
      judge(
        [
          { source: "container", samples: series(...healthVals) },
          { source: "state", samples: series(...stateVals) },
        ],
        at(minute),
      );
    expect(both([C.exited, C.exited, C.exited], [h, h, h], 2).kind).toBe("down");
    expect(both([C.exited, C.running, C.running], [h, h, h], 2).kind).toBe("up");
    // running again but not yet healthy: not recovered
    expect(
      both(
        [C.exited, C.running, C.running],
        [DOCKER_HEALTH_CODES.starting, DOCKER_HEALTH_CODES.starting, DOCKER_HEALTH_CODES.starting],
        2,
      ).kind,
    ).toBe("unknown");
  });

  test("a container never observed (a compose profile never started) is not down", () => {
    const absent = series(C.absent, C.absent, C.absent);
    expect(
      judge(
        [
          { source: "container", samples: [] },
          { source: "state", samples: absent },
        ],
        at(2),
      ).kind,
    ).toBe("unknown");
  });

  test("the down post says what happened", () => {
    const gone = judge(
      [
        seen,
        {
          source: "state",
          samples: series(C.absent, C.absent, C.absent).map((s) => ({
            ...s,
            labels: { state: "absent" },
          })),
        },
      ],
      at(2),
    );
    expect(gone).toMatchObject({ kind: "down", detail: expect.stringContaining("gone") });
    const off = judge(
      [
        seen,
        {
          source: "state",
          samples: series(C.exited, C.exited, C.exited).map((s) => ({
            ...s,
            labels: { state: "exited" },
          })),
        },
      ],
      at(2),
    );
    expect(off).toMatchObject({ kind: "down", detail: "Container not running (exited)" });
  });
});

describe("the evaluator reads a container's health and its running state", () => {
  test("a traefik-like container with no probe: removal posts DOWN once, return posts RECOVERED once", async () => {
    const C = CONTAINER_STATE_CODES;
    const H = DOCKER_HEALTH_CODES;
    const history = new Map<string, JudgedSample[]>();
    const mem = memoryStore();
    const sent: string[] = [];
    const store: AlertStore = {
      ...mem.store,
      newestSamples: async (_s, metric, limit) => (history.get(metric) ?? []).slice(0, limit),
    };
    const evaluate = createEvaluateTask({
      store,
      watched: [{ subject: "traefik", sources: ["container"] }],
      features: [],
    });
    const post = createPostTask({
      env: {
        CATENARY_URL: "http://catenary:4012",
        SATLINK_CATENARY_BOT_TOKEN: "t",
        CATENARY_ALERT_HANDLE: "someone",
      },
      store,
      client: {
        openDirect: async () => ({ ok: true, value: "conv" }),
        send: async (_c, _id, text) => {
          sent.push(text);
          return { ok: true, value: null };
        },
      },
    });
    const push = (metric: string, minute: number, value: number | null, labels = {}) => {
      // null: the series has no sample this minute (a removed container's health stops)
      if (value !== null)
        history.set(metric, [{ ts: at(minute), value, labels }, ...(history.get(metric) ?? [])]);
    };
    let minute = 0;
    const tick = async (state: number, health: number | null) => {
      push(CONTAINER_STATE_METRIC, minute, state, {
        state: state === C.absent ? "absent" : "running",
      });
      push(DOCKER_METRIC.health, minute, health);
      clock.now = () => at(minute);
      minute += 1;
      await evaluate.run(new AbortController().signal);
      await post.run(new AbortController().signal);
    };
    // healthy, then a deploy-style gap of two samples (nothing), then really gone for four
    for (const [s, h] of [
      [C.running, H.healthy],
      [C.running, H.healthy],
      [C.absent, null],
      [C.absent, null],
      [C.running, H.healthy],
    ] as const)
      await tick(s, h);
    expect(sent).toEqual([]);
    for (const [s, h] of [
      [C.absent, null],
      [C.absent, null],
      [C.absent, null],
      [C.absent, null],
    ] as const)
      await tick(s, h);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBe("🔴 traefik is DOWN\nContainer gone · since Dec 13 13:05");
    expect(mem.incidents).toMatchObject([{ subject: "traefik", signal: "state" }]);
    for (const [s, h] of [
      [C.running, H.starting],
      [C.running, H.healthy],
      [C.running, H.healthy],
    ] as const)
      await tick(s, h);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toStartWith("🟢 traefik RECOVERED · down ");
  });
});
