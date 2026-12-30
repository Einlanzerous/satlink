import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTAINER_MEMORY_METRIC } from "@satlink/shared";

import {
  isRunning,
  limitOf,
  memoryReading,
  parseMemoryEntry,
  usageOf,
} from "../../src/collector/collectors/probe-docker/container-memory";
import { createContainerMemoryCollector } from "../../src/collector/collectors/probe-docker/container-memory-collector";
import { createDockerCollector } from "../../src/collector/collectors/probe-docker/docker";
import { projectInspect, readState } from "../../src/collector/collectors/probe-docker/state-file";
import { readStats } from "../../src/host/docker-state-export";
import { buildCollectors } from "../../src/collector/registry";
import { parseEnv } from "../../src/env";
import { ACCESS_ENV } from "../access-fixture";
import inspectFixture from "./fixtures/docker/inspect.json";
import cgroup1 from "./fixtures/docker/stats-cgroup1.json";
import cgroup2 from "./fixtures/docker/stats-cgroup2.json";
import empty from "./fixtures/docker/stats-empty.json";
import noLimit from "./fixtures/docker/stats-no-limit.json";

const ID = inspectFixture.Id;
const NOW = new Date("2026-11-13T12:00:00.000Z");
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const ctx = () => ({ signal: new AbortController().signal });
const running = (memory: number) => ({ ...inspectFixture, HostConfig: { Memory: memory } });
const stopped = (memory = 0) => ({
  ...running(memory),
  State: { ...inspectFixture.State, Running: false, Status: "exited" },
});

describe("usage minus cache, from recorded stats bodies", () => {
  test("cgroup v2: usage minus inactive_file", () => {
    expect(usageOf(cgroup2)).toBe(536870912 - 134217728);
  });
  test("cgroup v1: usage minus total_inactive_file", () => {
    expect(usageOf(cgroup1)).toBe(536870912 - 134217728);
  });
  test("a body that does not break usage down keeps the raw usage", () => {
    expect(usageOf({ memory_stats: { usage: 100 * MIB } })).toBe(100 * MIB);
    expect(usageOf({ memory_stats: { usage: 100 * MIB, stats: {} } })).toBe(100 * MIB);
  });
  test("a cache larger than usage is not subtracted into a negative", () => {
    expect(usageOf({ memory_stats: { usage: 10, stats: { inactive_file: 99 } } })).toBe(10);
  });
  test("an empty or malformed body is null, never 0", () => {
    for (const bad of [
      empty,
      {},
      null,
      "x",
      [],
      { memory_stats: { usage: -1 } },
      { memory_stats: { usage: "5" } },
      { memory_stats: { usage: 1.5 } },
      { memory_stats: { usage: 2 ** 60 } },
      { memory_stats: { usage: Number.NaN } },
    ]) {
      expect(usageOf(bad)).toBeNull();
    }
  });
});

describe("the limit", () => {
  test("comes from inspect HostConfig.Memory; 0 is no limit, not a limit of 0", () => {
    expect(limitOf(running(8 * GIB))).toBe(8 * GIB);
    expect(limitOf(running(0))).toBeNull();
  });
  test("an unreadable HostConfig is undefined, not made up", () => {
    expect(limitOf(inspectFixture)).toBeUndefined();
    expect(limitOf({ HostConfig: { Memory: -1 } })).toBeUndefined();
    expect(limitOf({ HostConfig: { Memory: "8g" } })).toBeUndefined();
  });
  test("with no limit set the stats body's host-total limit is ignored", () => {
    expect(memoryReading(running(0), noLimit)).toEqual({
      state: "sampled",
      usageBytes: 100 * MIB,
      limitBytes: null,
    });
  });
});

describe("memoryReading", () => {
  test("running with a limit is sampled", () => {
    expect(memoryReading(running(8 * GIB), cgroup2)).toEqual({
      state: "sampled",
      usageBytes: 402653184,
      limitBytes: 8 * GIB,
    });
  });
  test("a stopped container is stopped, and its zeroed stats body is not read", () => {
    expect(memoryReading(stopped(), empty)).toEqual({ state: "stopped" });
    expect(memoryReading(stopped(), { memory_stats: { usage: 0 } })).toEqual({ state: "stopped" });
    expect(isRunning({ State: { Running: true, Restarting: true } })).toBe(false);
    expect(isRunning({})).toBe(false);
  });
  test("a failed call (no body) or an empty body is failed, never zero", () => {
    expect(memoryReading(running(0), undefined)).toEqual({ state: "failed" });
    expect(memoryReading(running(0), empty)).toEqual({ state: "failed" });
    expect(memoryReading(inspectFixture, cgroup2)).toEqual({ state: "failed" }); // limit unreadable
  });
});

describe("the exporter projection carries memory", () => {
  test("with a stats map the file has a memory section; the container fields are unchanged", () => {
    const out = projectInspect([running(8 * GIB)], NOW, new Map([[ID, cgroup2]]));
    expect(Object.keys(out.containers[0]!).sort()).toEqual([
      "health",
      "id",
      "imageRevision",
      "name",
      "restartCount",
      "startedAtS",
      "status",
    ]);
    expect(out.memory).toEqual({
      containers: [
        { id: ID, name: "lyceum", state: "sampled", usageBytes: 402653184, limitBytes: 8 * GIB },
      ],
    });
  });
  test("a running container whose call failed is failed; the stats body is not copied", () => {
    const out = projectInspect([running(0)], NOW, new Map());
    expect(out.memory!.containers).toEqual([{ id: ID, name: "lyceum", state: "failed" }]);
    const text = JSON.stringify(projectInspect([running(0)], NOW, new Map([[ID, cgroup1]])));
    for (const s of ["cpu_stats", "total_rss", "FAKE-SECRET", "Env"]) expect(text).not.toContain(s);
  });
  test("without a stats map there is no memory section (the old shape)", () => {
    expect("memory" in projectInspect([running(0)], NOW)).toBe(false);
  });
});

describe("reading the file", () => {
  const file = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      ...projectInspect([running(8 * GIB)], NOW, new Map([[ID, cgroup2]])),
      ...over,
    });
  const collect = (text: string | null) =>
    createContainerMemoryCollector(
      { DOCKER_STATE_FILE: "/state/docker-state.json" },
      { readFile: async () => text, now: () => NOW },
    ).collect(ctx());

  test("usage and limit samples, one subject per container name, labelled with the id", async () => {
    const r = await collect(file());
    expect(r).toEqual({
      samples: [
        {
          subject: "lyceum",
          metric: CONTAINER_MEMORY_METRIC.usageBytes,
          ts: NOW,
          value: 402653184,
          labels: { container_id: ID },
        },
        {
          subject: "lyceum",
          metric: CONTAINER_MEMORY_METRIC.limitBytes,
          ts: NOW,
          value: 8 * GIB,
          labels: { container_id: ID },
        },
      ],
    });
  });

  test("no limit stores usage and no limit sample at all", async () => {
    const text = JSON.stringify(projectInspect([running(0)], NOW, new Map([[ID, noLimit]])));
    const r = await collect(text);
    if (!("samples" in r)) throw new Error("expected samples");
    expect(r.samples.map((s) => s.metric)).toEqual([CONTAINER_MEMORY_METRIC.usageBytes]);
    expect(r.samples[0]!.value).toBe(100 * MIB);
  });

  test("a stopped container yields no sample; the others still do", async () => {
    const other = { ...running(0), Id: "a".repeat(64), Name: "/other" };
    const text = JSON.stringify(
      projectInspect([stopped(), other], NOW, new Map([["a".repeat(64), noLimit]])),
    );
    const r = await collect(text);
    if (!("samples" in r)) throw new Error("expected samples");
    expect(new Set(r.samples.map((s) => s.subject))).toEqual(new Set(["other"]));
  });

  test("only stopped containers: unavailable, not an empty success", async () => {
    const text = JSON.stringify(projectInspect([stopped()], NOW, new Map()));
    expect(await collect(text)).toEqual({
      unavailable: "no running container has a memory reading",
    });
  });

  test("every stats call failed: unavailable with a fixed reason, never zero samples", async () => {
    const text = JSON.stringify(projectInspect([running(0)], NOW, new Map()));
    expect(await collect(text)).toEqual({
      unavailable: "container memory could not be read for any running container",
    });
  });

  test("a partial failure keeps the readable containers and gives the failed one nothing", async () => {
    const other = { ...running(0), Id: "a".repeat(64), Name: "/other" };
    const text = JSON.stringify(
      projectInspect([running(0), other], NOW, new Map([["a".repeat(64), noLimit]])),
    );
    const r = await collect(text);
    if (!("samples" in r)) throw new Error("expected samples");
    expect(new Set(r.samples.map((s) => s.subject))).toEqual(new Set(["other"]));
  });

  test("a file from an older exporter (no memory section) is unavailable, not zero", async () => {
    const old = JSON.stringify(projectInspect([running(0)], NOW));
    expect(await collect(old)).toEqual({
      unavailable: "docker state file has no container memory (exporter predates it)",
    });
    // ...and the Docker collector keeps reading the same old file exactly as before.
    const docker = await createDockerCollector(
      { DOCKER_STATE_FILE: "/s" },
      { readFile: async () => old, now: () => NOW },
    ).collect(ctx());
    expect("samples" in docker).toBe(true);
  });

  test("a new file read by the Docker collector yields the same samples as one without memory", async () => {
    const docker = await createDockerCollector(
      { DOCKER_STATE_FILE: "/s" },
      { readFile: async () => file(), now: () => NOW, watched: [] },
    ).collect(ctx());
    if (!("samples" in docker)) throw new Error("expected samples");
    expect(docker.samples).toHaveLength(4); // the three, and the running state (SATL-181)
  });

  test("a malformed memory section reads as absent; bad entries are dropped", async () => {
    for (const memory of ["x", { containers: "x" }, null, 5]) {
      expect(await collect(file({ memory }))).toEqual({
        unavailable: "docker state file has no container memory (exporter predates it)",
      });
    }
    const hostile = [
      { id: ID, name: "ok", state: "sampled", usageBytes: -1, limitBytes: null },
      { id: ID, name: "ok", state: "sampled", usageBytes: 5, limitBytes: 0 },
      { id: ID, name: "ok", state: "sampled", usageBytes: "5", limitBytes: null },
      { id: ID, name: "ok", state: "sampled", usageBytes: 5 },
      { id: "../x", name: "ok", state: "stopped" },
      { id: ID, name: "has space", state: "stopped" },
      { id: ID, name: "ok", state: "zero" },
      {
        id: "b".repeat(64),
        name: "good",
        state: "sampled",
        usageBytes: 7,
        limitBytes: null,
        Env: ["X"],
      },
    ];
    const r = await collect(file({ memory: { containers: hostile } }));
    if (!("samples" in r)) throw new Error("expected samples");
    expect(r.samples).toHaveLength(1);
    expect(r.samples[0]).toMatchObject({ subject: "good", value: 7 });
    expect(parseMemoryEntry(hostile[7])).toEqual({
      id: "b".repeat(64),
      name: "good",
      state: "sampled",
      usageBytes: 7,
      limitBytes: null,
    });
  });

  test("stale, missing and unset are unavailable with the Docker collector's reasons", async () => {
    expect(await collect(null)).toEqual({ unavailable: "docker state file is missing" });
    expect(
      await createContainerMemoryCollector({ DOCKER_STATE_FILE: undefined }).collect(ctx()),
    ).toEqual({ unavailable: "DOCKER_STATE_FILE is not set" });
    const stale = await createContainerMemoryCollector(
      { DOCKER_STATE_FILE: "/s" },
      { readFile: async () => file(), now: () => new Date(NOW.getTime() + 91_000) },
    ).collect(ctx());
    expect(stale).toEqual({ unavailable: "docker state file is stale" });
  });

  test("readState exposes memory as null for an old file", () => {
    const r = readState(JSON.stringify(projectInspect([running(0)], NOW)), NOW);
    expect(r).toMatchObject({ ok: true, memory: null });
  });

  test("the registry wires it", async () => {
    const env = parseEnv({
      ...ACCESS_ENV,
      DATABASE_URL: "postgres://x/y_test",
      DOCKER_STATE_FILE: "/nonexistent/docker-state.json",
    });
    const c = buildCollectors({ env, db: {} as never }).find((x) => x.name === "container-memory")!;
    expect(await c.collect(ctx())).toEqual({ unavailable: "docker state file is missing" });
  });
});

describe("readStats: bounded", () => {
  const ids = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(12, "0"));
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  test("GET only, on the stats path of the id, at most 6 at a time", async () => {
    let live = 0;
    let peak = 0;
    const seen: Array<{ url: string; method: unknown }> = [];
    const out = await readStats(ids, 5_000, async (url, init) => {
      seen.push({ url, method: init.method });
      live += 1;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 5));
      live -= 1;
      return ok(cgroup2);
    });
    expect(out.size).toBe(20);
    expect(peak).toBeLessThanOrEqual(6);
    expect(seen.every((s) => s.method === "GET")).toBe(true);
    expect(
      seen.every((s) =>
        /\/containers\/[0-9a-f]{12}\/stats\?stream=false&one-shot=true$/.test(s.url),
      ),
    ).toBe(true);
  });

  test("an error, a non-200, a non-JSON body each leave the id out, and the rest still read", async () => {
    const out = await readStats(ids.slice(0, 5), 5_000, async (url) => {
      if (url.includes(ids[0]!)) throw new Error("boom FAKE-SECRET");
      if (url.includes(ids[1]!)) return new Response("{}", { status: 500 });
      if (url.includes(ids[2]!)) return new Response("not json", { status: 200 });
      if (url.includes(ids[3]!)) return new Response("x".repeat(1024 * 1024 + 1), { status: 200 });
      return ok(cgroup2);
    });
    expect([...out.keys()]).toEqual([ids[4]!]);
  });

  test("a hung call cannot outlive the phase deadline", async () => {
    const t0 = Date.now();
    const out = await readStats(ids, 150, (_url, init) => {
      return new Promise<Response>((_res, rej) => {
        init.signal?.addEventListener("abort", () => rej(new Error("aborted")));
      });
    });
    expect(out.size).toBe(0);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
});

describe("the exporter against a fake Docker socket", () => {
  let dir: string;
  let bin: string;
  let sock: string;
  let server: ReturnType<typeof Bun.serve>;
  let statsCalls: string[];
  let mode: "ok" | "fail";
  const fixturePath = join(import.meta.dir, "fixtures/docker/inspect.json");

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "satlink-mem-"));
    bin = join(dir, "bin");
    mkdirSync(bin);
    sock = join(dir, "docker.sock");
    statsCalls = [];
    mode = "ok";
    server = Bun.serve({
      unix: sock,
      fetch(req) {
        statsCalls.push(`${req.method} ${new URL(req.url).pathname}${new URL(req.url).search}`);
        return mode === "fail" ? new Response("no", { status: 500 }) : Response.json(cgroup2);
      },
    });
    // inspect with a memory limit, so the container samples
    const body = { ...inspectFixture, HostConfig: { Memory: 8 * GIB } };
    writeFileSync(join(dir, "inspect-limit.json"), JSON.stringify(body));
    const p = join(bin, "docker");
    writeFileSync(
      p,
      `#!/bin/sh\ncase "$1" in ps) echo ${ID};; inspect) printf '['; cat ${join(dir, "inspect-limit.json")}; printf ']';; esac\n`,
    );
    chmodSync(p, 0o755);
  });
  afterAll(() => {
    void server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  // Async: the fake socket is served by this process, which a blocking spawn would starve.
  const run = async (out: string, socket = sock) => {
    const proc = Bun.spawn(
      [process.execPath, join(import.meta.dir, "../../src/host/docker-state-export.ts"), out],
      {
        env: { PATH: `${bin}:/usr/bin:/bin`, SATLINK_DOCKER_SOCKET: socket },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { exitCode: await proc.exited, stdout, stderr };
  };

  test("writes the memory section from the stats call, and asks only for GET stats of a running container", async () => {
    const out = join(dir, "state.json");
    statsCalls.length = 0;
    const res = await run(out);
    expect(res.exitCode).toBe(0);
    expect(statsCalls).toEqual([`GET /containers/${ID}/stats?stream=false&one-shot=true`]);
    const doc = JSON.parse(readFileSync(out, "utf8")) as {
      memory: { containers: unknown[] };
      containers: unknown[];
    };
    expect(doc.memory.containers).toEqual([
      { id: ID, name: "lyceum", state: "sampled", usageBytes: 402653184, limitBytes: 8 * GIB },
    ]);
    expect(doc.containers).toHaveLength(1);
    expect(res.stdout + res.stderr).not.toContain("lyceum");
  });

  test("a failing stats call still writes the health fields, with the container failed", async () => {
    mode = "fail";
    const out = join(dir, "state-fail.json");
    expect((await run(out)).exitCode).toBe(0);
    mode = "ok";
    const doc = JSON.parse(readFileSync(out, "utf8")) as { memory: { containers: unknown[] } };
    expect(doc.memory.containers).toEqual([{ id: ID, name: "lyceum", state: "failed" }]);
  });

  test("no socket at all is the same: failed, exit 0, no zero", async () => {
    const out = join(dir, "state-nosock.json");
    expect((await run(out, join(dir, "absent.sock"))).exitCode).toBe(0);
    const doc = JSON.parse(readFileSync(out, "utf8")) as { memory: { containers: unknown[] } };
    expect(doc.memory.containers).toEqual([{ id: ID, name: "lyceum", state: "failed" }]);
    void fixturePath;
  });
});
