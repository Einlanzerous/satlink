import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTAINER_STATE_CODES, CONTAINER_STATE_METRIC, DOCKER_METRIC } from "@satlink/shared";

import { ACCESS_ENV } from "../access-fixture";
import { buildCollectors } from "../../src/collector/registry";
import { createDockerCollector } from "../../src/collector/collectors/probe-docker/docker";
import { extractContainer } from "../../src/collector/collectors/probe-docker/container-state";
import {
  STATE_STALE_MS,
  projectInspect,
  readState,
} from "../../src/collector/collectors/probe-docker/state-file";
import { parseEnv } from "../../src/env";
import inspectFixture from "./fixtures/docker/inspect.json";

const ID = inspectFixture.Id;
const NOW = new Date("2026-11-13T12:00:00.000Z");
const ctx = () => ({ signal: new AbortController().signal });
const SENTINELS = [
  "FAKE-SECRET-hunter2-9f8e7d",
  "FAKE-TOKEN-0123456789abcdef",
  "SECRET-IN-HEALTH-LOG",
  "DATABASE_URL",
  "postgres://",
  "Env",
  "Cmd",
];
const SEVEN = ["health", "id", "imageRevision", "name", "restartCount", "startedAtS", "status"];

describe("the exporter projection", () => {
  const out = projectInspect([inspectFixture], NOW);
  const text = JSON.stringify(out);

  test("emits only the seven stored fields and a generatedAt", () => {
    expect(Object.keys(out).sort()).toEqual(["complete", "containers", "generatedAt"]);
    expect(out.generatedAt).toBe(NOW.toISOString());
    expect(out.containers).toHaveLength(1);
    expect(Object.keys(out.containers[0]!).sort()).toEqual(SEVEN);
    expect(out.containers[0]).toEqual({
      name: "lyceum",
      id: ID,
      imageRevision: "08679beff57e82e4749793b73bd7337bfeb796e8",
      startedAtS: Math.floor(Date.parse("2026-11-09T21:30:15.987654321Z") / 1000),
      restartCount: 2,
      health: "healthy",
      status: "running",
    });
  });

  test("the sentinel Config.Env never appears in the output", () => {
    for (const s of SENTINELS) expect(text).not.toContain(s);
  });

  test("it is the collector's own extractContainer, not a second copy", () => {
    expect(out.containers[0]).toEqual(extractContainer(inspectFixture, ID)!);
  });

  test("a body whose Id is not hex, or whose name Docker could not assign, is dropped", () => {
    const bodies = [
      { ...inspectFixture, Id: "x".repeat(64) },
      { ...inspectFixture, Id: "abc" },
      { ...inspectFixture, Id: 7 },
      { ...inspectFixture, Name: "/has space" },
      "a string",
      null,
      [],
      inspectFixture,
    ];
    expect(projectInspect(bodies, NOW).containers).toHaveLength(1);
    expect(projectInspect({ not: "an array" }, NOW).containers).toEqual([]);
  });

  test("a field that cannot be read is null, never a default", () => {
    const sparse = { Id: ID, Name: "/x", Config: { Env: ["SECRET=FAKE-SECRET-hunter2-9f8e7d"] } };
    const [c] = projectInspect([sparse], NOW).containers;
    expect(c).toMatchObject({ imageRevision: null, startedAtS: null, restartCount: null });
    expect(JSON.stringify(c)).not.toContain("FAKE-SECRET");
  });
});

describe("reading the state file", () => {
  const file = (over: Record<string, unknown> = {}, at = NOW) =>
    JSON.stringify({ ...projectInspect([inspectFixture], at), ...over });
  const collect = (text: string | null, now = NOW) =>
    createDockerCollector(
      { DOCKER_STATE_FILE: "/state/docker-state.json" },
      { readFile: async () => text, now: () => now, watched: [] },
    ).collect(ctx());

  test("a fresh file yields the four samples per container, labelled with the id", async () => {
    const r = await collect(file());
    expect("samples" in r).toBe(true);
    if (!("samples" in r)) return;
    expect(r.samples.map((s) => s.metric).sort()).toEqual(
      [
        DOCKER_METRIC.health,
        DOCKER_METRIC.restartCount,
        DOCKER_METRIC.startedAtS,
        CONTAINER_STATE_METRIC,
      ].sort(),
    );
    expect(r.samples.every((s) => s.subject === "lyceum" && s.labels?.container_id === ID)).toBe(
      true,
    );
    expect(r.samples.find((s) => s.metric === DOCKER_METRIC.restartCount)!.value).toBe(2);
  });

  test("the age bound is 90 s: 90 000 ms is read, one ms more is unavailable", async () => {
    expect(STATE_STALE_MS).toBe(90_000);
    expect("samples" in (await collect(file(), new Date(NOW.getTime() + 90_000)))).toBe(true);
    expect(await collect(file(), new Date(NOW.getTime() + 90_001))).toEqual({
      unavailable: "docker state file is stale",
    });
  });

  test("a stale file never reports the containers it held", async () => {
    const r = await collect(file(), new Date(NOW.getTime() + 10 * 60_000));
    expect("samples" in r).toBe(false);
  });

  test("a future-dated generatedAt is unavailable; small skew is tolerated", async () => {
    expect("samples" in (await collect(file(), new Date(NOW.getTime() - 4_000)))).toBe(true);
    expect(await collect(file(), new Date(NOW.getTime() - 6_000))).toEqual({
      unavailable: "docker state file is dated in the future",
    });
  });

  test("a missing, unreadable, truncated or malformed file is unavailable with a fixed reason", async () => {
    expect(await collect(null)).toEqual({ unavailable: "docker state file is missing" });
    const unreadable = await createDockerCollector(
      { DOCKER_STATE_FILE: "/state/x" },
      {
        readFile: async () => {
          throw new Error("EACCES /state/x");
        },
      },
    ).collect(ctx());
    expect(unreadable).toEqual({ unavailable: "docker state file is unreadable" });
    const good = file();
    for (const bad of [
      good.slice(0, good.length - 7),
      "",
      "not json {",
      "[]",
      "null",
      JSON.stringify({ generatedAt: NOW.toISOString() }),
      JSON.stringify({ generatedAt: NOW.toISOString(), containers: "x" }),
      JSON.stringify({ generatedAt: 12, containers: [] }),
      JSON.stringify({ generatedAt: "yesterday", containers: [] }),
      JSON.stringify({ generatedAt: "2026-11-13", containers: [] }),
    ]) {
      const r = await collect(bad);
      expect("samples" in r).toBe(false);
      expect(JSON.stringify(r)).not.toContain("not json");
    }
  });

  test("a containers list that holds nothing usable is unavailable, not an empty success", async () => {
    expect("samples" in (await collect(file({ containers: [] })))).toBe(false);
    expect("samples" in (await collect(file({ containers: [{ id: "zz" }, 5, null] })))).toBe(false);
  });

  test("each container is validated again: bad ids, names, labels and counts are dropped; extra keys are not copied", async () => {
    const good = projectInspect([inspectFixture], NOW).containers[0]!;
    const hostile = [
      { ...good, id: "../../etc/passwd" },
      { ...good, name: "has space" },
      { ...good, imageRevision: "x".repeat(5000) },
      { ...good, restartCount: -1 },
      { ...good, restartCount: 1.5 },
      { ...good, health: "on fire" },
      { ...good, startedAtS: "now" },
      { ...good, id: "b".repeat(64), name: "ok", Env: ["API_TOKEN=FAKE-TOKEN-0123456789abcdef"] },
    ];
    const r = await collect(file({ containers: hostile }));
    expect("samples" in r).toBe(true);
    if (!("samples" in r)) return;
    expect(new Set(r.samples.map((s) => s.subject))).toEqual(new Set(["ok"]));
    expect(JSON.stringify(r)).not.toContain("FAKE-TOKEN");
    expect(readState(file({ containers: hostile }), NOW)).toMatchObject({ ok: true });
  });

  test("a duplicated id is one container, and the listed count is the file's", async () => {
    const good = projectInspect([inspectFixture], NOW).containers[0]!;
    const r = readState(file({ containers: [good, good, { id: "zz" }] }), NOW);
    expect(r).toMatchObject({ ok: true, listed: 3 });
    if (r.ok) expect(r.containers).toHaveLength(1);
    const none = await collect(file({ containers: [{ id: "zz" }, 5, null, "x", []] }));
    expect(none).toEqual({ unavailable: "no container could be read (5 listed)" });
  });

  test("reasons carry no path and no content", async () => {
    const r = await collect("garbage with /state/docker-state.json inside");
    expect(JSON.stringify(r)).not.toContain("/state/");
    expect(JSON.stringify(r)).not.toContain("garbage");
  });

  test("the real file reader: missing is unavailable, oversize is unreadable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "satlink-state-"));
    try {
      const path = join(dir, "docker-state.json");
      const run = () => createDockerCollector({ DOCKER_STATE_FILE: path }).collect(ctx());
      expect(await run()).toEqual({ unavailable: "docker state file is missing" });
      writeFileSync(path, "x".repeat(1024 * 1024 + 1));
      expect(await run()).toEqual({ unavailable: "docker state file is unreadable" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with both settings the collector refuses rather than guess", async () => {
    const r = await createDockerCollector({
      DOCKER_STATE_FILE: "/s",
      DOCKER_API_BASE: "/var/run/docker.sock",
    }).collect(ctx());
    expect(r).toEqual({ unavailable: expect.stringContaining("both set") });
  });

  test("the registry wires the file mode", async () => {
    const env = parseEnv({
      ...ACCESS_ENV,
      DATABASE_URL: "postgres://x/y_test",
      DOCKER_STATE_FILE: "/nonexistent/docker-state.json",
    });
    const docker = buildCollectors({ env, db: {} as never }).find((c) => c.name === "docker")!;
    expect(await docker.collect(ctx())).toEqual({ unavailable: "docker state file is missing" });
  });
});

describe("running state and absence (SATL-181)", () => {
  const WATCH = ["lyceum", "traefik"];
  const stopped = {
    ...inspectFixture,
    State: { ...inspectFixture.State, Status: "exited", Running: false },
  };
  const file = (over: Record<string, unknown> = {}, bodies: unknown[] = [inspectFixture]) =>
    JSON.stringify({ ...projectInspect(bodies, NOW), ...over });
  const collect = (text: string, now = NOW) =>
    createDockerCollector(
      { DOCKER_STATE_FILE: "/state/docker-state.json" },
      { readFile: async () => text, now: () => now, watched: WATCH },
    ).collect(ctx());
  const stateOf = async (text: string) => {
    const r = await collect(text);
    if (!("samples" in r)) throw new Error("expected samples");
    return r.samples
      .filter((s) => s.metric === CONTAINER_STATE_METRIC)
      .map((s) => [s.subject, s.value] as const);
  };

  test("the status is Docker's State.Status, and a stopped container carries it", async () => {
    expect(projectInspect([stopped], NOW).containers[0]!.status).toBe("exited");
    expect(await stateOf(file({}, [stopped]))).toContainEqual([
      "lyceum",
      CONTAINER_STATE_CODES.exited,
    ]);
  });

  test("a complete fresh export without a watched container writes `absent` for it only", async () => {
    expect(projectInspect([inspectFixture], NOW).complete).toBe(true);
    expect(await stateOf(file())).toEqual([
      ["lyceum", CONTAINER_STATE_CODES.running],
      ["traefik", CONTAINER_STATE_CODES.absent],
    ]);
  });

  test("an export that is not known complete claims no absence", async () => {
    // a body the projection dropped: the export knows it listed more than it holds
    const dropped = projectInspect([inspectFixture, { ...inspectFixture, Id: "zz" }], NOW);
    expect(dropped.complete).toBe(false);
    expect(await stateOf(JSON.stringify(dropped))).toEqual([
      ["lyceum", CONTAINER_STATE_CODES.running],
    ]);
    // an older exporter: no `complete` at all, no status either
    const { complete: _c, ...rest } = projectInspect([inspectFixture], NOW);
    const old = {
      ...rest,
      containers: rest.containers.map(({ status: _s, ...c }) => c),
    };
    expect(await stateOf(JSON.stringify(old))).toEqual([]);
    // a hand-edited entry that no longer parses makes it incomplete, not absent
    const bad = {
      ...projectInspect([inspectFixture], NOW),
      containers: [...projectInspect([inspectFixture], NOW).containers, { id: "zz" }],
    };
    expect(await stateOf(JSON.stringify(bad))).toEqual([["lyceum", CONTAINER_STATE_CODES.running]]);
  });

  test("a stale, future or unreadable export writes nothing, so nothing can read as stopped", async () => {
    const stale = new Date(NOW.getTime() + STATE_STALE_MS + 1);
    expect(await collect(file(), stale)).toEqual({ unavailable: "docker state file is stale" });
    expect("samples" in (await collect("{"))).toBe(false);
  });

  test("a status this build does not know is unknown, and the container is kept", () => {
    const odd = { ...inspectFixture, State: { ...inspectFixture.State, Status: "teleporting" } };
    expect(projectInspect([odd], NOW).containers[0]!.status).toBeNull();
    const r = readState(file({}, [odd]), NOW);
    expect(r.ok && r.containers[0]!.status).toBeNull();
  });

  test("an old Satlink's parse of the new file is unchanged: extra keys are ignored", () => {
    const text = file();
    const doc = JSON.parse(text) as { containers: Record<string, unknown>[] };
    // what the deployed collector reads: the six fields it knows
    const six = doc.containers.map(({ status: _s, ...c }) => c);
    expect(Object.keys(six[0]!).sort()).toEqual(SEVEN.filter((k) => k !== "status"));
  });
});

describe("DOCKER_STATE_FILE", () => {
  const base = { ...ACCESS_ENV, DATABASE_URL: "postgres://x/y_test" };

  test("optional with no default: unset and blank are unset", () => {
    expect(parseEnv(base).DOCKER_STATE_FILE).toBeUndefined();
    expect(parseEnv({ ...base, DOCKER_STATE_FILE: "" }).DOCKER_STATE_FILE).toBeUndefined();
    expect(parseEnv({ ...base, DOCKER_STATE_FILE: "  " }).DOCKER_STATE_FILE).toBeUndefined();
  });

  test("an absolute path is kept; a relative one fails boot", () => {
    expect(
      parseEnv({ ...base, DOCKER_STATE_FILE: " /state/docker-state.json " }).DOCKER_STATE_FILE,
    ).toBe("/state/docker-state.json");
    for (const bad of ["state.json", "./state.json", "/a b", "unix:///x"]) {
      expect(() => parseEnv({ ...base, DOCKER_STATE_FILE: bad })).toThrow("DOCKER_STATE_FILE");
    }
  });

  test("boot fails when it and DOCKER_API_BASE are both set; either alone is fine", () => {
    expect(() =>
      parseEnv({
        ...base,
        DOCKER_STATE_FILE: "/s/x.json",
        DOCKER_API_BASE: "/var/run/docker.sock",
      }),
    ).toThrow(/DOCKER_STATE_FILE.*DOCKER_API_BASE/);
    expect(parseEnv({ ...base, DOCKER_API_BASE: "/var/run/docker.sock" }).DOCKER_API_BASE).toBe(
      "/var/run/docker.sock",
    );
    // a blank one is unset, so it does not collide
    expect(
      parseEnv({ ...base, DOCKER_STATE_FILE: "/s/x.json", DOCKER_API_BASE: " " }),
    ).toBeTruthy();
  });
});

describe("the host command", () => {
  let dir: string;
  let bin: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "satlink-exporter-"));
    bin = join(dir, "bin");
    mkdirSync(bin);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const fakeDocker = (body: string) => {
    const p = join(bin, "docker");
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  };
  const run = (out: string) =>
    Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "../../src/host/docker-state-export.ts"), out],
      {
        env: { PATH: `${bin}:/usr/bin:/bin` },
      },
    );
  const fixturePath = join(import.meta.dir, "fixtures/docker/inspect.json");

  test("writes a 0644 file with seven fields per container and no environment", () => {
    fakeDocker(
      `case "$1" in ps) echo ${ID};; inspect) printf '[' ; cat ${fixturePath}; printf ']';; esac`,
    );
    const out = join(dir, "docker-state.json");
    const res = run(out);
    expect(res.exitCode).toBe(0);
    expect((statSync(out).mode & 0o777).toString(8)).toBe("644");
    const text = readFileSync(out, "utf8");
    for (const s of SENTINELS) expect(text).not.toContain(s);
    const doc = JSON.parse(text) as { generatedAt: string; containers: object[] };
    expect(Object.keys(doc.containers[0]!).sort()).toEqual(SEVEN);
    expect(Date.now() - Date.parse(doc.generatedAt)).toBeLessThan(60_000);
    expect(res.stdout.toString() + res.stderr.toString()).not.toContain("FAKE-");
  });

  test("a failing docker leaves the previous file untouched and exits non-zero, with no leftovers", () => {
    const out = join(dir, "keep.json");
    writeFileSync(out, "previous");
    fakeDocker(`echo 'permission denied FAKE-SECRET-hunter2-9f8e7d' >&2; exit 1`);
    const res = run(out);
    expect(res.exitCode).toBe(1);
    expect(readFileSync(out, "utf8")).toBe("previous");
    expect(res.stderr.toString()).not.toContain("FAKE-SECRET");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  test("a container that vanishes between ps and inspect is retried once, then fails", () => {
    const flag = join(dir, "first-inspect-done");
    rmSync(flag, { force: true });
    fakeDocker(
      `case "$1" in ps) echo ${ID};; inspect) if [ -e ${flag} ]; then printf '['; cat ${fixturePath}; printf ']'; else touch ${flag}; exit 1; fi;; esac`,
    );
    expect(run(join(dir, "retry.json")).exitCode).toBe(0);
    fakeDocker(`case "$1" in ps) echo ${ID};; inspect) exit 1;; esac`);
    expect(run(join(dir, "retry2.json")).exitCode).toBe(1);
  });

  test("a stale tmp file from a killed run is cleaned on the next run", () => {
    const stale = join(dir, ".docker-state.json.99999.tmp");
    writeFileSync(stale, "x");
    fakeDocker(
      `case "$1" in ps) echo ${ID};; inspect) printf '['; cat ${fixturePath}; printf ']';; esac`,
    );
    expect(run(join(dir, "docker-state.json")).exitCode).toBe(0);
    expect(() => readFileSync(stale)).toThrow();
  });

  test("no containers, or inspect output that is not JSON, is a failure, not an empty claim", () => {
    const out = join(dir, "empty.json");
    fakeDocker(`case "$1" in ps) ;; esac`);
    expect(run(out).exitCode).toBe(1);
    fakeDocker(`case "$1" in ps) echo ${ID};; inspect) echo 'garbage FAKE-SECRET-x';; esac`);
    const res = run(out);
    expect(res.exitCode).toBe(1);
    expect(res.stderr.toString()).not.toContain("garbage");
    expect(() => readFileSync(out)).toThrow();
  });

  test("a non-id line from docker ps is refused before inspect runs", () => {
    const marker = join(dir, "inspect-ran");
    fakeDocker(
      `case "$1" in ps) echo '--format={{.Config.Env}}';; inspect) touch ${marker};; esac`,
    );
    const out = join(dir, "never.json");
    expect(run(out).exitCode).toBe(1);
    expect(() => readFileSync(marker)).toThrow();
    expect(() => readFileSync(out)).toThrow();
  });

  test("it asks for no more than ps and inspect", () => {
    const src = readFileSync(
      join(import.meta.dir, "../../src/host/docker-state-export.ts"),
      "utf8",
    );
    const verbs = [...src.matchAll(/docker\(\[\s*"(\w+)"/g)].map((m) => m[1]);
    expect([...new Set(verbs)].sort()).toEqual(["inspect", "ps"]);
  });
});

describe("the unit files", () => {
  const dir = join(import.meta.dir, "../../../host/docker-state");
  const timer = readFileSync(join(dir, "satlink-docker-state.timer.in"), "utf8");
  const service = readFileSync(join(dir, "satlink-docker-state.service.in"), "utf8");
  const active = (t: string) =>
    t
      .split("\n")
      .filter((l) => !l.startsWith("#"))
      .join("\n");

  test("a 30 s timer with AccuracySec=1s", () => {
    expect(active(timer)).toMatch(/^OnCalendar=\*:\*:0\/30$/m);
    expect(active(timer)).toMatch(/^AccuracySec=1s$/m);
    expect(active(timer)).toMatch(/^WantedBy=timers.target$/m);
  });

  test("TimeoutStartSec is below the 30 s interval, a oneshot, no Restart, no root", () => {
    const m = /^TimeoutStartSec=(\d+)s$/m.exec(active(service));
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeLessThan(30);
    expect(active(service)).toMatch(/^Type=oneshot$/m);
    expect(active(service)).not.toMatch(/^Restart=/m);
    expect(active(service)).not.toMatch(/^User=/m);
  });

  test("the install script is a user install: no sudo command, refuses root, needs a tag", () => {
    const sh = readFileSync(join(dir, "install.sh"), "utf8");
    const code = sh.replace(/^\s*#.*$/gm, "");
    // no command is sudo (the word appears only in messages)
    expect(code).not.toMatch(/^\s*sudo\b|[;&|(`]\s*sudo\b|\$\(\s*sudo\b/m);
    expect(code).toContain('[ "$(id -u)" -ne 0 ]');
    expect(code).toContain("SATLINK_TAG");
    expect(code).toContain("--user");
  });
});

describe("install.sh tag logic (refusals happen before any bun or systemd step)", () => {
  const src = join(import.meta.dir, "../../../host/docker-state");
  let repo: string;
  const git = (...a: string[]) =>
    Bun.spawnSync([
      "git",
      "-C",
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.test",
      ...a,
    ]);
  const install = (tag: string | undefined, ...args: string[]) =>
    Bun.spawnSync(["bash", join(repo, "host/docker-state/install.sh"), "--no-enable", ...args], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: repo,
        ...(tag === undefined ? {} : { SATLINK_TAG: tag }),
        BUN: "/nonexistent/bun", // every case below must be refused before bun is looked at, or fail there
      },
    });
  const msg = (r: ReturnType<typeof install>) => r.stderr.toString();

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "satlink-install-"));
    mkdirSync(join(repo, "host/docker-state"), { recursive: true });
    for (const f of ["install.sh"]) copyFileSync(join(src, f), join(repo, "host/docker-state", f));
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "one");
    git("tag", "v0.2.0");
    writeFileSync(join(repo, "host/docker-state/note"), "x");
    git("add", "-A");
    git("commit", "-q", "-m", "two");
    git("tag", "v0.2.1");
    git("commit", "-q", "--allow-empty", "-m", "three");
    git("tag", "v0.2.2-rc1");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  test("no SATLINK_TAG, a malformed one, an absent one: refused", () => {
    expect(msg(install(undefined))).toContain("SATLINK_TAG is required");
    for (const bad of ["v0.2", "0.2.x", "latest", "0"]) {
      const r = install(bad);
      expect(r.exitCode).toBe(1);
      expect(msg(r)).toContain("must look like");
    }
    expect(msg(install("0.9"))).toContain("no tag v0.9");
    expect(msg(install("0.2.9"))).toContain("not in this checkout");
  });

  test("HEAD must be exactly at the tag: X.Y.Z and X.Y, and a prerelease is never 'the highest'", () => {
    git("checkout", "-q", "v0.2.0");
    expect(msg(install("0.2.0"))).not.toContain("checkout is not at");
    expect(msg(install("0.2.1"))).toContain("checkout is not at v0.2.1");
    // 0.2 means v0.2.1 (the highest release tag), not v0.2.2-rc1, and HEAD is at v0.2.0
    expect(msg(install("0.2"))).toContain("checkout is not at v0.2.1");
    git("checkout", "-q", "v0.2.1");
    expect(msg(install("0.2"))).not.toContain("checkout is not at");
    git("checkout", "-q", "v0.2.2-rc1");
    expect(msg(install("0.2"))).toContain("checkout is not at v0.2.1");
  });

  test("a dirty checkout and an unknown argument are refused; the next stop is bun", () => {
    git("checkout", "-q", "v0.2.1");
    writeFileSync(join(repo, "host/docker-state/note"), "changed");
    expect(msg(install("0.2.1"))).toContain("local changes");
    git("checkout", "-q", "--", ".");
    expect(msg(install("0.2.1", "--bogus"))).toContain("unknown argument");
    expect(msg(install("0.2.1"))).toContain("bun not found");
  });
});
