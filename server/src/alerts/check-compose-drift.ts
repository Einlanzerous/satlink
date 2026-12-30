// Reports when watch.json or repos.json is behind construct-server's compose:
// `bun server/src/alerts/check-compose-drift.ts [path/to/docker-compose.yml]`. Without a path it
// reads compose from main on GitHub (the repo is public), so it runs on a hosted runner and
// needs no credential. Run by .github/workflows/compose-drift.yml on a schedule, never on a
// pull request: a compose change elsewhere must not fail an unrelated Satlink PR.
// Exit 1 on drift, 2 when compose could not be read (unknown is not "no drift").
import { readFileSync } from "node:fs";

import targets from "../collector/collectors/probe-docker/targets.json";
import { REACH_CHECKS } from "../collector/collectors/reach.js";
import repos from "../practices/repos.json";
import { composeDrift } from "./compose-drift.js";
import watch from "./watch.json";
import type { Watched } from "./watch.js";

const URL_ =
  "https://raw.githubusercontent.com/Einlanzerous/construct-server/main/docker-compose.yml";

async function readCompose(): Promise<string> {
  const path = process.argv[2];
  if (path) return readFileSync(path, "utf8");
  const res = await fetch(URL_, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`compose fetch answered ${res.status}`);
  return res.text();
}

let compose: string;
try {
  compose = await readCompose();
  if (!/^services:\s*$/m.test(compose)) throw new Error("no services: block in what was read");
} catch (err) {
  console.error(`could not read compose: ${err instanceof Error ? err.message : "unknown"}`);
  process.exit(2);
}

const problems = composeDrift({
  compose,
  watch: watch as Watched[],
  repoNames: repos.repos.map((r) => r.name),
  targets,
  reachNames: REACH_CHECKS.map((c) => c.name),
});
for (const p of problems) console.error(p);
if (problems.length > 0) {
  console.error(
    "Regenerate: derive-targets.ts, then alerts/derive-watch.ts (and practices/derive-repos.ts when a repo is new).",
  );
  process.exit(1);
}
console.log("watch.json and repos.json match compose");
