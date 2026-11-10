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
  const version = raw.VERSION?.trim() ?? "";
  const sha = raw.GIT_SHA?.trim() ?? "";
  return {
    version: SEMVER.test(version) ? version : DEV_VERSION,
    sha: FULL_SHA.test(sha) ? sha : null,
  };
}
