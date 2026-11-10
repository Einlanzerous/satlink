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

export interface GithubReader {
  readFile(repo: string, path: string): Promise<FileRead>;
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
          signal: AbortSignal.timeout(Math.min(attemptTimeoutMs, remaining)),
        });
        const text = await res.text();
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

  const visibility = new Map<string, Promise<string>>();
  function repoVisible(repo: string, deadline: number) {
    let known = visibility.get(repo);
    if (!known) {
      known = get(`/repos/${GITHUB_OWNER}/${repo}`, "application/vnd.github+json", deadline).then(
        (r) => {
          if (!r.ok) return `unknown: ${r.why}`;
          if (r.res.status === 200) return "visible";
          if (r.res.status === 404) return "not_visible";
          return `unknown: status ${r.res.status}`;
        },
      );
      visibility.set(repo, known);
    }
    return known;
  }

  return {
    async readFile(repo, path) {
      const deadline = now() + deadlineMs;
      const where = `${repo}:${path}`;
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const r = await get(
        `/repos/${GITHUB_OWNER}/${repo}/contents/${encoded}`,
        "application/vnd.github.raw+json",
        deadline,
      );
      if (!r.ok) return { state: "unreadable", evidence: `${where}: ${r.why}` };
      const { status } = r.res;
      if (status === 200) return { state: "present", content: r.text, evidence: `${where}: 200` };
      if (status === 404) {
        const seen = await repoVisible(repo, deadline);
        if (seen === "visible") {
          return {
            state: "missing",
            evidence: `${where}: 404 and the repo is visible to this token`,
          };
        }
        if (seen === "not_visible") {
          return {
            state: "unreadable",
            evidence: `${where}: 404 and the repo is not visible to this token (deleted, or no read scope)`,
          };
        }
        return { state: "unreadable", evidence: `${where}: 404, repo visibility ${seen}` };
      }
      if (status === 401) return { state: "unreadable", evidence: `${where}: 401, token rejected` };
      if (status === 403)
        return { state: "unreadable", evidence: `${where}: 403, token not permitted` };
      return { state: "unreadable", evidence: `${where}: unexpected status ${status}` };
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
