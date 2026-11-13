// Plan doctrine: the repo's REVIEW.md carries the `## Reviewing a plan` section Switchyard's
// plan-review pass reads (PRINCIPLES.md section 5, first act). SATL-33's plan is the decision
// of record. `present` says the section exists where the pass would read it; it does NOT say
// the project is in the review rule's list or that the rule is enabled, and it does not say CI
// can read the repo: that is the separate CI-reach phrase, which leads the evidence and never
// moves the state.
//
// `foundIn` is a TypeScript port of switchyard's `.github/scripts/plan-review/doctrine.sh`
// (found or missing, and which pointer it follows). A second copy of a rule switchyard owns: a
// later change there is not noticed here, and `practices-plan.test.ts` replays recordings
// of the real script (`test/record-doctrine.ts`) to keep the two honest. Known gap: the script
// itself aborts (exit 1, neither found nor missing) on a `](` with no `)` after it on the same
// line (`grep -o` finds nothing under pipefail); the port reads that as inline, which is what the script was written to mean.
import type { GithubReader } from "../github.js";
import type { CheckFn } from "../scan.js";

const PATH = "REVIEW.md";
const HEADING = "## Reviewing a plan";
const MAX = 300;

// awk's [[:space:]] in the C locale, not JavaScript's \s (which also takes NBSP and friends).
const BLANK = /^[ \t\n\v\f\r]*$/;

export type Doctrine =
  | { kind: "missing"; why: "no heading" | "empty" }
  | { kind: "inline" }
  | { kind: "pointer"; target: string };

/** The section's trimmed body, or null when the exact heading line is absent. */
export function sectionBody(text: string): string[] | null {
  const lines = text.split("\n");
  // A trailing newline is not a line: awk never sees an empty last record for it.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const start = lines.indexOf(HEADING);
  if (start === -1) return null;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    body.push(line);
  }
  let s = 0;
  let e = body.length;
  while (s < e && BLANK.test(body[s]!)) s++;
  while (e > s && BLANK.test(body[e - 1]!)) e--;
  return body.slice(s, e);
}

/** What doctrine.sh would conclude from REVIEW.md alone; a pointer's target still has to exist. */
export function readDoctrine(text: string): Doctrine {
  const body = sectionBody(text);
  if (body === null) return { kind: "missing", why: "no heading" };
  if (body.length === 0) return { kind: "missing", why: "empty" };
  // One paragraph (no blank line inside) with exactly one `](`, a repo-relative `*.md` target.
  if (!body.some((l) => BLANK.test(l))) {
    const joined = body.join("\n");
    if (joined.split("](").length - 1 === 1) {
      const m = /\]\(([^)\n]*)\)/.exec(joined);
      const target = (m?.[1] ?? "").split("#")[0]!;
      const absoluteOrUrl = target === "" || target.startsWith("/") || target.includes("://");
      if (!absoluteOrUrl && target.endsWith(".md")) return { kind: "pointer", target };
    }
  }
  return { kind: "inline" };
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 3))}...`);

// The three fixed phrases, 24 characters at most. The scan's token sees what the plan pass's
// token does not, so the fact has to be written down: public repos and switchyard's own are
// readable by the pass, any other private repo is skipped by it.
function reach(isPrivate: boolean | null, repo: string): string {
  if (isPrivate === null) return "CI reach unknown";
  if (!isPrivate) return "CI reads (public)";
  return repo === "switchyard" ? "CI reads (switchyard)" : "CI skips: private";
}

// Phrase first, then the reason, the whole within the store's 300-character slice (which is
// silent): a quoted value is cut here, never left to the store.
const withReach = (phrase: string, reason: string) => clip(`${phrase}; ${reason}`, MAX);
// A failed read leads with the failing call, then the phrase when it is known.
function failed(evidence: string, phrase: string | null) {
  if (phrase === null) return clip(evidence, MAX);
  return `${clip(evidence, MAX - phrase.length - 2)}; ${phrase}`;
}

// Segments are resolved the way the script's `$DIR/$TARGET` would: `.` and empty segments
// vanish. `..` would read outside the section's directory, which the contents API cannot do and
// the check cannot judge, so the caller makes it unreadable.
function normalise(target: string): string | null {
  const parts = target.split("/").filter((p) => p !== "" && p !== ".");
  return parts.includes("..") ? null : parts.join("/");
}

export async function planOutcome(repo: string, reader: GithubReader): ReturnType<CheckFn> {
  const meta = await reader.readRepo(repo);
  // A failed repo read leaves the reach unknown, and the state to the file read below.
  const phrase = meta.state === "present" ? reach(meta.private, repo) : "CI reach unknown";
  const known = meta.state === "present" && meta.private !== null ? phrase : null;

  const file = await reader.readFile(repo, PATH);
  if (file.state !== "present") {
    return file.state === "unreadable"
      ? { state: "unreadable", evidence: failed(file.evidence, known) }
      : { state: "missing", evidence: withReach(phrase, `no ${PATH} on the default branch`) };
  }
  const found = readDoctrine(file.content);
  if (found.kind === "missing") {
    return {
      state: "missing",
      evidence: withReach(
        phrase,
        found.why === "empty"
          ? `the "${HEADING}" section in ${PATH} is empty`
          : `no "${HEADING}" heading line in ${PATH}`,
      ),
    };
  }
  if (found.kind === "inline") {
    return { state: "present", evidence: withReach(phrase, `section found in ${PATH}`) };
  }
  const path = normalise(found.target);
  const shown = clip(found.target, 80);
  if (path === null) {
    return {
      state: "unreadable",
      evidence: failed(`pointer target ${shown} has a ".." segment; not followed`, known),
    };
  }
  const target = await reader.readFile(repo, path);
  if (target.state === "unreadable") {
    return { state: "unreadable", evidence: failed(target.evidence, known) };
  }
  if (target.state === "missing") {
    return {
      state: "missing",
      evidence: withReach(phrase, `the section points at ${shown}, which is absent`),
    };
  }
  return {
    state: "present",
    evidence: withReach(phrase, `section points at ${shown}, which exists`),
  };
}

export const checkPlan: CheckFn = (repo, reader) => planOutcome(repo.name, reader);
