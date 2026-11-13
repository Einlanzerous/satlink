// PR reviewer: the repo calls the estate's reusable reviewer workflow.
import type { CheckFn } from "../scan.js";
import { judgeCallers, type CallerJob } from "./pr-config.js";

const PATH = ".github/workflows/pr-review.yml";
// Lower-cased: GitHub treats the owner and repo in a `uses:` case-insensitively.
const REUSABLE = "einlanzerous/construct-server/.github/workflows/pr-review-reusable.yml@";
// The repo that owns the workflow calls it by its same-repo path; in any other repo that
// form would be a local copy of the logic.
const OWNER_REPO = "construct-server";
const LOCAL_FORM = "./.github/workflows/pr-review-reusable.yml";

// Why a pr-review.yml that is not the shared caller is `stale`, not `missing`: the repo
// does run a reviewer, but one that no longer follows the shared prompt and fixes, so it
// needs the same attention as an out-of-date config and not the "add one" fix of a
// missing file. A caller that is there but has drifted (the `@ref` and prompt pin, a local
// copy, `sensitive_paths`) is judged by `pr-config.ts` (SATL-54) and is `stale` too.
export const checkPrReviewer: CheckFn = async (repo, reader) => {
  const file = await reader.readFile(repo.name, PATH);
  if (file.state !== "present") return file;

  let doc: unknown;
  try {
    doc = Bun.YAML.parse(file.content);
  } catch {
    return { state: "stale", evidence: `${PATH} is not valid YAML, so it cannot be running` };
  }
  const jobs = (doc as { jobs?: unknown } | null)?.jobs;
  if (typeof jobs !== "object" || jobs === null || Array.isArray(jobs)) {
    return { state: "stale", evidence: `${PATH} has no jobs` };
  }
  // Any job may be the caller: amber's file also carries a local audit job, which is ignored.
  const callers: CallerJob[] = [];
  for (const [id, job] of Object.entries(jobs)) {
    const uses = (job as { uses?: unknown } | null)?.uses;
    if (typeof uses !== "string") continue;
    const trimmed = uses.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith(REUSABLE)) {
      // The ref keeps its case: refs are case-sensitive, the owner and repo in `uses:` are not.
      callers.push({
        id,
        ref: trimmed.slice(REUSABLE.length),
        with: (job as { with?: unknown }).with,
      });
    } else if (repo.name === OWNER_REPO && lower === LOCAL_FORM) {
      callers.push({ id, ref: null, with: (job as { with?: unknown }).with });
    }
  }
  if (callers.length > 0) {
    const verdict = await judgeCallers(repo.name, callers, reader);
    return verdict.state === "present"
      ? { state: "present", evidence: `${PATH} calls the shared reviewer workflow` }
      : verdict;
  }
  return {
    state: "stale",
    evidence: `${PATH} exists but no job uses the shared reviewer workflow (a local copy of the logic?)`,
  };
};
