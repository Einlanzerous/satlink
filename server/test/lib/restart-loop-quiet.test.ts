// Scenarios in which the restart reading opens nothing, and outages with no loop in them, which
// resolve as they did before it (SATL-196). Seeded model, 100 seeds per case, the real judge().

import { describe, expect, test } from "bun:test";

import {
  SEEDS,
  blip,
  one,
  simulate,
  timeline,
  type RunOptions,
  type TimelineSpec,
} from "./restart-loop-model";

type Span = [number, number];
const BOTH = [true, false] as const; // with a container_state series, and with none as in production

describe("scenarios that open nothing from the restart reading", () => {
  const cases: Record<string, () => { spec: TimelineSpec; holes?: Span[] }> = {
    "one crash": () => ({ spec: { crashes: [one(3600)] } }),
    "two crashes 30 minutes apart": () => ({ spec: { crashes: [one(3600), one(5400)] } }),
    "a recreate": () => ({ spec: { crashes: [], resets: [{ at: 3600, newId: true }] } }),
    "a 60 s blip followed by a recreate 10 minutes later": () => ({
      spec: { crashes: blip(3600, 60), resets: [{ at: 4200, newId: true }] },
    }),
    "a count reset under the same container_id": () => ({
      spec: { crashes: [one(3000)], resets: [{ at: 3600, newId: false }] },
    }),
    "a count reset followed by one crash 6 minutes later": () => ({
      spec: { crashes: [one(3960)], resets: [{ at: 3600, newId: false }] },
    }),
    "the host reboot of 2026-12-31: 6.4 minutes of samples missing, then a count from 0 to 4 under the same id":
      () => ({
        spec: { base: 0, crashes: [one(3700), one(3710), one(3725), one(3750)] },
        holes: [[3600, 3986]],
      }),
    "the same with the rise spread over two samples": () => ({
      spec: { base: 0, crashes: [one(3700), one(3710), one(3725), one(4040)] },
      holes: [[3600, 3986]],
    }),
    "the same with a count that was 5 before and 4 after": () => ({
      spec: {
        base: 5,
        crashes: [one(3700), one(3710), one(3725), one(3750)],
        resets: [{ at: 3650, newId: false }],
      },
      holes: [[3600, 3986]],
    }),
    "a healed dependency blip of 60 s": () => ({ spec: { crashes: blip(3600, 60) } }),
    "a healed dependency blip of 120 s": () => ({ spec: { crashes: blip(3600, 120) } }),
    "a healed dependency blip of 180 s": () => ({ spec: { crashes: blip(3600, 180) } }),
    "a healed dependency blip of 240 s": () => ({ spec: { crashes: blip(3600, 240) } }),
  };

  for (const [name, make] of Object.entries(cases)) {
    for (const state of BOTH) {
      test(`${name}, ${state ? "with" : "without"} a state series: no DOWN in any of ${SEEDS} runs`, () => {
        for (let s = 0; s < SEEDS; s += 1) {
          const { spec, holes } = make();
          const x = simulate(timeline(spec), { horizon: 3 * 3600, seed: 6000 + s, state, holes });
          expect(x.opens).toBe(0);
        }
      });
    }
  }

  // The reboot, then ONE crash at each gap of 1 to 20 minutes after the samples return.
  test("the reboot as recorded followed by ONE crash at each gap of 1 to 20 minutes: no DOWN", () => {
    let posts = 0;
    for (let g = 1; g <= 20; g += 1) {
      for (let s = 0; s < SEEDS; s += 1) {
        const x = simulate(
          timeline({
            base: 0,
            crashes: [one(3700), one(3710), one(3725), one(3750), one(3986 + g * 60)],
          }),
          { horizon: 3 * 3600, seed: 6500 + s, holes: [[3600, 3986]], state: s % 2 === 0 },
        );
        posts += x.opens;
      }
    }
    expect(posts).toBe(0);
  });

  for (const len of [60, 120]) {
    test(`a ${len} s blip followed by ONE unrelated restart at each gap of 1 to 20 minutes: no DOWN`, () => {
      let posts = 0;
      for (let g = 1; g <= 20; g += 1) {
        for (let s = 0; s < SEEDS; s += 1) {
          const x = simulate(
            timeline({ crashes: [...blip(3600, len), one(3600 + len + g * 60)] }),
            {
              horizon: 3 * 3600,
              seed: 5000 + s,
              state: s % 2 === 0,
            },
          );
          posts += x.opens;
        }
      }
      expect(posts).toBe(0);
    });
  }
});

/**
 * An incident opened by another reading resolves at the same evaluation with the restart reading as
 * without it, and prints the same end time: that is, `judge()` returns what it returned before.
 */
describe("an outage with no loop in it resolves as it does without the restart reading", () => {
  const OPEN_AT = 600;
  const restartsOnly = (o: RunOptions): RunOptions => ({ ...o, noRestarts: true });
  const cases: Record<string, TimelineSpec> = {
    "a healthy container": { crashes: [] },
    "a container recreated at that moment": { crashes: [], resets: [{ at: OPEN_AT, newId: true }] },
    "a container that restarted once 30 s before": { crashes: [one(OPEN_AT - 30)] },
    "a container that restarted twice in the last 6 minutes": {
      crashes: [one(OPEN_AT - 360), one(OPEN_AT - 30)],
    },
  };

  for (const [name, spec] of Object.entries(cases)) {
    for (const signal of ["probe", "container", "state"]) {
      test(`${name}, incident opened by ${signal}: the same evaluation and the same end time in every run`, () => {
        for (let s = 0; s < SEEDS; s += 1) {
          const o: RunOptions = {
            horizon: 3600,
            seed: 7500 + s,
            state: true,
            preOpenAt: OPEN_AT,
            preSig: signal,
          };
          const withRestarts = simulate(timeline(spec), o);
          const before = simulate(timeline(spec), restartsOnly(o));
          expect(before.resolves).toBe(1);
          expect(withRestarts.resT).toEqual(before.resT);
          // "A test fails if either is later than before": the end time is never later, and here it is equal.
          expect(withRestarts.resSince[0]!).toBeLessThanOrEqual(before.resSince[0]!);
          expect(withRestarts.resSince).toEqual(before.resSince);
        }
      });
    }
  }

  test("after the last case, one further crash opens nothing from the restart reading: its two restarts are older than the RECOVERED", () => {
    for (let s = 0; s < SEEDS; s += 1) {
      for (const g of [1, 2, 3, 5, 8, 13, 20]) {
        const x = simulate(
          timeline({ crashes: [one(OPEN_AT - 360), one(OPEN_AT - 30), one(OPEN_AT + g * 60)] }),
          { horizon: 3600, seed: 7600 + s, state: true, preOpenAt: OPEN_AT, preSig: "probe" },
        );
        expect(x.opens).toBe(0);
        expect(x.resolves).toBe(1);
      }
    }
  });
});

/**
 * A probed service whose container has health `none` resolves on its probe alone today. With the
 * restart reading it must not resolve later, print a later end time or be blocked by a silent
 * docker collector when no restart hold applies.
 */
describe("a probed service whose container has no healthcheck is not delayed by the restart reading", () => {
  const PROBE_BAD: Span[] = [[600, 900]];
  const base = (over: Partial<RunOptions> = {}): RunOptions => ({
    horizon: 3600,
    seed: 0,
    probe: true,
    probeBad: PROBE_BAD,
    health: "no-healthcheck",
    ...over,
  });
  const shapes: Record<string, TimelineSpec> = {
    "no restart at all": { crashes: [] },
    "one restart 30 s before the outage ends": { crashes: [one(870)] },
    "two restarts in the outage": { crashes: [one(700), one(860)] },
  };

  for (const [name, spec] of Object.entries(shapes)) {
    test(`${name}: the RECOVERED is at the same evaluation, with the same end time, in every run`, () => {
      for (let s = 0; s < SEEDS; s += 1) {
        const a = simulate(timeline(spec), base({ seed: 8100 + s }));
        const b = simulate(timeline(spec), base({ seed: 8100 + s, noRestarts: true }));
        expect(b.opens).toBe(1);
        expect(b.resolves).toBe(1);
        expect(a.opens).toBe(1);
        expect(a.resT).toEqual(b.resT);
        expect(a.resSince).toEqual(b.resSince);
      }
    });
  }

  test("a silent docker collector does not block it: docker samples stop before the outage ends, the probe keeps answering", () => {
    for (let s = 0; s < SEEDS; s += 1) {
      const silent = base({ seed: 8200 + s, dockerHoles: [[500, 3600]] });
      const a = simulate(timeline({ crashes: [] }), silent);
      const b = simulate(timeline({ crashes: [] }), { ...silent, noRestarts: true });
      expect(b.resolves).toBe(1);
      expect(a.resT).toEqual(b.resT);
      expect(a.resSince).toEqual(b.resSince);
    }
  });

  test("a hold does apply when the incident is a restart incident: the probe's RECOVERED waits for the loop to go quiet", () => {
    for (let s = 0; s < SEEDS; s += 1) {
      // A crash loop through the outage and a bit beyond: the probe recovers while restarts are in the lookback.
      const spec: TimelineSpec = { crashes: [one(300), one(540), one(780)] };
      const a = simulate(timeline(spec), base({ seed: 8300 + s }));
      const b = simulate(timeline(spec), base({ seed: 8300 + s, noRestarts: true }));
      expect(a.opens).toBe(1);
      expect(b.resolves).toBe(1);
      expect(a.resolves).toBe(1);
      // Held until 10 minutes after the last restart.
      expect(a.resT[0]!).toBeGreaterThan(b.resT[0]!);
      expect(a.resT[0]! - 780).toBeGreaterThanOrEqual(600);
    }
  });
});
