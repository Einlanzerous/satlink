// Runner: a self-hosted runner is registered to the repo and at least one is online.
//
// Scope is repo-level runners only (`/actions/runners`). A runner shared at the account
// level would not show here; the estate registers one per repo (docs/design.md).
import type { CheckFn } from "../scan.js";

interface RunnerList {
  total_count?: unknown;
  runners?: unknown;
}

// The runners API needs admin on the repo and answers 403 or 404 to a token without it,
// so a 404 here is NOT the "no such thing" the reader maps it to: it is a permission
// answer. Only a 200 with zero runners is `missing`.
export const checkRunner: CheckFn = async (repo, reader) => {
  const r = await reader.readApi(repo.name, "actions/runners?per_page=100");
  if (r.state !== "present") {
    return r.state === "unreadable"
      ? r
      : {
          state: "unreadable",
          evidence: `${repo.name}: runners API answered 404; it needs repo admin, so this is a permission answer and not an absence`,
        };
  }
  const body = r.body as RunnerList | null;
  if (typeof body?.total_count !== "number" || !Array.isArray(body.runners)) {
    return {
      state: "unreadable",
      evidence: `${repo.name}: runners response had an unexpected shape`,
    };
  }
  const online = body.runners.filter(
    (x) => (x as { status?: unknown } | null)?.status === "online",
  ).length;
  const total = body.runners.length;
  if (body.total_count === 0) {
    return { state: "missing", evidence: "the runners API lists no runner for the repo" };
  }
  return online > 0
    ? { state: "present", evidence: `${online} of ${total} registered runner(s) online` }
    : { state: "stale", evidence: `${total} registered runner(s), all offline` };
};
