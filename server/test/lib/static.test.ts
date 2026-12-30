import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import { createApp } from "../../src/app";
import { passingAccess } from "../access-fixture";
import {
  noCollectors,
  noOverview,
  noPractices,
  noEvals,
  noBox,
  noServices,
  noDelivery,
  noAlerts,
} from "../support";

// client/dist is gitignored, so the test builds its own root and injects it.
const { access: ACCESS, headers: ASSERTION } = await passingAccess();
let root: string;
let outside: string;
const SHELL = "<!doctype html><title>shell</title>";

beforeAll(() => {
  const base = mkdtempSync(join(tmpdir(), "satlink-static-"));
  root = join(base, "dist");
  outside = join(base, "secret.txt");
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "index.html"), SHELL);
  writeFileSync(join(root, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(outside, "outside the root");
  symlinkSync(outside, join(root, "assets", "link.txt"));
  // A sibling whose name starts with the root's: a bare prefix check would admit it.
  mkdirSync(join(base, "dist-evil"));
  writeFileSync(join(base, "dist-evil", "x.txt"), "sibling");
});
afterAll(() => rmSync(join(root, ".."), { recursive: true, force: true }));

// The static behaviour is under test, not the gate (access.test.ts): pass everything through,
// except where a test names the real gate.
const OPEN: MiddlewareHandler = async (_c, next) => next();
const app = (staticRoot: string | undefined = root, up = true, access = OPEN) =>
  createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: async () => up,
    collectors: noCollectors,
    overview: noOverview,
    services: noServices,
    practices: noPractices,
    evals: noEvals,
    box: noBox,
    delivery: noDelivery,
    alerts: noAlerts,
    access,
    staticRoot,
  });

describe("serving the built client", () => {
  test("GET / serves index.html, revalidated", async () => {
    const res = await app().request("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SHELL);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  test("an unknown client route falls back to index.html", async () => {
    for (const path of ["/services/alpha", "/practices", "/a/b/c"]) {
      const res = await app().request(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(SHELL);
    }
  });

  test("a hashed bundle is served as itself and cached immutably", async () => {
    const res = await app().request("/assets/index-abc123.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("console.log(1)");
    expect(res.headers.get("cache-control")).toContain("immutable");
  });

  test("a missing file is a 404, never the shell", async () => {
    const res = await app().request("/assets/index-old.js");
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("shell");
  });

  test("HEAD answers with headers and no body", async () => {
    const res = await app().request("/", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  test("GET /api/<unknown> is a JSON 404 and not the SPA (behind the gate)", async () => {
    const a = app(root, true, ACCESS);
    const authed = { headers: ASSERTION };
    for (const path of ["/api/nope", "/api/nope/deeper", "/api", "/api/"]) {
      const res = await a.request(path, authed);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ error: "not found" });
    }
    expect((await a.request("/api/nope")).status).toBe(403);
  });

  test("GET /healthz keeps its section 4 shape on 200 and 503", async () => {
    for (const [up, status] of [
      [true, 200],
      [false, 503],
    ] as const) {
      const res = await app(root, up).request("/healthz");
      expect(res.status).toBe(status);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.status).toBe(up ? "ok" : "degraded");
      expect(Object.keys(body).sort()).toEqual(["collectors", "sha", "status", "version"]);
    }
  });

  test("a path that climbs out of the root never reads outside it", async () => {
    for (const path of [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/assets/../../secret.txt",
      "/%2e%2e%2fsecret.txt",
      "/..%5csecret.txt",
      "/%00.js",
      "/..%2fdist-evil/x.txt",
      "/%252e%252e/secret.txt",
      "/assets/link.txt",
    ]) {
      const res = await app().request(path);
      const body = await res.text();
      expect(body).not.toContain("outside the root");
      expect(body).not.toContain("sibling");
      expect(res.status).not.toBe(200);
    }
  });

  test("a file reached by a traversal is not cached as a hashed bundle", async () => {
    const res = await app().request("/assets/%2e%2e%2findex.html");
    expect(res.headers.get("cache-control")).not.toContain("immutable");
  });

  test("POST to a client route is not served", async () => {
    expect((await app().request("/practices", { method: "POST" })).status).toBe(404);
  });

  test("a root with no index.html is unavailable, not an empty page", async () => {
    const empty = mkdtempSync(join(tmpdir(), "satlink-empty-"));
    try {
      const res = await app(empty).request("/services/alpha");
      expect(res.status).toBe(503);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("with no static root the app serves the API only", async () => {
    const a = createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: async () => true,
      collectors: noCollectors,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: OPEN,
    });
    expect((await a.request("/")).status).toBe(404);
  });
});

// The real icon files, as Vite copies them from client/public to the root of the build (SATL-67).
describe("the favicon files", () => {
  const publicDir = join(import.meta.dir, "../../../client/public");
  const icons = [
    ["/satlink-mark.svg", "image/svg+xml"],
    ["/favicon-32.png", "image/png"],
    ["/touch-icon.png", "image/png"],
  ] as const;
  const iconRoot = () => {
    const dir = mkdtempSync(join(tmpdir(), "satlink-icons-"));
    for (const [path] of icons) copyFileSync(join(publicDir, path), join(dir, path));
    writeFileSync(join(dir, "index.html"), SHELL);
    return dir;
  };

  test("each is served as itself with its content type, revalidated", async () => {
    const dir = iconRoot();
    try {
      for (const [path, type] of icons) {
        const res = await app(dir).request(path);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain(type);
        expect(res.headers.get("cache-control")).toBe("no-cache");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(
          Buffer.from(await res.arrayBuffer()).equals(readFileSync(join(publicDir, path))),
        ).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("they sit behind the Access gate like the shell: 403 without the assertion, 200 with it", async () => {
    const dir = iconRoot();
    try {
      const gated = app(dir, true, ACCESS);
      for (const [path] of icons) {
        expect((await gated.request(path)).status).toBe(403);
        expect((await gated.request(path, { headers: ASSERTION })).status).toBe(200);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
