import type { NotWired, Provenance, Unavailable } from "@satlink/shared";
import { STALE_AFTER_INTERVALS, type CollectorStatus } from "../collector/status.js";
import { CONTAINER_MEMORY_COLLECTOR } from "../collector/collectors/probe-docker/container-memory-collector.js";
import { TRAEFIK_COLLECTOR, TRAEFIK_SAMPLE_LAG_MS } from "../collector/collectors/traefik/index.js";
import { ARGOSY_COLLECTOR } from "../collector/collectors/active-users/argosy.js";
import { LYCEUM_COLLECTOR } from "../collector/collectors/active-users/lyceum.js";
import { LLM_USAGE_COLLECTOR } from "../collector/collectors/llm-usage/metrics.js";
import { llmUsageReasonClass } from "../collector/collectors/llm-usage/reasons.js";
import { EVALUATE_TASK, POST_TASK } from "../alerts/task.js";
import { PR_ROUNDS_COLLECTOR } from "../collector/collectors/pr-rounds/metrics.js";
import { prRoundsReasonClass } from "../collector/collectors/pr-rounds/reasons.js";

/** The collector behind each source, and the ticket that wires it when it is not registered. */
export const COLLECTOR = {
  probe: "probe",
  docker: "docker",
  containerMemory: CONTAINER_MEMORY_COLLECTOR,
  ledger: "ledger",
  memory: "host-memory",
  gpu: "host-gpu",
  system: "host-system",
  temps: "host-temps",
  backup: "host-backup",
  disk: (mount: string) => `host-disk:${mount}`,
  traefik: TRAEFIK_COLLECTOR,
  argosy: ARGOSY_COLLECTOR,
  lyceum: LYCEUM_COLLECTOR,
  llmUsage: LLM_USAGE_COLLECTOR,
  prRounds: PR_ROUNDS_COLLECTOR,
} as const;

/** The classes that say why a failing run failed; each also carries `lastGoodAt`. */
const FAILING_CLASSES: ReadonlySet<Unavailable["reason"]> = new Set([
  "collector_unavailable",
  "collector_error",
  "switchyard_unreachable",
  "producer_stale",
  "token_not_instance_wide",
]);

/** Registration is one line in collector/registry.ts, so a missing one means its ticket has not landed. */
function wiredBy(name: string): string {
  if (name === COLLECTOR.probe || name === COLLECTOR.docker) return "SATL-19";
  if (name === COLLECTOR.containerMemory) return "SATL-45";
  if (name === COLLECTOR.ledger) return "SATL-22";
  if (name === COLLECTOR.traefik) return "SATL-21";
  if (name === COLLECTOR.argosy || name === COLLECTOR.lyceum) return "SATL-32";
  if (name === COLLECTOR.llmUsage) return "SATL-102";
  if (name === COLLECTOR.prRounds) return "SATL-163";
  if (name === COLLECTOR.system || name === COLLECTOR.temps) return "SATL-158";
  if (name === EVALUATE_TASK) return "SATL-40";
  if (name === POST_TASK) return "SATL-39";
  return "SATL-20";
}

export type Gate =
  | {
      open: true;
      source: string;
      intervalMs: number;
      /** How much older than two intervals a healthy collector's newest sample can be (its completion lag). */
      sampleLagMs?: number;
      collectorStale: boolean;
      /** When the collector's latest run finished (it was `ok`). */
      lastRunAt: string | null;
    }
  | { open: false; reading: NotWired | Unavailable };

const REASON_CLASSES: Record<
  string,
  ((reason: string | null) => Unavailable["reason"]) | undefined
> = {
  [COLLECTOR.llmUsage]: llmUsageReasonClass,
  [COLLECTOR.prRounds]: prRoundsReasonClass,
};

/**
 * Whether a collector's data may be read at all. A collector whose latest run was `unavailable`
 * or an `error` reports that CLASS (a fixed string; its own reason can carry detail from the
 * source) and nothing it wrote earlier is shown as current. A collector that is not registered
 * is `not_wired`, which is a different statement from a registered one that cannot read.
 */
export function gateFor(
  statuses: ReadonlyMap<string, CollectorStatus>,
  name: string,
  /** The newest good sample this collector wrote, so a failing run can say how old the last good one is. */
  lastGood: Date | null = null,
): Gate {
  const status = statuses.get(name);
  if (!status) {
    return {
      open: false,
      reading: {
        kind: "not_wired",
        ticket: wiredBy(name),
        note: `collector ${name} is not registered`,
      },
    };
  }
  const closed = (reason: Unavailable["reason"], asOf: string | null): Gate => ({
    open: false,
    reading: {
      kind: "unavailable",
      source: name,
      reason,
      asOf,
      stale: status.stale,
      ...(lastGood && FAILING_CLASSES.has(reason) ? { lastGoodAt: lastGood.toISOString() } : {}),
    },
  });
  if (!status.lastRun) return closed("collector_not_run", null);
  if (status.lastRun.status === "unavailable") {
    // Only a collector with a closed phrase table is classified: the table is matched exactly, and
    // any other phrase (or any other collector) stays the generic class. The API never carries the text.
    const classify = REASON_CLASSES[name];
    const reason = classify ? classify(status.lastRun.reason) : "collector_unavailable";
    return closed(reason, status.lastRun.finishedAt);
  }
  if (status.lastRun.status === "error")
    return closed("collector_error", status.lastRun.finishedAt);
  return {
    open: true,
    source: name,
    intervalMs: status.intervalMs,
    ...(name === COLLECTOR.traefik ? { sampleLagMs: TRAEFIK_SAMPLE_LAG_MS } : {}),
    collectorStale: status.stale,
    lastRunAt: status.lastRun.finishedAt,
  };
}

/** How old a sample may be before it is stale: two intervals, plus the collector's own completion lag. */
export const sampleStaleLimitMs = (gate: Extract<Gate, { open: true }>): number =>
  STALE_AFTER_INTERVALS * gate.intervalMs + (gate.sampleLagMs ?? 0);

/** `stale` for a sample: its collector is overdue, or the sample itself is older than its limit. */
export function provenance(
  gate: Extract<Gate, { open: true }>,
  sampleTs: Date,
  now: Date,
): Provenance {
  return {
    source: gate.source,
    asOf: sampleTs.toISOString(),
    stale: gate.collectorStale || now.getTime() - sampleTs.getTime() > sampleStaleLimitMs(gate),
  };
}

export const noSamples = (
  gate: Extract<Gate, { open: true }>,
  reason: Unavailable["reason"] = "no_samples",
): Unavailable => ({
  kind: "unavailable",
  source: gate.source,
  reason,
  asOf: null,
  stale: gate.collectorStale,
});
