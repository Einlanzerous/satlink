// Regenerates watch.json: `bun server/src/alerts/derive-watch.ts [path/to/docker-compose.yml]`.
// The list is checked in and generated from construct-server's production compose, so the
// short-lived containers CI starts on the shared Docker daemon are never watched.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import targets from "../collector/collectors/probe-docker/targets.json";
import { REACH_CHECKS } from "../collector/collectors/reach.js";
import { readBlocks } from "../collector/collectors/probe-docker/targets.js";
import { watchList } from "./watch.js";

const file = process.argv[2] ?? join(homedir(), "construct-server", "docker-compose.yml");
const list = watchList(
  readBlocks(readFileSync(file, "utf8")),
  targets,
  REACH_CHECKS.map((c) => c.name),
);
writeFileSync(join(import.meta.dir, "watch.json"), `${JSON.stringify(list, null, 2)}\n`);
console.log(`${list.length} services watched`);
