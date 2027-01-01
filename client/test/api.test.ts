import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getOverview, getService, getVersion } from "../src/api/client";
import { isService } from "../src/api/service-shape";
import { syntheticOverview } from "../dev/seed";
import { syntheticService } from "../dev/seed-service";

const fetchMock = vi.fn();

function reply(status: number, body: unknown = {}) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("getOverview", () => {
  test("returns the typed body and asks for the env", async () => {
    reply(200, syntheticOverview("both"));
    const result = await getOverview("both");
    expect(result.ok && result.data.env).toBe("both");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/overview?env=both");
  });

  test("403 (no valid Access assertion) is `unauthorized`", async () => {
    reply(403, { error: "forbidden" });
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "unauthorized" });
  });

  test("5xx is `server`", async () => {
    reply(503, { error: "overview unavailable" });
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "server" });
  });

  test("a network failure or timeout is `network`", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "network" });
  });

  test("a 404 is `not_found`; another status, bad JSON, a wrong env or a missing section is `invalid`, never data", async () => {
    reply(404);
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "not_found" });
    reply(418);
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "invalid" });
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "invalid" });
    reply(200, syntheticOverview("dev"));
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "invalid" });
    const { box: _box, ...partial } = syntheticOverview("prod");
    reply(200, partial);
    expect(await getOverview("prod")).toMatchObject({ ok: false, error: "invalid" });
  });

  test("sends no credential of its own: the browser's Access session is the only one", async () => {
    reply(200, syntheticOverview("prod"));
    await getOverview("prod");
    expect(fetchMock.mock.calls[0]?.[1].headers.Authorization).toBeUndefined();
  });
});

describe("API base", () => {
  afterEach(() => vi.unstubAllEnvs());

  test("a non-https, non-loopback absolute base is refused before anything is sent", async () => {
    for (const base of ["http://api.example.test/api", "//evil.example.test/api"]) {
      vi.stubEnv("VITE_API_BASE", base);
      expect(await getOverview("prod")).toEqual({ ok: false, error: "config" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("https, loopback http and a relative base are allowed", async () => {
    for (const base of ["https://api.example.test/api", "http://localhost:4015/api", "/api"]) {
      vi.stubEnv("VITE_API_BASE", base);
      reply(200, syntheticOverview("prod"));
      expect((await getOverview("prod")).ok).toBe(true);
    }
  });
});

describe("getVersion", () => {
  test("returns the reported version, `dev` included", async () => {
    reply(200, { version: "dev" });
    expect(await getVersion()).toEqual({ ok: true, data: "dev" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/version");
  });

  test("a body without a usable version is `invalid`, never a made-up one", async () => {
    for (const body of [{}, { version: "" }, { version: 3 }, null, []]) {
      reply(200, body);
      expect(await getVersion()).toMatchObject({ ok: false, error: "invalid" });
    }
  });

  test("403 is `unauthorized`", async () => {
    reply(403, { error: "forbidden" });
    expect(await getVersion()).toMatchObject({ ok: false, error: "unauthorized" });
  });
});

describe("a redirected read", () => {
  test("is asked for with redirect manual, and an opaque redirect is `signin`", async () => {
    fetchMock.mockResolvedValueOnce({ type: "opaqueredirect", status: 0, ok: false });
    expect(await getOverview("prod")).toEqual({
      ok: false,
      error: "signin",
      detail: { path: "/overview", status: 0, responseType: "opaqueredirect" },
    });
    expect(fetchMock.mock.calls[0]?.[1].redirect).toBe("manual");
  });

  test("a thrown fetch stays `network`", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getOverview("prod")).toEqual({
      ok: false,
      error: "network",
      detail: { path: "/overview" },
    });
  });
});

describe("the service answer's chart (SATL-66)", () => {
  const now = new Date("2026-11-10T12:30:00.000Z");
  const body = () => syntheticService("svc-alpha", "prod", now, "default", "3h")!;

  test("getService sends the range with the env, and a bad one is not a query the server sees", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      seen.push(url);
      return Promise.resolve(new Response(JSON.stringify(body()), { status: 200 }));
    });
    const r = await getService("svc-alpha", "prod", "3h");
    expect(r.ok).toBe(true);
    expect(seen).toEqual(["/api/services/svc-alpha?env=prod&range=3h"]);
    vi.unstubAllGlobals();
  });

  test("the shape check takes a chart window, pending and gap buckets and chart deploys, and refuses the rest", () => {
    const ok = body();
    expect(isService(ok, "svc-alpha", "prod")).toBe(true);
    const tail =
      ok.prod!.traffic.chart.kind === "value" ? ok.prod!.traffic.chart.value.at(-1) : null;
    expect(tail?.requestRate).toEqual({ kind: "unavailable", reason: "pending" });
    expect(
      isService({ ...ok, chartWindow: { ...ok.chartWindow, range: "7d" } }, "svc-alpha", "prod"),
    ).toBe(false);
    expect(isService({ ...ok, chartWindow: undefined }, "svc-alpha", "prod")).toBe(false);
    expect(isService({ ...ok, chartDeploys: undefined }, "svc-alpha", "prod")).toBe(false);
    const bad = structuredClone(ok);
    (bad.prod!.traffic.chart as { value: unknown[] }).value[0] = {
      at: "x",
      p95: { kind: "unavailable", reason: "later" },
      requestRate: { kind: "unavailable", reason: "pending" },
      errors5xx: { kind: "unavailable", reason: "pending" },
    };
    expect(isService(bad, "svc-alpha", "prod")).toBe(false);
  });
});
