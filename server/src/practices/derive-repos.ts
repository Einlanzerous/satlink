// Regenerates repos.json: `bun server/src/practices/derive-repos.ts`.
// Reads ~/construct-server/docker-compose.yml and ~/projects, then confirms every
// repo exists on GitHub and is not archived with the local `gh` login. A repo that
// fails that check aborts the run rather than being written down as healthy.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { deriveRepos, EXCLUDED_NAME_PATTERNS, GITHUB_OWNER } from "./repo-scope.js";

const home = homedir();
const composePath = join(home, "construct-server", "docker-compose.yml");
const projectsDir = join(home, "projects");

async function gh(name: string): Promise<{ archived: boolean }> {
  const proc = Bun.spawn(["gh", "api", `repos/${GITHUB_OWNER}/${name}`, "--jq", "{archived}"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`gh could not read ${GITHUB_OWNER}/${name}`);
  return JSON.parse(out) as { archived: boolean };
}

const projectEntries = readdirSync(projectsDir).filter((e) => !e.startsWith("."));
const derived = deriveRepos(readFileSync(composePath, "utf8"), projectEntries);
const checked = await Promise.all(
  derived.repos.map(async (repo) => {
    const { archived } = await gh(repo.name);
    if (archived) throw new Error(`${repo.name} is archived`);
    return {
      ...repo,
      checkout: projectEntries.includes(repo.name) ? `~/projects/${repo.name}` : null,
      github: { exists: true, archived },
    };
  }),
);

const fixture = {
  sources: { compose: "~/construct-server/docker-compose.yml", projects: "~/projects" },
  excludedPatterns: EXCLUDED_NAME_PATTERNS,
  count: checked.length,
  repos: checked,
  excluded: derived.excluded,
  unlisted: derived.unlisted,
  localBuilds: derived.localBuilds,
};
writeFileSync(join(import.meta.dir, "repos.json"), `${JSON.stringify(fixture, null, 2)}\n`);
console.log(`${checked.length} repos`);
for (const r of checked)
  console.log(`${r.name.padEnd(18)} ${r.kind.padEnd(8)} ${r.derivation.length} derivation line(s)`);
console.log(`excluded ${derived.excluded.length}: ${derived.excluded.join(", ")}`);
console.log(`unlisted ${derived.unlisted.length}: ${derived.unlisted.join(", ")}`);
