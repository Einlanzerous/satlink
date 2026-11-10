import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/app";
import { parseEnv } from "../../src/env";
import { noCollectors, noOverview, noServices, noPractices } from "../support";

const identity = { version: "dev", sha: null };
const app = (apiToken: string | undefined) =>
  createApp({
    identity,
    probeDatabase: async () => true,
    collectors: noCollectors,
    overview: noOverview,
    services: noServices,
    practices: noPractices,
    apiToken,
  });
const bearer = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });

describe("API_TOKEN env", () => {
  const base = { DATABASE_URL: "postgres://localhost/x" };
  test("blank and whitespace are unset, never a configured empty token", () => {
    expect(parseEnv({ ...base, API_TOKEN: "" }).API_TOKEN).toBeUndefined();
    expect(parseEnv({ ...base, API_TOKEN: "   " }).API_TOKEN).toBeUndefined();
    expect(parseEnv(base).API_TOKEN).toBeUndefined();
    expect(parseEnv({ ...base, API_TOKEN: "s3cret" }).API_TOKEN).toBe("s3cret");
  });
  test("the literals undefined and null (a JS interpolation accident) fail boot", () => {
    for (const v of ["undefined", "null", " Undefined ", "NULL"]) {
      expect(() => parseEnv({ ...base, API_TOKEN: v })).toThrow("API_TOKEN");
    }
    expect(parseEnv({ ...base, API_TOKEN: "undefined-but-longer" }).API_TOKEN).toBe(
      "undefined-but-longer",
    );
  });
});

describe("/api bearer gate", () => {
  test("no token configured: every /api request is refused, even the right-looking ones", async () => {
    const a = app(undefined);
    for (const path of ["/api", "/api/collectors", "/api/nope", "/api/collectors/x"]) {
      expect((await a.request(path)).status).toBe(401);
      expect((await a.request(path, bearer(""))).status).toBe(401);
      expect((await a.request(path, bearer("anything"))).status).toBe(401);
    }
  });

  test("wrong, missing, malformed and prefix tokens are refused", async () => {
    const a = app("s3cret");
    expect((await a.request("/api/collectors")).status).toBe(401);
    expect((await a.request("/api/collectors", bearer("s3cre"))).status).toBe(401);
    expect((await a.request("/api/collectors", bearer("s3crets"))).status).toBe(401);
    expect(
      (await a.request("/api/collectors", { headers: { authorization: "Basic s3cret" } })).status,
    ).toBe(401);
    expect(
      (await a.request("/api/collectors", { headers: { authorization: "s3cret" } })).status,
    ).toBe(401);
    const res = await a.request("/api/collectors");
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  test("the right token passes", async () => {
    expect((await app("s3cret").request("/api/collectors", bearer("s3cret"))).status).toBe(200);
  });

  test("/healthz needs no token, configured or not", async () => {
    expect((await app(undefined).request("/healthz")).status).toBe(200);
    expect((await app("s3cret").request("/healthz")).status).toBe(200);
  });
});
