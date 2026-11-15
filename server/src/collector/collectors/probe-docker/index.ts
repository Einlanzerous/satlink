import type { CollectorDeps } from "../../registry.js";
import type { Collector } from "../../types.js";
import { createContainerMemoryCollector } from "./container-memory-collector.js";
import { createDockerCollector } from "./docker.js";
import { createProbeCollector } from "./probe.js";

/** The probe and Docker-state collectors (SATL-19); docs/collectors/probe-docker.md. */
export function createProbeDockerCollectors({ env }: CollectorDeps): Collector[] {
  return [
    createProbeCollector(env),
    createDockerCollector(env),
    createContainerMemoryCollector(env),
  ];
}
