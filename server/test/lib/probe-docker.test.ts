import { describe, expect, test } from "bun:test";
import {
  DOCKER_HEALTH_CODES,
  CONTAINER_STATE_METRIC,
  DOCKER_METRIC,
  PROBE_METRIC,
  PROBE_STATE_CODES,
} from "@satlink/shared";

import { parseEnv } from "../../src/env";
import { buildCollectors } from "../../src/collector/registry";
import {
  containerSamples,
  createDockerCollector,
  extractContainer,
  parseDockerBase,
} from "../../src/collector/collectors/probe-docker/docker";
import {
  classifyResponse,
  createProbeCollector,
  probeOne,
} from "../../src/collector/collectors/probe-docker/probe";
import {
  needsLiveCheck,
  parseTargetOverride,
  readBlocks,
  readCandidates,
  satlinkNetworks,
  toTarget,
} from "../../src/collector/collectors/probe-docker/targets";
import targetsJson from "../../src/collector/collectors/probe-docker/targets.json";
import inspectFixture from "./fixtures/docker/inspect.json";
import { ACCESS_ENV } from "../access-fixture";

const ctx = () => ({ signal: new AbortController().signal });
const JSON_CT = "application/json; charset=utf-8";
const SHA = "08679beff57e82e4749793b73bd7337bfeb796e8";
const contract = (status: string, version = "1.4.0", sha: string | null = SHA) =>
  JSON.stringify({ status, version, sha, collectors: null });

describe("state codes", () => {
  test("four distinct states, none of them 0", () => {
    const codes: number[] = Object.values(PROBE_STATE_CODES);
    expect(Object.keys(PROBE_STATE_CODES).sort()).toEqual([
      "healthy",
      "unhealthy",
      "unprobed",
      "unreachable",
    ]);
    expect(new Set(codes).size).toBe(4);
    expect(codes.every((c) => Number.isInteger(c) && c !== 0)).toBe(true);
    expect((Object.values(DOCKER_HEALTH_CODES) as number[]).every((c) => c !== 0)).toBe(true);
  });
});

describe("classifyResponse", () => {
  test("200 contract with status ok is healthy and reports version and sha as sent", () => {
    expect(classifyResponse(200, JSON_CT, contract("ok"))).toEqual({
      state: "healthy",
      version: "1.4.0",
      sha: SHA,
    });
  });
  test("a v-prefixed version is reported as-is, never repaired", () => {
    expect(classifyResponse(200, JSON_CT, contract("ok", "v1.4.0"))).toMatchObject({
      version: "v1.4.0",
    });
  });
  test("a null sha is absent from the identity, not an empty string", () => {
    const v = classifyResponse(200, JSON_CT, contract("ok", "dev", null));
    expect(v).toEqual({ state: "healthy", version: "dev" });
  });
  test("a version or sha that cannot be stored is left out, never rewritten", () => {
    for (const bad of [String.raw`1\u0000`, String.raw`\ud800`, String.raw`a\udc00b`]) {
      const version = `{"status":"ok","version":"${bad}","sha":"${SHA}"}`;
      expect(classifyResponse(200, JSON_CT, version), bad).toEqual({ state: "healthy", sha: SHA });
      const sha = `{"status":"degraded","version":"1.4.0","sha":"${bad}"}`;
      expect(classifyResponse(503, JSON_CT, sha), bad).toEqual({
        state: "unhealthy",
        cause: "http-503",
        version: "1.4.0",
      });
    }
  });
  test("503 with the contract body is unhealthy and keeps its identity", () => {
    expect(classifyResponse(503, JSON_CT, contract("degraded"))).toMatchObject({
      state: "unhealthy",
      version: "1.4.0",
      sha: SHA,
    });
  });
  test("200 with a non-ok status is unhealthy", () => {
    expect(classifyResponse(200, JSON_CT, contract("starting")).state).toBe("unhealthy");
  });
  test("an HTML catch-all answering 200 is unreachable, not up", () => {
    expect(classifyResponse(200, "text/html", "<!doctype html><html></html>")).toMatchObject({
      state: "unreachable",
      cause: "not-json",
    });
  });
  test("HTML served with a JSON content type is still not the contract", () => {
    expect(classifyResponse(200, JSON_CT, "<!doctype html>").state).toBe("unreachable");
  });
  test("a 302 is unreachable", () => {
    expect(classifyResponse(302, null, "")).toMatchObject({
      state: "unreachable",
      cause: "redirect",
    });
  });
  test("JSON without the contract fields is unreachable", () => {
    for (const body of [
      '{"ok":true}',
      '{"status":"ok"}',
      '{"status":"ok","version":"1"}',
      "[]",
      "null",
      '{"status":"ok","version":1,"sha":null}',
    ]) {
      expect(classifyResponse(200, JSON_CT, body).state).toBe("unreachable");
    }
  });
  test("any 4xx/5xx carrying the contract body is unhealthy and keeps its identity", () => {
    for (const status of [404, 500, 503]) {
      expect(classifyResponse(status, JSON_CT, contract("ok", "v1.4.0"))).toEqual({
        state: "unhealthy",
        cause: `http-${status}`,
        version: "v1.4.0",
        sha: SHA,
      });
    }
  });
  test("an error status without the contract body stays unreachable", () => {
    expect(classifyResponse(500, "text/html", "<html>").state).toBe("unreachable");
    expect(classifyResponse(404, JSON_CT, '{"error":"x"}').state).toBe("unreachable");
    expect(classifyResponse(301, JSON_CT, contract("ok")).state).toBe("unreachable");
  });
});

function fakeFetch(routes: Record<string, () => Promise<Response> | Response>) {
  const calls: string[] = [];
  const fetchImpl = (url: string, init: RequestInit) => {
    calls.push(url);
    // Following a redirect would report another host's health as this service's.
    if (init.redirect !== "manual") throw new Error("probe must not follow redirects");
    const route = routes[url];
    if (!route) return Promise.reject(new Error("ECONNREFUSED"));
    const result = route();
    if (result instanceof Response) return Promise.resolve(result);
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      result.then(resolve, reject);
    });
  };
  return { fetchImpl, calls };
}
const respond =
  (status: number, ct: string, body: string, headers: Record<string, string> = {}) =>
  () =>
    new Response(body, { status, headers: { "content-type": ct, ...headers } });

describe("probe collector", () => {
  const targets = [
    ["ok", "http://ok:1/healthz"],
    ["sick", "http://sick:1/healthz"],
    ["spa", "http://spa:1/healthz"],
    ["moved", "http://moved:1/healthz"],
    ["hung", "http://hung:1/healthz"],
    ["down", "http://down:1/healthz"],
  ].map(([name, url]) => ({ name, url }));
  const fx = fakeFetch({
    "http://ok:1/healthz": respond(200, JSON_CT, contract("ok", "v1.4.0")),
    "http://sick:1/healthz": respond(503, JSON_CT, contract("degraded")),
    "http://spa:1/healthz": respond(200, "text/html", "<html></html>"),
    "http://moved:1/healthz": respond(302, "text/html", "", { location: "https://login/" }),
    "http://hung:1/healthz": () => new Promise<Response>(() => {}),
  });

  test("each outcome lands as its own state, latency only when a response arrived", async () => {
    const c = createProbeCollector(
      { PROBE_TARGETS: JSON.stringify([...targets, { name: "none", url: null }]) },
      { fetch: fx.fetchImpl, probeTimeoutMs: 30 },
    );
    const result = await c.collect(ctx());
    if (!("samples" in result)) throw new Error("expected samples");
    const state = (n: string) =>
      result.samples.find((s) => s.subject === n && s.metric === PROBE_METRIC.state)!;
    const latency = (n: string) =>
      result.samples.find((s) => s.subject === n && s.metric === PROBE_METRIC.latencyMs);

    expect(state("ok").value).toBe(PROBE_STATE_CODES.healthy);
    expect(state("ok").labels).toEqual({ version: "v1.4.0", sha: SHA });
    expect(state("sick").value).toBe(PROBE_STATE_CODES.unhealthy);
    expect(state("spa").value).toBe(PROBE_STATE_CODES.unreachable);
    expect(state("moved").value).toBe(PROBE_STATE_CODES.unreachable);
    expect(state("hung").value).toBe(PROBE_STATE_CODES.unreachable);
    expect(state("hung").labels).toEqual({ cause: "timeout" });
    expect(state("down").value).toBe(PROBE_STATE_CODES.unreachable);
    expect(state("down").labels).toEqual({ cause: "connect-error" });
    expect(state("none").value).toBe(PROBE_STATE_CODES.unprobed);

    for (const n of ["ok", "sick", "spa", "moved"])
      expect(latency(n)?.value).toBeGreaterThanOrEqual(0);
    for (const n of ["hung", "down", "none"]) expect(latency(n)).toBeUndefined();
    expect(fx.calls).not.toContain("http://none");
    expect(result.samples.every((s) => Number.isFinite(s.value))).toBe(true);
    expect(
      result.samples.filter((s) => s.metric === PROBE_METRIC.state).every((s) => s.value !== 0),
    ).toBe(true);
  });

  test("an empty or malformed target override is unavailable and writes nothing", async () => {
    for (const raw of [
      "[]",
      "{not json",
      '[{"name":"a"}]',
      '[{"name":"a","url":null},{"name":"a","url":null}]',
      '[{"name":"a","url":"ftp://x"}]',
    ]) {
      const result = await createProbeCollector({ PROBE_TARGETS: raw }).collect(ctx());
      expect(result).toEqual({ unavailable: expect.any(String) });
    }
  });

  test("with no override it probes the checked-in list", async () => {
    const result = await createProbeCollector({}, { fetch: fakeFetch({}).fetchImpl }).collect(
      ctx(),
    );
    if (!("samples" in result)) throw new Error("expected samples");
    expect(result.samples.length).toBeGreaterThan(10);
  });
});

describe("self-reported started_at and migrations (SATL-129)", () => {
  const STARTED = "2026-11-29T06:30:15.662Z";
  // Whole seconds, as `container_started_at_s`.
  const STARTED_S = Math.floor(Date.parse(STARTED) / 1000);
  const MIGRATIONS = { applied: 7, latest: "0007_media_correspondence.sql" };
  const body = (extra: Record<string, unknown>, status = "ok") =>
    JSON.stringify({ status, version: "1.4.0", sha: SHA, ...extra });
  const collect = async (bodies: Record<string, { status?: number; body: string }>) => {
    const routes = Object.fromEntries(
      Object.entries(bodies).map(([name, r]) => [
        `http://${name}:1/healthz`,
        respond(r.status ?? 200, JSON_CT, r.body),
      ]),
    );
    const targets = [...Object.keys(bodies), "gone"].map((name) => ({
      name,
      url: `http://${name}:1/healthz`,
    }));
    const result = await createProbeCollector(
      { PROBE_TARGETS: JSON.stringify([...targets, { name: "none", url: null }]) },
      { fetch: fakeFetch(routes).fetchImpl },
    ).collect(ctx());
    if (!("samples" in result)) throw new Error("expected samples");
    const of = (subject: string, metric: string) =>
      result.samples.find((s) => s.subject === subject && s.metric === metric);
    return { samples: result.samples, of };
  };

  test("both fields become samples, on a 200 and on a 503, and stay off the state labels", async () => {
    const extra = { started_at: STARTED, migrations: MIGRATIONS };
    const { of } = await collect({
      up: { body: body(extra) },
      sick: { status: 503, body: body(extra, "degraded") },
    });
    for (const name of ["up", "sick"]) {
      expect(of(name, PROBE_METRIC.startedAtS)?.value).toBe(STARTED_S);
      expect(of(name, PROBE_METRIC.migrationsApplied)).toMatchObject({
        value: 7,
        labels: { latest: MIGRATIONS.latest },
        ts: of(name, PROBE_METRIC.state)!.ts,
      });
    }
    expect(of("up", PROBE_METRIC.state)?.labels).toEqual({ version: "1.4.0", sha: SHA });
    expect(of("sick", PROBE_METRIC.state)?.value).toBe(PROBE_STATE_CODES.unhealthy);
    expect(of("sick", PROBE_METRIC.state)?.labels).toEqual({
      version: "1.4.0",
      sha: SHA,
      cause: "http-503",
    });
  });

  test("an applied count of 0 with a null latest is a measurement: a 0 sample with no label", async () => {
    const { of } = await collect({
      a: { body: body({ migrations: { applied: 0, latest: null } }) },
    });
    const sample = of("a", PROBE_METRIC.migrationsApplied)!;
    expect(sample.value).toBe(0);
    expect(sample.labels).toBeUndefined();
  });

  test("an unreachable or unprobed target writes neither, whatever its body says", async () => {
    const extra = { started_at: STARTED, migrations: MIGRATIONS };
    const { samples } = await collect({
      odd: { body: JSON.stringify({ status: "ok", ...extra }) },
      moved: { status: 302, body: body(extra) },
    });
    expect(samples.filter((s) => s.subject === "gone")).toHaveLength(1);
    expect(new Set(samples.map((s) => s.metric))).toEqual(
      new Set([PROBE_METRIC.state, PROBE_METRIC.latencyMs]),
    );
  });

  // Each case must cost its own sample and nothing else: not the state, not a neighbour's.
  const expectOnly = async (extra: string, written: string[]) => {
    const bad = `{"status":"ok","version":"1.4.0","sha":"${SHA}"${extra}}`;
    const { samples, of } = await collect({
      bad: { body: bad },
      good: { body: body({ started_at: STARTED, migrations: MIGRATIONS }) },
    });
    const own = samples.filter((s) => s.subject === "bad").map((s) => s.metric);
    expect(own.sort(), extra).toEqual(
      [PROBE_METRIC.state, PROBE_METRIC.latencyMs, ...written].sort(),
    );
    expect(of("bad", PROBE_METRIC.state), extra).toMatchObject({
      value: PROBE_STATE_CODES.healthy,
      labels: { version: "1.4.0", sha: SHA },
    });
    expect(of("good", PROBE_METRIC.startedAtS)?.value, extra).toBe(STARTED_S);
    expect(of("good", PROBE_METRIC.migrationsApplied)?.value, extra).toBe(7);
  };

  test("an absent field writes no sample", async () => {
    await expectOnly("", []);
    await expectOnly(`,"started_at":"${STARTED}"`, [PROBE_METRIC.startedAtS]);
    await expectOnly(`,"migrations":{"applied":1,"latest":"1"}`, [PROBE_METRIC.migrationsApplied]);
  });

  test("a null or malformed started_at writes no sample", async () => {
    for (const raw of [
      "null",
      "0",
      `${STARTED_S}`,
      '""',
      '"yesterday"',
      '"2026-11-29"',
      '"2026-11-29T06:30:15"',
      '"2026-11-29 06:30:15Z"',
      '"2026-11-29T06:30Z"',
      '"2026-11-29T06:30:15+02:00"',
      '"2026-11-29T06:30:15-00:00"',
      '"2026-02-30T06:30:15Z"',
      '"2026-13-01T06:30:15Z"',
      '"2026-11-29T24:00:00Z"',
      '"2026-11-29T06:30:60Z"',
      '"Sun, 29 Nov 2026 06:30:15 GMT"',
      '"0001-01-01T00:00:00Z"',
      '"1970-01-01T00:00:00Z"',
      '" 2026-11-29T06:30:15Z"',
      '["2026-11-29T06:30:15Z"]',
    ]) {
      await expectOnly(`,"started_at":${raw}`, []);
    }
  });

  test("the RFC 3339 UTC spellings are all read, to the whole second or finer", () => {
    for (const [raw, seconds] of [
      ["2026-11-29T06:30:15Z", STARTED_S],
      ["2026-11-29t06:30:15z", STARTED_S],
      ["2026-11-29T06:30:15+00:00", STARTED_S],
      ["2026-11-29T06:30:15.662123456Z", STARTED_S],
      ["2024-02-29T00:00:00Z", Date.UTC(2024, 1, 29) / 1000],
    ] as const) {
      const verdict = classifyResponse(200, JSON_CT, body({ started_at: raw }));
      expect(verdict.selfReport, raw).toEqual({ startedAtS: seconds });
    }
  });

  test("a null or malformed migrations or applied writes no sample", async () => {
    for (const raw of [
      "null",
      "7",
      '"0007"',
      "[]",
      "{}",
      '{"latest":"0007"}',
      ...["null", '"7"', "true", "-1", "1.5", "1000000000000001", "1e300", "1e999"].map(
        (applied) => `{"applied":${applied},"latest":"0007"}`,
      ),
    ]) {
      await expectOnly(`,"migrations":${raw}`, []);
    }
  });

  test("applied at the store's bound is written", () => {
    const verdict = classifyResponse(200, JSON_CT, body({ migrations: { applied: 1e15 } }));
    expect(verdict.selfReport).toEqual({ migrations: { applied: 1e15 } });
  });

  test("an unusable latest drops the label and keeps the count", async () => {
    // Raw JSON text: the escapes are decoded by the probe's own parse.
    for (const latest of [
      "null",
      "7",
      '""',
      '"a\\u0000b"',
      '"a\\nb"',
      '"a\\u007fb"',
      '"a\\u0085b"',
      '"a\\ud800b"',
      `"${"x".repeat(201)}"`,
    ]) {
      const { of } = await collect({
        a: {
          body: `{"status":"ok","version":"1","sha":null,"migrations":{"applied":3,"latest":${latest}}}`,
        },
      });
      expect(of("a", PROBE_METRIC.migrationsApplied)?.value, latest).toBe(3);
      expect(of("a", PROBE_METRIC.migrationsApplied)?.labels, latest).toBeUndefined();
    }
    const longest = "x".repeat(200);
    const verdict = classifyResponse(
      200,
      JSON_CT,
      body({ migrations: { applied: 1, latest: longest } }),
    );
    expect(verdict.selfReport?.migrations?.latest).toBe(longest);
  });
});

// Fixtures without a `networks:` entry sit on compose's default network.
const ON_DEFAULT: ReadonlySet<string> = new Set(["default"]);

describe("target derivation", () => {
  const COMPOSE = `
services:
  lyceum:
    image: ghcr.io/einlanzerous/lyceum:\${LYCEUM_TAG:-latest}
    ports:
      - "\${LYCEUM_PORT:-4005}:4005"
    healthcheck:
      test: ["CMD-SHELL", "wget -q -O /dev/null http://localhost:4005/healthz || exit 1"]
  amber:
    image: ghcr.io/einlanzerous/amber:latest
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://localhost:4008/readyz"]
  eidolon:
    image: ghcr.io/einlanzerous/project-eidolon:latest
    ports:
      - "127.0.0.1:8095:8095"
    healthcheck:
      test:
        - CMD
        - bash
        - -c
        - >-
          exec 3<>/dev/tcp/127.0.0.1/8095
          && printf 'GET /healthz HTTP/1.0\\r\\n\\r\\n' >&3
  cook_book:
    image: ghcr.io/einlanzerous/cook_book:latest
    ports:
      - "127.0.0.1:\${COOK_BOOK_PORT}:\${COOK_BOOK_PORT}"
  traefik:
    image: traefik:v3.3
    healthcheck:
      test: ["CMD-SHELL", "wget -q -O /dev/null http://localhost:8080/healthz"]
  media-init:
    image: ghcr.io/einlanzerous/catenary:latest
    restart: "no"
`;
  test("first-party only; a compose /healthz healthcheck is probed, the rest carry a reason", () => {
    const names = new Set(["lyceum", "amber", "project-eidolon", "cook_book", "catenary"]);
    const targets = readCandidates(COMPOSE, names).map((c) => toTarget(c, null, ON_DEFAULT));
    expect(targets).toEqual([
      {
        name: "lyceum",
        url: "http://lyceum:4005/healthz",
        hostPort: 4005,
        basis: "compose healthcheck on /healthz",
      },
      { name: "amber", url: null, hostPort: null, basis: "no published port to verify" },
      {
        name: "eidolon",
        url: "http://eidolon:8095/healthz",
        hostPort: 8095,
        basis: "compose healthcheck on /healthz",
      },
      { name: "cook_book", url: null, hostPort: null, basis: "no HTTP port in compose" },
    ]);
  });
  test("a live check promotes a service with no /healthz healthcheck, and records why not otherwise", () => {
    const [cand] = readCandidates(
      'services:\n  x:\n    image: ghcr.io/einlanzerous/amber:1\n    ports:\n      - "9000:9000"\n',
      new Set(["amber"]),
    );
    expect(toTarget(cand!, "contract", ON_DEFAULT)).toMatchObject({
      url: "http://x:9000/healthz",
      hostPort: 9000,
      basis: "contract verified at derivation",
    });
    expect(toTarget(cand!, "other", ON_DEFAULT)).toMatchObject({
      url: null,
      basis: "/healthz did not answer the contract at derivation",
    });
    expect(toTarget(cand!, "unreachable", ON_DEFAULT)).toMatchObject({
      url: null,
      basis: "unreachable at derivation",
    });
  });
  test("a service whose healthcheck is not on /healthz is left unprobed with that reason (SATL-101)", () => {
    const [cand] = readCandidates(
      'services:\n  x:\n    image: ghcr.io/einlanzerous/amber:1\n    ports:\n      - "9000:9000"\n    healthcheck:\n      test: ["CMD", "curl", "-f", "http://localhost:9000/api/health"]\n',
      new Set(["amber"]),
    );
    const t = toTarget(cand!, "other", ON_DEFAULT);
    expect(t.url).toBeNull();
    expect(t.basis).toContain("/api/health, not /healthz");
    expect(t.basis).not.toContain("verified at derivation");
    expect(t.basis).toContain("did not answer the contract");
  });
  test("every unprobed target in targets.json carries a non-empty basis that never claims verification (SATL-101)", () => {
    const unprobed = targetsJson.filter((t) => t.url === null);
    expect(unprobed.length).toBeGreaterThan(0);
    for (const t of unprobed) {
      expect(t.basis.trim()).not.toBe("");
      expect(t.basis).not.toMatch(/contract verified|compose healthcheck on \/healthz/);
    }
    // A non-/healthz healthcheck is named as the reason, not left as a bare "did not answer".
    for (const t of unprobed.filter((x) => x.basis.includes("dials"))) {
      expect(t.basis).toMatch(/^compose healthcheck dials \/\S*, not \/healthz; /);
    }
  });
  describe("construct.healthz-port label (SATL-129)", () => {
    const names = new Set(["amber"]);
    const compose = (extra: string) =>
      `services:\n  x:\n    image: ghcr.io/einlanzerous/amber:1\n${extra}`;
    const labels = (line: string) => `    labels:\n      # why\n${line}\n`;
    const LABEL = labels('      construct.healthz-port: "4001"');
    const BASIS = "port from construct.healthz-port label, not verified at derivation";
    const derive = (text: string) => {
      const [cand] = readCandidates(compose(text), names);
      return { cand: cand!, target: toTarget(cand!, null, ON_DEFAULT) };
    };

    test("a labelled service with no port anywhere else is probed on it, with no live check", () => {
      const { cand, target } = derive(LABEL);
      expect(needsLiveCheck(cand)).toBe(false);
      expect(target).toEqual({
        name: "x",
        url: "http://x:4001/healthz",
        hostPort: null,
        basis: BASIS,
      });
    });
    test("a port compose cannot resolve is supplied by the label", () => {
      const { target } = derive(`${LABEL}    ports:\n      - "127.0.0.1:\${X_PORT}:\${X_PORT}"\n`);
      expect(target).toMatchObject({ url: "http://x:4001/healthz", hostPort: null, basis: BASIS });
    });
    test("the label wins over a published or healthcheck port, and skips the live check", () => {
      const { cand, target } = derive(
        `${LABEL}    ports:\n      - "9001:4001"\n      - "9000:9000"\n    healthcheck:\n      test: ["CMD", "curl", "http://localhost:9000/healthz"]\n`,
      );
      expect(needsLiveCheck(cand)).toBe(false);
      expect(target).toEqual({
        name: "x",
        url: "http://x:4001/healthz",
        hostPort: 9001,
        basis: BASIS,
      });
    });
    test("an unlabelled service with a host port and no /healthz healthcheck is still checked live", () => {
      expect(needsLiveCheck(derive('    ports:\n      - "9000:9000"\n').cand)).toBe(true);
    });
    test("a label on a service satlink cannot reach does not make it probed", () => {
      const [cand] = readCandidates(compose(`${LABEL}    networks:\n      - walled\n`), names);
      expect(toTarget(cand!, null, ON_DEFAULT)).toMatchObject({
        url: null,
        basis: "shares no Docker network with satlink",
      });
    });
    test("an unquoted port and a trailing comment are read", () => {
      for (const line of [
        "      construct.healthz-port: 4001",
        "      construct.healthz-port: '4001' # web",
      ]) {
        expect(readBlocks(compose(labels(line)))[0]!.labelPort, line).toBe(4001);
      }
    });
    test("anything else is no label: never a guessed port", () => {
      for (const line of [
        '      construct.healthz-port: "0"',
        '      construct.healthz-port: "65536"',
        '      construct.healthz-port: "${X_PORT}"',
        '      construct.healthz-port: "4001/tcp"',
        "      construct.healthz-port: \"4001'",
        "      - construct.healthz-port=4001",
        '        construct.healthz-port: "4001"',
        '      construct_healthz-port: "4001"',
        '      other.construct.healthz-port: "4001"',
        '      # construct.healthz-port: "4001"',
      ]) {
        expect(readBlocks(compose(labels(line)))[0]!.labelPort, line).toBeNull();
      }
      // The same line under another key is not a label.
      const env = compose('    environment:\n      construct.healthz-port: "4001"\n');
      expect(readBlocks(env)[0]!.labelPort).toBeNull();
    });
    test("the checked-in list probes every service the contract rows cover", () => {
      const url = Object.fromEntries(targetsJson.map((t) => [t.name, t.url]));
      // aperture-backend is not here: it is being retired and shares no network with satlink.
      expect(url).toMatchObject({
        asr: "http://asr:4011/healthz",
        catenary: "http://catenary:4012/healthz",
        chronicle: "http://chronicle:4009/healthz",
        cook_book: "http://cook_book:4001/healthz",
        "interlock-web": "http://interlock-web:3000/healthz",
        arcus: "http://arcus:3000/healthz",
        "interlock-worker": "http://interlock-worker:3001/healthz",
        sextant: "http://sextant:4015/healthz",
      });
    });
  });
  describe("construct.unprobed label (SATL-135)", () => {
    const names = new Set(["satlink", "amber"]);
    const REASON = "To be retired (SERV-383): it gets no healthcheck";
    const compose = (extra: string, name = "x", image = "ghcr.io/einlanzerous/amber:1") =>
      `services:\n  ${name}:\n    image: ${image}\n${extra}`;
    const labels = (...lines: string[]) => `    labels:\n      # why\n${lines.join("\n")}\n`;
    const LABEL = labels(`      construct.unprobed: "${REASON}"`);
    // Every other source of a URL at once: a port label, a /healthz healthcheck, a host port.
    const EVERY_PORT =
      labels(`      construct.healthz-port: "4001"`, `      construct.unprobed: "${REASON}"`) +
      '    ports:\n      - "9000:9000"\n    healthcheck:\n      test: ["CMD", "curl", "http://localhost:9000/healthz"]\n';
    const unprobed = (name = "x") => ({ name, url: null, hostPort: null, basis: REASON });

    test("the label wins over every port, whatever a live check said, and none is run", () => {
      const [cand] = readCandidates(compose(EVERY_PORT), names);
      expect(cand).toMatchObject({ port: 4001, hostPort: null, unprobedReason: REASON });
      for (const verified of [null, "contract", "other", "unreachable"] as const) {
        expect(toTarget(cand!, verified, ON_DEFAULT)).toEqual(unprobed());
      }
      const [published] = readCandidates(
        compose(`${LABEL}    ports:\n      - "9000:9000"\n`),
        names,
      );
      expect(published!.hostPort).toBe(9000);
      expect(needsLiveCheck(published!)).toBe(false);
      expect(toTarget(published!, "contract", ON_DEFAULT)).toEqual(unprobed());
    });
    test("the reason replaces the network, no-port, self and wiki bases", () => {
      const cases = [
        compose(`${LABEL}    ports:\n      - "9000:9000"\n    networks:\n      - walled\n`),
        compose(LABEL),
        compose(
          `${LABEL}    environment:\n      - PORT=4018\n`,
          "satlink",
          "ghcr.io/einlanzerous/satlink:1",
        ),
        compose(LABEL, "wiki", "nginx:1.30-alpine"),
      ];
      for (const text of cases) {
        const [cand] = readCandidates(text, names);
        expect(toTarget(cand!, null, ON_DEFAULT), text).toEqual(unprobed(cand!.name));
      }
    });
    test("the probe stores a labelled service as unprobed and requests nothing", async () => {
      const [cand] = readCandidates(compose(EVERY_PORT), names);
      const { name, url } = toTarget(cand!, "contract", ON_DEFAULT);
      let requests = 0;
      const result = await createProbeCollector(
        { PROBE_TARGETS: JSON.stringify([{ name, url }]) },
        {
          fetch: async () => {
            requests += 1;
            return new Response(contract("ok"), { headers: { "content-type": JSON_CT } });
          },
        },
      ).collect(ctx());
      expect(requests).toBe(0);
      expect(result).toEqual({
        samples: [
          {
            subject: "x",
            metric: PROBE_METRIC.state,
            ts: expect.any(Date),
            value: PROBE_STATE_CODES.unprobed,
          },
        ],
      });
    });
    test("quoted values are read in mapping and list form, trimmed and unescaped", () => {
      for (const [line, reason] of [
        ['      construct.unprobed: "  no probe  " # why', "no probe"],
        [`      "construct.unprobed": 'the image''s: no #shell'`, "the image's: no #shell"],
        ['      construct.unprobed: "a \\"quoted\\" \\\\ word"', 'a "quoted" \\ word'],
        ['      - "construct.unprobed=exits when done; k=v"', "exits when done; k=v"],
        ["      - 'construct.unprobed=no probe' # why", "no probe"],
      ] as const) {
        const [b] = readBlocks(compose(labels(line)));
        expect(b, line).toMatchObject({ unprobedReason: reason, unprobedUnreadable: false });
      }
    });
    test("a blank reason is no label, as the coverage script judges it", () => {
      for (const line of [
        '      construct.unprobed: ""',
        "      construct.unprobed: '   '",
        '      - "construct.unprobed="',
      ]) {
        const [cand] = readCandidates(
          compose(`${labels(line)}    ports:\n      - "9000:9000"\n`),
          names,
        );
        expect(cand!.unprobedReason, line).toBeNull();
        expect(needsLiveCheck(cand!), line).toBe(true);
      }
    });
    test("a label in a form that is not read stops derivation, never a probed target", () => {
      for (const extra of [
        labels("      construct.unprobed: no probe"),
        labels("      construct.unprobed: >-", "        no probe"),
        labels('      construct.unprobed: "no probe', '        in the image"'),
        labels('      construct.unprobed: "${WHY}"'),
        labels('      construct.unprobed: "a\\nb"'),
        labels("      construct.unprobed:"),
        labels('        construct.unprobed: "no probe"'),
        labels("      - construct.unprobed=no probe"),
        labels("      - construct.unprobed"),
        '    labels: { construct.unprobed: "no probe" }\n',
        '    labels: ["construct.unprobed=no probe"]\n',
      ]) {
        expect(() => readCandidates(compose(extra), names), extra).toThrow(
          "compose service x: construct.unprobed",
        );
      }
    });
    test("another key, a comment, or the same line outside labels is not the label", () => {
      for (const extra of [
        labels('      other.construct.unprobed: "no"'),
        labels('      construct.unprobed-until: "no"'),
        labels('      # construct.unprobed: "no"'),
        labels('      construct.note: "see construct.unprobed"'),
        '    environment:\n      construct.unprobed: "no"\n',
      ]) {
        const [cand] = readCandidates(compose(extra), names);
        expect(cand!.unprobedReason, extra).toBeNull();
      }
    });
    test("the label makes no third-party or one-shot service a target, readable or not", () => {
      for (const text of [
        compose(LABEL, "x", "cloudflare/cloudflared:latest"),
        compose(labels("      construct.unprobed: bare"), "x", "postgres:17"),
        compose(`    restart: "no"\n${LABEL}`),
      ]) {
        expect(readCandidates(text, names), text).toEqual([]);
      }
    });
    test("the checked-in list records the reason for each labelled target", () => {
      const reason = "Aperture is to be retired (SERV-383), so it gets no healthcheck";
      for (const name of ["aperture-backend", "aperture-frontend"]) {
        expect(targetsJson.find((t) => t.name === name)).toEqual({
          name,
          url: null,
          hostPort: null,
          basis: reason,
        });
      }
    });
  });
  describe("network reach (SATL-115)", () => {
    const names = new Set(["satlink", "amber"]);
    const service = (name: string, repo: string, networks: string) => `
  ${name}:
    image: ghcr.io/einlanzerous/${repo}:latest
    healthcheck:
      test: ["CMD-SHELL", "wget -q -O /dev/null http://localhost:4014/healthz"]
${networks}`;
    const compose = `services:${service("satlink", "satlink", "    networks:\n      - construct_net\n")}${service(
      "listed",
      "amber",
      "    networks:\n      - blob_net\n      - construct_net\n",
    )}${service(
      "mapped",
      "amber",
      "    networks:\n      construct_net:\n        aliases:\n          - other_name\n",
    )}${service("walled", "amber", "    networks:\n      - blob_net # internal\n")}${service(
      "defaulted",
      "amber",
      "",
    )}${service("hosted", "amber", "    network_mode: host\n")}`;

    test("a service on no network satlink joins is unprobed with that reason", () => {
      const reachable = satlinkNetworks(compose);
      const targets = readCandidates(compose, names).map((c) => toTarget(c, "contract", reachable));
      const url = Object.fromEntries(targets.map((t) => [t.name, t.url]));
      expect(url).toEqual({
        satlink: "http://satlink:4014/healthz",
        listed: "http://listed:4014/healthz",
        mapped: "http://mapped:4014/healthz",
        walled: null,
        defaulted: null,
        hosted: null,
      });
      expect(targets.find((t) => t.name === "walled")).toEqual({
        name: "walled",
        url: null,
        hostPort: null,
        basis: "shares no Docker network with satlink",
      });
    });
    test("with no satlink block, derivation stops rather than guess what is reachable", () => {
      expect(() => satlinkNetworks("services:\n  x:\n    image: nginx\n")).toThrow(/unknown/);
    });
    test("the checked-in list does not probe trestle-genzo", () => {
      expect(targetsJson.find((t) => t.name === "trestle-genzo")).toMatchObject({
        url: null,
        basis: "shares no Docker network with satlink",
      });
    });
  });
  describe("self row (SATL-91)", () => {
    // satlink's block as construct-server has it: expose, environment PORT, no ports, no healthcheck.
    const satlinkBlock = (env: string) => `
services:
  satlink:
    image: ghcr.io/einlanzerous/satlink:\${SATLINK_TAG:-latest}
    container_name: satlink
    restart: unless-stopped
    environment:
${env}
      - DATABASE_URL=postgres://satlink:\${SATLINK_DB_PASSWORD}@postgres:5432/satlink
    expose:
      - "4018"
`;
    const names = new Set(["satlink", "amber"]);
    test("the port comes from compose PORT; no host port, not verified at derivation", () => {
      const [cand] = readCandidates(satlinkBlock("      - PORT=4018"), names);
      expect(cand).toMatchObject({ name: "satlink", self: true, port: 4018 });
      expect(toTarget(cand!, null, ON_DEFAULT)).toEqual({
        name: "satlink",
        url: "http://satlink:4018/healthz",
        hostPort: null,
        basis: "self: port from compose PORT, not verified at derivation",
      });
    });
    test("with PORT removed the row is unprobed with its reason, not a guessed port", () => {
      const [cand] = readCandidates(satlinkBlock("      - LOG_LEVEL=info"), names);
      expect(toTarget(cand!, null, ON_DEFAULT)).toEqual({
        name: "satlink",
        url: null,
        hostPort: null,
        basis: "self: no PORT in compose",
      });
    });
    test("the exception is only for the satlink service on the satlink image", () => {
      const block = satlinkBlock("      - PORT=4018");
      const asAmberImage = block.replace("einlanzerous/satlink:", "einlanzerous/amber:");
      const worker = block.replace("  satlink:", "  satlink-worker:");
      const cases = [
        ["an amber-image service named satlink", asAmberImage, "satlink"],
        ["a differently named service on the satlink image", worker, "satlink-worker"],
        [
          "a dev instance on the satlink image",
          block.replace("  satlink:", "  satlink-dev:"),
          "satlink-dev",
        ],
      ] as const;
      for (const [label, compose, name] of cases) {
        const [cand] = readCandidates(compose, names);
        expect(cand, label).toMatchObject({ self: false, port: null });
        expect(cand!.name).toBe(name);
        expect(toTarget(cand!, null, ON_DEFAULT), label).toMatchObject({
          url: null,
          basis: "no HTTP port in compose",
        });
      }
    });
    test("the basis names where the port came from", () => {
      const published = satlinkBlock("      - PORT=4018").replace(
        "    expose:",
        '    ports:\n      - "127.0.0.1:4019:4019"\n    expose:',
      );
      const [pub] = readCandidates(published, names);
      expect(toTarget(pub!, null, ON_DEFAULT)).toMatchObject({
        url: "http://satlink:4019/healthz",
        basis: "self: port from compose published port, not verified at derivation",
      });
      const hc = satlinkBlock("      - PORT=4018").replace(
        "    expose:",
        '    healthcheck:\n      test: ["CMD-SHELL", "wget -q -O /dev/null http://localhost:4020/readyz"]\n    expose:',
      );
      const [h] = readCandidates(hc, names);
      expect(toTarget(h!, null, ON_DEFAULT)).toMatchObject({
        url: "http://satlink:4020/healthz",
        basis: "self: port from compose healthcheck, not verified at derivation",
      });
    });
    test("PORT forms the reader does not parse fail honest: no port, never a guess", () => {
      for (const env of [
        "      PORT: 4018",
        "      - PORT=${PORT:-4018}",
        '      - PORT="4018"',
        "  - PORT=4018",
      ]) {
        const [cand] = readCandidates(satlinkBlock(env), names);
        expect(cand, env).toMatchObject({ self: true, port: null });
        expect(toTarget(cand!, null, ON_DEFAULT), env).toMatchObject({
          url: null,
          basis: "self: no PORT in compose",
        });
      }
    });
    test("the checked-in list has the satlink self row", () => {
      expect(targetsJson.find((t) => t.name === "satlink")).toEqual({
        name: "satlink",
        url: "http://satlink:4018/healthz",
        hostPort: null,
        basis: "self: port from compose PORT, not verified at derivation",
      });
    });
  });
  describe("wiki exception (SATL-100)", () => {
    const wikiBlock = (name: string, image: string) => `
services:
  ${name}:
    image: ${image}
    container_name: ${name}
    volumes:
      - ./config/wiki/nginx.conf:/etc/nginx/conf.d/default.conf:ro
    networks:
      - construct_net
`;
    const names = new Set(["amber"]);
    test("an nginx service named wiki is a target on port 80 /healthz, not verified at derivation", () => {
      const cands = readCandidates(wikiBlock("wiki", "nginx:1.30-alpine@sha256:abc"), names);
      expect(cands.map((c) => toTarget(c, null, new Set(["construct_net"])))).toEqual([
        {
          name: "wiki",
          url: "http://wiki:80/healthz",
          hostPort: null,
          basis: "wiki: port and path fixed in derive code, not verified at derivation",
        },
      ]);
    });
    test("another non-first-party image is still not a candidate, whatever its name", () => {
      expect(readCandidates(wikiBlock("wiki", "postgres:17"), names)).toEqual([]);
      expect(readCandidates(wikiBlock("proxy", "nginx:1.30-alpine"), names)).toEqual([]);
      expect(readCandidates(wikiBlock("db", "postgres:17"), names)).toEqual([]);
    });
    test("the checked-in list has the wiki target", () => {
      expect(targetsJson.find((t) => t.name === "wiki")).toEqual({
        name: "wiki",
        url: "http://wiki:80/healthz",
        hostPort: null,
        basis: "wiki: port and path fixed in derive code, not verified at derivation",
      });
    });
    // The wiki's /healthz (SERV-343) reports version "static", which is not semver: the probe
    // only needs a string and stores it as sent.
    const WIKI_SHA = "edaa1c1".padEnd(40, "0");
    test("200 contract JSON is healthy, with version static and the sha as sent", () => {
      const body = JSON.stringify({ status: "ok", version: "static", sha: WIKI_SHA });
      expect(classifyResponse(200, "application/json", body)).toEqual({
        state: "healthy",
        version: "static",
        sha: WIKI_SHA,
      });
    });
    test("503 contract JSON with a null sha is unhealthy http-503, never healthy", () => {
      const body = JSON.stringify({ status: "unavailable", version: "static", sha: null });
      expect(classifyResponse(503, "application/json", body)).toEqual({
        state: "unhealthy",
        cause: "http-503",
        version: "static",
      });
    });
    test("an HTML 200 reads unreachable not-json for the wiki target and for any other", async () => {
      const html = respond(200, "text/html", "<!doctype html><html></html>");
      const { fetchImpl } = fakeFetch({
        "http://wiki:80/healthz": html,
        "http://amber:4008/healthz": html,
      });
      for (const url of ["http://wiki:80/healthz", "http://amber:4008/healthz"]) {
        const { verdict } = await probeOne(url, AbortSignal.timeout(1000), fetchImpl);
        expect(verdict).toEqual({ state: "unreachable", cause: "not-json" });
      }
    });
    test("a body that is not UTF-8 keeps its verdict and drops only the string it damaged (SATL-174)", async () => {
      const bytes = (json: string) =>
        new Response(
          Buffer.concat([
            Buffer.from(json.split("\\xff")[0]!),
            Buffer.from([0xff]),
            Buffer.from(json.split("\\xff")[1]!),
          ]),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      const url = "http://wiki:80/healthz";
      const probe = async (json: string) =>
        (await probeOne(url, AbortSignal.timeout(1000), async () => bytes(json))).verdict;
      // The bad byte sits in the version: healthy stays healthy, the version is not guessed at.
      expect(await probe(`{"status":"ok","version":"1\\xff","sha":"${SHA}"}`)).toEqual({
        state: "healthy",
        sha: SHA,
      });
      // A bad byte in an unrelated field touches neither.
      expect(
        await probe(`{"status":"ok","version":"1.4.0","sha":"${SHA}","note":"\\xff"}`),
      ).toEqual({ state: "healthy", version: "1.4.0", sha: SHA });
      // A byte order mark is not JSON (RFC 8259) and strict decoding must not quietly strip it.
      const bom = async () =>
        new Response(
          Buffer.concat([
            Buffer.from([0xef, 0xbb, 0xbf]),
            Buffer.from(`{"status":"ok","version":"1.4.0","sha":"${SHA}"}`),
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      expect((await probeOne(url, AbortSignal.timeout(1000), bom)).verdict).toEqual({
        state: "unreachable",
        cause: "not-json",
      });
      // A U+FFFD the service really sent (valid UTF-8) is as sent, so it is kept.
      expect(
        classifyResponse(200, JSON_CT, '{"status":"ok","version":"1\u{FFFD}","sha":null}'),
      ).toEqual({ state: "healthy", version: "1\u{FFFD}" });
    });
    test("a timeout or connect error is unreachable, and a body over 64 KiB is body-too-large", async () => {
      const { fetchImpl } = fakeFetch({
        "http://wiki:80/healthz": respond(200, "application/json", "x".repeat(70_000)),
      });
      const big = await probeOne("http://wiki:80/healthz", AbortSignal.timeout(1000), fetchImpl);
      expect(big.verdict).toEqual({ state: "unreachable", cause: "body-too-large" });
      const refused = await probeOne(
        "http://wiki:81/healthz",
        AbortSignal.timeout(1000),
        fetchImpl,
      );
      expect(refused.verdict).toEqual({ state: "unreachable", cause: "connect-error" });
    });
  });
  test("the checked-in list is valid override input and every target says why", () => {
    const list = targetsJson.map(({ name, url }) => ({ name, url }));
    expect(parseTargetOverride(JSON.stringify(list))).toHaveLength(targetsJson.length);
    expect(targetsJson.every((t) => t.basis.length > 0)).toBe(true);
  });
});

describe("docker base", () => {
  test("a socket path, a unix:// path and an http URL parse; anything else throws", () => {
    expect(parseDockerBase("/var/run/docker.sock")).toEqual({
      kind: "unix",
      path: "/var/run/docker.sock",
    });
    expect(parseDockerBase("unix:///run/d.sock")).toEqual({ kind: "unix", path: "/run/d.sock" });
    expect(parseDockerBase("http://proxy:2375/")).toEqual({
      kind: "http",
      origin: "http://proxy:2375",
    });
    expect(() => parseDockerBase("tcp://x")).toThrow();
    expect(() => parseDockerBase("http://proxy:2375/v1.43")).toThrow();
  });
});

const ID = inspectFixture.Id;

describe("extractContainer", () => {
  test("keeps exactly the seven fields", () => {
    expect(extractContainer(inspectFixture, ID)).toEqual({
      name: "lyceum",
      id: inspectFixture.Id,
      imageRevision: SHA,
      startedAtS: Math.floor(Date.parse("2026-11-09T21:30:15.987654321Z") / 1000),
      restartCount: 2,
      health: "healthy",
      status: "running",
    });
  });
  test("a container with no healthcheck is `none`; unreadable fields are null, never 0", () => {
    const c = extractContainer(
      {
        Id: "ab".repeat(32),
        Name: "/x",
        State: { StartedAt: "0001-01-01T00:00:00Z" },
        RestartCount: "2",
      },
      "ab".repeat(32),
    )!;
    expect(c).toMatchObject({
      health: "none",
      startedAtS: null,
      restartCount: null,
      imageRevision: null,
    });
    const samples = containerSamples(c, new Date());
    expect(samples.map((s) => s.metric)).toEqual([DOCKER_METRIC.health]);
  });
  test("no usable name or id is no container", () => {
    expect(extractContainer({ Name: "/x" }, ID)).toBeNull();
    expect(extractContainer("x", ID)).toBeNull();
  });
  test("a real zero restart count is kept as 0 and carries the container id", () => {
    const c = extractContainer({ ...inspectFixture, RestartCount: 0 }, ID)!;
    const s = containerSamples(c, new Date()).find((x) => x.metric === DOCKER_METRIC.restartCount)!;
    expect(s.value).toBe(0);
    expect(s.labels).toMatchObject({ container_id: inspectFixture.Id });
  });
});

const LIST = "http://docker/containers/json?all=true";
const dockerFetch = (routes: Record<string, () => Response>) => {
  const seen: { url: string; method?: string; unix?: string }[] = [];
  const fetchImpl = (url: string, init: RequestInit & { unix?: string }) => {
    if (init.redirect !== "manual") throw new Error("docker client must not follow redirects");
    seen.push({ url, method: init.method, unix: init.unix });
    const route = routes[url];
    return Promise.resolve(route ? route() : new Response("{}", { status: 404 }));
  };
  return { fetchImpl, seen };
};
const jsonRes = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });

describe("docker collector", () => {
  test("reads through the socket with GET and only the two allowed paths", async () => {
    const fx = dockerFetch({
      [LIST]: jsonRes([{ Id: ID }]),
      [`http://docker/containers/${ID}/json`]: jsonRes(inspectFixture),
    });
    const result = await createDockerCollector(
      { DOCKER_API_BASE: "/var/run/docker.sock" },
      { fetch: fx.fetchImpl, watched: [] },
    ).collect(ctx());
    if (!("samples" in result)) throw new Error("expected samples");
    expect(result.samples.map((s) => s.metric).sort()).toEqual(
      [
        DOCKER_METRIC.health,
        DOCKER_METRIC.restartCount,
        DOCKER_METRIC.startedAtS,
        CONTAINER_STATE_METRIC,
      ].sort(),
    );
    expect(fx.seen.every((c) => c.method === "GET" && c.unix === "/var/run/docker.sock")).toBe(
      true,
    );
    expect(fx.seen.map((c) => c.url)).toEqual([LIST, `http://docker/containers/${ID}/json`]);
  });

  test("an http base goes to the proxy origin", async () => {
    const fx = dockerFetch({ ["http://proxy:2375/containers/json?all=true"]: jsonRes([]) });
    await createDockerCollector(
      { DOCKER_API_BASE: "http://proxy:2375" },
      { fetch: fx.fetchImpl },
    ).collect(ctx());
    expect(fx.seen[0]).toMatchObject({
      url: "http://proxy:2375/containers/json?all=true",
      method: "GET",
    });
  });

  test("a list entry that is not a hex id is never requested", async () => {
    const fx = dockerFetch({ [LIST]: jsonRes([{ Id: "../../exec" }]) });
    const result = await createDockerCollector(
      { DOCKER_API_BASE: "/s" },
      { fetch: fx.fetchImpl },
    ).collect(ctx());
    expect(result).toEqual({ unavailable: expect.any(String) });
    expect(fx.seen).toHaveLength(1);
  });

  test("the secrets in Config.Env appear nowhere in samples, labels, reasons or logs", async () => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => {
      const orig = console[k];
      console[k] = (...a: unknown[]) => void logged.push(a.join(" "));
      return () => (console[k] = orig);
    });
    try {
      const garbled = () =>
        new Response('{"Config":{"Env":["API_TOKEN=FAKE-TOKEN-0123456789abcdef"', { status: 200 });
      const fx = dockerFetch({
        [LIST]: jsonRes([{ Id: ID }, { Id: "c".repeat(64) }]),
        [`http://docker/containers/${ID}/json`]: jsonRes(inspectFixture),
        [`http://docker/containers/${"c".repeat(64)}/json`]: garbled,
      });
      const ok = await createDockerCollector(
        { DOCKER_API_BASE: "/s" },
        { fetch: fx.fetchImpl },
      ).collect(ctx());
      const bad = dockerFetch({
        [LIST]: jsonRes([{ Id: ID }]),
        [`http://docker/containers/${ID}/json`]: garbled,
      });
      const unreadable = await createDockerCollector(
        { DOCKER_API_BASE: "/s" },
        { fetch: bad.fetchImpl },
      ).collect(ctx());
      const everything = JSON.stringify([ok, unreadable]) + logged.join("\n");
      for (const secret of [
        "FAKE-SECRET-hunter2-9f8e7d",
        "FAKE-TOKEN-0123456789abcdef",
        "SECRET-IN-HEALTH-LOG",
        "DATABASE_URL",
        "postgres://",
      ]) {
        expect(everything).not.toContain(secret);
      }
      expect("samples" in ok).toBe(true);
    } finally {
      spies.forEach((restore) => restore());
    }
  });

  test("unavailable, with a reason and no samples: unset, malformed, unreachable, non-200, not an array, nothing readable", async () => {
    const cases: [string | undefined, Record<string, () => Response>][] = [
      [undefined, {}],
      ["tcp://nope", {}],
      ["/s", {}],
      ["/s", { [LIST]: () => new Response("denied", { status: 403 }) }],
      ["/s", { [LIST]: jsonRes({ message: "x" }) }],
      ["/s", { [LIST]: jsonRes([{ Id: ID }]) }],
    ];
    for (const [base, routes] of cases) {
      const fx = dockerFetch(routes);
      const result = await createDockerCollector(
        { DOCKER_API_BASE: base },
        { fetch: fx.fetchImpl },
      ).collect(ctx());
      expect(result).toEqual({ unavailable: expect.stringMatching(/\S/) });
      expect("samples" in result).toBe(false);
    }
  });

  test("a refused connection is unavailable", async () => {
    const fetchImpl = () => Promise.reject(new Error("ENOENT /var/run/docker.sock"));
    const result = await createDockerCollector(
      { DOCKER_API_BASE: "/s" },
      { fetch: fetchImpl },
    ).collect(ctx());
    expect(result).toEqual({ unavailable: expect.stringContaining("unreadable") });
  });
});

describe("registry", () => {
  test("registers probe and docker, with no config at all", async () => {
    const collectors = buildCollectors({
      env: parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://x/y_test" }),
      db: {} as never,
    });
    const byName = Object.fromEntries(collectors.map((c) => [c.name, c]));
    expect(byName.probe?.intervalMs).toBe(60_000);
    expect(byName.docker?.intervalMs).toBe(60_000);
    expect(await byName.docker!.collect(ctx())).toEqual({
      unavailable: "DOCKER_API_BASE is not set",
    });
  });
});

describe("hostile inspect bodies (review regressions)", () => {
  const stored = (body: unknown) => extractContainer(body, ID);

  test("an Id that is not the requested id drops the container", () => {
    expect(stored({ ...inspectFixture, Id: "x".repeat(5021) })).toBeNull();
    expect(stored({ ...inspectFixture, Id: "a".repeat(64) })).toBeNull();
  });
  test("the stored container_id is the validated request id", () => {
    expect(stored(inspectFixture)?.id).toBe(ID);
  });
  test("a name Docker could not have assigned drops the container", () => {
    for (const Name of ["/" + "n".repeat(900_000), "/", "/ bad name", "/-lead", "/a\nb"]) {
      expect(stored({ ...inspectFixture, Name })).toBeNull();
    }
  });
  test("an image revision that is not a 40-hex commit is not stored", () => {
    for (const rev of ["ghp_" + "Z".repeat(500_000), "ABCDEF".repeat(7), SHA.slice(1), ""]) {
      const c = stored({
        ...inspectFixture,
        Config: { Labels: { "org.opencontainers.image.revision": rev } },
      });
      expect(c?.imageRevision).toBeNull();
    }
  });
  test("an absurd restart count drops that sample only, never the run", async () => {
    for (const RestartCount of [1e300, 2 ** 53, -1, 1.5]) {
      const c = stored({ ...inspectFixture, RestartCount })!;
      expect(c.restartCount).toBeNull();
      expect(containerSamples(c, new Date()).map((s) => s.metric)).not.toContain(
        DOCKER_METRIC.restartCount,
      );
    }
    const fx = dockerFetch({
      [LIST]: jsonRes([{ Id: ID }]),
      [`http://docker/containers/${ID}/json`]: () =>
        new Response(
          JSON.stringify(inspectFixture).replace('"RestartCount":2', '"RestartCount":1e300'),
        ),
    });
    const result = await createDockerCollector(
      { DOCKER_API_BASE: "/s" },
      { fetch: fx.fetchImpl },
    ).collect(ctx());
    expect("samples" in result).toBe(true);
  });
  test("an http base with a query, fragment or userinfo is refused", () => {
    for (const base of ["http://proxy:2375?x=1", "http://proxy:2375#f", "http://u:p@proxy:2375"]) {
      expect(() => parseDockerBase(base)).toThrow();
    }
  });
});
