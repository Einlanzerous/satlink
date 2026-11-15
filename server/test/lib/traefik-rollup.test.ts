import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  dir = mkdtempSync(join(tmpdir(), "satlink-traefik-"));
  path = join(dir, "access.log");
});
afterEach(() => {
  clock.now = realNow;
  rmSync(dir, { recursive: true, force: true });
});

// 2026-11-09T12:00:00Z, a minute boundary, well inside the 29-day horizon of the fake clock.
const T0 = Date.parse("2026-11-09T12:00:00Z");
const MIN = 60_000;
const at = (clockMs: number) => {
  clock.now = () => new Date(clockMs);
};

interface Req {
  router?: string | null;
  status?: number;
  ms?: number;
  /** Seconds after T0. */
  t: number;
}
const PATH_MARKER = "/private/path-marker";
const ADDR_MARKER = "203.0.113.77";
const UA_MARKER = "ua-marker/1.0";
// Synthetic stand-ins for what the edge logs after SATL-24: reserved example names, a
// made-up opaque subject, and the two Cloudflare Access headers that must never be kept.
// The subject header's real name is fixed by the construct-server guard change.
const SUBJECT_KEY = "request_X-Access-Subject";
const SUBJECT_MARKER = "00000000-0000-4000-8000-5a7e57000001";
const EMAIL_MARKER = "someone@example.test";
const JWT_MARKER = "eyJzeW50aGV0aWM.eyJzeW50aGV0aWM.c3ludGhldGlj";
const EDGE_FIELDS: Record<string, unknown> = {
  "request_User-Agent": `Mozilla/5.0 (synthetic) ${UA_MARKER}`,
  [SUBJECT_KEY]: SUBJECT_MARKER,
  RequestHost: "app.example.com",
};
function line(r: Req, extra: Record<string, unknown> = {}): string {
  const o: Record<string, unknown> = {
    ClientHost: ADDR_MARKER,
    DownstreamStatus: r.status ?? 200,
    Duration: Math.round((r.ms ?? 5) * 1e6),
    RequestPath: PATH_MARKER,
    ...(r.router === null ? {} : { RouterName: r.router ?? "a@file" }),
    entryPointName: "public",
    ...extra,
    time: new Date(T0 + r.t * 1000).toISOString().replace(".000Z", "Z"),
  };
  return JSON.stringify(o) + "\n";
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

function collector(store: RollupStore, opts: Partial<Parameters<typeof traefikCollector>[0]> = {}) {
  return traefikCollector({ path, store, ...opts });
}
const signal = new AbortController().signal;
async function run(c: ReturnType<typeof traefikCollector>): Promise<SampleInput[]> {
  const r = await c.collect({ signal });
  if ("unavailable" in r) throw new Error(`unavailable: ${r.unavailable}`);
  return r.samples.filter((s) => s.subject !== LAG_SUBJECT);
}
/** Runs until a run reads to the end, collecting everything it emitted. */
async function drain(c: ReturnType<typeof traefikCollector>): Promise<SampleInput[]> {
  const all: SampleInput[] = [];
  for (let i = 0; i < 200; i++) {
    const r = await c.collect({ signal });
    if ("unavailable" in r) throw new Error(r.unavailable);
    const got = r.samples.filter((s) => s.subject !== LAG_SUBJECT);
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

/** Independent of the implementation: no sorting index arithmetic, just "the smallest value
 * that at least p of the observations are at or below". */
function expectedPercentile(values: number[], p: number): number {
  let best = Infinity;
  for (const v of values) {
    const atOrBelow = values.filter((x) => x <= v).length;
    if (atOrBelow >= p * values.length && v < best) best = v;
  }
  return best;
}

describe("known answers", () => {
  test("per router per minute: requests, 5xx, p50, p95; unicode and long names", async () => {
    const unicode = "ルーター-é@file";
    const long = "r".repeat(255);
    const durations: Record<string, number[][]> = {
      "a@file": [
        // minute 0: 20 values, p50 = 10th, p95 = 19th
        Array.from({ length: 20 }, (_, i) => ((i * 7) % 20) + 1),
        // minute 1: 3 values
        [100, 5, 50],
      ],
      [unicode]: [[2.5, 1.5], []],
      [long]: [[9], [8, 8, 8, 8]],
    };
    let text = "";
    for (const [router, mins] of Object.entries(durations)) {
      mins.forEach((ds, m) => {
        ds.forEach((ms, i) => {
          text += line({ router, ms, t: m * 60 + (i % 59), status: ms === 100 ? 503 : 200 });
        });
      });
    }
    // an interleaved 404 and a 500 on router a in minute 0, and a late minute so 0 and 1 close
    text += line({ router: "a@file", status: 500, ms: 1, t: 30 });
    text += line({ router: "a@file", status: 404, ms: 1, t: 31 });
    text += line({ router: "a@file", ms: 1, t: 4 * 60 });
    writeFileSync(path, text);
    at(T0 + 4 * MIN + 30_000);
    const got = await run(collector(memoryStore()));

    const a0 = [...durations["a@file"]![0]!, 1, 1];
    expect(get(got, "a@file", "requests", 0)).toBe(a0.length);
    expect(get(got, "a@file", "errors_5xx", 0)).toBe(1);
    expect(get(got, "a@file", "latency_p50_ms", 0)).toBe(expectedPercentile(a0, 0.5));
    expect(get(got, "a@file", "latency_p95_ms", 0)).toBe(expectedPercentile(a0, 0.95));
    expect(get(got, "a@file", "requests", 1)).toBe(3);
    expect(get(got, "a@file", "errors_5xx", 1)).toBe(1);
    expect(get(got, "a@file", "latency_p50_ms", 1)).toBe(50);
    expect(get(got, "a@file", "latency_p95_ms", 1)).toBe(100);
    expect(get(got, unicode, "latency_p50_ms", 0)).toBe(1.5);
    expect(get(got, unicode, "latency_p95_ms", 0)).toBe(2.5);
    expect(get(got, long, "requests", 1)).toBe(4);
    expect(get(got, long, "latency_p95_ms", 1)).toBe(8);
  });

  test("durations are converted from nanoseconds to milliseconds", async () => {
    writeFileSync(path, line({ ms: 1.234, t: 0 }) + line({ ms: 1.234, t: 3 * 60 }));
    at(T0 + 4 * MIN);
    const got = await run(collector(memoryStore()));
    expect(get(got, "a@file", "latency_p50_ms", 0)).toBeCloseTo(1.234, 9);
  });
});

describe("WebSocket upgrades", () => {
  test("are counted apart and never reach latency or the request count", async () => {
    writeFileSync(
      path,
      line({ ms: 10, t: 1 }) +
        line({ ms: 20, t: 2 }) +
        line({ status: 0, ms: 3_600_000, t: 3 }) + // hijacked connection, as Catenary's are logged
        line({ status: 101, ms: 900_000, t: 4 }) +
        line({ status: 200, ms: 900_000, t: 5 }, { request_Upgrade: "WebSocket" }) +
        line({ router: "ws@file", status: 0, ms: 5_000, t: 70 }) +
        line({ ms: 1, t: 4 * 60 }),
    );
    at(T0 + 4 * MIN + 30_000);
    const got = await run(collector(memoryStore()));
    expect(get(got, "a@file", "requests", 0)).toBe(2);
    expect(get(got, "a@file", "ws_upgrades", 0)).toBe(3);
    expect(get(got, "a@file", "latency_p95_ms", 0)).toBe(20);
    // a minute with only upgrades: a measured zero requests, no latency sample at all
    expect(get(got, "ws@file", "requests", 1)).toBe(0);
    expect(get(got, "ws@file", "ws_upgrades", 1)).toBe(1);
    expect(get(got, "ws@file", "latency_p50_ms", 1)).toBeUndefined();
    expect(get(got, "ws@file", "latency_p95_ms", 1)).toBeUndefined();
  });
});

describe("what is never stored", () => {
  test("no path, client address, user agent, subject or Access credential reaches a sample or the log", async () => {
    const logged: string[] = [];
    writeFileSync(
      path,
      line(
        { t: 1 },
        {
          ...EDGE_FIELDS,
          // never configured to be logged (defaultMode drop), but if one ever is, still unread
          "request_Cf-Access-Authenticated-User-Email": EMAIL_MARKER,
          "request_Cf-Access-Jwt-Assertion": JWT_MARKER,
        },
      ) + line({ t: 4 * 60 }),
    );
    at(T0 + 4 * MIN + 30_000);
    const out = JSON.stringify(await run(collector(memoryStore(), { log: (l) => logged.push(l) })));
    const everything = out + logged.join("\n");
    expect(out).toContain("a@file"); // the run did read the line
    for (const m of [
      PATH_MARKER,
      ADDR_MARKER,
      UA_MARKER,
      SUBJECT_MARKER,
      EMAIL_MARKER,
      JWT_MARKER,
      "example.com",
      SUBJECT_KEY,
      "Cf-Access",
    ]) {
      expect(everything).not.toContain(m);
    }
  });
});

describe("the SATL-24 edge fields", () => {
  test("a line with User-Agent, Upgrade and the subject gives the same samples as without", async () => {
    const plain =
      line({ ms: 10, t: 1 }) +
      line({ ms: 20, t: 2 }) +
      line({ status: 0, ms: 3_600_000, t: 3 }) +
      line({ router: "b@file", status: 502, ms: 7, t: 70 }) +
      line({ ms: 1, t: 4 * 60 });
    const full =
      line({ ms: 10, t: 1 }, EDGE_FIELDS) +
      line({ ms: 20, t: 2 }, EDGE_FIELDS) +
      line({ status: 0, ms: 3_600_000, t: 3 }, { ...EDGE_FIELDS, request_Upgrade: "websocket" }) +
      line({ router: "b@file", status: 502, ms: 7, t: 70 }, EDGE_FIELDS) +
      line({ ms: 1, t: 4 * 60 }, EDGE_FIELDS);
    at(T0 + 5 * MIN);
    writeFileSync(path, plain);
    const want = await run(collector(memoryStore()));
    writeFileSync(path, full);
    const got = await run(collector(memoryStore()));
    expect(want.length).toBeGreaterThan(0);
    expect(get(got, "a@file", "ws_upgrades", 0)).toBe(1);
    expect(byKey(got)).toEqual(byKey(want));
  });

  test("the logged Upgrade value, not the status, decides; the other fields change nothing", async () => {
    // a long status 0 that the edge says is h2c is a request, not a socket
    writeFileSync(
      path,
      line({ status: 0, ms: 3_600_000, t: 3 }, { ...EDGE_FIELDS, request_Upgrade: "h2c" }) +
        line({ t: 4 * 60 }, EDGE_FIELDS),
    );
    at(T0 + 5 * MIN);
    const got = await run(collector(memoryStore()));
    expect(get(got, "a@file", "ws_upgrades", 0)).toBeUndefined();
    expect(get(got, "a@file", "requests", 0)).toBe(1);
  });
});

describe("minutes", () => {
  test("the boundary splits 12:00:59 and 12:01:00", async () => {
    writeFileSync(path, line({ t: 59 }) + line({ t: 60 }) + line({ t: 61 }) + line({ t: 5 * 60 }));
    at(T0 + 6 * MIN);
    const got = await run(collector(memoryStore()));
    expect(get(got, "a@file", "requests", 0)).toBe(1);
    expect(get(got, "a@file", "requests", 1)).toBe(2);
  });

  test("a minute is written only once the log is read a minute past its end", async () => {
    writeFileSync(path, line({ t: 10 }) + line({ t: 70 }));
    const store = memoryStore();
    at(T0 + 2 * MIN + 59_000); // minute 0 ends at +60s; complete at +120s, minute 1 not before +180s
    let got = await run(collector(store));
    expect(get(got, "a@file", "requests", 0)).toBe(1);
    expect(get(got, "a@file", "requests", 1)).toBeUndefined();
    at(T0 + 3 * MIN + 1000);
    got = await run(collector(store));
    expect(get(got, "a@file", "requests", 1)).toBe(1);
  });
});

describe("the zero question", () => {
  test("a known router gets an explicit 0 for covered idle minutes; an unseen one gets nothing", async () => {
    writeFileSync(path, line({ t: 10 }) + line({ router: "late@file", t: 3 * 60 + 5 }));
    at(T0 + 8 * MIN);
    const got = await run(collector(memoryStore()));
    expect(get(got, "a@file", "requests", 0)).toBe(1);
    for (const m of [1, 2, 3, 4, 5]) expect(get(got, "a@file", "requests", m)).toBe(0);
    // idle minutes carry no latency, and no error count (there was nothing to fail)
    expect(get(got, "a@file", "latency_p95_ms", 2)).toBeUndefined();
    expect(get(got, "a@file", "errors_5xx", 2)).toBeUndefined();
    // a router is only known from its first appearance on
    expect(get(got, "late@file", "requests", 2)).toBeUndefined();
    expect(get(got, "late@file", "requests", 3)).toBe(1);
    expect(get(got, "late@file", "requests", 4)).toBe(0);
    expect(got.some((s) => s.subject === "never@file")).toBe(false);
  });

  test("zeros are written only for minutes the read covers", async () => {
    writeFileSync(path, line({ t: 10 }));
    at(T0 + 3 * MIN); // covers minutes 0 and 1 (complete at +2m, +3m)
    const got = await run(collector(memoryStore()));
    expect(get(got, "a@file", "requests", 1)).toBe(0);
    expect(get(got, "a@file", "requests", 2)).toBeUndefined();
  });

  test("an unreadable log is unavailable, writes nothing and does not advance", async () => {
    const store = memoryStore();
    at(T0 + 8 * MIN);
    const r = await collector(store).collect({ signal });
    expect(r).toEqual({ unavailable: expect.stringContaining("not found") });
    expect(store.saved).toBeNull();
    expect(await collector(memoryStore(), { path: undefined }).collect({ signal })).toEqual({
      unavailable: expect.stringContaining("TRAEFIK_ACCESS_LOG_PATH"),
    });
  });
});

describe("a line being written", () => {
  test("is not consumed until complete, and is counted once afterwards", async () => {
    const whole = line({ t: 90 });
    writeFileSync(path, line({ t: 10 }) + whole.slice(0, 40));
    const store = memoryStore();
    const c = collector(store);
    at(T0 + 2 * MIN + 30_000); // minute 0 is complete, minute 1 is not
    let got = await run(c);
    expect(get(got, "a@file", "requests", 0)).toBe(1);
    appendFileSync(path, whole.slice(40));
    at(T0 + 3 * MIN + 30_000);
    got = await run(c);
    expect(get(got, "a@file", "requests", 1)).toBe(1);
    expect(get(got, "a@file", "requests", 0)).toBeUndefined(); // not re-emitted
  });
});

describe("malformed lines", () => {
  test("are skipped and counted, not fatal", async () => {
    const logged: string[] = [];
    writeFileSync(
      path,
      line({ t: 1 }) +
        "this is not json\n" +
        '{"half": \n' +
        "[1,2]\n" +
        JSON.stringify({
          RouterName: "a@file",
          DownstreamStatus: "200",
          Duration: 1,
          time: "2026-11-09T12:00:02Z",
        }) +
        "\n" +
        line({ router: null, status: 404, t: 3 }) +
        line({ router: "x".repeat(300), t: 3 }) +
        line({ t: 4 * 60 }),
    );
    at(T0 + 5 * MIN);
    const got = await run(collector(memoryStore(), { log: (l) => logged.push(l) }));
    expect(get(got, "a@file", "requests", 0)).toBe(1);
    expect(logged.join()).toContain("4 malformed");
    expect(logged.join()).toContain("1 unrouted");
    expect(logged.join()).toContain("1 oversized router names");
  });
});

describe("the horizon", () => {
  test("lines older than 29 days are skipped unparsed and counted", async () => {
    const old = (d: number, t: number) => line({ t: t - d * 86_400 });
    writeFileSync(
      path,
      old(40, 1) + old(40, 2) + old(30, 3) + line({ t: 4 * 60 }) + line({ t: 4 * 60 + 1 }),
    );
    const logged: string[] = [];
    at(T0 + 8 * MIN);
    const got = await run(collector(memoryStore(), { log: (l) => logged.push(l) }));
    expect(logged.join()).toContain("skipped 3 older than the horizon");
    expect(got.every((s) => s.ts.getTime() >= T0)).toBe(true);
    expect(get(got, "a@file", "requests", 4)).toBe(2);
  });
});

/** A busy log over several routers and minutes, with a few upgrades and errors. With `edge`
 * every line carries the SATL-24 fields (User-Agent, the subject, and Upgrade on the sockets),
 * which must change no sample. */
function busyLog(from: number, to: number, edge = false): string {
  let text = "";
  for (let t = 0; t < to; t += 7) {
    if (t < from) continue;
    const router = ["a@file", "b@file", "c@file"][(t / 7) % 3]!;
    text += line(
      { router, t, ms: ((t * 13) % 97) + 1, status: t % 41 === 0 ? 502 : 200 },
      edge ? EDGE_FIELDS : {},
    );
    if (t % 119 === 0) {
      text += line(
        { router, t, status: 0, ms: 600_000 },
        edge ? { ...EDGE_FIELDS, request_Upgrade: "websocket" } : {},
      );
    }
  }
  return text;
}

describe("resuming", () => {
  test("small chunks resumed across runs give the same samples as one pass", async () => {
    writeFileSync(path, busyLog(0, 40 * 60));
    at(T0 + 50 * MIN);
    const single = await run(collector(memoryStore()));
    expect(single.length).toBeGreaterThan(100);

    const chunked = await drain(
      collector(memoryStore(), { maxParseBytes: 4096, maxScanBytes: 8192 }),
    );
    expect(byKey(chunked)).toEqual(byKey(single));
    // each sample was produced once: chunking never re-emits a complete minute
    expect(chunked.length).toBe(single.length);
  });

  test("a restart from the saved state does not double count or lose", async () => {
    writeFileSync(path, busyLog(0, 20 * 60));
    const store = memoryStore();
    at(T0 + 12 * MIN);
    const c1 = collector(store, { maxParseBytes: 4096 });
    const first = [...(await run(c1)), ...(await run(c1))]; // the second run commits the first
    expect(store.saved).not.toBeNull();
    appendFileSync(path, busyLog(20 * 60, 30 * 60));
    at(T0 + 40 * MIN);
    const rest = await drain(collector(store)); // a new process loading the store
    writeFileSync(join(dir, "ref.log"), busyLog(0, 30 * 60));
    const ref = await run(collector(memoryStore(), { path: join(dir, "ref.log") }));
    const merged = byKey([...first, ...rest]);
    for (const [k, v] of byKey(ref)) {
      expect(merged.get(k)).toBe(v);
    }
  });

  test("a failed write is read again, not skipped", async () => {
    writeFileSync(path, busyLog(0, 10 * 60));
    const store = memoryStore();
    let ok = false;
    store.wroteSince = async () => ok;
    const c = collector(store);
    at(T0 + 20 * MIN);
    const first = await run(c);
    const again = await run(c); // the previous write never landed, so the same chunk is rebuilt
    expect(byKey(again)).toEqual(byKey(first));
    ok = true;
    const next = await run(c); // now confirmed: nothing left but idle zeros after it
    expect(next.every((s) => !first.some((f) => key(f) === key(s)))).toBe(true);
  });
});

describe("rotation", () => {
  for (const kind of ["plain", "gz"] as const) {
    test(`an inode change is followed through the ${kind} rotated file without double counting or loss`, async () => {
      const old = busyLog(0, 12 * 60, true);
      writeFileSync(path, old);
      const logged: string[] = [];
      const c = collector(memoryStore(), { log: (l) => logged.push(l) });
      at(T0 + 8 * MIN);
      const before = await run(c);
      // the next run commits the position inside the old file, then logrotate happens
      renameSync(path, join(dir, "access.log.1"));
      const tail = busyLog(12 * 60, 25 * 60, true);
      writeFileSync(path, tail);
      if (kind === "gz") {
        writeFileSync(join(dir, "access.log.1.gz"), gzipSync(Buffer.from(old)));
        rmSync(join(dir, "access.log.1"));
      }
      at(T0 + 40 * MIN);
      const after = await drain(c);
      expect(logged.join("\n")).toContain("rotated file read");
      expect(logged.join("\n")).not.toContain("LOST");

      // the reference is the same traffic without the new fields
      writeFileSync(join(dir, "ref.log"), busyLog(0, 12 * 60) + busyLog(12 * 60, 25 * 60));
      const ref = await run(collector(memoryStore(), { path: join(dir, "ref.log") }));
      const merged = new Map([...byKey(before), ...byKey(after)]);
      expect(merged.size).toBe(byKey(ref).size);
      for (const [k, v] of byKey(ref)) expect(merged.get(k)).toBe(v);
      // nothing was emitted twice with a different value either
      const twice = [...before, ...after].filter(
        (s, i, all) => all.findIndex((x) => key(x) === key(s)) !== i,
      );
      expect(twice).toEqual([]);
    });
  }

  test("lines carrying the edge fields in .2.gz, .1 and the live file read as the same samples without them", async () => {
    // logrotate with delaycompress: .1 plain, .2 onward gzipped, two rotations while down
    const dayA = busyLog(0, 30 * 60, true);
    const dayB = busyLog(30 * 60, 60 * 60, true);
    const dayC = busyLog(60 * 60, 80 * 60, true);
    expect(dayA).toContain(SUBJECT_KEY);
    writeFileSync(path, dayA);
    const logged: string[] = [];
    const c = collector(memoryStore(), { log: (l) => logged.push(l) });
    at(T0 + 20 * MIN);
    const before = [...(await run(c)), ...(await run(c))]; // commits a position inside A
    writeFileSync(`${path}.2.gz`, gzipSync(Buffer.from(dayA)));
    writeFileSync(`${path}.1`, dayB);
    writeFileSync(path, dayC);
    at(T0 + 90 * MIN);
    const after = await drain(c);
    expect(logged.join("\n")).toContain("rotated file read");
    expect(logged.join("\n")).not.toContain("LOST");

    // the reference is the same traffic with none of the new fields, in one file
    writeFileSync(
      join(dir, "ref.log"),
      busyLog(0, 30 * 60) + busyLog(30 * 60, 60 * 60) + busyLog(60 * 60, 80 * 60),
    );
    const ref = await run(collector(memoryStore(), { path: join(dir, "ref.log") }));
    const merged = new Map([...byKey(before), ...byKey(after)]);
    expect(merged.size).toBe(byKey(ref).size);
    for (const [k, v] of byKey(ref)) expect(merged.get(k)).toBe(v);
    const everything = JSON.stringify([...before, ...after]) + logged.join("\n");
    for (const m of [UA_MARKER, SUBJECT_MARKER]) expect(everything).not.toContain(m);
  });

  test("a rotated file that is not ours is not read, and the loss is reported", async () => {
    const logged: string[] = [];
    writeFileSync(path, busyLog(0, 12 * 60));
    const c = collector(memoryStore(), { log: (l) => logged.push(l) });
    at(T0 + 8 * MIN);
    await run(c);
    rmSync(path);
    writeFileSync(join(dir, "access.log.1.gz"), gzipSync(Buffer.from(busyLog(500 * 60, 520 * 60))));
    writeFileSync(path, busyLog(12 * 60, 20 * 60));
    at(T0 + 30 * MIN);
    await drain(c);
    expect(logged.join("\n")).toContain("ROTATED FILE LOST");
  });

  test("a truncated live file (copytruncate) restarts at its start", async () => {
    writeFileSync(path, busyLog(0, 12 * 60));
    const c = collector(memoryStore());
    at(T0 + 8 * MIN);
    await run(c);
    writeFileSync(path, busyLog(12 * 60, 14 * 60));
    at(T0 + 30 * MIN);
    const got = await drain(c);
    expect(got.some((s) => s.metric === "requests" && s.ts.getTime() === T0 + 13 * MIN)).toBe(true);
  });
});
