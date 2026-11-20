// Readability guard for the scheduled router-alias job (SATL-96): `bun run guard:routers-file <path>`.
// Reads only; exits 1 naming the cause so a host problem is not mistaken for drift.
import { readFileSync } from "node:fs";

import { guardRoutersFile } from "./routers-file-guard.js";

const path = process.argv[2];
if (!path) {
  console.error("usage: guard-routers-file.ts <routers.yml>");
  process.exit(2);
}
const result = guardRoutersFile(path, (p) => readFileSync(p, "utf8"));
if (!result.ok) {
  console.error(result.cause);
  process.exit(1);
}
console.log(`routers file readable: ${result.routers} routers`);
