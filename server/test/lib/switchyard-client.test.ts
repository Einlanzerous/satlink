import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  createSwitchyardClient,
  readWhoAmI,
  switchyardReasonKind,
  type SwitchyardFailureKind,
  type SwitchyardGetOptions,
  type SwitchyardResult,
} from "../../src/lib/switchyard-client";

// No database and no env: the client takes its config and its fetch as arguments (invariant 2).

const TOKEN = "tok-sentinel-7f3a";
const BODY_SENTINEL = "body-sentinel-91c2";
const env = { SWITCHYARD_URL: "http://switchyard.test/", SWITCHYARD_TOKEN: TOKEN };
const Thing = z.object({ n: z.number() });

type Respond = (url: string, init: RequestInit) => Response | Promise<Response>;

function setup(respond: Respond, e: typeof env | Record<string, undefined | string> = env) {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const client = createSwitchyardClient({
    env: e as typeof env,
    requestTimeoutMs: 1234,
    maxBodyBytes: 1024,
    fetch: (async (input: string, init: RequestInit) => {
      urls.push(input);
      inits.push(init);
      return respond(input, init);
    }) as unknown as typeof fetch,
  });
  return { client, urls, inits };
}
const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

async function failure<T>(
  p: Promise<SwitchyardResult<T>>,
): Promise<{ kind: SwitchyardFailureKind; reason: string }> {
  const r = await p;
  if (r.ok) throw new Error("expected a failure");
  return r;
}

/** One case per kind, each carrying the sentinels so the leak test below reuses them. */
const cases: Record<
  SwitchyardFailureKind,
  { respond: Respond; env?: Record<string, string | undefined>; phrase: RegExp }
> = {
  url_unset: {
    respond: () => json("{}"),
    env: { SWITCHYARD_URL: undefined, SWITCHYARD_TOKEN: TOKEN },
    phrase: /^SWITCHYARD_URL is not set$/,
  },
  token_unset: {
    respond: () => json("{}"),
    env: { SWITCHYARD_URL: "http://x", SWITCHYARD_TOKEN: undefined },
    phrase: /^SWITCHYARD_TOKEN is not set/,
  },
  refused: {
    respond: () => json(`{"error":"${BODY_SENTINEL}"}`, 403),
    phrase: /^Switchyard refused the token \(HTTP 403\)$/,
  },
  redirect: {
    respond: () =>
      new Response(BODY_SENTINEL, { status: 302, headers: { location: "https://login.test/" } }),
    phrase: /^Switchyard redirected; /,
  },
  http_status: {
    respond: () => json(BODY_SENTINEL, 503),
    phrase: /^Switchyard answered HTTP 503$/,
  },
  timeout: {
    respond: () => {
      throw Object.assign(new Error(`aborted ${TOKEN}`), { name: "TimeoutError" });
    },
    phrase: /^Switchyard did not answer within 1234ms$/,
  },
  network: {
    respond: () => {
      throw new TypeError(`connect failed with ${TOKEN} ${BODY_SENTINEL}`);
    },
    phrase: /^Switchyard request failed$/,
  },
  oversize: {
    respond: () => new Response(BODY_SENTINEL.repeat(500)),
    phrase: /^Switchyard answered with an oversized body$/,
  },
  not_json: {
    respond: () => json(`<html>${BODY_SENTINEL}</html>`),
    phrase: /^Switchyard answered with a body that is not JSON$/,
  },
  shape: {
    respond: () => json(`{"n":"${BODY_SENTINEL}"}`),
    phrase: /^Switchyard's response did not have the expected shape$/,
  },
};

describe("switchyard client: one kind, one fixed phrase", () => {
  for (const [kind, c] of Object.entries(cases)) {
    test(kind, async () => {
      const { client } = setup(c.respond, c.env);
      const r = await failure(client.get("/v1/x", Thing));
      expect(r.kind).toBe(kind as SwitchyardFailureKind);
      expect(r.reason).toMatch(c.phrase);
    });
  }

  test("a stored reason phrase maps back to its kind", async () => {
    for (const [kind, c] of Object.entries(cases)) {
      const r = await failure(setup(c.respond, c.env).client.get("/v1/x", Thing));
      expect(switchyardReasonKind(r.reason)).toBe(kind as SwitchyardFailureKind);
    }
    expect(switchyardReasonKind("producer sweep stale")).toBeNull();
  });

  test("the cases cover the whole union", () => {
    // A new kind added to the type makes `cases` fail to compile; this guards a stale list.
    expect(Object.keys(cases).sort()).toEqual(
      [
        "http_status",
        "network",
        "not_json",
        "oversize",
        "redirect",
        "refused",
        "shape",
        "timeout",
        "token_unset",
        "url_unset",
      ].sort(),
    );
  });
});

describe("switchyard client: nothing secret in a reason, an error or a log line", () => {
  test("no kind carries the token or any response body", async () => {
    const logged: unknown[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a: unknown[]) => void logged.push(a);
    try {
      for (const [kind, c] of Object.entries(cases)) {
        const { client } = setup(c.respond, c.env);
        const r = await failure(client.get("/v1/x", Thing));
        expect(r.reason).not.toContain(TOKEN);
        expect(r.reason).not.toContain(BODY_SENTINEL);
        expect(JSON.stringify(r)).not.toContain(TOKEN);
        expect(JSON.stringify(r)).not.toContain(BODY_SENTINEL);
        expect(kind.length).toBeGreaterThan(0);
      }
    } finally {
      Object.assign(console, orig);
    }
    expect(logged).toEqual([]);
  });

  test("an accepted non-2xx body is parsed, never echoed on a shape failure", async () => {
    const { client } = setup(() => json(`{"n":"${BODY_SENTINEL}"}`, 503));
    const r = await failure(client.get("/healthz", Thing, { acceptStatuses: [200, 503] }));
    expect(r.kind).toBe("shape");
    expect(r.reason).not.toContain(BODY_SENTINEL);
  });
});

describe("switchyard client: what it sends", () => {
  test("GET with the bearer token, manual redirects, one request", async () => {
    const { client, urls, inits } = setup(() => json('{"n":1}'));
    const r = await client.get("/v1/x", Thing);
    expect(r).toEqual({ ok: true, status: 200, body: { n: 1 } });
    expect(urls).toEqual(["http://switchyard.test/v1/x"]);
    expect(inits[0]!.method).toBe("GET");
    expect(inits[0]!.redirect).toBe("manual");
    expect((inits[0]!.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("the surface has no method parameter", () => {
    // Compile-time: `method` is not an option, so a write cannot be requested.
    const opts: SwitchyardGetOptions = { query: {}, acceptStatuses: [], noun: "x" };
    expect("method" in opts).toBe(false);
  });

  test("a 3xx is never followed: one request, the Location is not fetched", async () => {
    const { client, urls } = setup(
      () => new Response(null, { status: 307, headers: { location: "https://evil.test/" } }),
    );
    const r = await failure(client.get("/v1/x", Thing));
    expect(r.kind).toBe("redirect");
    expect(urls).toHaveLength(1);
  });

  test("blank URL or token makes zero requests", async () => {
    for (const e of [
      { SWITCHYARD_URL: undefined, SWITCHYARD_TOKEN: TOKEN },
      { SWITCHYARD_URL: "http://x", SWITCHYARD_TOKEN: undefined },
      { SWITCHYARD_URL: undefined, SWITCHYARD_TOKEN: undefined },
    ]) {
      const { client, urls } = setup(() => json("{}"), e);
      await client.get("/v1/x", Thing);
      expect(urls).toHaveLength(0);
    }
  });

  test("the query is serialised, undefined values are dropped, a trailing slash on the base is not doubled", async () => {
    const { client, urls } = setup(() => json('{"n":1}'));
    await client.get("/v1/stats/llm/kpi", Thing, {
      query: { since: "2026-12-06T00:00:00.000Z", until: undefined, bucket: "day" },
    });
    expect(urls[0]).toBe(
      "http://switchyard.test/v1/stats/llm/kpi?since=2026-12-06T00%3A00%3A00.000Z&bucket=day",
    );
  });

  test("the request deadline is armed and the caller's signal is honoured", async () => {
    const ac = new AbortController();
    const { client, inits } = setup(
      (_u, init) =>
        new Promise<Response>((_, reject) =>
          init.signal!.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          ),
        ),
    );
    const pending = failure(client.get("/v1/x", Thing, { signal: ac.signal }));
    ac.abort();
    const r = await pending;
    expect(r.kind).toBe("timeout");
    expect(r.reason).toContain("1234ms");
    expect(inits[0]!.signal).toBeDefined();
  });
});

describe("switchyard client: oversize", () => {
  test("by content-length, without reading the body", async () => {
    let pulled = false;
    // highWaterMark 0: a stream is not pulled until something reads it.
    const body = new ReadableStream(
      {
        pull() {
          pulled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const { client } = setup(
      () => new Response(body, { headers: { "content-length": String(5 * 1024 * 1024) } }),
    );
    const r = await failure(client.get("/v1/x", Thing));
    expect(r.kind).toBe("oversize");
    expect(pulled).toBe(false);
  });

  test("by streamed length, and the reader is cancelled", async () => {
    let cancelled = false;
    const stream = new ReadableStream({
      pull(ctl) {
        ctl.enqueue(new Uint8Array(512));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { client } = setup(() => new Response(stream));
    const r = await failure(client.get("/v1/x", Thing));
    expect(r.kind).toBe("oversize");
    expect(cancelled).toBe(true);
  });

  test("a body that fails mid-read is a network failure, not a hang", async () => {
    const stream = new ReadableStream({
      pull(ctl) {
        ctl.error(new Error("socket closed"));
      },
    });
    const { client } = setup(() => new Response(stream));
    const r = await failure(client.get("/v1/x", Thing));
    expect(r.kind).toBe("network");
    expect(r.reason).toBe("Switchyard response could not be read in time");
  });
});

describe("switchyard client: statuses", () => {
  test("401 and 403 are refused with the status", async () => {
    for (const status of [401, 403]) {
      const r = await failure(setup(() => json("{}", status)).client.get("/v1/x", Thing));
      expect(r.kind).toBe("refused");
      expect(r.reason).toContain(String(status));
    }
  });

  test("acceptStatuses reads a 503 body as an answer; other non-2xx still fail", async () => {
    const ok = await setup(() => json('{"n":2}', 503)).client.get("/healthz", Thing, {
      acceptStatuses: [200, 503],
    });
    expect(ok).toEqual({ ok: true, status: 503, body: { n: 2 } });
    const other = await failure(
      setup(() => json('{"n":2}', 500)).client.get("/healthz", Thing, {
        acceptStatuses: [200, 503],
      }),
    );
    expect(other.kind).toBe("http_status");
  });

  test("the caller names the body in a shape reason", async () => {
    const r = await failure(
      setup(() => json("null")).client.get("/v1/x", Thing, { noun: "matrix" }),
    );
    expect(r.reason).toBe("Switchyard's matrix did not have the expected shape");
  });
});

describe("readWhoAmI", () => {
  test("reads instance_wide from /v1/users/me and ignores the rest", async () => {
    const { client, urls } = setup(() =>
      json(JSON.stringify({ instance_wide: false, name: "x", email: "e@x" })),
    );
    expect(await readWhoAmI(client)).toEqual({
      ok: true,
      status: 200,
      body: { instance_wide: false },
    });
    expect(urls).toEqual(["http://switchyard.test/v1/users/me"]);
  });

  test("a body without instance_wide fails closed as a shape failure", async () => {
    const r = await failure(readWhoAmI(setup(() => json('{"name":"x"}')).client));
    expect(r.kind).toBe("shape");
  });
});
