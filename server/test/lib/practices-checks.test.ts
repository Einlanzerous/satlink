import { describe, expect, test } from "bun:test";

import { CHECKS } from "../../src/practices/checks/index.js";
import { judgeDockerfile } from "../../src/practices/checks/base-image.js";
import { parseSystems } from "../../src/practices/checks/portfolio.js";
import { createGithubReader } from "../../src/practices/github.js";
import type { ApiRead, FileRead, GithubReader, RepoRead } from "../../src/practices/github.js";
import { PRACTICES, type Practice, type PracticeId } from "../../src/practices/registry.js";
import type { RepoEntry } from "../../src/practices/repo-scope.js";
import { scanCell } from "../../src/practices/scan.js";

const fx = (name: string) =>
  Bun.file(new URL(`./fixtures/practices/${name}`, import.meta.url)).text();

const repo = (name: string, kind: RepoEntry["kind"] = "service"): RepoEntry => ({
  name,
  kind,
  derivation: [],
});
const present = (content: string): FileRead => ({ state: "present", content, evidence: "200" });
const missing: FileRead = { state: "missing", evidence: "404, visible" };
const missingApi: ApiRead = { state: "missing", evidence: "404, visible" };
const unreadable: FileRead = { state: "unreadable", evidence: "403" };
const api = (body: unknown): ApiRead => ({ state: "present", body, evidence: "200" });

// A reader answering from a table; an unlisted path is missing, as for a visible repo.
function fake(
  files: Record<string, FileRead> = {},
  apis: Record<string, ApiRead> = {},
  repos: Record<string, RepoRead> = {},
): GithubReader {
  return {
    readFile: async (r, path) => files[`${r}:${path}`] ?? missing,
    readApi: async (r, path) => apis[`${r}:${path}`] ?? missingApi,
    readRepo: async (r) => repos[r] ?? { state: "unreadable", evidence: "no repo recorded" },
  };
}

const cell = (id: string, r: RepoEntry, reader: GithubReader) =>
  scanCell(
    r,
    PRACTICES.find((p) => p.id === id)!,
    { reader, checks: CHECKS },
  );

const PR_PATH = ".github/workflows/pr-review.yml";
// A caller's `with:` as the estate writes it, so a test of something else is not stale on S4.
const WITH = "    with:\n      sensitive_paths: '\\.github/workflows/|REVIEW\\.md'\n";

describe("pr reviewer", () => {
  const files = (content: FileRead) => fake({ [`demo:${PR_PATH}`]: content });

  test("a recorded caller of the shared workflow is present", async () => {
    const r = await cell("pr", repo("demo"), files(present(await fx("trestle.pr-review.yml"))));
    expect(r.state).toBe("present");
  });

  test("the caller may be any job, and the owner is case-insensitive", async () => {
    const yml = `jobs:\n  audit:\n    runs-on: x\n  review:\n    uses: einlanzerous/Construct-Server/.github/workflows/pr-review-reusable.yml@main\n${WITH}`;
    expect((await cell("pr", repo("demo"), files(present(yml)))).state).toBe("present");
  });

  test("a local copy of the reviewer logic is stale", async () => {
    const yml =
      "jobs:\n  review:\n    runs-on: self-hosted\n    steps:\n      - run: claude review\n";
    const r = await cell("pr", repo("demo"), files(present(yml)));
    expect(r.state).toBe("stale");
    expect(r.evidence).toContain("local copy");
  });

  test("the registry's pr fix no longer tells a drifted caller to add a file", () => {
    const fix = PRACTICES.find((p) => p.id === "pr")!.fix!;
    expect(fix.path).toBe(".github/workflows/pr-review.yml");
    expect(fix.wording).toStartWith("Add or repair");
  });

  test("a different reusable workflow is stale", async () => {
    const yml =
      "jobs:\n  a:\n    uses: Einlanzerous/construct-server/.github/workflows/other.yml@main\n";
    expect((await cell("pr", repo("demo"), files(present(yml)))).state).toBe("stale");
  });

  test.each([
    ["malformed YAML", "jobs: [unclosed\n  - : :"],
    ["an empty file", ""],
    ["a scalar document", "just words"],
  ])("%s is stale, not missing", async (_n, yml) => {
    expect((await cell("pr", repo("demo"), files(present(yml)))).state).toBe("stale");
  });

  test("construct-server may call its own workflow by path; no other repo may", async () => {
    const yml = `jobs:\n  pr-review:\n    uses: ./.github/workflows/pr-review-reusable.yml\n${WITH}`;
    const own = fake({ [`construct-server:${PR_PATH}`]: present(yml) });
    expect((await cell("pr", repo("construct-server", "host"), own)).state).toBe("present");
    expect((await cell("pr", repo("demo"), files(present(yml)))).state).toBe("stale");
  });

  test("jobs as a list is stale", async () => {
    expect((await cell("pr", repo("demo"), files(present("jobs:\n  - uses: x\n")))).state).toBe(
      "stale",
    );
  });

  test("no file is missing; an unreadable file is unreadable", async () => {
    expect((await cell("pr", repo("demo"), files(missing))).state).toBe("missing");
    expect((await cell("pr", repo("demo"), files(unreadable))).state).toBe("unreadable");
  });
});

describe("wiki map", () => {
  const MAP = "docs/architecture.archify.json";
  const rev = "a".repeat(40);
  const good = (extra: object = {}) =>
    JSON.stringify({
      meta: { repository: { url: "https://github.com/Einlanzerous/demo", revision: rev } },
      components: [{ id: "api", sources: [{ path: "src/a.ts", line: 1, end_line: 9 }] }],
      ...extra,
    });
  const run = (content: FileRead) => cell("wiki", repo("demo"), fake({ [`demo:${MAP}`]: content }));

  test("the recorded construct-server map is valid for construct-server", async () => {
    const r = await cell(
      "wiki",
      repo("construct-server", "host"),
      fake({
        [`construct-server:${MAP}`]: present(
          await fx("construct-server.architecture.archify.json"),
        ),
      }),
    );
    expect(r.state).toBe("present");
  });

  test("a map that names another repository is stale", async () => {
    const r = await cell(
      "wiki",
      repo("someone-else"),
      fake({
        [`someone-else:${MAP}`]: present(await fx("construct-server.architecture.archify.json")),
      }),
    );
    expect(r.state).toBe("stale");
  });

  test("a minimal valid map is present", async () => {
    expect((await run(present(good()))).state).toBe("present");
  });

  test.each([
    ["not JSON", "{nope"],
    ["an empty file", ""],
    ["an array", "[]"],
    [
      "no pin",
      JSON.stringify({ meta: { repository: { url: "https://github.com/Einlanzerous/demo" } } }),
    ],
    ["a short revision", good().replace(rev, "abc123")],
    [
      "four sources",
      good({ components: [{ id: "x", sources: [1, 2, 3, 4].map((n) => ({ path: `p${n}` })) }] }),
    ],
    [
      "a range backwards",
      good({ components: [{ id: "x", sources: [{ path: "p", line: 9, end_line: 2 }] }] }),
    ],
    [
      "an unknown source key",
      good({ components: [{ id: "x", sources: [{ path: "p", cite: 1 }] }] }),
    ],
    ["a component without an id", good({ components: [{}] })],
    ["no components at all", good({ components: [] })],
    ["components citing nothing", good({ components: [{ id: "a" }, { id: "b" }] })],
    [
      "a line over the bound",
      good({ components: [{ id: "x", sources: [{ path: "p", line: 1_000_000_000 }] }] }),
    ],
    ["components as a string", good({ components: "x" })],
  ])("%s is stale", async (_n, content) => {
    expect((await run(present(content))).state).toBe("stale");
  });

  test("components as an object is read like the script's jq reads it", async () => {
    const c = { a: { id: "a", sources: [{ path: "p", line: 1 }] } };
    expect((await run(present(good({ components: c })))).state).toBe("present");
  });

  test("missing and unreadable stay apart", async () => {
    expect((await run(missing)).state).toBe("missing");
    expect((await run(unreadable)).state).toBe("unreadable");
  });
});

describe("portfolio", () => {
  const SRC = "portfolio:src/data/systems.ts";
  const ts = `export const systems: System[] = [
    { name: 'Alpha', group: 'x', blurb: "name: 'Ghost' pending: true", features: [{ name: 'Nested' }] },
    { name: 'Beta Thing', pending: true }, // trailing comment with ] and }
    /* { name: 'Commented' } */
    { name: "Gamma" },
  ]`;
  const run = (name: string, source: FileRead, kind: RepoEntry["kind"] = "service") =>
    cell("portfolio", repo(name, kind), fake({ [SRC]: source }));

  test("parses the real file without executing it", async () => {
    const systems = parseSystems(await fx("portfolio.systems.ts.txt"))!;
    expect(systems.map((s) => s.name)).toContain("Switchyard");
    expect(systems.find((s) => s.name === "Construct Server")?.pending).toBe(true);
    expect(systems.find((s) => s.name === "Switchyard")?.pending).toBe(false);
  });

  test("ignores strings, comments and nested objects", () => {
    expect(parseSystems(ts)).toEqual([
      { name: "Alpha", pending: false },
      { name: "Beta Thing", pending: true },
      { name: "Gamma", pending: false },
    ]);
  });

  test.each([
    ["a quoted pending key", "export const systems = [ { name: 'A', 'pending': true } ]"],
    ["a concatenated name", "export const systems = [ { name: 'A' + 'x' } ]"],
    ["a spread", "export const systems = [ { ...base, name: 'A' } ]"],
    ["no name", "export const systems = [ { group: 'A' } ]"],
  ])("%s is not interpreted: unreadable, not a silent value", async (_n, content) => {
    expect(parseSystems(content)).toBeNull();
    expect((await run("a", present(content))).state).toBe("unreadable");
  });

  test("present, stale (pending) and missing", async () => {
    expect((await run("alpha", present(ts))).state).toBe("present");
    expect((await run("gamma", present(ts))).state).toBe("present");
    expect(
      (await run("construct-server", present(await fx("portfolio.systems.ts.txt")), "host")).state,
    ).toBe("stale");
    expect((await run("cta-watch", present(await fx("portfolio.systems.ts.txt")))).state).toBe(
      "present",
    );
    expect((await run("nobody", present(ts))).state).toBe("missing");
  });

  test("cook_book is listed as Commonplace", async () => {
    const listed = present("export const systems = [ { name: 'Commonplace' } ]");
    expect((await run("cook_book", listed)).state).toBe("present");
  });

  test("a site is not applicable", async () => {
    expect((await run("portfolio", present(ts), "site")).state).toBe("not_applicable");
  });

  test.each([
    ["an empty file", ""],
    ["a changed shape", "export default [];"],
    ["an unterminated array", "export const systems = [ { name: 'A' }"],
  ])("%s is unreadable, never missing", async (_n, content) => {
    expect((await run("alpha", present(content))).state).toBe("unreadable");
  });

  test("an absent or unreadable source file is unreadable for every repo", async () => {
    expect((await run("alpha", missing)).state).toBe("unreadable");
    expect((await run("alpha", unreadable)).state).toBe("unreadable");
  });
});

describe("semver", () => {
  const f = (config: FileRead, manifest: FileRead) =>
    fake({
      "demo:release-please-config.json": config,
      "demo:.release-please-manifest.json": manifest,
    });
  const manifest = (v: string) => present(JSON.stringify({ ".": v }));

  test("recorded files are present", async () => {
    const r = await cell(
      "semver",
      repo("trestle"),
      fake({
        "trestle:release-please-config.json": present(
          await fx("trestle.release-please-config.json"),
        ),
        "trestle:.release-please-manifest.json": present(
          await fx("trestle.release-please-manifest.json"),
        ),
      }),
    );
    expect(r.state).toBe("present");
  });

  test("a v prefix is stale", async () => {
    expect((await cell("semver", repo("demo"), f(present("{}"), manifest("v1.2.3")))).state).toBe(
      "stale",
    );
  });

  test("one file without the other is stale; neither is missing", async () => {
    expect((await cell("semver", repo("demo"), f(present("{}"), missing))).state).toBe("stale");
    expect((await cell("semver", repo("demo"), f(missing, manifest("1.0.0")))).state).toBe("stale");
    expect((await cell("semver", repo("demo"), f(missing, missing))).state).toBe("missing");
  });

  test("unreadable wins over a missing half", async () => {
    expect((await cell("semver", repo("demo"), f(unreadable, missing))).state).toBe("unreadable");
  });

  test.each([
    ["an empty manifest", ""],
    ["malformed JSON", "{"],
    ["an array", "[]"],
    ["no packages", "{}"],
    ["a non-string version", '{".": 1}'],
  ])("%s is stale", async (_n, content) => {
    expect((await cell("semver", repo("demo"), f(present("{}"), present(content)))).state).toBe(
      "stale",
    );
  });

  test("a malformed config is stale", async () => {
    expect((await cell("semver", repo("demo"), f(present("{"), manifest("1.0.0")))).state).toBe(
      "stale",
    );
  });
});

describe("base image", () => {
  const tree = (...paths: string[]) =>
    api({ truncated: false, tree: paths.map((path) => ({ path, type: "blob" })) });
  const run = (files: Record<string, FileRead>, t: ApiRead, kind: RepoEntry["kind"] = "service") =>
    cell("base_image", repo("demo", kind), fake(files, { "demo:git/trees/HEAD?recursive=1": t }));

  test("the recorded Dockerfile is present and says EOL is not evaluated", async () => {
    const r = await run(
      { "demo:deploy/Dockerfile": present(await fx("trestle.Dockerfile")) },
      api(JSON.parse(await fx("trestle.tree.json"))),
    );
    expect(r.state).toBe("present");
    expect(r.evidence).toContain("EOL status is not evaluated");
  });

  test("floating tags are stale", async () => {
    for (const from of ["alpine:3", "nginx:alpine", "node:latest", "alpine", "oven/bun:1-alpine"]) {
      const r = await run({ "demo:Dockerfile": present(`FROM ${from}\n`) }, tree("Dockerfile"));
      expect([from, r.state]).toEqual([from, "stale"]);
    }
  });

  test("a floating tag wins over an unread file", async () => {
    const r = await run(
      { "demo:Dockerfile": present("FROM node:latest\n"), "demo:web/Dockerfile": unreadable },
      tree("Dockerfile", "web/Dockerfile"),
    );
    expect(r.state).toBe("stale");
  });

  test("no Dockerfile is not applicable; vendored ones do not count", async () => {
    expect((await run({}, tree("README.md", "node_modules/x/Dockerfile"))).state).toBe(
      "not_applicable",
    );
  });

  test("an unread Dockerfile, a truncated tree and an unknown image are unreadable", async () => {
    expect((await run({ "demo:Dockerfile": unreadable }, tree("Dockerfile"))).state).toBe(
      "unreadable",
    );
    expect((await run({}, api({ truncated: true, tree: [] }))).state).toBe("unreadable");
    expect(
      (await run({ "demo:Dockerfile": present("FROM mystery:1\n") }, tree("Dockerfile"))).state,
    ).toBe("unreadable");
    expect((await run({}, { state: "unreadable", evidence: "403" })).state).toBe("unreadable");
  });

  test("an empty Dockerfile is unreadable, not present", async () => {
    expect((await run({ "demo:Dockerfile": present("") }, tree("Dockerfile"))).state).toBe(
      "unreadable",
    );
  });

  test("judging: ARG defaults, stages, distroless, debian codenames, proven cycles", () => {
    const kinds = judgeDockerfile(
      [
        "ARG UBUNTU=24.04",
        "FROM ubuntu:${UBUNTU} AS sdk",
        "FROM sdk AS next",
        "FROM scratch",
        "FROM --platform=$BUILDPLATFORM node:24-alpine AS b",
        "FROM gcr.io/distroless/static-debian12:nonroot",
        "FROM debian:trixie-slim",
        "FROM nginx:1.30-alpine",
        "FROM ${UNSET}",
      ].join("\n"),
    ).map((x) => x.kind as string);
    expect(kinds).toEqual([...Array(5).fill("pinned"), "unjudged"]);
  });

  test.each([
    ["ubuntu:noble", "unjudged"],
    ["node:jod-alpine", "unjudged"],
    ["node@sha256:abc", "unjudged"],
    ["alpine:3@sha256:abc", "unjudged"],
    ["alpine:3.23@sha256:abc", "pinned"],
    ["node:99", "unjudged"],
    ["mystery:1", "unjudged"],
    ["alpine:3", "floating"],
    ["golang:1.26-bookworm", "pinned"],
  ])("%s is %s: undecided cases are never present and never stale", (ref, kind) => {
    expect(judgeDockerfile(`FROM ${ref}`)[0]!.kind as string).toBe(kind);
  });

  test("one of several Dockerfiles unreadable with nothing floating is unreadable", async () => {
    const r = await run(
      { "demo:Dockerfile": present("FROM alpine:3.23\n"), "demo:web/Dockerfile": unreadable },
      tree("Dockerfile", "web/Dockerfile"),
    );
    expect(r.state).toBe("unreadable");
  });

  test("an undecidable image says who owns the rule", async () => {
    const r = await run({ "demo:Dockerfile": present("FROM ubuntu:noble\n") }, tree("Dockerfile"));
    expect(r.state).toBe("unreadable");
    expect(r.evidence).toContain("check-base-images.sh owns the rule");
  });
});

describe("runner", () => {
  const run = (a: ApiRead, kind: RepoEntry["kind"] = "service") =>
    cell("runner", repo("demo", kind), fake({}, { "demo:actions/runners?per_page=100": a }));

  test("the recorded online runner is present", async () => {
    const r = await run(api(JSON.parse(await fx("trestle.runners.json"))));
    expect(r.state).toBe("present");
    expect(r.evidence).toContain("1 of 1");
  });

  test("all offline is stale; none registered is missing", async () => {
    const off = api({ total_count: 2, runners: [{ status: "offline" }, { status: "offline" }] });
    expect((await run(off)).state).toBe("stale");
    expect((await run(api({ total_count: 0, runners: [] }))).state).toBe("missing");
  });

  test("a 404 or 403 from the runners API is unreadable, never missing", async () => {
    expect((await run(missing)).state).toBe("unreadable");
    expect((await run(unreadable)).state).toBe("unreadable");
  });

  test("a malformed response is unreadable", async () => {
    expect((await run(api({ nope: 1 }))).state).toBe("unreadable");
    expect((await run(api(null))).state).toBe("unreadable");
  });
});

describe("through the real reader", () => {
  const visible = JSON.stringify({ private: false });
  function readerFor(route: (url: string) => Response) {
    return createGithubReader({
      token: "test-token-not-real",
      fetch: (async (input: string | URL | Request) => route(String(input))) as typeof fetch,
      sleep: async () => {},
    });
  }

  test("a file over the cap is unreadable for a check, not a verdict", async () => {
    const reader = readerFor(() => new Response("x".repeat(1024 * 1024 + 10), { status: 200 }));
    expect((await cell("pr", repo("demo"), reader)).state).toBe("unreadable");
    expect((await cell("semver", repo("demo"), reader)).state).toBe("unreadable");
  });

  test("a directory at the path is unreadable", async () => {
    const reader = readerFor(() => new Response(JSON.stringify({ type: "dir" }), { status: 200 }));
    expect((await cell("wiki", repo("demo"), reader)).state).toBe("unreadable");
  });

  test("a runners 404 on a visible repo is unreadable, a 200 empty list is missing", async () => {
    const r404 = readerFor((url) =>
      url.endsWith("/actions/runners?per_page=100")
        ? new Response("{}", { status: 404 })
        : new Response(visible, { status: 200 }),
    );
    expect((await cell("runner", repo("demo"), r404)).state).toBe("unreadable");
    const r200 = readerFor(
      () => new Response(JSON.stringify({ total_count: 0, runners: [] }), { status: 200 }),
    );
    expect((await cell("runner", repo("demo"), r200)).state).toBe("missing");
  });

  test("a 404 file on a repo the token cannot see is unreadable", async () => {
    const reader = readerFor(() => new Response("{}", { status: 404 }));
    expect((await cell("wiki", repo("demo"), reader)).state).toBe("unreadable");
  });

  test("evidence never carries the token", async () => {
    const reader = readerFor(() => new Response("{}", { status: 500 }));
    for (const id of ["pr", "plan", "wiki", "portfolio", "semver", "base_image", "runner"]) {
      expect((await cell(id, repo("demo"), reader)).evidence).not.toContain("test-token-not-real");
    }
  });
});

describe("registry wiring", () => {
  test("every defined practice has a check, and an undefined one is not_defined", async () => {
    for (const p of PRACTICES) {
      if (p.check.defined) expect(CHECKS[p.check.id]).toBeDefined();
      else expect((await cell(p.id, repo("demo"), fake())).state).toBe("not_defined");
    }
    // Whichever real practices are undecided, a made-up one is the case that stays covered.
    const made: Practice = {
      id: "pilot" as PracticeId,
      column: "Pilot",
      appliesTo: ["service"],
      check: { defined: false, decidedBy: "SATL-0" },
      fix: null,
    };
    const r = await scanCell(repo("demo"), made, { reader: fake(), checks: CHECKS });
    expect(r.state).toBe("not_defined");
  });
});
