// A seeded model of one watched container and the alert evaluator around it (SATL-196). Test code,
// not product code: it makes the samples a docker collector would store for a timeline of crashes,
// recreates and holes, and then runs the evaluator's loop over them with the REAL `judge()`, applying
// `task.ts`'s two conditions: `down` with no incident opens one, `up` with one resolves it, anything
// else writes nothing. The resolved time handed back to `judge()` is the one its own resolve recorded,
// as the store clock would. Seconds throughout; time zero is T0.
//
// Every sampling and evaluator interval is 60 s x (1 +/- 0.1) with a random phase, the scheduler's
// own jitter (collector/scheduler.ts). Docker restarts a crashing container after a delay that starts
// at 100 ms and doubles to 60 s, and starts over when a run lasted 10 s or more (moby
// daemon/internal/restartmanager), which `loopCrashes` reproduces.

import { CONTAINER_STATE_CODES, DOCKER_HEALTH_CODES, PROBE_STATE_CODES } from "@satlink/shared";

import {
  RESTART_G_MS,
  RESTART_K,
  RESTART_LOOKBACK_MS,
  RESTART_SAMPLE_CAP,
  RESTART_W_MS,
  SAMPLES_NEEDED,
  judge,
  type JudgedSample,
  type SourceSamples,
} from "../../src/alerts/judge";

export const T0 = Date.parse("2026-12-20T00:00:00Z");
export const HOUR = 3600;
/** A four-hour run, the length the plan's steady-loop figures are stated for. */
export const FOUR_HOURS = 4 * HOUR;

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Crash {
  crashT: number;
  backT: number;
}

/** The crashes of a container that runs `run` seconds between them, from `start` to `end`. */
export function loopCrashes(start: number, run: number, end: number): Crash[] {
  const out: Crash[] = [];
  let t = start;
  let timeout = 0;
  const r = run <= 0 ? 0.5 : run;
  for (;;) {
    const c = t + r;
    if (c > end) break;
    if (r >= 10) timeout = 0;
    if (timeout === 0) timeout = 0.1;
    else if (timeout < 60) timeout *= 2;
    if (timeout > 60) timeout = 60;
    out.push({ crashT: c, backT: c + timeout });
    t = c + timeout;
  }
  return out;
}

/**
 * A loop named by its period in minutes, the way the plan's tables name them: the container runs
 * `minutes` x 60 s before each crash (a period of 1 is a container that crashes at once, and moby's
 * restart delay is then 60 s). The true period is 0.1 s longer, the restart delay of a run of 10 s or
 * more. A loop at exactly 7 minutes, 419.9 s of run, is a different loop: see restart-loop-stay.test.ts.
 */
export const loopOfPeriod = (start: number, minutes: number, end: number): Crash[] =>
  loopCrashes(start, minutes === 1 ? 0 : minutes * 60, end);

/** A loop whose run before each crash is drawn by `runAt`, the restart delay doubling as moby does. */
export function variableLoop(start: number, end: number, runAt: (i: number) => number): Crash[] {
  const out: Crash[] = [];
  let t = start;
  let timeout = 0;
  for (let i = 0; ; i += 1) {
    const r = Math.max(0.5, runAt(i));
    const c = t + r;
    if (c > end) break;
    if (r >= 10) timeout = 0;
    if (timeout === 0) timeout = 0.1;
    else if (timeout < 60) timeout *= 2;
    if (timeout > 60) timeout = 60;
    out.push({ crashT: c, backT: c + timeout });
    t = c + timeout;
  }
  return out;
}

export const one = (t: number): Crash => ({ crashT: t, backT: t + 0.1 });
/** A dependency that is down for `len` seconds: the container crashes at once, over and over. */
export const blip = (at: number, len: number): Crash[] => loopCrashes(at, 0, at + len);

export interface Reset {
  at: number;
  /** A recreate has a new container_id; a manual start keeps the id and zeroes the count. */
  newId: boolean;
}
export interface TimelineSpec {
  crashes: Crash[];
  /** The count before the first crash. */
  base?: number;
  resets?: Reset[];
}

/** What the container was doing at any second. */
export function timeline(s: TimelineSpec) {
  const resets = s.resets ?? [];
  const base = s.base ?? 5;
  const cs = s.crashes;
  const lastReset = (t: number) => {
    let r: Reset | null = null;
    for (const x of resets) if (x.at <= t) r = x;
    return r;
  };
  return {
    id: (t: number) => `c${resets.filter((x) => x.at <= t && x.newId).length}`,
    count(t: number) {
      const r = lastReset(t);
      let n = 0;
      for (const c of cs) {
        if (c.crashT > t) break;
        if (c.crashT >= (r ? r.at : -Infinity)) n += 1;
      }
      return (r ? 0 : base) + n;
    },
    running: (t: number) => !cs.some((c) => c.crashT <= t && t < c.backT),
    /** The last second at which the timeline itself changes anything. */
    lastChange: Math.max(0, ...cs.map((c) => c.backT), ...resets.map((x) => x.at)),
    /** Seconds since the container last started. */
    uptime(t: number) {
      let last = 0;
      for (const c of cs) if (c.backT <= t) last = c.backT;
      for (const x of resets) if (x.at <= t) last = Math.max(last, x.at);
      return t - last;
    },
  };
}
export type Timeline = ReturnType<typeof timeline>;

type Span = readonly [number, number];
const inSpan = (t: number, spans: readonly Span[] | undefined) =>
  (spans ?? []).some(([a, b]) => t >= a && t < b);

export interface RunOptions {
  horizon: number;
  seed: number;
  /** A `container_state` series beside the restart count. Off, as in production at the time of writing. */
  state?: boolean;
  /**
   * The container's health series: `healthy` (it goes unhealthy in `healthBad`), `no-healthcheck` (Docker's
   * `none`) or `absent` (no sample at all). Defaults to `healthy` with a state series, because the state
   * reading is judged only for a container whose health was seen, and to `absent` without one.
   */
  health?: "healthy" | "no-healthcheck" | "absent";
  /** A probe series; it fails while the container is restarting and for `probeSlow` s after. */
  probe?: boolean;
  probeSlow?: number;
  probeBad?: Span[];
  healthBad?: Span[];
  /** Samples missing in these spans (the docker collector and the probe are silent). */
  holes?: Span[];
  /** The docker collector alone is silent in these spans; the probe keeps answering. */
  dockerHoles?: Span[];
  /** The container is `exited` in these spans. */
  exited?: Span[];
  /** The evaluator does not run in these spans (the process is stopped). */
  evalOff?: Span[];
  /** Extra samples at these times, as a restart of Satlink leaves them. */
  extraAt?: number[];
  /** An incident that another reading opened, at this time, with this signal. */
  preOpenAt?: number;
  preSig?: string;
  /** Leave the restart reading out of what `judge()` is handed: what the rule did before SATL-196. */
  noRestarts?: boolean;
  /** Jittered intervals (default) or a plain 60 s grid with the evaluator 30 s behind. */
  jitter?: boolean;
}

export interface RunResult {
  opens: number;
  resolves: number;
  openT: number[];
  resT: number[];
  /** The end time each RECOVERED would print: the `since` of the `up` verdict, in seconds. */
  resSince: number[];
  /** The signal of each DOWN. */
  sigs: string[];
  /** Evaluations in which the restart reading alone returned `down`, each checked against the samples. */
  restartDowns: number;
}

interface Sm {
  ts: number;
  count: number;
  id: string;
  running: boolean;
  probeOk: boolean;
  exited: boolean;
  healthOk: boolean;
}

function sampleTimes(o: RunOptions, r: () => number): number[] {
  const jit = o.jitter !== false;
  const holes = [...(o.holes ?? []), ...(o.dockerHoles ?? [])];
  const out: number[] = [];
  const extra = [...(o.extraAt ?? [])].sort((a, b) => a - b);
  let t = jit ? r() * 60 : 0;
  for (; t <= o.horizon; t += jit ? 60 * (1 + (r() * 2 - 1) * 0.1) : 60) {
    while (extra.length && extra[0]! < t) {
      const x = extra.shift()!;
      if (!inSpan(x, holes)) out.push(x);
    }
    if (!inSpan(t, holes)) out.push(t);
  }
  return out;
}

const date = (s: number) => new Date(T0 + s * 1000);

/** The independent check of a `down` from the restart reading: K counted rises in W, none before a reset or a RECOVERED. */
function auditRestartDown(all: readonly Sm[], k: number, e: number, resolvedAt: number): void {
  const newest = all[k - 1]!;
  let lastReset = 0;
  for (let i = 1; i < k; i += 1) {
    if (all[i]!.id !== all[i - 1]!.id || all[i]!.count < all[i - 1]!.count) lastReset = i;
  }
  const picks: number[] = [];
  for (let i = Math.max(1, lastReset + 1); i < k; i += 1) {
    const s = all[i]!;
    if (s.count <= all[i - 1]!.count) continue;
    if (s.ts <= resolvedAt || s.ts <= newest.ts - RESTART_W_MS / 1000) continue;
    if (picks.length === 0 || s.ts - picks[picks.length - 1]! >= RESTART_G_MS / 1000)
      picks.push(s.ts);
  }
  if (picks.length < RESTART_K) {
    throw new Error(
      `restarts DOWN at ${e} s with ${picks.length} counted rises, need ${RESTART_K}`,
    );
  }
}

/** One watched subject, the evaluator as `task.ts` runs it, over a timeline. */
export function simulate(tl: Timeline, o: RunOptions): RunResult {
  const r = rng(o.seed);
  const jit = o.jitter !== false;
  const times = sampleTimes(o, r);
  const all: Sm[] = times.map((t) => {
    const exited = inSpan(t, o.exited);
    const running = !exited && tl.running(t);
    return {
      ts: t,
      count: tl.count(t),
      id: tl.id(t),
      running,
      exited,
      probeOk: running && tl.uptime(t) >= (o.probeSlow ?? 3) && !inSpan(t, o.probeBad),
      healthOk: !inSpan(t, o.healthBad),
    };
  });
  // The probe has its own collector: it is not silent when only docker is.
  const probeTimes = o.probe ? sampleTimesProbe(o, r) : [];
  const counts: JudgedSample[] = all.map((s) => ({
    ts: date(s.ts),
    value: s.count,
    labels: { container_id: s.id },
  }));
  const states: JudgedSample[] = all.map((s) => ({
    ts: date(s.ts),
    value: s.exited
      ? CONTAINER_STATE_CODES.exited
      : s.running
        ? CONTAINER_STATE_CODES.running
        : CONTAINER_STATE_CODES.restarting,
    labels: null,
  }));
  const healthCode = (s: Sm) =>
    o.health === "no-healthcheck"
      ? DOCKER_HEALTH_CODES.none
      : s.healthOk
        ? DOCKER_HEALTH_CODES.healthy
        : DOCKER_HEALTH_CODES.unhealthy;
  const healths: JudgedSample[] = all.map((s) => ({
    ts: date(s.ts),
    value: healthCode(s),
    labels: null,
  }));
  const probes: JudgedSample[] = probeTimes.map((t) => {
    const running = !inSpan(t, o.exited) && tl.running(t);
    const ok = running && tl.uptime(t) >= (o.probeSlow ?? 3) && !inSpan(t, o.probeBad);
    return {
      ts: date(t),
      value: ok ? PROBE_STATE_CODES.healthy : PROBE_STATE_CODES.unreachable,
      labels: { cause: "connect-error" },
    };
  });

  const res: RunResult = {
    opens: 0,
    resolves: 0,
    openT: [],
    resT: [],
    resSince: [],
    sigs: [],
    restartDowns: 0,
  };
  let signal: string | null = null;
  let resolvedAt = -Infinity;
  let pre = false;
  let k = 0;
  let kp = 0;
  const withHealth = (o.health ?? (o.state ? "healthy" : "absent")) !== "absent";
  // Newest first, the way the store returns them.
  const newest = (a: readonly JudgedSample[], end: number, n: number) =>
    a.slice(Math.max(0, end - n), end).reverse();

  // Once nothing has changed for longer than the lookback and no incident is open, nothing can: stop.
  const settled =
    Math.max(
      tl.lastChange,
      o.preOpenAt ?? 0,
      ...[o.holes, o.dockerHoles, o.exited, o.evalOff, o.probeBad, o.healthBad].flatMap((sp) =>
        (sp ?? []).map(([, b]) => b),
      ),
      ...(o.extraAt ?? []),
    ) +
    RESTART_LOOKBACK_MS / 1000 +
    300;
  for (
    let e = jit ? r() * 60 : 30;
    e <= o.horizon;
    e += jit ? 60 * (1 + (r() * 2 - 1) * 0.1) : 60
  ) {
    if (signal === null && e > settled && (o.preOpenAt === undefined || pre)) break;
    while (k < all.length && all[k]!.ts <= e) k += 1;
    while (kp < probes.length && probeTimes[kp]! <= e) kp += 1;
    if (inSpan(e, o.evalOff)) continue;
    if (o.preOpenAt !== undefined && !pre && e >= o.preOpenAt) {
      pre = true;
      signal = o.preSig ?? "state";
    }
    const now = date(e);
    const readings: SourceSamples[] = [];
    if (o.probe) readings.push({ source: "probe", samples: newest(probes, kp, SAMPLES_NEEDED) });
    if (withHealth)
      readings.push({ source: "container", samples: newest(healths, k, SAMPLES_NEEDED) });
    if (o.state) readings.push({ source: "state", samples: newest(states, k, SAMPLES_NEEDED) });
    // The bounded read of task.ts: rows at or after now - lookback, at most the cap.
    const from = e - RESTART_LOOKBACK_MS / 1000;
    let lo = k;
    while (lo > 0 && k - lo < RESTART_SAMPLE_CAP && all[lo - 1]!.ts >= from) lo -= 1;
    if (!o.noRestarts)
      readings.push({ source: "restarts", samples: counts.slice(lo, k).reverse() });

    const verdict = judge(readings, now, {
      openSignal: signal,
      resolvedAt: Number.isFinite(resolvedAt) ? date(resolvedAt) : null,
    });
    if (verdict.kind === "down" && signal === null) {
      signal = verdict.source;
      res.opens += 1;
      res.openT.push(e);
      res.sigs.push(signal);
    } else if (verdict.kind === "up" && signal !== null) {
      signal = null;
      resolvedAt = e;
      res.resolves += 1;
      res.resT.push(e);
      res.resSince.push((verdict.since.getTime() - T0) / 1000);
    }
    if (verdict.kind === "down" && verdict.source === "restarts") {
      res.restartDowns += 1;
      auditRestartDown(all, k, e, resolvedAt);
    }
  }
  return res;
}

function sampleTimesProbe(o: RunOptions, r: () => number): number[] {
  const jit = o.jitter !== false;
  const out: number[] = [];
  let t = jit ? r() * 60 : 0;
  for (; t <= o.horizon; t += jit ? 60 * (1 + (r() * 2 - 1) * 0.1) : 60) {
    if (!inSpan(t, o.holes)) out.push(t);
  }
  return out;
}

/** The q-quantile of a list, the way the plan's tables read p5 and p95. */
export const quantile = (a: readonly number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};

/** A summary over `n` seeds, each run by `f(seed)`. */
export function seeds<T>(n: number, first: number, f: (seed: number, i: number) => T): T[] {
  return Array.from({ length: n }, (_, i) => f(first + i, i));
}
export const SEEDS = 100;
