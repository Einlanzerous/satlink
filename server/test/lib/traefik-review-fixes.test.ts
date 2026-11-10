// Regression tests for the adversarial review of the Traefik collector (PR #14): each one
// fails on the code as first reviewed.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdtempSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { LAG_SUBJECT, traefikCollector } from "../../src/collector/collectors/traefik";
import type { RollupStore } from "../../src/collector/collectors/traefik/state";
import type { RollupState } from "../../src/collector/collectors/traefik/rollup";
import type { SampleInput } from "../../src/store/samples";
import { clock } from "../../src/store/types";

const realNow = clock.now;
let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "satlink-traefik-fix-"));
  path = join(dir, "access.log");
});
afterEach(() => {
  clock.now = realNow;
  rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-11-09T12:00:00Z");
const MIN = 60_000;
const at = (ms: number) => {
  clock.now = () => new Date(ms);
};
const signal = new AbortController().signal;

interface Req {
  router?: string;
  status?: number;
  ms?: number;
  t: number;
}
function line(r: Req, extra: Record<string, unknown> = {}): string {
  return (
    JSON.stringify({
      DownstreamStatus: r.status ?? 200,
      Duration: Math.round((r.ms ?? 5) * 1e6),
      RequestPath: "/p",
      RouterName: r.router ?? "a@file",
      ...extra,
      time: new Date(T0 + r.t * 1000).toISOString().replace(".000Z", "Z"),
    }) + "\n"
  );
}
/** One line every 7 s over three routers, a few 5xx and long status-0 sockets. */
function busy(from: number, to: number): string {
  let text = "";
  for (let t = 0; t < to; t += 7) {
    if (t < from) continue;
    const router = ["a@file", "b@file", "c@file"][(t / 7) % 3]!;
    text += line({ router, t, ms: ((t * 13) % 97) + 1, status: t % 41 === 0 ? 502 : 200 });
    if (t % 119 === 0) text += line({ router, t, status: 0, ms: 600_000 });
  }
  return text;
}

function memoryStore(): RollupStore & { saved: RollupState | null } {
  const s = {
    saved: null as RollupState | null,
    load: async () => s.saved,
    save: async (st: RollupState) => {
      s.saved = st;
    },
    wroteSince: async () => true,
  };
  return s;
}
const mk = (store = memoryStore(), opts: Partial<Parameters<typeof traefikCollector>[0]> = {}) => {
  const logged: string[] = [];
  const c = traefikCollector({ path, store, log: (l) => logged.push(l), ...opts });
  return { c, logged, store };
};
type C = ReturnType<typeof mk>["c"];
const strip = (xs: SampleInput[]) => xs.filter((s) => s.subject !== LAG_SUBJECT);
async function run(c: C): Promise<SampleInput[]> {
  const r = await c.collect({ signal });
  if ("unavailable" in r) throw new Error(`unavailable: ${r.unavailable}`);
  return strip(r.samples);
}
async function outcome(c: C) {
  const r = await c.collect({ signal });
  return "unavailable" in r ? r : { samples: strip(r.samples) };
}
async function drain(c: C): Promise<SampleInput[]> {
  const all: SampleInput[] = [];
  for (let i = 0; i < 300; i++) {
    const got = await run(c);
    all.push(...got);
    if (i > 0 && got.length === 0) return all;
  }
  throw new Error("did not converge");
}
const key = (s: SampleInput) => `${s.subject}|${s.metric}|${s.ts.toISOString()}`;
const byKey = (xs: SampleInput[]) => new Map(xs.map((s) => [key(s), s.value]));
const get = (xs: SampleInput[], subject: string, metric: string, minute: number) =>
  xs.find(
    (s) => s.subject === subject && s.metric === metric && s.ts.getTime() === T0 + minute * MIN,
  )?.value;
const old = (p: string) => utimesSync(p, new Date(T0 - 86_400_000), new Date(T0 - 86_400_000));

describe("B1: more than one rotation while the collector was down", () => {
  for (const custom of [false, true]) {
    test(`reads every file in between${custom ? " (custom rotated name)" : ""}`, async () => {
      const rotated = custom ? join(dir, "archive.1") : undefined;
      const stem = custom ? join(dir, "archive") : `${path}`;
      const dayA = busy(0, 30 * 60);
      const dayB = busy(30 * 60, 60 * 60);
      const dayC = busy(60 * 60, 80 * 60);
      writeFileSync(path, dayA);
      const { c, logged } = mk(memoryStore(), { rotatedPath: rotated });
      at(T0 + 20 * MIN);
      const before = [...(await run(c)), ...(await run(c))]; // commits a position inside A
      writeFileSync(`${stem}.2.gz`, gzipSync(Buffer.from(dayA)));
      writeFileSync(`${stem}.1`, dayB);
      writeFileSync(path, dayC);
      at(T0 + 90 * MIN);
      const after = await drain(c);

      writeFileSync(join(dir, "ref.log"), dayA + dayB + dayC);
      const ref = await run(mk(memoryStore(), { path: join(dir, "ref.log") }).c);
      const merged = new Map([...byKey(before), ...byKey(after)]);
      expect(merged.size).toBe(byKey(ref).size);
      for (const [k, v] of byKey(ref)) expect(merged.get(k)).toBe(v);
      expect(logged.join("\n")).not.toContain("LOST");
    });
  }

  test("a missing middle file is a recorded gap: the rest is read, no zeros, and it advances", async () => {
    const dayA = busy(0, 30 * 60);
    writeFileSync(path, dayA);
    const { c, store, logged } = mk();
    at(T0 + 20 * MIN);
    const before = [...(await run(c)), ...(await run(c))];
    const saved = JSON.stringify(store.saved);
    writeFileSync(`${path}.2.gz`, gzipSync(Buffer.from(dayA))); // A is there, B (.1) is gone
    writeFileSync(path, busy(60 * 60, 80 * 60));
    at(T0 + 90 * MIN);
    const got = [...before, ...(await drain(c))];
    expect(JSON.stringify(store.saved)).not.toBe(saved);
    expect(get(got, "a@file", "requests", 25)).toBeGreaterThan(0); // from .2.gz
    expect(get(got, "a@file", "requests", 70)).toBeGreaterThan(0); // from the live file
    for (const m of [35, 45, 55]) expect(get(got, "a@file", "requests", m)).toBeUndefined();
    expect(logged.filter((l) => l.includes("ROTATED FILE LOST"))).toHaveLength(1);
  });

  test("a saved file found in no generation restarts from the oldest available, as a gap", async () => {
    writeFileSync(path, busy(0, 30 * 60));
    const { c, store, logged } = mk();
    at(T0 + 20 * MIN);
    await run(c);
    await run(c);
    rmSync(path);
    writeFileSync(`${path}.1`, busy(40 * 60, 50 * 60)); // not ours
    writeFileSync(path, busy(60 * 60, 70 * 60));
    at(T0 + 90 * MIN);
    const got = await drain(c);
    expect(get(got, "a@file", "requests", 45)).toBeGreaterThan(0);
    expect(get(got, "a@file", "requests", 65)).toBeGreaterThan(0);
    expect(get(got, "a@file", "requests", 30)).toBeUndefined(); // the hole before it: no zeros
    expect(store.saved!.lastCompleteMinute).toBeGreaterThan(T0 + 60 * MIN);
    expect(logged.join("\n")).toContain("ROTATED FILE LOST");
  });
});

describe("B2: a corrupt rotated gzip", () => {
  test("is declared lost once, its minutes are a gap and the live file is read", async () => {
    const dayA = busy(0, 30 * 60);
    writeFileSync(path, dayA);
    const { c, logged } = mk();
    at(T0 + 10 * MIN);
    await run(c);
    await run(c);
    const gz = gzipSync(Buffer.from(dayA));
    const bad = `${path}.1.gz`;
    writeFileSync(bad, gz.subarray(0, Math.floor(gz.length * 0.6))); // good head, cut body
    old(bad);
    renameSync(path, join(dir, "gone"));
    writeFileSync(path, busy(40 * 60, 50 * 60));
    at(T0 + 60 * MIN);
    const got = await drain(c);
    expect(logged.join("\n")).toContain("ROTATED FILE LOST");
    expect(get(got, "a@file", "requests", 45)).toBeGreaterThan(0); // the live file was read
    // What the lost tail covered (and the silence before the live file) is a gap: no zeros.
    for (const m of [22, 25, 28, 35, 38]) {
      expect(get(got, "a@file", "requests", m)).toBeUndefined();
    }
  });

  test("a gzip modified a moment ago is waited for, not written off", async () => {
    const dayA = busy(0, 30 * 60);
    writeFileSync(path, dayA);
    const { c } = mk();
    at(T0 + 10 * MIN);
    await run(c);
    await run(c);
    const gz = gzipSync(Buffer.from(dayA));
    renameSync(path, join(dir, "gone"));
    writeFileSync(`${path}.1.gz`, gz.subarray(0, Math.floor(gz.length * 0.6)));
    writeFileSync(path, busy(40 * 60, 50 * 60));
    at(Date.now());
    clock.now = () => new Date(Date.now());
    expect(await outcome(c)).toEqual({
      unavailable: expect.stringContaining("still being compressed"),
    });
  });
});

describe("I1: a silent log is not a quiet edge", () => {
  test("Traefik writing to the renamed file after a missed reopen is unavailable, not zeros", async () => {
    writeFileSync(path, busy(0, 10 * 60));
    const { c, store } = mk();
    at(T0 + 12 * MIN);
    await run(c);
    await run(c);
    renameSync(path, `${path}.1`);
    writeFileSync(path, "");
    at(T0 + 13 * MIN);
    await run(c);
    await run(c); // notices the rotation, finishes .1, moves to the empty live file
    appendFileSync(`${path}.1`, busy(13 * 60, 40 * 60)); // traffic keeps landing in the rotated file
    at(T0 + 45 * MIN);
    const saved = JSON.stringify(store.saved);
    expect(await outcome(c)).toEqual({ unavailable: expect.stringContaining("not being written") });
    expect(JSON.stringify(store.saved)).toBe(saved);
  });

  test("the clock closes idle minutes for 10 minutes only; a dead Traefik is a gap", async () => {
    writeFileSync(path, busy(0, 10 * 60));
    const { c } = mk();
    at(T0 + 12 * MIN);
    await run(c);
    await run(c);
    at(T0 + 12 * MIN + 180 * MIN); // three hours of silence
    const got = await drain(c);
    const latest = Math.max(...got.map((s) => s.ts.getTime()));
    expect(latest).toBeLessThanOrEqual(T0 + 20 * MIN + MIN);
    expect(got.some((s) => s.metric === "requests" && s.ts.getTime() === T0 + 15 * MIN)).toBe(true);
    // lines resume: the minutes between are never written, those after are
    appendFileSync(path, busy(190 * 60, 200 * 60));
    at(T0 + 210 * MIN);
    const resumed = await drain(c);
    expect(get(resumed, "a@file", "requests", 100)).toBeUndefined();
    expect(get(resumed, "a@file", "requests", 195)).toBeGreaterThan(0);
    expect(get(resumed, "a@file", "requests", 185)).toBe(0); // within 10 min of the resumed traffic
  });
});

describe("I2: leading malformed lines", () => {
  test("more than a chunk of them does not wedge the collector", async () => {
    writeFileSync(path, "not json\n".repeat(1_200_000)); // ~10.8 MB, over the 8 MiB parse budget
    const { c, store } = mk();
    at(T0 + 10 * MIN);
    const first = await outcome(c);
    expect("unavailable" in first).toBe(true);
    await outcome(c);
    expect(store.saved?.pos.offset).toBeGreaterThan(8 * 1024 * 1024);
    appendFileSync(path, line({ t: 1 }) + line({ t: 5 * 60 }));
    at(T0 + 10 * MIN);
    let got: SampleInput[] = [];
    for (let i = 0; i < 5 && got.length === 0; i++) {
      const r = await outcome(c);
      if ("samples" in r) got = r.samples;
    }
    expect(get(got, "a@file", "requests", 0)).toBe(1);
  });
});

describe("I3: status 0 is not always a WebSocket", () => {
  test("a short status-0 request stays a request, not a 5xx, with no latency; a long one is a socket", async () => {
    writeFileSync(
      path,
      line({ status: 0, ms: 40, t: 1 }) + // aborted handshake
        line({ status: 0, ms: 90_000, t: 2 }) + // a socket
        line({ status: 200, ms: 3, t: 3 }, { request_Upgrade: "websocket" }) + // header wins
        line({ router: "q@file", status: 0, ms: 40, t: 4 }) + // only an abort in the minute
        line({ t: 4 * 60 }),
    );
    at(T0 + 5 * MIN);
    const got = await run(mk().c);
    expect(get(got, "a@file", "requests", 0)).toBe(1);
    expect(get(got, "a@file", "ws_upgrades", 0)).toBe(2);
    expect(get(got, "a@file", "errors_5xx", 0)).toBe(0);
    expect(get(got, "a@file", "latency_p95_ms", 0)).toBeUndefined();
    expect(get(got, "q@file", "requests", 0)).toBe(1);
    expect(get(got, "q@file", "latency_p50_ms", 0)).toBeUndefined();
  });

  test("a non-websocket request_Upgrade header overrides a long status 0", async () => {
    writeFileSync(
      path,
      line({ status: 0, ms: 90_000, t: 1 }, { request_Upgrade: "h2c" }) + line({ t: 4 * 60 }),
    );
    at(T0 + 5 * MIN);
    const got = await run(mk().c);
    expect(get(got, "a@file", "requests", 0)).toBe(1);
    expect(get(got, "a@file", "ws_upgrades", 0)).toBeUndefined();
  });
});

describe("I4: retired routers stop getting zeros", () => {
  test("a router unseen for 7 days is forgotten and no longer written", async () => {
    let text = line({ router: "old@file", t: 1 });
    for (let m = 0; m < 9 * 1440; m++) text += line({ router: "b@file", t: m * 60 + 5 });
    writeFileSync(path, text);
    const { c, store } = mk();
    at(T0 + 9 * 1440 * MIN + 5 * MIN);
    const got = await drain(c);
    const oldTs = got.filter((s) => s.subject === "old@file").map((s) => s.ts.getTime());
    expect(oldTs.length).toBeGreaterThan(1000);
    expect(Math.max(...oldTs)).toBeLessThanOrEqual(T0 + 7 * 1440 * MIN);
    expect(store.saved?.routers["old@file"]).toBeUndefined();
    expect(store.saved?.routers["b@file"]).toBeDefined();
  });
});

describe("N2: a late line", () => {
  test("for a minute already written is dropped and counted", async () => {
    writeFileSync(path, line({ t: 10 }) + line({ t: 3 * 60 }));
    const { c, logged } = mk();
    at(T0 + 4 * MIN);
    await run(c);
    await run(c);
    appendFileSync(path, line({ t: 20 }));
    at(T0 + 5 * MIN);
    const got = await run(c);
    expect(get(got, "a@file", "requests", 0)).toBeUndefined();
    expect(logged.join("\n")).toContain("1 late");
  });
});

describe("N3: the router cap", () => {
  test("distinct routers beyond the cap are dropped and counted, in samples and in state", async () => {
    let text = "";
    for (let i = 0; i < 600; i++) text += line({ router: `r${i}@file`, t: 1 });
    text += line({ router: "r0@file", t: 4 * 60 });
    writeFileSync(path, text);
    const { c, logged, store } = mk();
    at(T0 + 5 * MIN);
    const got = await run(c);
    expect(new Set(got.map((s) => s.subject)).size).toBe(500);
    expect(logged.join("\n")).toContain("100 dropped for the router cap");
    await run(c);
    expect(Object.keys(store.saved!.routers).length).toBeLessThanOrEqual(500);
  });
});
