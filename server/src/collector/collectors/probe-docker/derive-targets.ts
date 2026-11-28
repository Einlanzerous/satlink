// Regenerates targets.json: `bun server/src/collector/collectors/probe-docker/derive-targets.ts`.
// Reads ~/construct-server/docker-compose.yml and docker-compose.dev.yml; the repo names come
// from the practices board's repos.json. Compose's own /healthz healthcheck is the first
// source; a first-party service with an HTTP port but no such healthcheck is checked live:
// one bounded, read-only GET /healthz on its host-published loopback port, judged by the
// probe's own contract check. Review the diff: a service that gains the contract moves to
// probed, and one that is down while you derive stays unprobed until you derive again.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import repos from "../../../practices/repos.json";
import { probeOne } from "./probe.js";
import { readCandidates, satlinkNetworks, toTarget, type Verification } from "./targets.js";

const repoNames = new Set(repos.repos.map((r) => r.name));
const dir = join(homedir(), "construct-server");

async function verify(hostPort: number): Promise<Verification> {
  const { verdict } = await probeOne(
    `http://127.0.0.1:${hostPort}/healthz`,
    AbortSignal.timeout(3_000),
    (url, init) => fetch(url, init),
  );
  if (verdict.state !== "unreachable") return "contract";
  return verdict.cause === "timeout" || verdict.cause === "connect-error" ? "unreachable" : "other";
}

const read = (f: string) => readFileSync(join(dir, f), "utf8");
const reachable = satlinkNetworks(read("docker-compose.yml"));
const candidates = ["docker-compose.yml", "docker-compose.dev.yml"].flatMap((f) =>
  readCandidates(read(f), repoNames),
);
const targets = await Promise.all(
  candidates.map(async (c) =>
    toTarget(
      c,
      c.healthPath !== "/healthz" && c.hostPort !== null ? await verify(c.hostPort) : null,
      reachable,
    ),
  ),
);
writeFileSync(join(import.meta.dir, "targets.json"), `${JSON.stringify(targets, null, 2)}\n`);
console.log(`${targets.length} targets, ${targets.filter((t) => t.url).length} probed`);
