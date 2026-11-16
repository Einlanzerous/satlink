import { PROBE_STATE_CODES, type ProbedState } from "@satlink/shared";
import type { DailyDiskPoint } from "../forecast.js";
import type { RollupRow } from "../store/rollup.js";
import { DAY_MS, HOUR_MS } from "../store/types.js";

// Pure join and shape helpers of the overview. Nothing here reads a database or a clock.

export const latestKey = (subject: string, metric: string) => `${subject}\u0000${metric}`;

/**
 * Compose's dev variants are probed as `<service>-dev` (docs/collectors/probe-docker.md), so a
 * target ending in it is the dev face of the service before it. The join key of everything else
 * (container, router, ledger) is then the service's own name.
 */
const DEV_SUFFIX = "-dev";
export function splitTarget(target: string): { service: string; env: "prod" | "dev" } {
  return target.length > DEV_SUFFIX.length && target.endsWith(DEV_SUFFIX)
    ? { service: target.slice(0, -DEV_SUFFIX.length), env: "dev" }
    : { service: target, env: "prod" };
}

/** A Traefik router is named `<name>@<provider>`; the name is the join key. */
export const routerName = (subject: string): string => subject.split("@")[0]!;

/**
 * The target a router's traffic belongs to: its alias when the checked-in table names one,
 * otherwise its own name. Never a prefix guess; a router that is neither stays unattributed.
 */
export const attributedTo = (subject: string, aliases: ReadonlyMap<string, string>): string => {
  const name = routerName(subject);
  return aliases.get(name) ?? name;
};

export type CodedState = ProbedState | "unprobed";
const STATE_BY_CODE = new Map<number, CodedState>(
  Object.entries(PROBE_STATE_CODES).map(([state, code]) => [code, state as CodedState]),
);
export const stateOfCode = (code: number): CodedState | undefined => STATE_BY_CODE.get(code);

/** The worst state wins an hour: one failed minute must not hide behind healthy ones. */
const SEVERITY: Record<CodedState, number> = {
  unreachable: 0,
  unhealthy: 1,
  healthy: 2,
  unprobed: 3,
};
export const worstState = (a: CodedState, b: CodedState): CodedState =>
  SEVERITY[a] <= SEVERITY[b] ? a : b;
export const attentionRank = (state: CodedState | null): number =>
  state === null ? 2 : { unreachable: 0, unhealthy: 1, unprobed: 3, healthy: 4 }[state];

export const hourOf = (d: Date): number => Math.floor(d.getTime() / HOUR_MS);
export const hourIso = (hourIdx: number): string => new Date(hourIdx * HOUR_MS).toISOString();

/**
 * One point per UTC day from hourly rollups: the day's last rolled hour (its mean), the reading
 * nearest the end of the day. `forecastDiskFull` wants a daily series and rollups outlive the
 * 30-day raw retention, so the forecast is not cut off at the retention edge (docs/collectors/host.md).
 */
export function dailyDiskSeries(rows: readonly RollupRow[]): DailyDiskPoint[] {
  const byDay = new Map<number, RollupRow>();
  for (const r of [...rows].sort((a, b) => a.hourStart.getTime() - b.hourStart.getTime())) {
    byDay.set(Math.floor(r.hourStart.getTime() / DAY_MS), r);
  }
  return [...byDay.values()].map((r) => ({ ts: r.hourStart, usedBytes: r.mean }));
}
