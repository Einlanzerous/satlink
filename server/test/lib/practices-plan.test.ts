import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { planOutcome, readDoctrine, sectionBody } from "../../src/practices/checks/plan.js";
import { createGithubReader } from "../../src/practices/github.js";
import type { FileRead, GithubReader, RepoRead } from "../../src/practices/github.js";

const present = (content: string): FileRead => ({ state: "present", content, evidence: "200" });
const missing: FileRead = { state: "missing", evidence: "404, visible" };
const publicRepo: RepoRead = { state: "present", private: false, evidence: "200" };
const SECTION = "## Reviewing a plan\n\nCheck the migration.\n";

// A reader answering from a table; an unlisted path is missing, as for a visible repo.
function fake(files: Record<string, FileRead>, repo: RepoRead = publicRepo) {
  const reads: string[] = [];
  const reader: GithubReader = {
    readFile: async (_r, path) => {
      reads.push(path);
      return files[path] ?? missing;
    },
    readApi: async () => ({ state: "unreadable", evidence: "unused" }),
    readRepo: async () => repo,
  };
  return { reader, reads };
}
const run = (files: Record<string, FileRead>, repo?: RepoRead, name = "demo") =>
  planOutcome(name, fake(files, repo).reader);

describe("recorded doctrine.sh corpus", () => {
  // Every directory holds a REVIEW.md (and whatever it points at) plus what the real
  // doctrine.sh printed over it (test/record-doctrine.ts). The port must agree on found or
  // missing and on the pointer it followed.
  const dir = join(import.meta.dir, "fixtures/practices/doctrine-corpus");
  const cases = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory());

  function filesOf(root: string, at = root): Record<string, FileRead> {
    const out: Record<string, FileRead> = {};
    for (const name of readdirSync(at)) {
      const p = join(at, name);
      if (statSync(p).isDirectory()) Object.assign(out, filesOf(root, p));
      else if (name !== "expected.json") out[relative(root, p)] = present(readFileSync(p, "utf8"));
    }
    return out;
  }

  test("the corpus holds real and synthetic cases of both outcomes", () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    const outcomes = cases.map(
      (c) => JSON.parse(readFileSync(join(dir, c, "expected.json"), "utf8")).doctrine,
    );
    expect(new Set(outcomes)).toEqual(new Set(["found", "missing"]));
    expect(cases.filter((c) => c.startsWith("real-")).length).toBeGreaterThanOrEqual(8);
  });

  for (const name of cases) {
    test(`${name}: the port agrees with doctrine.sh`, async () => {
      const expected = JSON.parse(readFileSync(join(dir, name, "expected.json"), "utf8")) as {
        doctrine: "found" | "missing";
        followed: string | null;
      };
      const { reader, reads } = fake(filesOf(join(dir, name)));
      const r = await planOutcome("demo", reader);
      expect(r.state).toBe(expected.doctrine === "found" ? "present" : "missing");
      const text = readFileSync(join(dir, name, "REVIEW.md"), "utf8");
      const d = readDoctrine(text);
      if (expected.followed !== null) {
        expect(d).toEqual({ kind: "pointer", target: expected.followed });
        expect(reads).toHaveLength(2);
      } else if (expected.doctrine === "found") {
        expect(d.kind === "inline" || d.kind === "pointer").toBe(true);
        // A pointer the script did not follow can only be one whose target was absent
        // (missing), so a found result with no followed target is inline.
        expect(d.kind).toBe("inline");
        expect(reads).toEqual(["REVIEW.md"]);
      }
    });
  }
});

describe("Plan doctrine fixtures", () => {
  test("an inline section is present", async () => {
    const r = await run({ "REVIEW.md": present(`# R\n\n${SECTION}`) });
    expect(r.state).toBe("present");
    expect(r.evidence).toStartWith("CI reads (public); ");
  });

  test("a single-link pointer whose target exists is present", async () => {
    const r = await run({
      "REVIEW.md": present("## Reviewing a plan\n\nSee [it](docs/plan-review.md).\n"),
      "docs/plan-review.md": present("# Doctrine\n"),
    });
    expect(r.state).toBe("present");
    expect(r.evidence).toContain("docs/plan-review.md");
  });

  test("no REVIEW.md on a visible repo is missing", async () => {
    expect((await run({})).state).toBe("missing");
  });

  test.each([
    ["no heading", "# R\n\n## Other\n\nx\n"],
    ["a heading with a trailing space", "## Reviewing a plan \n\nx\n"],
    ["a ### heading only", "### Reviewing a plan\n\nx\n"],
    ["an empty body", "## Reviewing a plan\n## Next\n\nx\n"],
    ["a blank-only body", "## Reviewing a plan\n\n  \n\t\n## Next\n"],
  ])("%s is missing", async (_n, text) => {
    expect((await run({ "REVIEW.md": present(text) })).state).toBe("missing");
  });

  test("a pointer to an absent file is missing", async () => {
    const r = await run({
      "REVIEW.md": present("## Reviewing a plan\n\nSee [it](docs/gone.md).\n"),
    });
    expect(r.state).toBe("missing");
    expect(r.evidence).toContain("absent");
  });

  test("two links, two paragraphs, an absolute target and a URL read as inline (present)", async () => {
    for (const body of [
      "See [a](docs/a.md) and [b](docs/b.md).\n",
      "Intro.\n\nSee [a](docs/a.md).\n",
      "See [a](/docs/a.md).\n",
      "See [a](https://example.com/a.md).\n",
    ]) {
      const { reader, reads } = fake({ "REVIEW.md": present(`## Reviewing a plan\n\n${body}`) });
      expect((await planOutcome("demo", reader)).state).toBe("present");
      expect(reads).toEqual(["REVIEW.md"]);
    }
  });

  test("the section as the last one in the file is present", async () => {
    expect((await run({ "REVIEW.md": present("# R\n\n## Reviewing a plan\n\nlast") })).state).toBe(
      "present",
    );
  });

  test("a .. target is unreadable and is not read", async () => {
    const { reader, reads } = fake({
      "REVIEW.md": present("## Reviewing a plan\n\nSee [it](../outside.md).\n"),
    });
    const r = await planOutcome("demo", reader);
    expect(r.state).toBe("unreadable");
    expect(reads).toEqual(["REVIEW.md"]);
  });

  test("a pointer target that is a directory, a symlink or a 403 is unreadable, never missing", async () => {
    const root = present("## Reviewing a plan\n\nSee [it](docs/x.md).\n");
    for (const evidence of [
      "expected a file, found dir",
      "expected a file, found symlink",
      "403",
    ]) {
      const r = await run({
        "REVIEW.md": root,
        "docs/x.md": { state: "unreadable", evidence },
      });
      expect(r.state).toBe("unreadable");
      expect(r.evidence).toStartWith(evidence);
    }
  });

  test("an unreadable REVIEW.md after a failed repo read carries no reach phrase", async () => {
    const r = await run(
      { "REVIEW.md": { state: "unreadable", evidence: "demo:REVIEW.md: 500" } },
      { state: "unreadable", evidence: "x" },
    );
    expect(r).toEqual({ state: "unreadable", evidence: "demo:REVIEW.md: 500" });
  });

  test("an unreadable REVIEW.md is unreadable and leads with the failing call", async () => {
    const r = await run({ "REVIEW.md": { state: "unreadable", evidence: "demo:REVIEW.md: 403" } });
    expect(r).toEqual({
      state: "unreadable",
      evidence: "demo:REVIEW.md: 403; CI reads (public)",
    });
  });
});

describe("CI reach is a separate fact", () => {
  const ok = { "REVIEW.md": present(SECTION) };
  const priv = (isPrivate: boolean | null): RepoRead => ({
    state: "present",
    private: isPrivate,
    evidence: "200",
  });

  test("public, private, switchyard's own, and a failed or odd repo read", async () => {
    expect((await run(ok, priv(false))).evidence).toStartWith("CI reads (public);");
    expect((await run(ok, priv(true))).evidence).toStartWith("CI skips: private;");
    expect((await run(ok, priv(true), "switchyard")).evidence).toStartWith(
      "CI reads (switchyard);",
    );
    // The state never moves with the fact.
    for (const repo of [priv(null), { state: "unreadable", evidence: "x" } as RepoRead]) {
      const r = await run(ok, repo);
      expect(r.state).toBe("present");
      expect(r.evidence).toStartWith("CI reach unknown;");
    }
    expect((await run({}, priv(true))).state).toBe("missing");
  });
});

describe("403 versus 404 through the real reader", () => {
  function viaFetch(route: (url: string) => Response) {
    return createGithubReader({
      token: "test-token-not-real",
      fetch: (async (input: string | URL | Request) => route(String(input))) as typeof fetch,
      sleep: async () => {},
      maxAttempts: 1,
    });
  }
  const repoJson = (isPrivate: boolean) =>
    new Response(JSON.stringify({ private: isPrivate }), { status: 200 });
  const contents = (url: string) => url.includes("/contents/");

  test("a 404 after the repo read shows it visible is missing", async () => {
    const r = await planOutcome(
      "demo",
      viaFetch((u) => (contents(u) ? new Response("{}", { status: 404 }) : repoJson(false))),
    );
    expect(r.state).toBe("missing");
    expect(r.evidence).toStartWith("CI reads (public);");
  });

  test("a 404 where the repo read itself is 404 or 403 is unreadable", async () => {
    for (const status of [404, 403]) {
      const r = await planOutcome(
        "demo",
        viaFetch(() => new Response("{}", { status })),
      );
      expect(r.state).toBe("unreadable");
    }
  });

  test("a 403 and a 5xx on the contents read are unreadable", async () => {
    for (const status of [403, 500]) {
      const r = await planOutcome(
        "demo",
        viaFetch((u) => (contents(u) ? new Response("{}", { status }) : repoJson(true))),
      );
      expect(r.state).toBe("unreadable");
      expect(r.evidence).toContain(String(status));
    }
  });
});

describe("evidence fits the store's 300 characters", () => {
  const long = `${"d/".repeat(200)}x.md`;
  const check = (r: { evidence: string }, first: string) => {
    expect(r.evidence.length).toBeLessThanOrEqual(300);
    expect(r.evidence).toStartWith(first);
  };

  test("present and missing keep the phrase first, under a 400-character pointer path", async () => {
    const root = present(`## Reviewing a plan\n\nSee [it](${long}).\n`);
    check(await run({ "REVIEW.md": root, [long]: present("x") }), "CI reads (public); ");
    check(await run({ "REVIEW.md": root }), "CI reads (public); ");
  });

  test("unreadable keeps the failing call first, under a long error body", async () => {
    const r = await run({
      "REVIEW.md": { state: "unreadable", evidence: `demo:REVIEW.md: ${"e".repeat(500)}` },
    });
    check(r, "demo:REVIEW.md: ");
    expect(r.evidence).toEndWith("; CI reads (public)");
    const t = await run({
      "REVIEW.md": present(`## Reviewing a plan\n\nSee [it](${long}).\n`),
      [long]: { state: "unreadable", evidence: "z".repeat(500) },
    });
    check(t, "zzz");
  });
});

describe("sectionBody", () => {
  test("is trimmed, stops at the next ## and ignores a CR heading", () => {
    expect(sectionBody("## Reviewing a plan\n\n\na\n\nb\n\n## N\nc\n")).toEqual(["a", "", "b"]);
    expect(sectionBody("## Reviewing a plan\r\nx\n")).toBeNull();
  });
});
