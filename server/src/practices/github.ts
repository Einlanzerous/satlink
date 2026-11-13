// Reads files from a repo's default branch through the GitHub contents API.
//
// The contract is fail closed: the only way to get `missing` is a 404 on the
// file from a repo this token was first shown to be able to see. GitHub answers
// 404 both for "no such file" and for "this token cannot see the repo", so a
// bare 404 proves nothing (PRINCIPLES.md section 5, SERV-4). Every other
// failure is `unreadable`, which a board renders as unknown, never as a gap.
import type { PracticeCellState } from "@satlink/shared";

import { GITHUB_OWNER } from "./repo-scope.js";

export type FileRead =
  | { state: Extract<PracticeCellState, "present">; content: string; evidence: string }
  | { state: Extract<PracticeCellState, "missing" | "unreadable">; evidence: string };

export type ApiRead =
  | { state: Extract<PracticeCellState, "present">; body: unknown; evidence: string }
  | { state: Extract<PracticeCellState, "missing" | "unreadable">; evidence: string };

/**
 * `GET /repos/{owner}/{repo}`. `private` is passed through as read: a body that lacks it, or holds
 * a non-boolean, is `null` (unknown), never a guess. There is no `missing`: the repo itself not
 * being found (or not visible to this token) is `unreadable`.
 */
export type RepoRead =
  | { state: Extract<PracticeCellState, "present">; private: boolean | null; evidence: string }
  | { state: Extract<PracticeCellState, "unreadable">; evidence: string };

export interface GithubReader {
  readFile(repo: string, path: string): Promise<FileRead>;
  /**
   * A JSON GET of `/repos/{owner}/{repo}/<apiPath>` under the same fail-closed rules as
   * readFile. A 404 still comes back `missing` here; an endpoint that answers 404 for a
   * permission it wants (the runners API) must be mapped to `unreadable` by its caller.
   */
  readApi(repo: string, apiPath: string): Promise<ApiRead>;
  /** The repository's own record (`readApi` is rooted under `/repos/{owner}/{repo}/`, so it cannot). */
  readRepo(repo: string): Promise<RepoRead>;
}

export interface GithubReaderOptions {
  /** A token minted for this consumer alone (docs/design.md, per-actor tokens). */
  token: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Budget for one read, retries and the visibility check included. */
  deadlineMs?: number;
  attemptTimeoutMs?: number;
  maxAttempts?: number;
}

type Attempt = { ok: true; res: Response; text: string } | { ok: false; why: string };

// A contents response for a file up to 1 MiB, base64-wrapped, fits well inside
// this; anything bigger is not a config file we should be buffering.
const MAX_BODY_BYTES = 1024 * 1024;

// Reads at most MAX_BODY_BYTES, so a hostile or mistaken path cannot make the
// scanner buffer an unbounded body. Returns null when over the cap.
async function readCapped(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

interface ContentsEntry {
  type?: string;
  encoding?: string;
  content?: string;
}

const API = "https://api.github.com";
const BACKOFF_BASE_MS = 500;

// A reader lives for one scan: it remembers which repos it has seen, so the
// visibility answer is not re-asked per file and is not carried across scans.
export function createGithubReader(options: GithubReaderOptions): GithubReader {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const deadlineMs = options.deadlineMs ?? 20_000;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 8_000;
  const maxAttempts = options.maxAttempts ?? 3;

  // Retries only what can succeed on a retry (network, 5xx, rate limit) and gives
  // up the moment the next wait would pass the deadline: no unbounded loops.
  async function get(path: string, accept: string, deadline: number): Promise<Attempt> {
    let why = "no attempt made";
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const remaining = deadline - now();
      if (remaining <= 0) return { ok: false, why: `deadline exceeded; last: ${why}` };
      let wait = BACKOFF_BASE_MS * 2 ** attempt;
      try {
        const res = await doFetch(`${API}${path}`, {
          headers: {
            Accept: accept,
            Authorization: `Bearer ${options.token}`,
            "X-GitHub-Api-Version": "2022-11-28",
          },
          // Never follow a redirect: the next hop would be sent this token.
          redirect: "manual",
          signal: AbortSignal.timeout(Math.min(attemptTimeoutMs, remaining)),
        });
        const text = await readCapped(res);
        if (text === null) return { ok: false, why: "response over the 1 MiB cap" };
        const limited = rateLimitWaitMs(res, now());
        if (limited !== null) {
          why = `rate limited (${res.status})`;
          wait = limited;
        } else if (res.status >= 500) {
          why = `server error ${res.status}`;
        } else {
          return { ok: true, res, text };
        }
      } catch (err) {
        why = err instanceof Error && err.name === "TimeoutError" ? "timeout" : "network error";
      }
      if (attempt === maxAttempts - 1) break;
      if (wait >= deadline - now())
        return { ok: false, why: `${why}; retry would pass the deadline` };
      await sleep(wait);
    }
    return { ok: false, why: `${why}; gave up after ${maxAttempts} attempts` };
  }

  // One GET per repo per scan answers both "is it visible" and, through readRepo, "is it private".
  type Visibility = { seen: string; isPrivate: boolean | null };
  const visibility = new Map<string, Promise<Visibility>>();
  function repoVisible(repo: string, deadline: number) {
    let known = visibility.get(repo);
    if (!known) {
      known = get(`/repos/${GITHUB_OWNER}/${repo}`, "application/vnd.github+json", deadline).then(
        (r): Visibility => {
          if (!r.ok) return { seen: `unknown: ${r.why}`, isPrivate: null };
          if (r.res.status === 200) {
            let isPrivate: boolean | null = null;
            try {
              const body = JSON.parse(r.text) as { private?: unknown } | null;
              if (typeof body?.private === "boolean") isPrivate = body.private;
            } catch {
              // visible, privacy unknown
            }
            return { seen: "visible", isPrivate };
          }
          if (r.res.status === 404) return { seen: "not_visible", isPrivate: null };
          return { seen: `unknown: status ${r.res.status}`, isPrivate: null };
        },
      );
      visibility.set(repo, known);
      // An unknown answer is a failed question, not a fact: do not let one bad
      // first call decide every later cell of this repo.
      void known.then((v) => {
        if (v.seen.startsWith("unknown")) visibility.delete(repo);
      });
    }
    return known;
  }

  // The shared fail-closed answer for one repo-relative API path: either a 200
  // body to interpret, or the state the failure maps to. `missing` only ever
  // comes out of a 404 on a repo this token was shown to see.
  async function fetchChecked(
    repo: string,
    apiPath: string,
    accept: string,
    where: string,
  ): Promise<
    | { ok: true; text: string }
    | (Extract<FileRead, { state: "missing" | "unreadable" }> & { ok: false })
  > {
    const deadline = now() + deadlineMs;
    const r = await get(`/repos/${GITHUB_OWNER}/${repo}/${apiPath}`, accept, deadline);
    if (!r.ok) return { ok: false, state: "unreadable", evidence: `${where}: ${r.why}` };
    const { status } = r.res;
    if (status === 200) return { ok: true, text: r.text };
    if (status === 404) {
      const { seen } = await repoVisible(repo, deadline);
      if (seen === "visible") {
        return {
          ok: false,
          state: "missing",
          evidence: `${where}: 404 and the repo is visible to this token`,
        };
      }
      if (seen === "not_visible") {
        return {
          ok: false,
          state: "unreadable",
          evidence: `${where}: 404 and the repo is not visible to this token (deleted, or no read scope)`,
        };
      }
      return { ok: false, state: "unreadable", evidence: `${where}: 404, repo visibility ${seen}` };
    }
    if (status === 401) {
      return { ok: false, state: "unreadable", evidence: `${where}: 401, token rejected` };
    }
    if (status === 403) {
      return {
        ok: false,
        state: "unreadable",
        evidence: `${where}: 403, cannot tell a missing permission from a secondary rate limit`,
      };
    }
    if ([301, 302, 307, 308].includes(status)) {
      return {
        ok: false,
        state: "unreadable",
        evidence: `${where}: ${status}, redirected; renamed or transferred`,
      };
    }
    return { ok: false, state: "unreadable", evidence: `${where}: unexpected status ${status}` };
  }

  return {
    async readFile(repo, path) {
      const where = `${repo}:${path}`;
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const r = await fetchChecked(
        repo,
        `contents/${encoded}`,
        "application/vnd.github.object+json",
        where,
      );
      if (!r.ok) return { state: r.state, evidence: r.evidence };
      return readEntry(where, r.text);
    },
    async readRepo(repo) {
      const where = `${repo}:repo`;
      const v = await repoVisible(repo, now() + deadlineMs);
      if (v.seen === "visible") {
        return { state: "present", private: v.isPrivate, evidence: `${where}: 200` };
      }
      return {
        state: "unreadable",
        evidence:
          v.seen === "not_visible"
            ? `${where}: 404, not visible to this token (deleted, or no read scope)`
            : `${where}: ${v.seen}`,
      };
    },
    async readApi(repo, apiPath) {
      const where = `${repo}:api/${apiPath}`;
      const r = await fetchChecked(repo, apiPath, "application/vnd.github+json", where);
      if (!r.ok) return { state: r.state, evidence: r.evidence };
      try {
        return { state: "present", body: JSON.parse(r.text) as unknown, evidence: `${where}: 200` };
      } catch {
        return { state: "unreadable", evidence: `${where}: 200 but the body was not JSON` };
      }
    },
  };
}

// GitHub signals a rate limit as 429, or as 403 with an exhausted quota or a
// Retry-After. Returns how long to wait, or null if this is not a rate limit.
function rateLimitWaitMs(res: Response, nowMs: number): number | null {
  const retryAfter = res.headers.get("retry-after");
  const exhausted = res.headers.get("x-ratelimit-remaining") === "0";
  if (res.status !== 429 && !(res.status === 403 && (exhausted || retryAfter))) return null;
  if (retryAfter && Number.isFinite(Number(retryAfter))) return Number(retryAfter) * 1000;
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0 ? Math.max(0, reset * 1000 - nowMs) : BACKOFF_BASE_MS;
}

// The object media type says what is at the path. Only a file is present: a
// directory, symlink or submodule where a file is expected is a misconfigured
// repo, which is neither a present file nor an absent one, so it is unreadable.
function readEntry(where: string, text: string): FileRead {
  let entry: ContentsEntry;
  try {
    entry = JSON.parse(text) as ContentsEntry;
  } catch {
    return { state: "unreadable", evidence: `${where}: 200 but the body was not JSON` };
  }
  if (entry.type !== "file") {
    return {
      state: "unreadable",
      evidence: `${where}: expected a file, found ${String(entry.type ?? "a non-file")}`,
    };
  }
  if (entry.encoding !== "base64" || typeof entry.content !== "string") {
    return {
      state: "unreadable",
      evidence: `${where}: file content not returned (too large for the contents API?)`,
    };
  }
  const content = Buffer.from(entry.content, "base64").toString("utf8");
  return { state: "present", content, evidence: `${where}: 200` };
}
