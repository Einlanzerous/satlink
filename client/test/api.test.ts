import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getOverview } from "../src/api/client";
import { getToken, saveToken } from "../src/api/token";
import { syntheticOverview } from "../dev/seed";

const fetchMock = vi.fn();

function reply(status: number, body: unknown = {}) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  sessionStorage.clear();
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

  test("401 is `unauthorized` and clears the stored token", async () => {
    saveToken("secret-token");
    reply(401, { error: "unauthorized" });
    expect(await getOverview("prod")).toEqual({ ok: false, error: "unauthorized" });
    expect(getToken()).toBeNull();
  });

  test("5xx is `server`, and the token is kept", async () => {
    saveToken("secret-token");
    reply(503, { error: "overview unavailable" });
    expect(await getOverview("prod")).toEqual({ ok: false, error: "server" });
    expect(getToken()).toBe("secret-token");
  });

  test("a network failure or timeout is `network`", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getOverview("prod")).toEqual({ ok: false, error: "network" });
  });

  test("a 404 is `not_found`; another status, bad JSON, a wrong env or a missing section is `invalid`, never data", async () => {
    reply(404);
    expect(await getOverview("prod")).toEqual({ ok: false, error: "not_found" });
    reply(418);
    expect(await getOverview("prod")).toEqual({ ok: false, error: "invalid" });
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    expect(await getOverview("prod")).toEqual({ ok: false, error: "invalid" });
    reply(200, syntheticOverview("dev"));
    expect(await getOverview("prod")).toEqual({ ok: false, error: "invalid" });
    const { box: _box, ...partial } = syntheticOverview("prod");
    reply(200, partial);
    expect(await getOverview("prod")).toEqual({ ok: false, error: "invalid" });
  });

  test("sends the stored token as a bearer header, and nothing when there is none", async () => {
    reply(200, syntheticOverview("prod"));
    await getOverview("prod");
    expect(fetchMock.mock.calls[0]?.[1].headers.Authorization).toBeUndefined();

    saveToken("secret-token");
    reply(200, syntheticOverview("prod"));
    await getOverview("prod");
    expect(fetchMock.mock.calls[1]?.[1].headers.Authorization).toBe("Bearer secret-token");
    expect(String(fetchMock.mock.calls[1]?.[0])).not.toContain("secret-token");
  });
});

describe("API base", () => {
  afterEach(() => vi.unstubAllEnvs());

  test("a non-https, non-loopback absolute base is refused before anything is sent", async () => {
    saveToken("secret-token");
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

describe("token storage", () => {
  test("lives in sessionStorage only", () => {
    saveToken("secret-token");
    expect(sessionStorage.length).toBe(1);
    expect(localStorage.length).toBe(0);
    expect(getToken()).toBe("secret-token");
  });
});
