// PR reviewer: the repo calls the estate's reusable reviewer workflow.
import type { CheckFn } from "../scan.js";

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
// missing file. This is not SATL-33's pending stale-config rule (which looks at the
// `@ref` and the prompt pin); it only distinguishes "calls the shared reviewer" from not.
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
  // Any job may be the caller: amber's file also carries a local audit job.
  const calls = Object.values(jobs).some((job) => {
    const uses = (job as { uses?: unknown } | null)?.uses;
    if (typeof uses !== "string") return false;
    const ref = uses.trim().toLowerCase();
    return ref.startsWith(REUSABLE) || (repo.name === OWNER_REPO && ref === LOCAL_FORM);
  });
  return calls
    ? { state: "present", evidence: `${PATH} calls the shared reviewer workflow` }
    : {
        state: "stale",
        evidence: `${PATH} exists but no job uses the shared reviewer workflow (a local copy of the logic?)`,
      };
};
