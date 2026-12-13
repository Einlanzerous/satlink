// Reachability of the third-party services Satlink took over from Uptime Kuma (SATL-183). They do
// not speak the /healthz contract, so each has its own idea of an answer. Docker names, not the
// published ports: all three must share a network with satlink (docs/design.md "Alerts").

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
  /** Why this answer is a failure, or null when it is good. */
  fault(status: number, body: string): string | null;
}

const httpFault = (ok: boolean, status: number): string | null => (ok ? null : `http-${status}`);

export const REACH_CHECKS: readonly ReachCheck[] = [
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
      const samples = await Promise.all(
        checks.map(async (check) => {
          const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)]);
          const cause = await faultOf(check, signal, fetchImpl);
          return {
            subject: check.name,
            metric: CHECK_METRIC.state,
            ts,
            value: cause === null ? CHECK_STATE_CODES.good : CHECK_STATE_CODES.bad,
            ...(cause === null ? {} : { labels: { cause } }),
          };
        }),
      );
      return { samples };
    },
  };
}
