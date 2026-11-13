import { describe, expect, test } from "bun:test";

import { createGithubReader } from "../../src/practices/github.js";
import fixtures from "./fixtures/github/responses.json";

type Recorded = { status: number; headers: Record<string, string>; body: unknown };
const rec = (name: keyof typeof fixtures) => fixtures[name] as Recorded;

function respond(r: Recorded): Response {
  const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
  return new Response(body, { status: r.status, headers: r.headers });
}

const FILE = "/contents/release-please-config.json";

// A reader on a fake clock: sleeping advances time instead of waiting, so
// retry and deadline behaviour is exact and instant.
function harness(route: (url: string, call: number) => Response | Error) {
  let t = 1_794_291_000_000;
  const urls: string[] = [];
  const sleeps: number[] = [];
  const reader = createGithubReader({
    token: "test-token-not-real",
    fetch: (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      const out = route(url, urls.length);
      if (out instanceof Error) throw out;
      return out;
    }) as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    now: () => t,
  });
  return { reader, urls, sleeps };
}

describe("github reader: file reads", () => {
  test("200 is present and returns the content", async () => {
    const { reader } = harness(() => respond(rec("file_present")));
    const r = await reader.readFile("satlink", "release-please-config.json");
    expect(r.state).toBe("present");
    expect(r.state === "present" && r.content).toContain('"release-type": "simple"');
  });

  test("404 on the file with the repo visible is missing", async () => {
    const { reader, urls } = harness((url) =>
      respond(url.includes("/contents/") ? rec("file_not_found") : rec("repo_visible")),
    );
    const r = await reader.readFile("satlink", "docs/architecture.archify.json");
    expect(r.state).toBe("missing");
    expect(urls).toHaveLength(2);
    expect(urls[1]).toEndWith("/repos/Einlanzerous/satlink");
  });

  test("404 on the file and 404 on the repo is unreadable, never missing", async () => {
    // The recorded repo 404 is what a token without read scope gets for a private repo.
    const { reader } = harness((url) =>
      respond(url.includes("/contents/") ? rec("file_not_found") : rec("repo_not_visible")),
    );
    const r = await reader.readFile("satlink", "docs/architecture.archify.json");
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("not visible");
  });

  test("404 on the file when the visibility check itself fails is unreadable", async () => {
    const { reader } = harness((url) =>
      respond(url.includes("/contents/") ? rec("file_not_found") : rec("server_error")),
    );
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
  });

  test("asks about repo visibility once per repo", async () => {
    const { reader, urls } = harness((url) =>
      respond(url.includes("/contents/") ? rec("file_not_found") : rec("repo_visible")),
    );
    await reader.readFile("satlink", "a.json");
    await reader.readFile("satlink", "b.json");
    expect(urls.filter((u) => u.endsWith("/repos/Einlanzerous/satlink"))).toHaveLength(1);
  });

  test("401 is unreadable and not retried", async () => {
    const { reader, urls } = harness(() => respond(rec("bad_credentials")));
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
    expect(urls).toHaveLength(1);
  });

  test("403 without a rate limit is unreadable and not retried", async () => {
    const { reader, urls } = harness(() => respond(rec("forbidden")));
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("403");
    expect(urls).toHaveLength(1);
  });
});

describe("github reader: what is at the path", () => {
  test.each(["directory", "symlink", "submodule"] as const)(
    "a %s where a file is expected is unreadable, not present and not missing",
    async (name) => {
      const { reader } = harness(() => respond(rec(name)));
      const r = await reader.readFile("satlink", "docs");
      expect(r.state).toBe("unreadable");
      expect(r.evidence).toContain(`expected a file, found ${name === "directory" ? "dir" : name}`);
    },
  );

  test("a body over 1 MiB is unreadable, by declared length and by streamed size", async () => {
    const big = "x".repeat(1024 * 1024 + 1);
    const declared = harness(
      () => new Response("{}", { status: 200, headers: { "content-length": String(big.length) } }),
    );
    expect((await declared.reader.readFile("satlink", "a.json")).evidence).toContain("1 MiB");
    const streamed = harness(() => new Response(big, { status: 200 }));
    const r = await streamed.reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("1 MiB");
    expect(streamed.urls).toHaveLength(1);
  });

  test.each([301, 302, 307, 308])("a %d is unreadable and never followed", async (status) => {
    const { reader, urls } = harness(
      () => new Response(null, { status, headers: { location: "https://elsewhere.invalid/" } }),
    );
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("renamed or transferred");
    expect(urls).toHaveLength(1);
  });

  test("a 403 with quota left says it cannot tell permission from a secondary limit", async () => {
    const { reader } = harness(() => respond(rec("forbidden")));
    expect((await reader.readFile("satlink", "a.json")).evidence).toContain("secondary rate limit");
  });

  test("a failed visibility check is not cached for later cells of the same repo", async () => {
    let visibilityCalls = 0;
    const { reader } = harness((url) => {
      if (url.includes("/contents/")) return respond(rec("file_not_found"));
      visibilityCalls++;
      return visibilityCalls <= 3 ? respond(rec("server_error")) : respond(rec("repo_visible"));
    });
    expect((await reader.readFile("satlink", "a.json")).state).toBe("unreadable");
    expect((await reader.readFile("satlink", "b.json")).state).toBe("missing");
  });
});

describe("github reader: rate limits, 5xx, network", () => {
  test("403 rate limit waits for the reset, then succeeds", async () => {
    const { reader, sleeps } = harness((_url, call) =>
      call === 1
        ? respond({
            ...rec("rate_limited"),
            headers: { ...rec("rate_limited").headers, "x-ratelimit-reset": "1794291003" },
          })
        : respond(rec("file_present")),
    );
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("present");
    expect(sleeps).toEqual([3000]);
  });

  test("a rate limit that resets after the deadline is unreadable without sleeping", async () => {
    // Fixture reset is 104 s after the fake clock's start; the deadline is 20 s.
    const { reader, urls, sleeps } = harness(() => respond(rec("rate_limited")));
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("rate limited");
    expect(sleeps).toEqual([]);
    expect(urls).toHaveLength(1);
  });

  test("a persistent 5xx is unreadable after bounded retries", async () => {
    const { reader, urls } = harness(() => respond(rec("server_error")));
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("502");
    expect(urls).toHaveLength(3);
  });

  test("a 5xx that clears is retried into present", async () => {
    const { reader } = harness((_u, call) =>
      respond(call === 1 ? rec("server_error") : rec("file_present")),
    );
    expect((await reader.readFile("satlink", "a.json")).state).toBe("present");
  });

  test("a network timeout is unreadable, not missing", async () => {
    const { reader, urls } = harness(() => new DOMException("timed out", "TimeoutError"));
    const r = await reader.readFile("satlink", "a.json");
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("timeout");
    expect(urls).toHaveLength(3);
  });

  test("a refused connection is unreadable", async () => {
    const { reader } = harness(() => new TypeError("fetch failed"));
    expect((await reader.readFile("satlink", "a.json")).state).toBe("unreadable");
  });

  test("evidence never contains the token", async () => {
    const { reader } = harness(() => respond(rec("bad_credentials")));
    const r = await reader.readFile("satlink", "a.json");
    expect(r.evidence).not.toContain("test-token-not-real");
  });

  test("the path under test is the contents API", async () => {
    const { reader, urls } = harness(() => respond(rec("file_present")));
    await reader.readFile("satlink", "release-please-config.json");
    expect(urls[0]).toEndWith(`/repos/Einlanzerous/satlink${FILE}`);
  });
});

describe("github reader: the repository record (readRepo)", () => {
  const repoBody = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  test("a 200 with private true or false is present and passes the field through", async () => {
    for (const isPrivate of [true, false]) {
      const { reader, urls } = harness(() => repoBody({ private: isPrivate }));
      const r = await reader.readRepo("satlink");
      expect(r).toMatchObject({ state: "present", private: isPrivate });
      expect(urls).toEqual(["https://api.github.com/repos/Einlanzerous/satlink"]);
    }
  });

  test("a 200 whose private is absent or not a boolean reads unknown (null), still present", async () => {
    for (const body of [{}, { private: "true" }, { private: 1 }, { private: null }, [], null]) {
      const { reader } = harness(() => repoBody(body));
      expect(await reader.readRepo("satlink")).toMatchObject({ state: "present", private: null });
    }
    const { reader } = harness(() => new Response("not json", { status: 200 }));
    expect(await reader.readRepo("satlink")).toMatchObject({ state: "present", private: null });
  });

  test("403, 404 and 5xx are unreadable, never missing", async () => {
    for (const status of [403, 404, 500]) {
      const { reader } = harness(() => new Response("{}", { status }));
      const r = await reader.readRepo("satlink");
      expect(r.state).toBe("unreadable");
      expect("private" in r).toBe(false);
    }
  });

  test("one GET answers both the visibility check and readRepo", async () => {
    const { reader, urls } = harness((url) =>
      url.includes("/contents/") ? respond(rec("file_not_found")) : repoBody({ private: true }),
    );
    expect((await reader.readFile("satlink", "REVIEW.md")).state).toBe("missing");
    expect(await reader.readRepo("satlink")).toMatchObject({ private: true });
    expect(urls.filter((u) => u.endsWith("/repos/Einlanzerous/satlink"))).toHaveLength(1);
  });

  test("a failed answer is not cached, so the next call asks again", async () => {
    let n = 0;
    const { reader } = harness(() =>
      ++n === 1 ? new Response("{}", { status: 403 }) : repoBody({ private: false }),
    );
    expect((await reader.readRepo("satlink")).state).toBe("unreadable");
    expect(await reader.readRepo("satlink")).toMatchObject({ state: "present", private: false });
  });
});
