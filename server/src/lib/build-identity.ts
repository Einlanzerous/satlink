// Build identity: the `version` + `sha` half of the /healthz contract
// (PRINCIPLES.md section 4). Pure, so the honesty rules are table-tested.
//
// Observations are the half of the delivery ledger that is supposed to be
// trustworthy, so nothing here guesses. A value that is not demonstrably what
// release tooling stamps is reported as "dev" / null, never repaired:
//
//   - blank: an unpassed Docker ARG expands to "" and `ENV VERSION=` links it in
//     over any default, so the fallback has to live here, in code;
//   - `latest`: docker/metadata-action's output on a push to main, a moving target;
//   - a `v` prefix: the ledger compares against the bare OCI label with strict
//     equality, and "repairing" it would hide that the build is wired wrong;
//   - anything else that is not semver.

export const DEV_VERSION = "dev";

export type BuildIdentity = {
  version: string;
  sha: string | null;
};

// semver.org's recommended regex: no leading zeros, optional prerelease and build.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

// Full commit only: an abbreviation makes the cross-service comparison a prefix
// match nobody wrote.
const FULL_SHA = /^[0-9a-f]{40}$/;

export function resolveBuildIdentity(raw: {
  VERSION?: string | undefined;
  GIT_SHA?: string | undefined;
}): BuildIdentity {
  // No trim: the OCI label keeps the raw string and the ledger compares strictly,
  // so " 1.2.3 " is not 1.2.3 and falls to dev rather than being repaired.
  const version = SEMVER.test(raw.VERSION ?? "") ? raw.VERSION! : DEV_VERSION;
  const sha = raw.GIT_SHA ?? "";
  return {
    version,
    // Independent of the version: a merge to main builds an image with a commit and no
    // release, and the commit is all that tells two such builds apart (SATL-208). A
    // process outside a container has no GIT_SHA, so it still reports null.
    sha: FULL_SHA.test(sha) ? sha : null,
  };
}
