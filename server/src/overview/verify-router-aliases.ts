// Checks router-aliases.json against the edge's router config:
// `bun server/src/overview/verify-router-aliases.ts` (the estate checkout is ~/construct-server;
// pass another path as the first argument). Exits 1 when an alias names a router the config no
// longer has, or maps it to a service other than the one it forwards to. Routers that feed no
// target are listed, not failed: they are the honestly unattributed ones. CI has no estate
// checkout, so this is run by hand when the edge's routers change.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import targets from "../collector/collectors/probe-docker/targets.json";
import { checkAliases, readConfigRouters } from "./router-config.js";
import { ROUTER_ALIASES } from "./router-aliases.js";

const path =
  process.argv[2] ?? join(homedir(), "construct-server/config/traefik/dynamic/routers.yml");
const routers = readConfigRouters(readFileSync(path, "utf8"));
if (routers.length === 0) {
  console.error("no routers found: is this the file-provider routers file?");
  process.exit(1);
}
const check = checkAliases(
  routers,
  ROUTER_ALIASES,
  targets.map((t) => t.name),
);
for (const r of check.stale) console.error(`stale alias: ${r} is not in the router config`);
for (const r of check.wrongService) console.error(`wrong service: ${r} forwards elsewhere`);
console.log(`${routers.length} routers, ${ROUTER_ALIASES.size} aliases`);
console.log(`unattributed (${check.unattributed.length}): ${check.unattributed.join(", ")}`);
process.exit(check.stale.length + check.wrongService.length > 0 ? 1 : 0);
