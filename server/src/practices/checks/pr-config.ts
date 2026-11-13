// Stale reviewer config (SATL-54, rules S1 to S5 of SATL-33's plan): a caller of the shared PR
// reviewer that is `present` today but has drifted. Folded into the PR check (`pr-reviewer.ts`
// calls `judgeCallers` on its success path), so a drifting caller makes the PR cell `stale`.
// Every rule reads the default branch only. A rule that cannot be decided makes the cell
// `unreadable`, never `stale` and never `present` (CLAUDE.md invariant 10).
import type { GithubReader } from "../github.js";

const MAX = 300;
const MAIN = "main";
const SHARED_REPO = "construct-server";
const SHARED_PROMPT_REPO = "einlanzerous/construct-server";
const WORKFLOW_PATH = ".github/workflows/pr-review-reusable.yml";
const PROMPT_PATH = ".github/review-prompt.md";

export interface CallerJob {
  id: string;
  /** The job's `uses:` ref, original case, without `refs/heads/`; null for construct-server's own `./` form. */
  ref: string | null;
  /** The job's `with:` block as parsed (undefined when absent). */
  with: unknown;
}

type Verdict =
  { kind: "ok" } | { kind: "stale"; rules: Fired[] } | { kind: "unreadable"; why: string };
interface Fired {
  id: string;
  /** Short and quoted-value free enough to be cut; added to the evidence only while it fits. */
  detail: string;
}

const stripHeads = (ref: string) => (ref.startsWith("refs/heads/") ? ref.slice(11) : ref);
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 3))}...`);

// ---------------------------------------------------------------------------------------------
// S4's pre-scan. The real evaluator is GNU `grep -qE` on the runner; this evaluates a JavaScript
// RegExp, and the dialects diverge. Only a positive whitelist is evaluated; any other construct
// is named and the cell is `unreadable`. The scanner never shells out to grep (the server image's
// grep is not known to be GNU, and TypeScript is this repo's only language).

const isDigit = (c: string) => c >= "0" && c <= "9";
const isAlnum = (c: string) => isDigit(c) || (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");

/** The first construct outside the evaluated set, or null when the whole pattern is inside it. */
export function divergence(p: string): string | null {
  if (/[\n\r]/.test(p)) return "a newline or carriage return";
  // The runner matches with `grep -qE "$RE"` and no `--`: a leading - is an option, grep exits 2 and
  // the step quietly takes the cheaper tier.
  if (p.startsWith("-")) return "a leading - (grep would read it as an option)";
  const n = p.length;
  let i = 0;
  let depth = 0;
  // Whether the previous token is an atom a quantifier may follow, and whether the last token was one.
  let atom = false;
  let quantified = false;
  // Whether the branch (start, after `(` or `|`) has any token yet: an empty branch is not evaluated.
  let branchEmpty = true;
  while (i < n) {
    const c = p[i]!;
    if (c === "\\") {
      const d = p[i + 1];
      if (d === undefined) return "a trailing backslash";
      if (isAlnum(d)) return `a backslash before "${d}"`;
      if (d === "<" || d === ">" || d === "`" || d === "'") return `\\${d}`;
      if (d.charCodeAt(0) > 126 || d.charCodeAt(0) < 33)
        return "a backslash before a space or non-ASCII character";
      i += 2;
      atom = true;
      quantified = false;
      branchEmpty = false;
      continue;
    }
    if (c === "[") {
      i++;
      if (p[i] === "^") i++;
      if (p[i] === "]") return "a ] directly after [ or [^";
      const bodyStart = i;
      for (;;) {
        const b = p[i];
        if (b === undefined) return "an unclosed bracket expression";
        if (b === "]") break;
        if (b === "[") return "a [ inside a bracket expression";
        if (b === "\\") return "a backslash inside a bracket expression";
        if (b.charCodeAt(0) > 126) return "a non-ASCII character inside a bracket expression";
        i++;
      }
      // The body between the brackets: GNU rejects a range that continues into another range.
      const body = p.slice(bodyStart, i);
      if (/[^-]-[^-]-./.test(body.replace(/^\^/, "")))
        return "a range followed by another range endpoint";
      i++;
      atom = true;
      quantified = false;
      branchEmpty = false;
      continue;
    }
    if (c === "(") {
      if (p[i + 1] === "?") return "(?";
      depth++;
      i++;
      atom = false;
      quantified = false;
      branchEmpty = true;
      continue;
    }
    if (c === ")") {
      if (depth === 0) return "an unbalanced )";
      if (branchEmpty) return "an empty group or alternative";
      depth--;
      i++;
      atom = true;
      quantified = false;
      branchEmpty = false;
      continue;
    }
    if (c === "|") {
      if (branchEmpty) return "an empty alternative";
      i++;
      atom = false;
      quantified = false;
      branchEmpty = true;
      continue;
    }
    if (c === "*" || c === "+" || c === "?" || c === "{") {
      let end = i + 1;
      if (c === "{") {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(p.slice(i));
        if (!m) return "a { that is not {n}, {n,} or {n,m}";
        end = i + m[0].length;
        if (Number(m[1]) > 32767 || Number(m[3] ?? 0) > 32767) return "a repeat count over 32767";
      }
      if (quantified) return "a quantifier after a quantifier";
      if (!atom) return "a quantifier with nothing to repeat";
      i = end;
      quantified = true;
      atom = false;
      continue;
    }
    if (c === "^" || c === "$") {
      i++;
      atom = false;
      quantified = false;
      branchEmpty = false;
      continue;
    }
    // A literal, or `.`, `]` or `}` (literal outside a bracket expression in both dialects).
    i++;
    atom = true;
    quantified = false;
    branchEmpty = false;
  }
  if (depth !== 0) return "an unclosed (";
  if (branchEmpty) return "an empty alternative";
  return null;
}

const PROBES = {
  workflow: ".github/workflows/pr-review.yml",
  review: "REVIEW.md",
  unmatched: "satlink-probe/unmatched.txt",
};

function judgeSensitivePaths(value: unknown): Verdict {
  if (value === undefined || value === "") {
    return { kind: "stale", rules: [{ id: "S4", detail: "sensitive_paths is absent or empty" }] };
  }
  if (typeof value !== "string")
    return { kind: "unreadable", why: "sensitive_paths is not a string" };
  const odd = divergence(value);
  if (odd !== null) return { kind: "unreadable", why: `sensitive_paths has ${odd}; not evaluated` };
  let re: RegExp;
  try {
    re = new RegExp(value);
  } catch (err) {
    return {
      kind: "unreadable",
      why: `sensitive_paths: RegExp threw ${err instanceof Error ? err.name : "an error"}`,
    };
  }
  const lacks = [PROBES.workflow, PROBES.review].filter((p) => !re.test(p));
  if (lacks.length > 0) {
    return {
      kind: "stale",
      rules: [
        { id: "S4", detail: `sensitive_paths misses ${lacks.map((l) => cut(l, 30)).join(", ")}` },
      ],
    };
  }
  if (re.test(PROBES.unmatched)) {
    return { kind: "stale", rules: [{ id: "S4", detail: "sensitive_paths matches everything" }] };
  }
  return { kind: "ok" };
}

// ---------------------------------------------------------------------------------------------
// S5: a matched pin is stale only when what it pins differs from main (ruling 3, option 0).

type MainBlob = { sha: string } | { fail: string };
const mainBlobs = new WeakMap<GithubReader, Map<string, Promise<MainBlob>>>();

async function blobAt(
  reader: GithubReader,
  path: string,
  ref: string,
): Promise<{ sha: string } | { missing: true } | { fail: string }> {
  const r = await reader.readApi(SHARED_REPO, `contents/${path}?ref=${encodeURIComponent(ref)}`);
  if (r.state !== "present")
    return r.state === "missing" ? { missing: true } : { fail: r.evidence };
  const sha = (r.body as { sha?: unknown } | null)?.sha;
  return typeof sha === "string" && sha !== ""
    ? { sha }
    : { fail: `${SHARED_REPO}:${path}@${cut(ref, 20)}: no blob sha in the answer` };
}

function mainBlob(reader: GithubReader, path: string): Promise<MainBlob> {
  let per = mainBlobs.get(reader);
  if (!per) mainBlobs.set(reader, (per = new Map()));
  let known = per.get(path);
  if (!known) {
    known = blobAt(reader, path, MAIN).then((b) =>
      "sha" in b ? b : { fail: "missing" in b ? `${path} is absent on main` : b.fail },
    );
    per.set(path, known);
    // A failed read is a failed question: ask again next time.
    const forget = (b?: MainBlob) => {
      if (b === undefined || "fail" in b) per!.delete(path);
    };
    void known.then(forget, () => forget());
  }
  return known;
}

async function judgePin(reader: GithubReader, ref: string): Promise<Verdict> {
  for (const [label, path] of [
    ["workflow", WORKFLOW_PATH],
    ["prompt", PROMPT_PATH],
  ] as const) {
    const pinned = await blobAt(reader, path, ref);
    if ("missing" in pinned) {
      return {
        kind: "stale",
        rules: [
          {
            id: "S5",
            detail: `pin ${cut(ref, 24)} has no ${label} (the caller points at nothing)`,
          },
        ],
      };
    }
    if ("fail" in pinned) return { kind: "unreadable", why: pinned.fail };
    const main = await mainBlob(reader, path);
    if ("fail" in main) return { kind: "unreadable", why: main.fail };
    if (pinned.sha !== main.sha) {
      return {
        kind: "stale",
        rules: [{ id: "S5", detail: `pin ${cut(ref, 24)} ${label} differs from main` }],
      };
    }
  }
  return { kind: "ok" };
}

// ---------------------------------------------------------------------------------------------

async function judgeJob(job: CallerJob, reader: GithubReader): Promise<Verdict> {
  // YAML null is how an empty value is written (`with:`, `prompt_ref:`): it is the empty case, not an unknown one.
  const w = job.with ?? {};
  if (typeof w !== "object" || Array.isArray(w)) {
    return { kind: "unreadable", why: "with: is not a mapping" };
  }
  const inputs = w as Record<string, unknown>;
  const input = (k: string) => (inputs[k] === null ? "" : inputs[k]);
  const promptRef = input("prompt_ref");
  const promptRepo = input("prompt_repo");
  const unreadable: string[] = [];
  if (promptRef !== undefined && typeof promptRef !== "string")
    unreadable.push("prompt_ref is not a string");
  if (promptRepo !== undefined && typeof promptRepo !== "string")
    unreadable.push("prompt_repo is not a string");
  const sensitive = judgeSensitivePaths(
    inputs.sensitive_paths === null ? undefined : inputs.sensitive_paths,
  );
  if (sensitive.kind === "unreadable") unreadable.push(sensitive.why);

  // Every rule that can be decided is decided: a fired rule is a fact, an unreadable input only
  // blocks the rules that depend on it, so stale outranks unreadable inside one job too.
  const fired: Fired[] = [];
  // construct-server's own `./` form has no ref: the comparison ref is main and S2 and S5 never apply.
  const usesRef = job.ref === null ? MAIN : stripHeads(job.ref);
  const pinned = job.ref !== null && usesRef !== MAIN;
  const refKnown = promptRef === undefined || typeof promptRef === "string";
  const refIn = typeof promptRef === "string" ? stripHeads(promptRef) : undefined;
  if (typeof promptRef === "string" && (promptRef.includes("${{") || refIn !== usesRef)) {
    fired.push({
      id: "S1",
      detail: promptRef.includes("${{")
        ? "prompt_ref is an expression"
        : `prompt_ref ${cut(refIn!, 24)} differs from uses ${cut(usesRef, 24)}`,
    });
  }
  if (typeof promptRepo === "string" && promptRepo.toLowerCase() !== SHARED_PROMPT_REPO) {
    fired.push({ id: "S1", detail: `prompt_repo ${cut(promptRepo, 40)} is not the shared prompt` });
  }
  if (pinned && refKnown && refIn === undefined) {
    fired.push({ id: "S2", detail: `pinned to ${cut(usesRef, 24)}, prompt_ref unset` });
  }
  if (sensitive.kind === "stale") fired.push(...sensitive.rules);
  if (fired.length > 0) return { kind: "stale", rules: fired };
  if (unreadable.length > 0) return { kind: "unreadable", why: unreadable.join("; ") };

  // S5 only when the pin is matched: a mismatch is S1's.
  if (pinned && refIn === usesRef) return judgePin(reader, usesRef);
  return { kind: "ok" };
}

async function judgeLocalCopy(repo: string, reader: GithubReader): Promise<Verdict> {
  if (repo === SHARED_REPO) return { kind: "ok" };
  for (const path of [WORKFLOW_PATH, PROMPT_PATH]) {
    const r = await reader.readFile(repo, path);
    if (r.state === "unreadable") return { kind: "unreadable", why: r.evidence };
    if (r.state === "present") {
      return {
        kind: "stale",
        rules: [{ id: "S3", detail: `a local copy of the reviewer: ${path}` }],
      };
    }
  }
  return { kind: "ok" };
}

// Rule ids first, then jobs, then values, each added only while the whole still fits in 300.
function evidenceFor(fired: { job: string; rule: Fired }[]): string {
  const ids = [...new Set(fired.map((f) => f.rule.id))].sort();
  const jobs = [...new Set(fired.filter((f) => f.job !== "").map((f) => f.job))];
  const named = jobs.slice(0, 3).map((j) => cut(j, 24));
  const jobPart =
    jobs.length === 0
      ? ""
      : ` in ${named.join(", ")}${jobs.length > 3 ? `, +${jobs.length - 3} more` : ""}`;
  let out = `stale reviewer config: ${ids.join(",")}${jobPart}`;
  for (const f of fired) {
    const add = `; ${cut(f.rule.detail, 60)}`;
    if (out.length + add.length <= MAX) out += add;
  }
  return cut(out, MAX);
}

export type ConfigJudgement =
  { state: "present" } | { state: "stale" | "unreadable"; evidence: string };

/** Judge every caller job (each on its own `with:`), then the repo-level S3. Stale outranks unreadable. */
export async function judgeCallers(
  repo: string,
  jobs: readonly CallerJob[],
  reader: GithubReader,
): Promise<ConfigJudgement> {
  const fired: { job: string; rule: Fired }[] = [];
  const unreadable: string[] = [];
  for (const job of jobs) {
    const v = await judgeJob(job, reader);
    if (v.kind === "stale") for (const rule of v.rules) fired.push({ job: job.id, rule });
    else if (v.kind === "unreadable") unreadable.push(`${cut(job.id, 24)}: ${v.why}`);
  }
  const local = await judgeLocalCopy(repo, reader);
  if (local.kind === "stale") for (const rule of local.rules) fired.push({ job: "", rule });
  else if (local.kind === "unreadable") unreadable.push(local.why);
  if (fired.length > 0) return { state: "stale", evidence: evidenceFor(fired) };
  if (unreadable.length > 0) {
    return {
      state: "unreadable",
      evidence: cut(`reviewer config not decidable: ${unreadable.join("; ")}`, MAX),
    };
  }
  return { state: "present" };
}
