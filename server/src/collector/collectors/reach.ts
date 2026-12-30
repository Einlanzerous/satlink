// Reachability checks that the /healthz probe cannot make (SATL-183): the third-party services
// Satlink took over from Uptime Kuma, which do not speak the /healthz contract, and amber's
// /readyz (SATL-192), whose /healthz answers 200 whatever capture is doing. Each has its own idea
// of an answer. Docker names, not the published ports: all must share a network with satlink
// (docs/design.md "Alerts").

import { CHECK_METRIC, CHECK_STATE_CODES } from "@satlink/shared";

import { clock } from "../../store/types.js";
import type { CollectContext, CollectResult, Collector } from "../types.js";
import { readCapped } from "./probe-docker/read-capped.js";

const PER_CHECK_TIMEOUT_MS = 3_000;
// Enough for any of the three front pages; only Ollama's body is looked at.
const MAX_BODY_BYTES = 1024 * 1024;

export interface ReachCheck {
  name: string;
  url: string;
  /**
   * Why this answer is a failure, or null when it is good. `NOT_READY_YET` says the service
   * is starting and cannot answer yet: no sample is written, since a startup is neither up nor
   * down and the alerts read a hole as unknown.
   */
  fault(status: number, body: string): string | typeof NOT_READY_YET | null;
}

export const NOT_READY_YET = Symbol("not-ready-yet");

// Amber's /readyz is 503 on a cold archive until its first pass finishes (about 5 minutes, which
// is why its compose healthcheck has a 15 minute start period). A restart on a warm index is not
// affected: the ingest history is in Postgres. This is the one reason amber gives for exactly
// that case, matched whole; any other reason, or a body that is not what amber sends, is a fault.
const AMBER_FIRST_PASS_PENDING = "no successful ingest has ever been recorded";

function amberFault(status: number, body: string): string | typeof NOT_READY_YET | null {
  if (status === 200) return null;
  if (status !== 503) return `http-${status}`;
  try {
    const reasons = (JSON.parse(body) as { reasons?: unknown }).reasons;
    if (
      Array.isArray(reasons) &&
      reasons.length > 0 &&
      reasons.every((r) => r === AMBER_FIRST_PASS_PENDING)
    ) {
      return NOT_READY_YET;
    }
  } catch {
    // Not JSON: a proxy's page or a half-written body is a fault, not a startup.
  }
  return "http-503";
}

const httpFault = (ok: boolean, status: number): string | null => (ok ? null : `http-${status}`);

export const REACH_CHECKS: readonly ReachCheck[] = [
  {
    name: "amber",
    url: "http://amber:4008/readyz",
    fault: amberFault,
  },
  {
    name: "ollama",
    url: "http://ollama:11434/",
    fault: (status, body) => {
      if (status !== 200) return `http-${status}`;
      return body.includes("Ollama is running") ? null : "unexpected-body";
    },
  },
  {
    name: "open-webui",
    url: "http://open-webui:8080/",
    fault: (status) => httpFault(status >= 200 && status < 300, status),
  },
  {
    // Any answer short of a server error: what it lists depends on who may read the volume.
    name: "copyparty",
    url: "http://copyparty:3923/",
    fault: (status) => httpFault(status < 500, status),
  },
];

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function faultOf(check: ReachCheck, signal: AbortSignal, fetchImpl: Fetch) {
  try {
    const res = await fetchImpl(check.url, { redirect: "manual", signal });
    const body = await readCapped(res, MAX_BODY_BYTES);
    return body === null ? "body-too-large" : check.fault(res.status, body);
  } catch {
    return signal.aborted ? "timeout" : "connect-error";
  }
}

export function createReachCollector(
  opts: { fetch?: Fetch; checks?: readonly ReachCheck[]; checkTimeoutMs?: number } = {},
): Collector {
  const fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
  const checks = opts.checks ?? REACH_CHECKS;
  const timeoutMs = opts.checkTimeoutMs ?? PER_CHECK_TIMEOUT_MS;
  return {
    name: "reach",
    intervalMs: 60_000,
    timeoutMs: 10_000,
    async collect(ctx: CollectContext): Promise<CollectResult> {
      const ts = clock.now();
      const results = await Promise.all(
        checks.map(async (check) => {
          const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)]);
          const cause = await faultOf(check, signal, fetchImpl);
          if (cause === NOT_READY_YET) return null;
          return {
            subject: check.name,
            metric: CHECK_METRIC.state,
            ts,
            value: cause === null ? CHECK_STATE_CODES.good : CHECK_STATE_CODES.bad,
            ...(cause === null ? {} : { labels: { cause } }),
          };
        }),
      );
      return { samples: results.filter((r) => r !== null) };
    },
  };
}
