import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/app";
import {
  EMPTY_SUMMARY,
  noCollectors,
  noOverview,
  noServices,
  noPractices,
  noEvals,
  noBox,
  noDelivery,
  noAlerts,
} from "../support";
import { makeGate } from "../access-fixture";

const GATE = makeGate().gate.middleware;

const SHA = "08679beff57e82e4749793b73bd7337bfeb796e8";

describe("GET /healthz", () => {
  const release = { version: "1.2.3", sha: SHA };

  test("200 with the full identity when the database answers", async () => {
    const app = createApp({
      identity: release,
      probeDatabase: async () => true,
      collectors: noCollectors,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: GATE,
    });
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("application/json");
    expect(await res.json()).toEqual({
      status: "ok",
      version: "1.2.3",
      sha: SHA,
      collectors: EMPTY_SUMMARY,
    });
  });

  test("503 carries the same body shape, identity intact", async () => {
    const app = createApp({
      identity: release,
      probeDatabase: async () => false,
      collectors: noCollectors,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: GATE,
    });
    const res = await app.request("/healthz");
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toStartWith("application/json");
    expect(await res.json()).toEqual({
      status: "degraded",
      version: "1.2.3",
      sha: SHA,
      collectors: null,
    });
  });

  test("a probe that throws is degraded, not a 500", async () => {
    const app = createApp({
      identity: release,
      probeDatabase: async () => {
        throw new Error("boom");
      },
      collectors: noCollectors,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: GATE,
    });
    const res = await app.request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: "degraded" });
  });

  test("a dev build reports version dev and sha null on both paths", async () => {
    const identity = { version: "dev", sha: null };
    const ok = await createApp({
      identity,
      probeDatabase: async () => true,
      collectors: noCollectors,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: GATE,
    }).request("/healthz");
    const bad = await createApp({
      identity,
      probeDatabase: async () => false,
      collectors: noCollectors,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: GATE,
    }).request("/healthz");
    expect(await ok.json()).toEqual({
      status: "ok",
      version: "dev",
      sha: null,
      collectors: EMPTY_SUMMARY,
    });
    expect(await bad.json()).toEqual({
      status: "degraded",
      version: "dev",
      sha: null,
      collectors: null,
    });
  });

  test("needs no credentials and opens no other route", async () => {
    const app = createApp({
      identity: release,
      probeDatabase: async () => true,
      collectors: noCollectors,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: GATE,
    });
    expect((await app.request("/healthz")).status).toBe(200);
    // every other path is behind the Access gate: refused, not 404, with no assertion
    expect((await app.request("/")).status).toBe(403);
  });
});
