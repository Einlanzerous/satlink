// One real run of both collectors, printing COUNTS ONLY (never a service name or value):
//   bun server/src/collector/collectors/probe-docker/evidence.ts [/var/run/docker.sock]
// No database: it calls `collect()` directly. The probe from the host cannot resolve Docker
// DNS names, so each target is rewritten to the loopback port compose publishes for it; a
// target with no published port cannot be probed from here and is counted as such.
import targets from "./targets.json";
import { createDockerCollector } from "./docker.js";
import { createProbeCollector } from "./probe.js";
import { PROBE_STATE_CODES } from "@satlink/shared";

const ctx = { signal: new AbortController().signal };
const tally = <T>(items: T[], key: (t: T) => string) =>
  items.reduce<Record<string, number>>((m, t) => ({ ...m, [key(t)]: (m[key(t)] ?? 0) + 1 }), {});

const reachable = targets.filter((t) => t.url === null || t.hostPort !== null);
const probeOverride = JSON.stringify(
  reachable.map((t) => ({
    name: t.name,
    url: t.url === null ? null : `http://127.0.0.1:${t.hostPort}/healthz`,
  })),
);
const probed = targets.filter((t) => t.url !== null);
console.log(`targets ${targets.length}: ${probed.length} with a health endpoint`);
console.log(`not probable from the host (no published port): ${targets.length - reachable.length}`);

const probe = await createProbeCollector({ PROBE_TARGETS: probeOverride }).collect(ctx);
if ("samples" in probe) {
  const states = Object.fromEntries(Object.entries(PROBE_STATE_CODES).map(([k, v]) => [v, k]));
  const stateSamples = probe.samples.filter((s) => s.metric === "probe_state");
  console.log(
    "probe states",
    tally(stateSamples, (s) => states[s.value] ?? "?"),
  );
  console.log("probe latency samples", probe.samples.length - stateSamples.length);
} else console.log("probe unavailable:", probe.unavailable);

const docker = await createDockerCollector({
  DOCKER_API_BASE: process.argv[2] ?? "/var/run/docker.sock",
}).collect(ctx);
if ("samples" in docker) {
  const restarts = docker.samples.filter((s) => s.metric === "container_restart_count");
  console.log(`containers read ${new Set(docker.samples.map((s) => s.subject)).size}`);
  console.log(
    "restart counts",
    tally(restarts, (s) => (s.value === 0 ? "0" : s.value < 5 ? "1-4" : "5+")),
  );
  console.log(
    "health",
    tally(
      docker.samples.filter((s) => s.metric === "container_health"),
      (s) => String(s.labels?.health),
    ),
  );
} else console.log("docker unavailable:", docker.unavailable);
