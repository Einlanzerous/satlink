// Scans every repo in repos.json once and prints counts per state per practice column.
// Aggregates only, by design: the output is pasted into tickets and PRs, and a
// per-repo health value would put the estate's gaps in a shared place. Nothing is stored;
// the scheduled task (collector/collectors/practices) is what writes a scan.
//
//   GITHUB_TOKEN=<read-only token> bun server/src/practices/scan-all.ts
//
// The token comes from the environment alone and is never printed.
import { createGithubReader } from "./github.js";
import { PRACTICES } from "./registry.js";
import type { RepoEntry } from "./repo-scope.js";
import reposFile from "./repos.json" with { type: "json" };
import { countsByState, SCAN_STATES } from "./scan.js";
import { scanRepos } from "./scan-repos.js";

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.error("GITHUB_TOKEN is not set");
  process.exit(2);
}

const repos = reposFile.repos as RepoEntry[];
const cells = await scanRepos(repos, { reader: createGithubReader({ token }) });

console.log(`${repos.length} repos, states: ${SCAN_STATES.join(" ")}`);
for (const practice of PRACTICES) {
  const counts = countsByState(cells.filter((c) => c.practice === practice.id));
  const shown = SCAN_STATES.filter((s) => counts[s] > 0).map((s) => `${s}=${counts[s]}`);
  console.log(`${practice.column.padEnd(11)} ${shown.join(" ")}`);
}
