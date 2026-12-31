import type { FeatureState } from "@satlink/shared";

import { isStorable } from "./storable.js";

/** One watched optional feature of one service: `server/src/alerts/features.json`. */
export interface FeatureEntry {
  service: string;
  feature: string;
  /** Every setting name Satlink may store or post for it must start with this. */
  settingPrefix: string;
}

export const FEATURE_PROBLEMS = ["missing", "malformed", "unreachable", "token_refused"] as const;
export type FeatureProblem = (typeof FEATURE_PROBLEMS)[number];

export const MAX_FEATURE_PROBLEMS = 8;
const MAX_SETTING_LENGTH = 64;
const SETTING_SHAPE = /^[A-Z0-9_]+$/;

export interface FeatureReading {
  state: FeatureState;
  /** Only on `warn`: the problems that passed the filter, at most {@link MAX_FEATURE_PROBLEMS}. */
  problems?: { setting: string; problem: FeatureProblem }[];
  /** Only on `warn`: how many the service listed that were dropped, capped or repeated. */
  more?: number;
}

export function keepProblem(
  raw: unknown,
  prefix: string,
): { setting: string; problem: FeatureProblem } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { setting, problem } = raw as Record<string, unknown>;
  if (typeof setting !== "string" || typeof problem !== "string") return null;
  // A service's own promise that `setting` is a name and never a value is not relied on: a value,
  // URL or secret put there fails this shape, so it reaches no sample, log or post.
  if (
    setting.length <= prefix.length ||
    setting.length > MAX_SETTING_LENGTH ||
    !setting.startsWith(prefix) ||
    !SETTING_SHAPE.test(setting) ||
    !isStorable(setting)
  )
    return null;
  if (!(FEATURE_PROBLEMS as readonly string[]).includes(problem)) return null;
  return { setting, problem: problem as FeatureProblem };
}

/**
 * What a contract body says about one watched feature, or undefined when it does not say
 * (absence is a value, invariant 4: no `subsystems`, no such feature, a non-object, or a `warn`
 * that is not a boolean is unknown, never `ok`). Pure: it never decides the service's verdict.
 */
export function readFeature(
  doc: Record<string, unknown>,
  entry: FeatureEntry,
): FeatureReading | undefined {
  const { subsystems } = doc;
  if (typeof subsystems !== "object" || subsystems === null || Array.isArray(subsystems))
    return undefined;
  const feature = (subsystems as Record<string, unknown>)[entry.feature];
  if (typeof feature !== "object" || feature === null || Array.isArray(feature)) return undefined;
  const { warn, problems } = feature as Record<string, unknown>;
  if (warn === false) return { state: "ok" };
  if (warn !== true) return undefined;

  const listed = Array.isArray(problems) ? problems : [];
  const kept: { setting: string; problem: FeatureProblem }[] = [];
  const seen = new Set<string>();
  for (const raw of listed) {
    if (kept.length === MAX_FEATURE_PROBLEMS) break;
    const p = keepProblem(raw, entry.settingPrefix);
    const key = p && `${p.setting} ${p.problem}`;
    if (!p || seen.has(key!)) continue;
    seen.add(key!);
    kept.push(p);
  }
  return { state: "warn", problems: kept, more: listed.length - kept.length };
}

/** The sample labels: `ok` carries only the feature name, `warn` the filtered problems. */
export function featureLabels(
  entry: FeatureEntry,
  reading: FeatureReading,
): Record<string, unknown> {
  return reading.state === "warn"
    ? { feature: entry.feature, problems: reading.problems, more: reading.more }
    : { feature: entry.feature };
}
