// Regenerates targets.json: `bun server/src/collector/collectors/probe-docker/derive-targets.ts`.
// Reads ~/construct-server/docker-compose.yml and docker-compose.dev.yml; the repo names
// come from the practices board's repos.json, so a new first-party service lands in the
// same list as the board. Review the diff: a service that gains a /healthz healthcheck
// moves from unprobed to probed here.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import repos from "../../../practices/repos.json";
import { deriveTargets } from "./targets.js";

const repoNames = new Set(repos.repos.map((r) => r.name));
const dir = join(homedir(), "construct-server");
const targets = ["docker-compose.yml", "docker-compose.dev.yml"].flatMap((f) =>
  deriveTargets(readFileSync(join(dir, f), "utf8"), repoNames),
);
writeFileSync(join(import.meta.dir, "targets.json"), `${JSON.stringify(targets, null, 2)}\n`);
console.log(`${targets.length} targets, ${targets.filter((t) => t.url).length} probed`);
