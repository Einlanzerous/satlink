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
import type { AlertState, AlertStore } from "../../src/alerts/store";
import { createAlertTask } from "../../src/alerts/task";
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
    expect(v).toMatchObject({ kind: "down", detail: "its container healthcheck is unhealthy" });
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

/** An in-memory store, a sample series that grows a minute at a time, and a Catenary that records. */
function harness(env: Record<string, string> = FULL_ENV) {
  const rows = new Map<string, AlertState>();
  const history: JudgedSample[] = [];
  const delivered = new Map<string, string>();
  const attempts: string[] = [];
  let online = true;
  let ids = 0;
  const store: AlertStore = {
    states: async () => [...rows.values()],
    newestSamples: async (_s, _m, limit) => history.slice(0, limit),
    save: async (s) => void rows.set(s.subject, { ...s, postedAt: null }),
    markPosted: async (subject) => {
      rows.set(subject, { ...rows.get(subject)!, postedAt: clock.now() });
    },
  };
  const client: CatenaryClient = {
    openDirect: async () =>
      online ? { ok: true, value: "conv" } : { ok: false, reason: "catenary down" },
    send: async (_c, clientId, text) => {
      attempts.push(clientId);
      delivered.set(clientId, text);
      return { ok: true, value: null };
    },
  };
  const task = createAlertTask({
    env,
    store,
    client,
    watched: [WEB],
    newId: () => `id-${(ids += 1)}`,
  });
  let minute = 0;
  return {
    rows,
    delivered,
    attempts,
    setOnline: (v: boolean) => (online = v),
    async check(value: number) {
      history.unshift({ ts: at(minute), value, labels: { cause: "http-503" } });
      clock.now = () => at(minute);
      minute += 1;
      return task.run(new AbortController().signal);
    },
  };
}

const FULL_ENV = {
  CATENARY_URL: "http://catenary:4012",
  SATLINK_CATENARY_BOT_TOKEN: "test-token",
  CATENARY_ALERT_HANDLE: "someone",
};

describe("the alert task", () => {
  test("one failure posts once however long it lasts, and recovery posts once", async () => {
    const h = harness();
    for (const v of [UP, UP, SICK, SICK, SICK, SICK, SICK, SICK]) await h.check(v);
    expect([...h.delivered.values()]).toEqual([
      "DOWN: lyceum is failing: unhealthy (http-503). Failing since at least 2026-12-13 19:02 UTC.",
    ]);
    for (const v of [UP, UP, UP, UP]) await h.check(v);
    expect([...h.delivered.values()][1]).toBe(
      "RECOVERED: lyceum is healthy again. Down about 6 min, from 2026-12-13 19:02 UTC to 2026-12-13 19:08 UTC.",
    );
    expect(h.attempts).toHaveLength(2);
  });

  test("a blip shorter than the threshold posts nothing", async () => {
    const h = harness();
    for (const v of [UP, GONE, GONE, UP, UP, GONE, UP]) await h.check(v);
    expect(h.attempts).toEqual([]);
    expect(h.rows.size).toBe(0);
  });

  test("a post that cannot get through is retried with the same client_id", async () => {
    const h = harness();
    h.setOnline(false);
    for (const v of [GONE, GONE]) await h.check(v);
    await expect(h.check(GONE)).rejects.toThrow("catenary down");
    await expect(h.check(GONE)).rejects.toThrow("catenary down");
    h.setOnline(true);
    expect(await h.check(GONE)).toMatchObject({ status: "ok", note: "1 posted" });
    expect(h.attempts).toEqual(["id-1"]);
    await h.check(GONE);
    expect(h.attempts).toEqual(["id-1"]);
  });

  test("a recovery replaces a down post that never got through", async () => {
    const h = harness();
    h.setOnline(false);
    for (const v of [GONE, GONE]) await h.check(v);
    await h.check(GONE).catch(() => {});
    await h.check(UP).catch(() => {});
    await h.check(UP).catch(() => {});
    h.setOnline(true);
    await h.check(UP);
    expect([...h.delivered.keys()]).toEqual(["id-2"]);
    expect(h.delivered.get("id-2")).toStartWith("RECOVERED: lyceum");
  });

  test("unconfigured is unavailable, with nothing tracked", async () => {
    for (const missing of Object.keys(FULL_ENV)) {
      const h = harness(
        Object.fromEntries(Object.entries(FULL_ENV).filter(([k]) => k !== missing)),
      );
      for (const v of [GONE, GONE]) await h.check(v);
      expect(await h.check(GONE)).toEqual({
        status: "unavailable",
        reason: `${missing} is not set`,
      });
      expect(h.rows.size).toBe(0);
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
    expect(await c.send(CONV, "cid", "hello", signal())).toEqual({ ok: true, value: null });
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

  test("a failure is a fixed phrase: no body, token or error text", async () => {
    const refused = client(() => new Response("secret detail", { status: 401 }));
    expect(await refused.c.send(CONV, "cid", "x", signal())).toEqual({
      ok: false,
      reason: "catenary send failed: HTTP 401",
    });
    const redirected = client(() => new Response(null, { status: 302 }));
    expect(await redirected.c.send(CONV, "cid", "x", signal())).toMatchObject({ ok: false });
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
    expect(off).toMatchObject({ kind: "down", detail: "its container is not running (exited)" });
  });
});

describe("the alert task reads a container's health and its running state", () => {
  test("a traefik-like container with no probe: removal posts DOWN once, return posts RECOVERED once", async () => {
    const C = CONTAINER_STATE_CODES;
    const H = DOCKER_HEALTH_CODES;
    const history = new Map<string, JudgedSample[]>();
    const rows = new Map<string, AlertState>();
    const sent: string[] = [];
    const store: AlertStore = {
      states: async () => [...rows.values()],
      newestSamples: async (_s, metric, limit) => (history.get(metric) ?? []).slice(0, limit),
      save: async (s) => void rows.set(s.subject, { ...s, postedAt: null }),
      markPosted: async (subject) => {
        rows.set(subject, { ...rows.get(subject)!, postedAt: clock.now() });
      },
    };
    const task = createAlertTask({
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
      watched: [{ subject: "traefik", sources: ["container"] }],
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
      await task.run(new AbortController().signal);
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
    expect(sent[0]).toContain("DOWN: traefik is failing: its container is gone");
    for (const [s, h] of [
      [C.running, H.starting],
      [C.running, H.healthy],
      [C.running, H.healthy],
    ] as const)
      await tick(s, h);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("RECOVERED: traefik is healthy again");
  });
});
