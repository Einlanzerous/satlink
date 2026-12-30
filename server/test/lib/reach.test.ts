import { CHECK_STATE_CODES } from "@satlink/shared";
import { describe, expect, test } from "bun:test";

import { WATCHED } from "../../src/alerts/judge";
import { watchList } from "../../src/alerts/watch";
import { REACH_CHECKS, createReachCollector } from "../../src/collector/collectors/reach";

type Answer = (url: string, init: RequestInit) => Promise<Response>;

async function run(answer: Answer, checkTimeoutMs?: number) {
  const collector = createReachCollector({ fetch: answer, checkTimeoutMs });
  const result = await collector.collect({ signal: new AbortController().signal });
  if (!("samples" in result)) throw new Error(result.unavailable);
  return Object.fromEntries(result.samples.map((s) => [s.subject, [s.value, s.labels?.cause]]));
}

const { good, bad } = CHECK_STATE_CODES;
const reply = (status: number, body = "") => Promise.resolve(new Response(body, { status }));

describe("the reach checks", () => {
  test("each service answering as itself is good", async () => {
    expect(await run(() => reply(200, "Ollama is running"))).toEqual({
      amber: [good, undefined],
      ollama: [good, undefined],
      "open-webui": [good, undefined],
      copyparty: [good, undefined],
    });
  });

  test("each check has its own idea of a failure", async () => {
    expect(await run(() => reply(200, "a proxy page"))).toMatchObject({
      ollama: [bad, "unexpected-body"],
    });
    expect(await run(() => reply(403))).toEqual({
      amber: [bad, "http-403"],
      ollama: [bad, "http-403"],
      "open-webui": [bad, "http-403"],
      copyparty: [good, undefined],
    });
    expect(await run(() => reply(503))).toMatchObject({ copyparty: [bad, "http-503"] });
  });

  test("a timeout and a refused connection are bad readings, not absence", async () => {
    const hang: Answer = (_u, init) =>
      new Promise((_r, reject) =>
        init.signal!.addEventListener("abort", () => reject(new Error())),
      );
    expect(await run(hang, 10)).toMatchObject({ ollama: [bad, "timeout"] });
    expect(await run(() => Promise.reject(new Error()))).toMatchObject({
      ollama: [bad, "connect-error"],
    });
  });
});

describe("amber's /readyz (SATL-192)", () => {
  const amberOnly = (answer: Answer) =>
    createReachCollector({
      fetch: answer,
      checks: REACH_CHECKS.filter((c) => c.name === "amber"),
    }).collect({ signal: new AbortController().signal });
  const notReady = (...reasons: string[]) => reply(503, JSON.stringify({ ready: false, reasons }));

  test("a ready amber is good and the check dials /readyz, not /healthz", async () => {
    const urls: string[] = [];
    const result = await amberOnly((url) => {
      urls.push(url);
      return reply(200, JSON.stringify({ ready: true }));
    });
    expect(urls).toEqual(["http://amber:4008/readyz"]);
    expect(result).toMatchObject({ samples: [{ subject: "amber", value: good }] });
  });

  test("the cold-archive first pass writes no sample: starting is neither up nor down", async () => {
    const result = await amberOnly(() => notReady("no successful ingest has ever been recorded"));
    expect(result).toEqual({ samples: [] });
  });

  test("any other not-ready reason, or an unreadable body, is a bad reading", async () => {
    for (const answer of [
      notReady("last successful ingest was 40h0m0s ago, over the 36h0m0s limit"),
      notReady("no successful ingest has ever been recorded", "index unreachable: x"),
      notReady(),
      reply(503, "<html>bad gateway</html>"),
      reply(503, "{}"),
    ]) {
      expect(await amberOnly(() => answer)).toMatchObject({
        samples: [{ subject: "amber", value: bad, labels: { cause: "http-503" } }],
      });
    }
  });

  test("a refused connection is bad, never absent", async () => {
    expect(await amberOnly(() => Promise.reject(new Error()))).toMatchObject({
      samples: [{ subject: "amber", value: bad, labels: { cause: "connect-error" } }],
    });
  });

  test("a skipped check does not drop the others", async () => {
    const collector = createReachCollector({
      fetch: (url) =>
        url.includes("amber")
          ? notReady("no successful ingest has ever been recorded")
          : reply(200, "Ollama is running"),
    });
    const result = await collector.collect({ signal: new AbortController().signal });
    expect("samples" in result && result.samples.map((s) => s.subject)).toEqual([
      "ollama",
      "open-webui",
      "copyparty",
    ]);
  });
});

describe("the watch list", () => {
  const svc = (name: string, oneShot = false) => ({ name, oneShot });

  test("takes every long-running service once, with each way of reading it", () => {
    expect(
      watchList(
        [svc("web"), svc("web-dev"), svc("init", true), svc("db"), svc("chat")],
        [
          { name: "web", url: "http://web/healthz" },
          { name: "db", url: null },
          { name: "gone", url: "http://gone/healthz" },
        ],
        ["chat"],
      ),
    ).toEqual([
      { subject: "chat", sources: ["reach", "container"] },
      { subject: "db", sources: ["container"] },
      { subject: "web", sources: ["probe", "container"] },
    ]);
  });

  test("the checked-in list holds no dev service and covers every reach check", () => {
    const names = WATCHED.map((w) => w.subject);
    expect(names.filter((n) => n.endsWith("-dev"))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
    for (const check of REACH_CHECKS) {
      expect(WATCHED.find((w) => w.subject === check.name)?.sources).toContain("reach");
    }
  });
});
