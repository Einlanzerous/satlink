import { CONTAINER_MEMORY_METRIC } from "@satlink/shared";

import type { SampleInput } from "../../../store/samples.js";
import { clock } from "../../../store/types.js";
import type { CollectContext, CollectResult, Collector } from "../../types.js";
import type { MemoryEntry } from "./container-memory.js";
import { readStateText } from "./docker.js";
import { readState } from "./state-file.js";

export const CONTAINER_MEMORY_COLLECTOR = "container-memory";

/** Samples for one container: only `sampled` writes anything, and a null limit writes no limit. */
export function memorySamples(e: MemoryEntry, ts: Date): SampleInput[] {
  if (e.state !== "sampled") return [];
  const labels = { container_id: e.id };
  return [
    {
      subject: e.name,
      metric: CONTAINER_MEMORY_METRIC.usageBytes,
      ts,
      value: e.usageBytes,
      labels,
    },
    ...(e.limitBytes === null
      ? []
      : [
          {
            subject: e.name,
            metric: CONTAINER_MEMORY_METRIC.limitBytes,
            ts,
            value: e.limitBytes,
            labels,
          },
        ]),
  ];
}

/**
 * Per-container memory from the host exporter's state file (SATL-45), the same file and the same
 * freshness rules as the Docker collector. The Engine API is read on the host by the exporter, so
 * this process never sees a stats body, an environment or a socket.
 *
 * Unavailable, with a fixed reason and no samples: no file, an unreadable, stale or malformed one,
 * a file from an exporter that predates memory, or one where no running container could be read.
 * A container that is stopped, or whose stats read failed while others succeeded, simply gets no
 * sample (a missing series, never 0).
 */
export function createContainerMemoryCollector(
  env: { DOCKER_STATE_FILE?: string | undefined },
  opts: {
    readFile?: (path: string) => Promise<string | null>;
    now?: () => Date;
  } = {},
): Collector {
  const read = opts.readFile ?? readStateText;
  const now = opts.now ?? (() => clock.now());
  return {
    name: CONTAINER_MEMORY_COLLECTOR,
    intervalMs: 60_000,
    timeoutMs: 15_000,
    async collect(_ctx: CollectContext): Promise<CollectResult> {
      const path = env.DOCKER_STATE_FILE;
      if (!path) return { unavailable: "DOCKER_STATE_FILE is not set" };
      let text: string | null;
      try {
        text = await read(path);
      } catch {
        return { unavailable: "docker state file is unreadable" };
      }
      if (text === null) return { unavailable: "docker state file is missing" };
      const t = now();
      const state = readState(text, t);
      if (!state.ok) return { unavailable: state.reason };
      if (state.memory === null) {
        return { unavailable: "docker state file has no container memory (exporter predates it)" };
      }
      const samples = state.memory.flatMap((e) => memorySamples(e, t));
      if (samples.length === 0) {
        const failed = state.memory.filter((e) => e.state === "failed").length;
        return {
          unavailable:
            failed > 0
              ? "container memory could not be read for any running container"
              : "no running container has a memory reading",
        };
      }
      return { samples };
    },
  };
}
