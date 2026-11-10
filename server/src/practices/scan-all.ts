// Scans every repo in repos.json once and prints counts per state per practice column.
// Aggregates only, by design: the output is pasted into tickets and PRs, and a
// per-repo health value would put the estate's gaps in a shared place.
//
//   GITHUB_TOKEN=<read-only token> bun server/src/practices/scan-all.ts
//
// The token comes from the environment alone and is never printed.
import { CHECKS } from "./checks/index.js";
import { createGithubReader } from "./github.js";
import { PRACTICES } from "./registry.js";
import type { RepoEntry } from "./repo-scope.js";
import reposFile from "./repos.json" with { type: "json" };
import { countsByState, scanCell, SCAN_STATES } from "./scan.js";

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.error("GITHUB_TOKEN is not set");
  process.exit(2);
}

const repos = reposFile.repos as RepoEntry[];
const reader = createGithubReader({ token });
const cells = await Promise.all(
  repos.map(async (repo) => {
    const row = [];
    for (const practice of PRACTICES) {
      row.push({
        practice: practice.id,
        ...(await scanCell(repo, practice, { reader, checks: CHECKS })),
      });
    }
    return row;
  }),
);

console.log(`${repos.length} repos, states: ${SCAN_STATES.join(" ")}`);
for (const practice of PRACTICES) {
  const counts = countsByState(cells.flat().filter((c) => c.practice === practice.id));
  const shown = SCAN_STATES.filter((s) => counts[s] > 0).map((s) => `${s}=${counts[s]}`);
  console.log(`${practice.column.padEnd(11)} ${shown.join(" ")}`);
}
