import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createApp } from "../../src/app";
import {
  ASSERTION_HEADER,
  HARD_EXPIRE_MS,
  JWKS_MAX_BYTES,
  REFETCH_MIN_INTERVAL_MS,
  REFRESH_AFTER_MS,
  TIME_LEEWAY_S,
  parseAllowedEmails,
} from "../../src/lib/access";
import { parseEnv } from "../../src/env";
import {
  ACCESS_ENV,
  AUD,
  ISSUER,
  KEY_A,
  KEY_B,
  KEY_ROGUE,
  OWNER,
  T0,
  T0_S,
  claimsWithout,
  jwksBody,
  makeGate,
  rawToken,
  signToken,
  signedWith,
  validClaims,
} from "../access-fixture";
import {
  EMPTY_SUMMARY,
  noCollectors,
  noOverview,
  noPractices,
  noEvals,
  noServices,
} from "../support";

const appWith = (gate = makeGate()) => {
  const app = createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: async () => true,
    collectors: { ...noCollectors, summary: async () => EMPTY_SUMMARY },
    overview: async () => {
      throw new Error("not under test");
    },
    services: noServices,
    practices: noPractices,
    evals: noEvals,
    access: gate.gate.middleware,
  });
  return { app, ...gate };
};
const hdr = (token: string) => ({ headers: { [ASSERTION_HEADER]: token } });
/** The request a valid assertion should admit: it reaches the route (a 503 from the stub). */
const status = async (token: string | undefined, path = "/api/overview") => {
  const { app } = appWith();
  return (await app.request(path, token === undefined ? {} : hdr(token))).status;
};
const ADMITTED = 503; // the stubbed overview throws; any non-403 shows the gate let it through

describe("the assertion check: refusals", () => {
  test("a valid token reaches the route, with no Authorization header", async () => {
    expect(await status(await signToken())).toBe(ADMITTED);
  });

  test("a missing assertion is 403 with a fixed body", async () => {
    const { app } = appWith();
    const res = await app.request("/api/overview");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  test("wrong aud or iss", async () => {
    expect(await status(await signToken(validClaims({ aud: ["someone-else"] })))).toBe(403);
    expect(await status(await signToken(validClaims({ aud: "someone-else" })))).toBe(403);
    expect(await status(await signToken(claimsWithout("aud")))).toBe(403);
    expect(await status(await signToken(validClaims({ iss: "https://evil.example.test" })))).toBe(
      403,
    );
    expect(await status(await signToken(claimsWithout("iss")))).toBe(403);
  });

  test("aud as an array is accepted when it contains CF_ACCESS_AUD, and a string when equal", async () => {
    expect(await status(await signToken(validClaims({ aud: ["x", AUD, "y"] })))).toBe(ADMITTED);
    expect(await status(await signToken(validClaims({ aud: AUD })))).toBe(ADMITTED);
    expect(await status(await signToken(validClaims({ aud: ["x", "y"] })))).toBe(403);
  });

  test("expiry has no leeway: exp at the clock is refused, one second ahead admitted", async () => {
    expect(await status(await signToken(validClaims({ exp: T0_S - 1 })))).toBe(403);
    expect(await status(await signToken(validClaims({ exp: T0_S })))).toBe(403);
    expect(await status(await signToken(validClaims({ exp: T0_S + 1 })))).toBe(ADMITTED);
  });

  test("nbf and iat: 60 s ahead is accepted (the named leeway), 120 s is refused", async () => {
    expect(TIME_LEEWAY_S).toBe(60);
    for (const claim of ["nbf", "iat"]) {
      expect(await status(await signToken(validClaims({ [claim]: T0_S + 60 })))).toBe(ADMITTED);
      expect(await status(await signToken(validClaims({ [claim]: T0_S + 61 })))).toBe(403);
      expect(await status(await signToken(validClaims({ [claim]: T0_S + 120 })))).toBe(403);
    }
  });

  test("a token with no exp is refused, though Hono would accept it", async () => {
    expect(await status(await signToken(claimsWithout("exp")))).toBe(403);
  });

  test("exp, nbf or iat present but not a finite number is refused", async () => {
    for (const claim of ["exp", "nbf", "iat"]) {
      for (const bad of ["123", null, {}, [], true, Number.POSITIVE_INFINITY]) {
        // Infinity serialises to null in JSON: still present, still not a number
        expect(await status(await signToken(validClaims({ [claim]: bad })))).toBe(403);
      }
    }
  });

  test("alg none, HS256 signed with the public key, and ES256 are refused; only RS256", async () => {
    expect(
      await status(rawToken({ alg: "none", typ: "JWT", kid: KEY_A.kid }, validClaims(), "")),
    ).toBe(403);
    expect(await status(rawToken({ alg: "none", typ: "JWT", kid: KEY_A.kid }))).toBe(403);
    expect(await status(await signedWith("HS256"))).toBe(403);
    expect(await status(await signedWith("ES256"))).toBe(403);
    expect(await status(rawToken({ alg: "RS384", typ: "JWT", kid: KEY_A.kid }))).toBe(403);
  });

  test("no kid is refused", async () => {
    expect(await status(rawToken({ alg: "RS256", typ: "JWT" }))).toBe(403);
    expect(await status(rawToken({ alg: "RS256", typ: "JWT", kid: "" }))).toBe(403);
    expect(await status(rawToken({ alg: "RS256", typ: "JWT", kid: 7 }))).toBe(403);
  });

  test("a signature from another key under a listed kid is refused", async () => {
    expect(await status(await signToken(validClaims(), KEY_ROGUE))).toBe(403);
  });

  test("a Bearer-prefixed value is refused, the bare JWT is what is read", async () => {
    const token = await signToken();
    expect(await status(`Bearer ${token}`)).toBe(403);
    expect(await status(`bearer ${token}`)).toBe(403);
    // (surrounding whitespace never reaches the check: the Headers API trims it)
    expect(await status(`${token}.extra`)).toBe(403);
    expect(await status(`${token}, ${token}`)).toBe(403);
    // and a bearer in Authorization alone admits nothing
    const { app } = appWith();
    expect(
      (await app.request("/api/overview", { headers: { authorization: `Bearer ${token}` } }))
        .status,
    ).toBe(403);
  });

  test("an email that is missing, empty, not a string or not on the allowlist", async () => {
    expect(await status(await signToken(claimsWithout("email")))).toBe(403);
    for (const bad of ["", " ", 7, null, [OWNER], { a: OWNER }, true]) {
      expect(await status(await signToken(validClaims({ email: bad })))).toBe(403);
    }
    expect(await status(await signToken(validClaims({ email: "other@example.test" })))).toBe(403);
  });

  test("a service-token assertion (no email, a common_name) is refused", async () => {
    const claims = claimsWithout("email");
    claims.common_name = "0123456789abcdef.access";
    expect(await status(await signToken(claims))).toBe(403);
  });

  test("oversized and junk header values are refused", async () => {
    expect(await status("x".repeat(20_000))).toBe(403);
    expect(await status("a.b")).toBe(403);
    expect(await status("....")).toBe(403);
    expect(await status("not a jwt")).toBe(403);
  });
});

describe("allowlist matching", () => {
  const gateFor = (raw: string) => makeGate({ allowedEmails: parseAllowedEmails(raw) });
  const admits = async (raw: string, email: unknown) => {
    const { app } = appWith(gateFor(raw));
    const res = await app.request("/api/overview", hdr(await signToken(validClaims({ email }))));
    return res.status !== 403;
  };

  test("letter case and whitespace around entries are ignored", async () => {
    expect(await admits("  Owner@Example.TEST ", OWNER)).toBe(true);
    expect(await admits("a@example.test,\t Owner@example.test\n", OWNER)).toBe(true);
    expect(await admits(OWNER, "OWNER@EXAMPLE.TEST")).toBe(true);
  });

  test("a trailing, doubled or blank entry never matches an empty email", async () => {
    for (const raw of [`${OWNER},`, `${OWNER},,`, `,${OWNER}`, `${OWNER}, ,x@example.test`, " ,"]) {
      expect(await admits(raw, "")).toBe(false);
      expect(await admits(raw, " ")).toBe(false);
    }
    expect(parseAllowedEmails(" , ,").size).toBe(0);
    expect([...parseAllowedEmails(`${OWNER},,`)]).toEqual([OWNER]);
  });

  test("no prefix, suffix, wildcard or domain match", async () => {
    expect(await admits(OWNER, "owner@example.test.evil.test")).toBe(false);
    expect(await admits(OWNER, "xowner@example.test")).toBe(false);
    expect(await admits(OWNER, "owner@example.tes")).toBe(false);
    expect(await admits("*@example.test", OWNER)).toBe(false);
    expect(await admits("@example.test", OWNER)).toBe(false);
    expect(await admits("example.test", OWNER)).toBe(false);
    expect(await admits("owner@*", OWNER)).toBe(false);
    expect(await admits(OWNER, "owner@example.test\n")).toBe(false);
  });

  test("lower-casing is ASCII only: a Kelvin sign does not become k", async () => {
    expect(await admits("k@example.test", "K@example.test")).toBe(false);
  });
});

describe("/healthz and the routes the gate leaves alone or closes", () => {
  test("GET /healthz answers with no assertion, the same shape on 200 and 503", async () => {
    for (const [up, code] of [
      [true, 200],
      [false, 503],
    ] as const) {
      const g = makeGate();
      const app = createApp({
        identity: { version: "dev", sha: null },
        probeDatabase: async () => up,
        collectors: { ...noCollectors, summary: async () => EMPTY_SUMMARY },
        overview: noOverview,
        services: noServices,
        practices: noPractices,
        evals: noEvals,
        access: g.gate.middleware,
      });
      const res = await app.request("/healthz");
      expect(res.status).toBe(code);
      expect(Object.keys((await res.json()) as object).sort()).toEqual([
        "collectors",
        "sha",
        "status",
        "version",
      ]);
      expect(g.certs.calls).toHaveLength(0); // no key fetch for the open route
    }
  });

  test("GET /healthz/, //healthz, /healthz/x, /healthzfoo, POST and HEAD /healthz are 403", async () => {
    const { app } = appWith();
    for (const path of [
      "/healthz/",
      "//healthz",
      "/healthz/x",
      "/healthzfoo",
      "/HEALTHZ",
      "/%68ealthz/",
    ]) {
      expect((await app.request(path)).status).toBe(403);
    }
    expect((await app.request("/healthz", { method: "POST" })).status).toBe(403);
    expect((await app.request("/healthz", { method: "HEAD" })).status).toBe(403);
    expect((await app.request("/healthz", { method: "OPTIONS" })).status).toBe(403);
  });

  test("no non-GET route is registered under /api", () => {
    const { app } = appWith();
    const writes = app.routes.filter(
      (r) => r.path.startsWith("/api") && !["GET", "ALL"].includes(r.method),
    );
    expect(writes).toEqual([]);
  });

  test("a POST to /api is 403 without an assertion and 404 with a valid one", async () => {
    const { app } = appWith();
    expect((await app.request("/api/overview", { method: "POST" })).status).toBe(403);
    expect((await app.request("/api", { method: "POST" })).status).toBe(403);
    const ok = hdr(await signToken());
    expect((await app.request("/api/overview", { method: "POST", ...ok })).status).toBe(404);
    expect((await app.request("/api/nope", { method: "POST", ...ok })).status).toBe(404);
  });

  test("the client's routes are gated as well", async () => {
    const { app } = appWith();
    expect((await app.request("/")).status).toBe(403);
    expect((await app.request("/practices")).status).toBe(403);
  });

  test("the check uses verifyWithJwks with keys, never hono/jwk or a jwks_uri", () => {
    const src = readFileSync(new URL("../../src/lib/access.ts", import.meta.url), "utf8");
    const code = src.replace(/\/\/.*$/gm, "");
    expect(code).toContain("verifyWithJwks");
    expect(code).toContain("keys: verifyKeys");
    expect(code).not.toContain("hono/jwk");
    expect(code).not.toContain("jwks_uri");
  });
});

describe("the JWKS cache", () => {
  const MIN = REFETCH_MIN_INTERVAL_MS;
  /** A token good for far longer than HARD_EXPIRE, so only the cache decides. */
  const longLived = (key = KEY_A) =>
    signToken(validClaims({ exp: T0_S + 10 * 24 * 3600, iat: T0_S - 10, nbf: T0_S - 10 }), key);
  const ask = async (g: ReturnType<typeof appWith>, token: string) =>
    (await g.app.request("/api/overview", hdr(token))).status;
  const failing = (g: ReturnType<typeof appWith>) => {
    g.certs.respond = async () => new Response("nope", { status: 500 });
  };

  test("the constants are one hour, 24 hours and one minute", () => {
    expect(REFRESH_AFTER_MS).toBe(3_600_000);
    expect(HARD_EXPIRE_MS).toBe(86_400_000);
    expect(MIN).toBe(60_000);
  });

  test("the first request fetches the certs of the team domain; later ones hit the cache", async () => {
    const g = appWith();
    const token = await longLived();
    expect(await ask(g, token)).toBe(ADMITTED);
    expect(g.certs.calls).toHaveLength(1);
    expect(g.certs.calls[0]!.url).toBe(`${ISSUER}/cdn-cgi/access/certs`);
    expect(g.certs.calls[0]!.init?.redirect).toBe("error");
    await ask(g, token);
    await ask(g, token);
    expect(g.certs.calls).toHaveLength(1);
  });

  test("REFRESH_AFTER: no fetch one ms before, exactly one at one ms after, and a success replaces the keys", async () => {
    const g = appWith();
    const tokenA = await longLived();
    await ask(g, tokenA);
    g.clock.t = T0 + REFRESH_AFTER_MS - 1;
    await ask(g, tokenA);
    expect(g.certs.calls).toHaveLength(1);
    // Cloudflare rotated: the refresh now serves only kid-b
    g.certs.respond = async () => new Response(jwksBody(KEY_B), { status: 200 });
    g.clock.t = T0 + REFRESH_AFTER_MS + 1;
    expect(await ask(g, await longLived(KEY_B))).toBe(ADMITTED);
    expect(g.certs.calls).toHaveLength(2);
    expect(await ask(g, tokenA)).toBe(403); // kid-a is gone
  });

  test("a failed refresh keeps the cached keys verifying and waits a minute", async () => {
    const g = appWith();
    const token = await longLived();
    await ask(g, token);
    failing(g);
    g.clock.t = T0 + REFRESH_AFTER_MS + 1;
    expect(await ask(g, token)).toBe(ADMITTED);
    expect(g.certs.calls).toHaveLength(2);
    g.clock.t += MIN - 1;
    expect(await ask(g, token)).toBe(ADMITTED);
    expect(g.certs.calls).toHaveLength(2);
    g.clock.t += 1;
    expect(await ask(g, token)).toBe(ADMITTED);
    expect(g.certs.calls).toHaveLength(3);
  });

  test("a cold cache whose first fetch fails refuses until the minute passes (fail closed)", async () => {
    const g = appWith();
    failing(g);
    const token = await longLived();
    expect(await ask(g, token)).toBe(403);
    expect(g.certs.calls).toHaveLength(1);
    g.clock.t += MIN - 1;
    expect(await ask(g, token)).toBe(403);
    expect(g.certs.calls).toHaveLength(1);
    g.certs.respond = async () => new Response(jwksBody(KEY_A), { status: 200 });
    g.clock.t += 1;
    expect(await ask(g, token)).toBe(ADMITTED);
    expect(g.certs.calls).toHaveLength(2);
  });

  test("HARD_EXPIRE counts from the last success: valid one ms before, 403 one ms after until a fetch succeeds", async () => {
    const g = appWith();
    const token = await longLived();
    await ask(g, token);
    failing(g);
    for (let t = T0 + MIN; t < T0 + HARD_EXPIRE_MS - 1; t += 6 * 3_600_000) {
      g.clock.t = t;
      expect(await ask(g, token)).toBe(ADMITTED);
    }
    g.clock.t = T0 + HARD_EXPIRE_MS - 1;
    expect(await ask(g, token)).toBe(ADMITTED);
    g.clock.t = T0 + HARD_EXPIRE_MS + 1;
    expect(await ask(g, token)).toBe(403);
    // still refused while every fetch fails, however many minutes go by
    g.clock.t += 5 * MIN;
    expect(await ask(g, token)).toBe(403);
    g.certs.respond = async () => new Response(jwksBody(KEY_A), { status: 200 });
    g.clock.t += MIN;
    expect(await ask(g, token)).toBe(ADMITTED);
  });

  test("a clock that moves backwards never makes old keys fresh, and never storms the certs endpoint", async () => {
    const g = appWith();
    const token = await longLived();
    await ask(g, token);
    failing(g);
    // hours back: the age is negative, so the keys are not trusted and one attempt is made
    g.clock.t = T0 - 3 * 3_600_000;
    expect(await ask(g, token)).toBe(403);
    const calls = g.certs.calls.length;
    for (let i = 0; i < 20; i++) expect(await ask(g, token)).toBe(403);
    expect(g.certs.calls.length).toBeLessThanOrEqual(calls + 1);
    // back after a failed attempt (t < lastAttempt): the limiter still holds on the new timeline
    g.clock.t -= 3_600_000;
    await ask(g, token);
    const after = g.certs.calls.length;
    for (let i = 0; i < 20; i++) await ask(g, token);
    expect(g.certs.calls.length).toBeLessThanOrEqual(after + 1);
  });

  test("an unknown kid forces at most one refresh a minute, however many requests, then 403", async () => {
    const g = appWith();
    await ask(g, await longLived());
    const unknown = await longLived(KEY_B); // kid-b, never served
    g.clock.t = T0 + 5 * MIN; // a minute since the last attempt
    for (let i = 0; i < 25; i++) expect(await ask(g, unknown)).toBe(403);
    expect(g.certs.calls).toHaveLength(2);
    g.clock.t += MIN - 1;
    for (let i = 0; i < 5; i++) await ask(g, unknown);
    expect(g.certs.calls).toHaveLength(2);
    g.clock.t += 1;
    await ask(g, unknown);
    expect(g.certs.calls).toHaveLength(3);
  });

  test("an unknown kid that the refresh does serve is admitted (a key rotation)", async () => {
    const g = appWith();
    await ask(g, await longLived());
    g.certs.respond = async () => new Response(jwksBody(KEY_A, KEY_B), { status: 200 });
    g.clock.t = T0 + 5 * MIN;
    expect(await ask(g, await longLived(KEY_B))).toBe(ADMITTED);
  });

  test("junk that is not RS256 never buys a refresh", async () => {
    const g = appWith();
    await ask(g, await longLived());
    g.clock.t = T0 + 5 * MIN;
    await ask(g, rawToken({ alg: "none", kid: "unknown" }));
    await ask(g, rawToken({ alg: "RS256" }));
    await ask(g, "garbage");
    expect(g.certs.calls).toHaveLength(1);
  });

  test("a cold cache with a hung fetch is 403 within the deadline", async () => {
    const g = appWith(makeGate({ deadlineMs: 40 }));
    let aborted = false;
    g.certs.respond = (init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    const started = Date.now();
    expect(await ask(g, await longLived())).toBe(403);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(aborted).toBe(true);
    expect(g.logs.some((l) => l.includes("timeout"))).toBe(true);
  });

  test("20 concurrent requests on a cold cache make one fetch", async () => {
    const g = appWith();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    g.certs.respond = async () => {
      await gate;
      return new Response(jwksBody(KEY_A), { status: 200 });
    };
    const token = await longLived();
    const all = Promise.all(Array.from({ length: 20 }, () => ask(g, token)));
    await Bun.sleep(10);
    release();
    expect(await all).toEqual(Array(20).fill(ADMITTED));
    expect(g.certs.calls).toHaveLength(1);
  });

  test("20 concurrent requests on a stale cache make one fetch", async () => {
    const g = appWith();
    const token = await longLived();
    await ask(g, token);
    g.clock.t = T0 + REFRESH_AFTER_MS + 1;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    g.certs.respond = async () => {
      await gate;
      return new Response(jwksBody(KEY_A), { status: 200 });
    };
    const all = Promise.all(Array.from({ length: 20 }, () => ask(g, token)));
    await Bun.sleep(10);
    release();
    await all;
    expect(g.certs.calls).toHaveLength(2);
  });

  test("an over-cap body is bad_response and is never parsed", async () => {
    const g = appWith();
    // valid JSON that WOULD admit the token if it were parsed
    const padded = jwksBody(KEY_A) + " ".repeat(JWKS_MAX_BYTES + 1);
    g.certs.respond = async () => new Response(padded, { status: 200 });
    expect(await ask(g, await longLived())).toBe(403);
    expect(g.logs).toContain("[access] jwks fetch failed: bad_response");
  });

  test("a redirect, a network error, a non-JSON body and a key set with no RSA key each refuse, with a class", async () => {
    const cases: [string, () => Promise<Response>][] = [
      [
        "network",
        async () => {
          throw new TypeError("redirect mode is set to error");
        },
      ],
      ["bad_response", async () => new Response("<html>", { status: 200 })],
      ["bad_response", async () => new Response(jwksBody(KEY_A), { status: 302 })],
      ["bad_response", async () => new Response(JSON.stringify({ nokeys: 1 }), { status: 200 })],
      ["no_key", async () => new Response(JSON.stringify({ keys: [] }), { status: 200 })],
      [
        "no_key",
        async () =>
          new Response(JSON.stringify({ keys: [{ kid: "kid-a", kty: "oct", k: "x" }] }), {
            status: 200,
          }),
      ],
    ];
    for (const [cls, respond] of cases) {
      const g = appWith();
      g.certs.respond = respond;
      expect(await ask(g, await longLived())).toBe(403);
      expect(g.logs).toEqual([`[access] jwks fetch failed: ${cls}`]);
    }
  });

  test("failures log one line each with a class and no token or key material", async () => {
    const g = appWith();
    failing(g);
    const token = await longLived();
    await ask(g, token);
    for (const line of g.logs) {
      expect(line).toMatch(/^\[access\] jwks fetch failed: (timeout|network|bad_response|no_key)$/);
      expect(line).not.toContain(token);
    }
    expect(g.logs).toHaveLength(1);
  });
});

describe("refusal counting", () => {
  test("refusals are counted by class and logged once on flush, never with the assertion", async () => {
    const g = appWith();
    const secret = await signToken(validClaims({ email: "stranger@example.test" }));
    await g.app.request("/api/overview");
    await g.app.request("/api/overview");
    await g.app.request("/api/overview", hdr(secret));
    g.gate.flushRefusals();
    expect(g.logs).toEqual(["[access] refused 3 requests in the last minute (missing 2, email 1)"]);
    expect(g.logs.join("\n")).not.toContain(secret);
    g.gate.flushRefusals(); // nothing new: no line
    expect(g.logs).toHaveLength(1);
  });
});

describe("the Access environment", () => {
  const base = { DATABASE_URL: "postgres://localhost/x" };

  test("the three variables are required and unprefixed: absent or blank fails boot", () => {
    for (const name of ["CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "ACCESS_ALLOWED_EMAILS"]) {
      expect(() => parseEnv({ ...base, ...ACCESS_ENV, [name]: undefined })).toThrow(name);
      expect(() => parseEnv({ ...base, ...ACCESS_ENV, [name]: "" })).toThrow(name);
      expect(() => parseEnv({ ...base, ...ACCESS_ENV, [name]: "   " })).toThrow(name);
    }
    expect(() => parseEnv(base)).toThrow(/CF_ACCESS_TEAM_DOMAIN.*CF_ACCESS_AUD/);
  });

  test("values parse: the domain lower-cased, the allowlist a normalised set", () => {
    const env = parseEnv({
      ...base,
      CF_ACCESS_TEAM_DOMAIN: " Team.Example.Test ",
      CF_ACCESS_AUD: AUD,
      ACCESS_ALLOWED_EMAILS: ` Owner@Example.Test, ,second@example.test,`,
    });
    expect(env.CF_ACCESS_TEAM_DOMAIN).toBe("team.example.test");
    expect([...env.ACCESS_ALLOWED_EMAILS]).toEqual([OWNER, "second@example.test"]);
  });

  test("a team domain with a scheme, port or path, an AUD with a space, and an allowlist of only commas fail", () => {
    for (const bad of [
      "https://team.example.test",
      "team.example.test:443",
      "team.example.test/x",
    ]) {
      expect(() => parseEnv({ ...base, ...ACCESS_ENV, CF_ACCESS_TEAM_DOMAIN: bad })).toThrow(
        "CF_ACCESS_TEAM_DOMAIN",
      );
    }
    expect(() => parseEnv({ ...base, ...ACCESS_ENV, CF_ACCESS_AUD: "a b" })).toThrow(
      "CF_ACCESS_AUD",
    );
    expect(() => parseEnv({ ...base, ...ACCESS_ENV, ACCESS_ALLOWED_EMAILS: " , ," })).toThrow(
      "ACCESS_ALLOWED_EMAILS",
    );
  });

  test("API_TOKEN is no longer read: it is not in the parsed environment", () => {
    const env = parseEnv({ ...base, ...ACCESS_ENV, API_TOKEN: "x" }) as Record<string, unknown>;
    expect("API_TOKEN" in env).toBe(false);
  });
});

describe("the server no longer carries the bearer gate", () => {
  const grepSources = (...args: string[]) =>
    Bun.spawnSync(["grep", ...args, "src", "../client/src"], {
      cwd: new URL("../..", import.meta.url).pathname,
    }).stdout.toString();

  test("no source under server/src or client/src reads API_TOKEN or builds an Authorization bearer", () => {
    expect(grepSources("-rnE", "API_TOKEN|apiToken|bearerAuth")).toBe("");
  });

  // The retired bearer token lived in sessionStorage, so its use stays closed to one file: the
  // record that limits the sign-in reload (SATL-157), which holds a time and API paths.
  test("only the sign-in reload record names sessionStorage", () => {
    expect(grepSources("-rlE", "sessionStorage")).toBe("../client/src/lib/signin-reload.ts\n");
  });
});
