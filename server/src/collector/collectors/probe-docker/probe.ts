import {
  FEATURE_STATE_CODES,
  PROBE_METRIC,
  featureMetric,
  PROBE_STATE_CODES,
  type ServiceHealthState,
} from "@satlink/shared";

import features from "../../../alerts/features.json";

import type { SampleInput } from "../../../store/samples.js";
import { MAX_ABS_VALUE, clock } from "../../../store/types.js";
import type { CollectContext, CollectResult, Collector } from "../../types.js";
import { featureLabels, readFeature, type FeatureEntry, type FeatureReading } from "./feature.js";
import { decodeBody, readCappedBytes } from "./read-capped.js";
import { parseTargetOverride, type ProbeTarget } from "./targets.js";
import defaultTargets from "./targets.json";
import { isStorable } from "./storable.js";

const featureList: readonly FeatureEntry[] = features;

const PER_PROBE_TIMEOUT_MS = 3_000;
// A health body is a few dozen bytes; anything past this is not the contract.
const MAX_BODY_BYTES = 64 * 1024;
// A migration id is a file name or a timestamp; anything longer is not one.
const MAX_MIGRATION_ID_LENGTH = 200;
// UTC only, as the contract says. `Date.parse` alone would also take dates without a zone,
// `2026-11-29` or free text, none of which is the instant the service claimed to send.
const RFC3339_UTC = /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:[Zz]|\+00:00)$/;

export interface Verdict {
  state: ServiceHealthState;
  /** Why a non-healthy state, for the label; the state alone cannot tell a timeout from HTML. */
  cause?: string;
  /**
   * Reported by the service exactly as sent: never trimmed, de-prefixed or repaired. Absent also
   * when the string sent cannot be stored.
   */
  version?: string;
  sha?: string;
  /** The optional contract fields that were well formed; absent when none was. */
  selfReport?: SelfReport;
  /**
   * What a healthy contract body says about the target's watched feature; absent when it does
   * not say, or the target is not healthy. Never part of the verdict.
   */
  feature?: FeatureReading;
}

/** `started_at` and `migrations` of PRINCIPLES section 4, each present only if readable. */
export interface SelfReport {
  startedAtS?: number;
  migrations?: { applied: number; latest?: string };
}

/** Unix seconds, or undefined for anything that is not a real RFC 3339 UTC instant. */
function parseStartedAt(raw: unknown): number | undefined {
  if (typeof raw !== "string") return undefined;
  const m = RFC3339_UTC.exec(raw);
  if (!m) return undefined;
  const wallClock = `${m[1]}T${m[2]}`;
  const ms = Date.parse(`${wallClock}Z`);
  // The round trip refuses what the parser rolls over (30 February, hour 24).
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== wallClock) return undefined;
  // At or before the epoch is a runtime's unset time (Go's year 1), not a start.
  return ms > 0 ? ms / 1000 : undefined;
}

function isMigrationId(raw: unknown, usable: (text: string) => boolean): raw is string {
  return (
    typeof raw === "string" &&
    raw.length > 0 &&
    raw.length <= MAX_MIGRATION_ID_LENGTH &&
    usable(raw) &&
    !/\p{Cc}/u.test(raw)
  );
}

function parseMigrations(
  raw: unknown,
  usable: (text: string) => boolean,
): SelfReport["migrations"] {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { applied, latest } = raw as Record<string, unknown>;
  // `insertSamples` rejects a whole batch on one out-of-range value, so it is filtered here.
  if (typeof applied !== "number" || !Number.isInteger(applied)) return undefined;
  if (applied < 0 || applied > MAX_ABS_VALUE) return undefined;
  // `latest` only labels the count: an unusable one (or the `null` of zero applied) drops the
  // label, not a count that was read.
  return { applied, ...(isMigrationId(latest, usable) ? { latest } : {}) };
}

// Optional fields never decide the verdict: a bad one is left out and nothing else changes.
function readSelfReport(
  doc: Record<string, unknown>,
  usable: (text: string) => boolean,
): SelfReport | undefined {
  const startedAtS = parseStartedAt(doc.started_at);
  const migrations = parseMigrations(doc.migrations, usable);
  if (startedAtS === undefined && migrations === undefined) return undefined;
  return {
    ...(startedAtS === undefined ? {} : { startedAtS }),
    ...(migrations === undefined ? {} : { migrations }),
  };
}

/**
 * Classify one response against the PRINCIPLES section 4 contract. Only a JSON body
 * carrying `status`, `version` and `sha` counts; markup, a redirect or JSON without the
 * contract fields means the endpoint is not the contract (an SPA catch-all answers 200
 * with HTML), so it reads as `unreachable`, never as up.
 *
 * `lossy` says the body was not valid UTF-8 and `body` has U+FFFD where bytes were invalid. The
 * verdict is unchanged (one bad byte is not an outage), but a string that holds U+FFFD may be a
 * repair of what was sent, so it is left out; absent is honest, a guessed value is not.
 */
export function classifyResponse(
  status: number,
  contentType: string | null,
  body: string,
  watched?: FeatureEntry,
  lossy = false,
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
  const usable = (text: string) => isStorable(text) && !(lossy && text.includes("\uFFFD"));
  const selfReport = readSelfReport(doc as Record<string, unknown>, usable);
  // Left out rather than cleaned up, which would be a value the service never sent.
  const identity = {
    ...(usable(version) ? { version } : {}),
    ...(sha === null || !usable(sha) ? {} : { sha }),
    ...(selfReport ? { selfReport } : {}),
  };
  if (status === 200 && s === "ok") {
    const feature = watched && readFeature(doc as Record<string, unknown>, watched);
    return { state: "healthy", ...identity, ...(feature ? { feature } : {}) };
  }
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
  watched?: FeatureEntry,
): Promise<{ verdict: Verdict; latencyMs?: number }> {
  const started = performance.now();
  try {
    // Manual redirects: following one would report the redirect target's health as ours.
    const res = await fetchImpl(url, { redirect: "manual", signal });
    const bytes = await readCappedBytes(res, MAX_BODY_BYTES);
    const latencyMs = performance.now() - started;
    if (bytes === null)
      return { verdict: { state: "unreachable", cause: "body-too-large" }, latencyMs };
    const { text, lossy } = decodeBody(bytes);
    return {
      verdict: classifyResponse(res.status, res.headers.get("content-type"), text, watched, lossy),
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
            // An entry whose service is not in the active list (a PROBE_TARGETS override) is
            // simply not read.
            const watchedFeature = featureList.find((f) => f.service === t.name);
            const { verdict, latencyMs } = await probeOne(
              t.url,
              AbortSignal.any([ctx.signal, AbortSignal.timeout(probeTimeoutMs)]),
              fetchImpl,
              watchedFeature,
            );
            const { state, cause, selfReport, feature, ...identity } = verdict;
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
            if (selfReport?.startedAtS !== undefined) {
              out.push({
                subject: t.name,
                metric: PROBE_METRIC.startedAtS,
                ts,
                value: selfReport.startedAtS,
              });
            }
            if (selfReport?.migrations) {
              const { applied, latest } = selfReport.migrations;
              out.push({
                subject: t.name,
                metric: PROBE_METRIC.migrationsApplied,
                ts,
                value: applied,
                ...(latest === undefined ? {} : { labels: { latest } }),
              });
            }
            if (feature && watchedFeature) {
              out.push({
                subject: t.name,
                metric: featureMetric(watchedFeature.feature),
                ts,
                value: FEATURE_STATE_CODES[feature.state],
                labels: featureLabels(watchedFeature, feature),
              });
            }
            return out;
          }),
        )
      ).flat();
      return { samples };
    },
  };
}
