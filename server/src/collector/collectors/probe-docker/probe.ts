import { PROBE_METRIC, PROBE_STATE_CODES, type ServiceHealthState } from "@satlink/shared";

import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { CollectContext, CollectResult, Collector } from "../../types.js";
import { readCapped } from "./read-capped.js";
import { parseTargetOverride, type ProbeTarget } from "./targets.js";
import defaultTargets from "./targets.json";

const PER_PROBE_TIMEOUT_MS = 3_000;
// A health body is a few dozen bytes; anything past this is not the contract.
const MAX_BODY_BYTES = 64 * 1024;

export interface Verdict {
  state: ServiceHealthState;
  /** Why a non-healthy state, for the label; the state alone cannot tell a timeout from HTML. */
  cause?: string;
  /** Reported by the service exactly as sent: never trimmed, de-prefixed or repaired. */
  version?: string;
  sha?: string;
}

/**
 * Classify one response against the PRINCIPLES section 4 contract. Only a JSON body
 * carrying `status`, `version` and `sha` counts; markup, a redirect or JSON without the
 * contract fields means the endpoint is not the contract (an SPA catch-all answers 200
 * with HTML), so it reads as `unreachable`, never as up.
 */
export function classifyResponse(
  status: number,
  contentType: string | null,
  body: string,
): Verdict {
  if (status >= 300 && status < 400) return { state: "unreachable", cause: "redirect" };
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType ?? "")) {
    return { state: "unreachable", cause: "not-json" };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return { state: "unreachable", cause: "not-json" };
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return { state: "unreachable", cause: "not-contract" };
  }
  const { status: s, version, sha } = doc as Record<string, unknown>;
  if (
    typeof s !== "string" ||
    typeof version !== "string" ||
    !(typeof sha === "string" || sha === null)
  ) {
    return { state: "unreachable", cause: "not-contract" };
  }
  const identity = { version, ...(sha === null ? {} : { sha }) };
  if (status === 200 && s === "ok") return { state: "healthy", ...identity };
  // Identity on the failure path is the part most worth reading (PRINCIPLES section 4), so any
  // error status carrying the contract body is unhealthy and keeps it.
  if (status === 200) return { state: "unhealthy", cause: "status-200", ...identity };
  if (status >= 400) return { state: "unhealthy", cause: `http-${status}`, ...identity };
  return { state: "unreachable", cause: `http-${status}` };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export async function probeOne(
  url: string,
  signal: AbortSignal,
  fetchImpl: Fetch,
): Promise<{ verdict: Verdict; latencyMs?: number }> {
  const started = performance.now();
  try {
    // Manual redirects: following one would report the redirect target's health as ours.
    const res = await fetchImpl(url, { redirect: "manual", signal });
    const body = await readCapped(res, MAX_BODY_BYTES);
    const latencyMs = performance.now() - started;
    if (body === null)
      return { verdict: { state: "unreachable", cause: "body-too-large" }, latencyMs };
    return {
      verdict: classifyResponse(res.status, res.headers.get("content-type"), body),
      latencyMs,
    };
  } catch {
    // No response arrived: no latency either. The error text is not stored.
    return {
      verdict: { state: "unreachable", cause: signal.aborted ? "timeout" : "connect-error" },
    };
  }
}

export function createProbeCollector(
  env: { PROBE_TARGETS?: string | undefined },
  opts: { fetch?: Fetch; probeTimeoutMs?: number } = {},
): Collector {
  const fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
  const probeTimeoutMs = opts.probeTimeoutMs ?? PER_PROBE_TIMEOUT_MS;
  return {
    name: "probe",
    intervalMs: 60_000,
    timeoutMs: 15_000,
    async collect(ctx: CollectContext): Promise<CollectResult> {
      let targets: ProbeTarget[];
      try {
        targets = env.PROBE_TARGETS ? parseTargetOverride(env.PROBE_TARGETS) : defaultTargets;
      } catch (err) {
        return { unavailable: (err as Error).message };
      }
      if (targets.length === 0) return { unavailable: "no probe targets configured" };

      const ts = clock.now();
      const samples = (
        await Promise.all(
          targets.map(async (t): Promise<SampleInput[]> => {
            if (t.url === null) {
              return [
                {
                  subject: t.name,
                  metric: PROBE_METRIC.state,
                  ts,
                  value: PROBE_STATE_CODES.unprobed,
                },
              ];
            }
            const { verdict, latencyMs } = await probeOne(
              t.url,
              AbortSignal.any([ctx.signal, AbortSignal.timeout(probeTimeoutMs)]),
              fetchImpl,
            );
            const { state, cause, ...identity } = verdict;
            const out: SampleInput[] = [
              {
                subject: t.name,
                metric: PROBE_METRIC.state,
                ts,
                value: PROBE_STATE_CODES[state],
                labels: { ...identity, ...(cause ? { cause } : {}) },
              },
            ];
            if (latencyMs !== undefined) {
              out.push({ subject: t.name, metric: PROBE_METRIC.latencyMs, ts, value: latencyMs });
            }
            return out;
          }),
        )
      ).flat();
      return { samples };
    },
  };
}
