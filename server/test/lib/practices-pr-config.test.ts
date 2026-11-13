import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { divergence } from "../../src/practices/checks/pr-config.js";
import { checkPrReviewer } from "../../src/practices/checks/pr-reviewer.js";
import type { ApiRead, FileRead, GithubReader } from "../../src/practices/github.js";
import type { RepoEntry } from "../../src/practices/repo-scope.js";

const REUSE = "Einlanzerous/construct-server/.github/workflows/pr-review-reusable.yml";
const PR_PATH = ".github/workflows/pr-review.yml";
const WF = ".github/workflows/pr-review-reusable.yml";
const PROMPT = ".github/review-prompt.md";
const GOOD = String.raw`'^(\.github/workflows/|REVIEW\.md)'`;

const present = (content: string): FileRead => ({ state: "present", content, evidence: "200" });
const missing: FileRead = { state: "missing", evidence: "404, visible" };
const repo = (name: string): RepoEntry => ({ name, kind: "service", derivation: [] });

interface Setup {
  files?: Record<string, FileRead>;
  /** `<path>@<ref>` to the answer; an unlisted one is a 404 on a visible repo. */
  blobs?: Record<string, ApiRead>;
}
function reader(yml: string, s: Setup = {}) {
  const apiPaths: string[] = [];
  const r: GithubReader = {
    readFile: async (name, path) =>
      path === PR_PATH ? present(yml) : (s.files?.[`${name}:${path}`] ?? missing),
    readApi: async (_n, path) => {
      apiPaths.push(path);
      const m = /^contents\/(.+)\?ref=(.+)$/.exec(path)!;
      return (
        s.blobs?.[`${m[1]}@${decodeURIComponent(m[2]!)}`] ?? { state: "missing", evidence: "404" }
      );
    },
    readRepo: async () => ({ state: "present", private: false, evidence: "200" }),
  };
  return { r, apiPaths };
}
const blob = (sha: string): ApiRead => ({ state: "present", body: { sha }, evidence: "200" });

const job = (id: string, uses: string, withBlock = `      sensitive_paths: ${GOOD}`) =>
  `  ${id}:\n    uses: ${uses}\n${withBlock === "" ? "" : `    with:\n${withBlock}\n`}`;
const file = (...jobs: string[]) => `jobs:\n${jobs.join("")}`;
const judge = (yml: string, s: Setup = {}, name = "demo") =>
  checkPrReviewer(repo(name), reader(yml, s).r);

describe("a clean caller", () => {
  test("@main with a good sensitive_paths is present, and S3 reads its two fixed paths", async () => {
    const probed: string[] = [];
    const { r } = reader(file(job("review", `${REUSE}@main`)));
    const spy: GithubReader = {
      ...r,
      readFile: async (n, p) => (probed.push(p), r.readFile(n, p)),
    };
    const out = await checkPrReviewer(repo("demo"), spy);
    expect(out.state).toBe("present");
    expect(probed).toEqual([PR_PATH, WF, PROMPT]);
  });

  test("with no caller job nothing beyond the PR file is read (S3 only on the success path)", async () => {
    const probed: string[] = [];
    const { r } = reader("jobs:\n  a:\n    runs-on: x\n");
    const spy: GithubReader = {
      ...r,
      readFile: async (n, p) => (probed.push(p), r.readFile(n, p)),
    };
    expect((await checkPrReviewer(repo("demo"), spy)).state).toBe("stale");
    expect(probed).toEqual([PR_PATH]);
  });
});

describe("S1: prompt mismatch", () => {
  const stale = async (withExtra: string, ref = "main") => {
    const out = await judge(
      file(job("review", `${REUSE}@${ref}`, `      sensitive_paths: ${GOOD}\n${withExtra}`)),
    );
    return out;
  };

  test("a differing prompt_ref, a prompt_repo other than the default, and an expression fire", async () => {
    for (const extra of [
      "      prompt_ref: v1",
      "      prompt_repo: someone/else",
      "      prompt_ref: ${{ github.event.pull_request.head.sha }}",
    ]) {
      const out = await stale(extra);
      expect(out.state).toBe("stale");
      expect(out.evidence).toContain("S1");
      expect(out.evidence).toContain("review");
    }
  });

  test("refs/heads/main is main, and the default prompt_repo in any case is fine", async () => {
    expect((await stale("      prompt_ref: refs/heads/main")).state).toBe("present");
    expect((await stale("      prompt_ref: main", "refs/heads/main")).state).toBe("present");
    expect((await stale("      prompt_repo: EINLANZEROUS/Construct-Server")).state).toBe("present");
  });
});

describe("S2: pinned, prompt unpinned", () => {
  test("a tag pin with no prompt_ref fires", async () => {
    const out = await judge(file(job("review", `${REUSE}@v1.2.0`)));
    expect(out.state).toBe("stale");
    expect(out.evidence).toContain("S2");
  });

  test("@main, @refs/heads/main and construct-server's ./ form do not", async () => {
    expect((await judge(file(job("r", `${REUSE}@main`)))).state).toBe("present");
    expect((await judge(file(job("r", `${REUSE}@refs/heads/main`)))).state).toBe("present");
    const own = file(job("r", "./.github/workflows/pr-review-reusable.yml"));
    expect((await judge(own, {}, "construct-server")).state).toBe("present");
  });

  test("the ./ form with a prompt_ref other than main fires S1, never S2 or S5", async () => {
    const own = file(
      job(
        "r",
        "./.github/workflows/pr-review-reusable.yml",
        `      sensitive_paths: ${GOOD}\n      prompt_ref: v1`,
      ),
    );
    const out = await judge(own, {}, "construct-server");
    expect(out.state).toBe("stale");
    expect(out.evidence).toContain("S1");
    expect(out.evidence).not.toContain("S2");
  });
});

describe("S3: a local copy of the reviewer", () => {
  const yml = file(job("review", `${REUSE}@main`));
  test("each file present makes it stale, both absent is present", async () => {
    for (const path of [WF, PROMPT]) {
      const out = await judge(yml, { files: { [`demo:${path}`]: present("x") } });
      expect(out.state).toBe("stale");
      expect(out.evidence).toContain("S3");
    }
    expect((await judge(yml)).state).toBe("present");
  });

  test("a 403 on a probe is unreadable, never present", async () => {
    const out = await judge(yml, {
      files: { [`demo:${PROMPT}`]: { state: "unreadable", evidence: "403" } },
    });
    expect(out.state).toBe("unreadable");
  });

  test("construct-server owns the files and is not asked", async () => {
    const own = await judge(
      yml,
      { files: { [`construct-server:${WF}`]: present("x") } },
      "construct-server",
    );
    expect(own.state).toBe("present");
  });
});

describe("S4: sensitive_paths", () => {
  const withPaths = (value: string) =>
    file(job("review", `${REUSE}@main`, `      sensitive_paths: ${value}`));

  test("absent, empty, missing a probe and matching everything are stale", async () => {
    const noWith = await judge(file(job("review", `${REUSE}@main`, "")));
    expect(noWith.state).toBe("stale");
    expect(noWith.evidence).toContain("S4");
    for (const v of ["''", String.raw`'^(src/)'`, "'.*'", "'x?'"]) {
      const out = await judge(withPaths(v));
      expect(out.state).toBe("stale");
      expect(out.evidence).toContain("S4");
    }
  });

  test("a pattern with only escaped punctuation is evaluated", async () => {
    expect((await judge(withPaths(String.raw`'\.github/workflows/|REVIEW\.md'`))).state).toBe(
      "present",
    );
  });

  // One per divergence class of the pre-scan (GNU ERE versus a JavaScript RegExp).
  const DIVERGENT: [string, string][] = [
    [String.raw`\d`, "a backslash before a digit or letter"],
    [String.raw`\bREVIEW`, "\\b"],
    [String.raw`\w+`, "\\w"],
    [String.raw`\s`, "\\s"],
    [String.raw`(a)\1`, "\\1"],
    [String.raw`\<REVIEW`, "\\<"],
    [String.raw`REVIEW\>`, "\\>"],
    ["\\`x", "backtick"],
    ["\\'x", "\\'"],
    [String.raw`[\.]`, "a backslash inside a bracket"],
    ["[[:alpha:]]", "[[:"],
    ["[[=a=]]", "[[="],
    ["[[.a.]]", "[[."],
    ["(?:a)", "(?"],
    ["a*?", "a lazy quantifier"],
    ["a+?", "a lazy quantifier"],
    ["a??", "a lazy quantifier"],
    ["a{2}?", "a lazy brace quantifier"],
    ["a{2,}?", "a lazy brace quantifier"],
    ["a{2,3}?", "a lazy brace quantifier"],
    ["a**", "a quantifier after a quantifier"],
    ["a{x", "a { that is not a brace quantifier"],
    ["a{,3}", "a { that is not a brace quantifier"],
    ["a\nb", "a newline"],
    ["a\rb", "a carriage return"],
    ["[]a]", "] directly after ["],
    ["[^]a]", "] directly after [^"],
    ["[^[:space:]]", "a [ inside a bracket"],
    ["[a-z[:digit:]]", "a [ inside a bracket"],
    ["*a", "a quantifier with nothing to repeat"],
    ["(a", "an unclosed ("],
    ["a)", "an unbalanced )"],
    ["a|", "an empty alternative"],
    ["()", "an empty group"],
    ["-a|REVIEW", "a leading dash"],
    ["[a-c-e]", "a range followed by a range endpoint"],
    ["[é-z]", "non-ASCII in a bracket"],
    ["a{32768}", "a repeat count over 32767"],
  ];
  test.each(DIVERGENT)("%j is named by the pre-scan (%s)", (pattern) => {
    expect(divergence(pattern)).not.toBeNull();
  });

  test("a divergent pattern makes the cell unreadable, never stale or present", async () => {
    for (const [pattern] of DIVERGENT.filter(([p]) => !/[\n\r]/.test(p))) {
      const out = await judge(withPaths(`'${pattern.replace(/'/g, "''")}'`));
      expect(out.state).toBe("unreadable");
    }
    const block = await judge(
      file(job("review", `${REUSE}@main`, "      sensitive_paths: |\n        ^(a|b)")),
    );
    expect(block.state).toBe("unreadable");
    expect(block.evidence).toContain("newline");
  });

  test("a pattern the scan lets through but RegExp rejects is unreadable and names the error class", async () => {
    const out = await judge(withPaths("'[z-a]'"));
    expect(out.state).toBe("unreadable");
    expect(out.evidence).toContain("SyntaxError");
  });

  test("the plain subset is not flagged", () => {
    for (const p of [
      String.raw`^(a/|b/c)\.md$`,
      "x.y",
      "a{2}",
      "a{2,}",
      "a{2,3}",
      "(a|b)*",
      "[a-z0-9_-]+",
      "[^/]+/x",
      String.raw`\(\)\/\-`,
      "a]b",
      "a}b",
    ]) {
      expect(divergence(p)).toBeNull();
    }
  });
});

describe("S5: a matched pin", () => {
  const pinned = (ref: string) =>
    file(
      job("review", `${REUSE}@${ref}`, `      sensitive_paths: ${GOOD}\n      prompt_ref: ${ref}`),
    );
  const same = {
    [`${WF}@main`]: blob("w1"),
    [`${PROMPT}@main`]: blob("p1"),
    [`${WF}@v1`]: blob("w1"),
    [`${PROMPT}@v1`]: blob("p1"),
  };

  test("blobs equal to main's are present", async () => {
    expect((await judge(pinned("v1"), { blobs: same })).state).toBe("present");
  });

  test("a differing workflow blob, and a differing prompt blob, are each stale", async () => {
    for (const key of [`${WF}@v1`, `${PROMPT}@v1`]) {
      const out = await judge(pinned("v1"), { blobs: { ...same, [key]: blob("other") } });
      expect(out.state).toBe("stale");
      expect(out.evidence).toContain("S5");
    }
  });

  test("a pin that does not exist on a visible construct-server is stale", async () => {
    const out = await judge(pinned("gone"), { blobs: same });
    expect(out.state).toBe("stale");
    expect(out.evidence).toContain("S5");
  });

  test("a failed read is unreadable, on the pin or on main", async () => {
    const bad: ApiRead = { state: "unreadable", evidence: "construct-server:api: 403" };
    expect((await judge(pinned("v1"), { blobs: { ...same, [`${WF}@v1`]: bad } })).state).toBe(
      "unreadable",
    );
    expect((await judge(pinned("v1"), { blobs: { ...same, [`${PROMPT}@main`]: bad } })).state).toBe(
      "unreadable",
    );
  });

  test("main's file missing is unreadable, not a pass", async () => {
    const { [`${WF}@main`]: _drop, ...rest } = same;
    expect((await judge(pinned("v1"), { blobs: rest })).state).toBe("unreadable");
  });

  test("the pinned ref is URL-encoded in the ?ref= read", async () => {
    const ref = "rel/1+2&x=y?z";
    const { r, apiPaths } = reader(pinned(ref), { blobs: {} });
    await checkPrReviewer(repo("demo"), r);
    expect(apiPaths[0]).toBe(`contents/${WF}?ref=${encodeURIComponent(ref)}`);
    expect(apiPaths[0]).toContain("rel%2F1%2B2%26x%3Dy%3Fz");
  });
});

describe("which job, and what cannot be read", () => {
  test("two caller jobs of which one fires: stale, naming the job", async () => {
    const out = await judge(
      file(
        job("good", `${REUSE}@main`),
        job("drifted", `${REUSE}@main`, `      sensitive_paths: ${GOOD}\n      prompt_ref: v9`),
      ),
    );
    expect(out.state).toBe("stale");
    expect(out.evidence).toContain("drifted");
    expect(out.evidence).not.toContain("good");
  });

  test("an amber-shaped non-caller second job is ignored", async () => {
    const yml = `${file(job("review", `${REUSE}@main`))}  redaction-audit:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n`;
    expect((await judge(yml)).state).toBe("present");
  });

  test("a non-string prompt_ref or sensitive_paths is unreadable, not stale", async () => {
    const a = await judge(
      file(job("r", `${REUSE}@main`, `      sensitive_paths: ${GOOD}\n      prompt_ref: 1.0`)),
    );
    expect(a.state).toBe("unreadable");
    const b = await judge(file(job("r", `${REUSE}@main`, "      sensitive_paths: 42")));
    expect(b.state).toBe("unreadable");
  });

  test("inside one job a fired rule outranks an unreadable input", async () => {
    const d = String.raw`'\d'`;
    const s1 = await judge(
      file(job("r", `${REUSE}@main`, `      sensitive_paths: ${d}\n      prompt_ref: v1`)),
    );
    expect(s1.state).toBe("stale");
    expect(s1.evidence).toContain("S1");
    const s2 = await judge(file(job("r", `${REUSE}@v1`, `      sensitive_paths: ${d}`)));
    expect(s2.state).toBe("stale");
    expect(s2.evidence).toContain("S2");
    const s4 = await judge(
      file(job("r", `${REUSE}@main`, "      sensitive_paths: ''\n      prompt_ref: 1.0")),
    );
    expect(s4.state).toBe("stale");
    expect(s4.evidence).toContain("S4");
  });

  test("YAML null is the empty case: with:, sensitive_paths: and prompt_ref:", async () => {
    const bare = await judge(
      file(job("r", `${REUSE}@main`, "")).replace(/(uses: .*\n)/, "$1    with:\n"),
    );
    expect(bare.state).toBe("stale");
    expect(bare.evidence).toContain("S4");
    const nullPaths = await judge(file(job("r", `${REUSE}@main`, "      sensitive_paths:")));
    expect(nullPaths.state).toBe("stale");
    expect(nullPaths.evidence).toContain("S4");
    const nullRef = await judge(
      file(job("r", `${REUSE}@main`, `      sensitive_paths: ${GOOD}\n      prompt_ref:`)),
    );
    expect(nullRef.state).toBe("stale");
    expect(nullRef.evidence).toContain("S1");
  });

  test("a stale rule outranks an unreadable one in the same cell", async () => {
    const out = await judge(
      file(job("a", `${REUSE}@v1`), job("b", `${REUSE}@main`, "      sensitive_paths: 42")),
    );
    expect(out.state).toBe("stale");
  });
});

describe("evidence fits 300 characters", () => {
  test("every rule fired across several jobs with 400-character values: ids first, all present", async () => {
    const big = "v".repeat(400);
    const jobs = ["alpha", "bravo", "charlie"].map((id) =>
      job(
        `${id}-${"j".repeat(40)}`,
        `${REUSE}@${big}`,
        `      sensitive_paths: ''\n      prompt_ref: ${big}x\n      prompt_repo: ${big}`,
      ),
    );
    // S2 needs a pin with no prompt_ref, so it takes jobs of its own.
    jobs.push(job(`delta-${"j".repeat(40)}`, `${REUSE}@${big}`), job("echo", `${REUSE}@v1`));
    const out = await judge(file(...jobs), { files: { [`demo:${WF}`]: present("x") } });
    expect(out.state).toBe("stale");
    expect(out.evidence.length).toBeLessThanOrEqual(300);
    expect(out.evidence).toStartWith("stale reviewer config: S1,S2,S3,S4 in ");
    expect(out.evidence).toContain("+2 more");
    // Values come after ids and jobs, only while they fit.
    expect(out.evidence).toContain("sensitive_paths is absent or empty");
  });

  test("an unreadable cell stays within 300 characters", async () => {
    const out = await judge(
      file(job("j".repeat(400), `${REUSE}@main`, "      sensitive_paths: 42")),
    );
    expect(out.state).toBe("unreadable");
    expect(out.evidence.length).toBeLessThanOrEqual(300);
  });
});

describe("the real callers", () => {
  // Recorded from the default branches of the public repos (SOURCES.txt), plus synthetic
  // variants for the private ones. None may be flagged stale or unreadable by S1 to S4.
  const dir = join(import.meta.dir, "fixtures/practices/callers");
  const files = readdirSync(dir).filter((f) => f.endsWith(".pr-review.yml"));

  test("there are real recordings and synthetic variants", () => {
    expect(files.filter((f) => !f.startsWith("syn-")).length).toBeGreaterThanOrEqual(8);
    expect(files.filter((f) => f.startsWith("syn-")).length).toBeGreaterThanOrEqual(2);
  });

  for (const f of files) {
    test(`${f} is present`, async () => {
      const name = f.replace(/\.pr-review\.yml$/, "");
      const out = await judge(
        readFileSync(join(dir, f), "utf8"),
        {},
        name.startsWith("syn-") ? "demo" : name,
      );
      expect(out).toMatchObject({ state: "present" });
    });
  }
});
