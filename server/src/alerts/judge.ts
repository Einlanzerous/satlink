// What the stored samples say about one watched service, and the words posted about it
// (SATL-39). Pure: no database, no clock of its own, so it is unit-tested directly.

import {
  DOCKER_HEALTH_CODES,
  DOCKER_METRIC,
  PROBE_METRIC,
  PROBE_STATE_CODES,
} from "@satlink/shared";

export interface Watched {
  /** The probe target name, or the container name for a `container` source. */
  subject: string;
  source: "probe" | "container";
}

/**
 * The five core services SATL-39 names. `traefik` and `postgres` have no /healthz to probe, so
 * they are read from their container healthcheck, which only ever says `unhealthy`: a stopped or
 * removed container is not seen (docs/design.md "Alerts").
 */
export const WATCHED: readonly Watched[] = [
  { subject: "catenary", source: "probe" },
  { subject: "switchyard", source: "probe" },
  { subject: "lyceum", source: "probe" },
  { subject: "traefik", source: "container" },
  { subject: "postgres", source: "container" },
];

export const metricOf = (w: Watched): string =>
  w.source === "probe" ? PROBE_METRIC.state : DOCKER_METRIC.health;

/** Bad checks in a row before a service is down: a deploy's restart does not post. */
export const DOWN_AFTER = 3;
/** Good checks in a row before it has recovered. */
export const UP_AFTER = 2;
/** How many newest samples `judge` needs. */
export const SAMPLES_NEEDED = Math.max(DOWN_AFTER, UP_AFTER);
/** Both source collectors run every 60 s; a sample or a gap older than two of them is a hole. */
export const MAX_SAMPLE_AGE_MS = 120_000;

export interface JudgedSample {
  ts: Date;
  value: number;
  labels: Record<string, unknown> | null;
}

export type Verdict =
  | { kind: "down"; since: Date; detail: string }
  | { kind: "up"; since: Date }
  /** Too little, too old or in between: it changes nothing, in either direction. */
  | { kind: "unknown" };

function classify(w: Watched, value: number): "down" | "up" | null {
  if (w.source === "probe") {
    if (value === PROBE_STATE_CODES.unhealthy || value === PROBE_STATE_CODES.unreachable) {
      return "down";
    }
    return value === PROBE_STATE_CODES.healthy ? "up" : null;
  }
  if (value === DOCKER_HEALTH_CODES.unhealthy) return "down";
  return value === DOCKER_HEALTH_CODES.healthy ? "up" : null;
}

function detailOf(w: Watched, s: JudgedSample): string {
  if (w.source === "container") return "its container healthcheck is unhealthy";
  const state = s.value === PROBE_STATE_CODES.unhealthy ? "unhealthy" : "unreachable";
  const cause = s.labels?.cause;
  return typeof cause === "string" ? `${state} (${cause})` : state;
}

/** `samples` is newest first. */
export function judge(w: Watched, samples: readonly JudgedSample[], now: Date): Verdict {
  const newest = samples[0];
  if (!newest || now.getTime() - newest.ts.getTime() > MAX_SAMPLE_AGE_MS)
    return { kind: "unknown" };
  const kind = classify(w, newest.value);
  if (kind === null) return { kind: "unknown" };
  const need = kind === "down" ? DOWN_AFTER : UP_AFTER;
  let oldest = newest;
  for (let i = 1; i < need; i += 1) {
    const s = samples[i];
    if (!s || oldest.ts.getTime() - s.ts.getTime() > MAX_SAMPLE_AGE_MS) return { kind: "unknown" };
    if (classify(w, s.value) !== kind) return { kind: "unknown" };
    oldest = s;
  }
  return kind === "down"
    ? { kind, since: oldest.ts, detail: detailOf(w, newest) }
    : { kind, since: oldest.ts };
}

const utc = (d: Date): string => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

export const downMessage = (w: Watched, since: Date, detail: string): string =>
  `DOWN: ${w.subject} is failing: ${detail}. Failing since at least ${utc(since)}.`;

export function recoveredMessage(w: Watched, downSince: Date, upSince: Date): string {
  const minutes = Math.max(1, Math.round((upSince.getTime() - downSince.getTime()) / 60_000));
  return (
    `RECOVERED: ${w.subject} is healthy again. Down about ${minutes} min, ` +
    `from ${utc(downSince)} to ${utc(upSince)}.`
  );
}
