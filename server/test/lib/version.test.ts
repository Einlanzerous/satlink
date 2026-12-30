import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/app";
import { resolveBuildIdentity } from "../../src/lib/build-identity";
import {
  noCollectors,
  noOverview,
  noServices,
  noPractices,
  noEvals,
  noBox,
  noDelivery,
  noAlerts,
} from "../support";
import { ASSERTION_HEADER } from "../../src/lib/access";
import { makeGate, signToken } from "../access-fixture";

const fixture = makeGate();

function appFor(env: { VERSION?: string; GIT_SHA?: string }) {
  return createApp({
    identity: resolveBuildIdentity(env),
    probeDatabase: async () => true,
    collectors: noCollectors,
    overview: noOverview,
    services: noServices,
    practices: noPractices,
    evals: noEvals,
    box: noBox,
    delivery: noDelivery,
    alerts: noAlerts,
    access: fixture.gate.middleware,
  });
}

describe("GET /api/version", () => {
  test("403 without the Access assertion: the route is behind the gate", async () => {
    const res = await appFor({ VERSION: "1.2.3" }).request("/api/version");
    expect(res.status).toBe(403);
  });

  test("reports the injected build version and nothing else", async () => {
    const sha = "08679beff57e82e4749793b73bd7337bfeb796e8";
    const res = await appFor({ VERSION: "1.2.3", GIT_SHA: sha }).request("/api/version", {
      headers: { [ASSERTION_HEADER]: await signToken() },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("application/json");
    expect(await res.json()).toEqual({ version: "1.2.3" });
  });

  test("agrees with /healthz for the same build", async () => {
    const app = appFor({ VERSION: "0.5.1" });
    const health = (await (await app.request("/healthz")).json()) as { version: string };
    const res = await app.request("/api/version", {
      headers: { [ASSERTION_HEADER]: await signToken() },
    });
    expect(((await res.json()) as { version: string }).version).toBe(health.version);
  });

  // The unknown-build fallback: never a repaired or invented version.
  for (const raw of [undefined, "", "latest", "v1.2.3", " 1.2.3 ", "1.2"]) {
    test(`an unusable VERSION (${JSON.stringify(raw)}) reports dev`, async () => {
      const res = await appFor({ VERSION: raw }).request("/api/version", {
        headers: { [ASSERTION_HEADER]: await signToken() },
      });
      expect(await res.json()).toEqual({ version: "dev" });
    });
  }
});
