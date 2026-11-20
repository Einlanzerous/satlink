// Checks router-aliases.json against the edge's router config:
// `bun run verify:router-aliases [routers.yml]` from server/. It runs daily on satlink-runner
// (.github/workflows/router-aliases.yml, SATL-96) against the deploy-root file Traefik actually
// serves, /opt/construct-server/config/traefik/dynamic/routers.yml. Run by hand, the default is the
// ~/construct-server dev checkout, which can lag the deploy root: pass the deploy path to match CI.
// Exits 1 when a row (mapped or intentional) names a router the config no longer has, when a row
// declares a service or backend other than the one the router forwards to (a router with no
// `service:` line included), or when a file-provider router is neither an exact target, mapped
// nor intentional. It speaks only for the file provider and checks the backend by name only. A
// green run is not a statement about the live 24 h `unattributed` reading. Accepted gaps: a dead
// runner or a disabled workflow means no run, which reads as unknown, not as no drift; deploy lag
// against main is deploy.yml's concern, not this check's.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import targets from "../collector/collectors/probe-docker/targets.json";
import { checkAliases, readConfigRouters } from "./router-config.js";
import { INTENTIONAL_ROUTERS, ROUTER_ALIASES } from "./router-aliases.js";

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
  INTENTIONAL_ROUTERS,
  targets.map((t) => t.name),
);
for (const r of check.stale) console.error(`stale row: ${r} is not in the router config`);
for (const r of check.wrongService) {
  console.error(`wrong declaration: ${r} forwards to a different service or backend`);
}
for (const r of check.unmapped) {
  console.error(`unmapped: ${r} is no target, alias or intentional row`);
}
console.log(
  `${routers.length} routers, ${ROUTER_ALIASES.size} aliases, ${INTENTIONAL_ROUTERS.size} intentional`,
);
process.exit(check.stale.length + check.wrongService.length + check.unmapped.length > 0 ? 1 : 0);
