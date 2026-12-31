// Warnings about an optional feature of a service that is up (SATL-193, SATL-200): a separate
// incident under its own subject, so it can be open while the service goes DOWN and recovers.
// Pure, like judge.ts: the evaluator task does the reads and writes.

import { featureMetric } from "@satlink/shared";

import {
  MAX_FEATURE_PROBLEMS,
  keepProblem,
  type FeatureEntry,
  type FeatureProblem,
} from "../collector/collectors/probe-docker/feature.js";
import { judgeSource, type JudgedSample } from "./judge.js";
import featuresFile from "./features.json";

export type { FeatureEntry };

/** Checked in, so what is watched is reviewed in a PR; an empty list watches nothing. */
export const FEATURES = featuresFile as readonly FeatureEntry[];

/** `signal` of a warning incident. Anything with this prefix is a warning, never an outage. */
export const FEATURE_SIGNAL_PREFIX = "feature:";
export const featureSignal = (e: FeatureEntry): string => `${FEATURE_SIGNAL_PREFIX}${e.feature}`;
/** The incident subject: not the service's own, so an outage and a warning never replace each other. */
export const featureSubject = (e: FeatureEntry): string => `${e.service}/${e.feature}`;
export const featureMetricOf = (e: FeatureEntry): string => featureMetric(e.feature);

/**
 * The words that start a `resolved` event of a watch that was retired (the entry left
 * `features.json`) and not confirmed fixed. The store turns this into a flag on the event, so no
 * reader parses message text to tell a retirement from a recovery.
 */
export const RETIRED_PREFIX = "CLOSED:";

export function judgeFeature(samples: readonly JudgedSample[], now: Date) {
  return judgeSource("feature", samples, now);
}

const utc = (d: Date): string => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * The problems of a stored warn sample as words. The label is read back through the same filter
 * that wrote it, so a row from any other source still cannot put free text into a post. Nothing
 * kept (or a label that is not the shape) reads `a problem it did not name`, never an empty list.
 */
export function describeProblems(labels: Record<string, unknown> | null, e: FeatureEntry): string {
  const raw = labels?.problems;
  const kept: { setting: string; problem: FeatureProblem }[] = [];
  if (Array.isArray(raw)) {
    for (const p of raw) {
      const k = kept.length < MAX_FEATURE_PROBLEMS ? keepProblem(p, e.settingPrefix) : null;
      if (k) kept.push(k);
    }
  }
  if (kept.length === 0) return "a problem it did not name";
  const list = kept.map((k) => `${k.setting} ${k.problem}`).join(", ");
  const more = labels?.more;
  const extra =
    typeof more === "number" && Number.isSafeInteger(more) && more > 0
      ? `, and ${more} more not named`
      : "";
  return `${list}${extra}`;
}

export const warningMessage = (
  e: FeatureEntry,
  since: Date,
  labels: Record<string, unknown> | null,
): string =>
  `WARNING: ${e.service} is up, but its ${e.feature} feature reports a problem: ` +
  `${describeProblems(labels, e)}. Since at least ${utc(since)}.`;

export function clearedMessage(e: FeatureEntry, warnedSince: Date, okSince: Date): string {
  const minutes = Math.max(1, Math.round((okSince.getTime() - warnedSince.getTime()) / 60_000));
  return (
    `CLEARED: ${e.service}'s ${e.feature} feature is fine again. Warned about ${minutes} min, ` +
    `from ${utc(warnedSince)} to ${utc(okSince)}.`
  );
}

/** A retired watch: the warning is closed because nobody watches it any more, not because it is fixed. */
export const closedMessage = (service: string, feature: string): string =>
  `${RETIRED_PREFIX} ${service}'s ${feature} warning is no longer watched; it was not confirmed fixed.`;
