// Loops are caught (SATL-196). Option A's figures from the plan's results table: a steady loop at
// each period posts exactly one DOWN and no RECOVERED in four hours, inside the table's p5 to p95
// range widened by a minute at each end in at least 90 of 100 runs. Seeded model, the real judge(),
// every case with a `container_state` series and without one (production stores none today).

import { describe, expect, test } from "bun:test";

import {
  FOUR_HOURS,
  SEEDS,
  loopCrashes,
  loopOfPeriod,
  rng,
  simulate,
  timeline,
  variableLoop,
  type Crash,
} from "./restart-loop-model";

const BOTH = [true, false] as const;
const H = FOUR_HOURS;

/** Minutes from the loop's start to the DOWN: the table's p5 to p95, option A. */
const OPENS_WITHIN: Record<number, [number, number]> = {
  0.5: [6.8, 8.1],
  1: [6.2, 7.8],
  2: [9.6, 11.7],
  3: [9.5, 13.0],
  4: [12.3, 13.7],
  5: [15.3, 16.8],
  6: [18.4, 19.8],
  7: [21.3, 22.8],
};

describe("a steady loop posts exactly one DOWN and no RECOVERED in 4 hours", () => {
  for (const [period, [lo, hi]] of Object.entries(OPENS_WITHIN)) {
    for (const state of BOTH) {
      test(`period ${period} min, ${state ? "with" : "without"} a state series`, () => {
        let inside = 0;
        for (let s = 0; s < SEEDS; s += 1) {
          const x = simulate(timeline({ crashes: loopOfPeriod(600, Number(period), H + 1) }), {
            horizon: H,
            seed: 1000 + s,
            state,
          });
          expect(x.opens).toBe(1);
          expect(x.resolves).toBe(0);
          expect(x.sigs).toEqual(["restarts"]);
          const minutes = (x.openT[0]! - 600) / 60;
          if (minutes >= lo - 1 && minutes <= hi + 1) inside += 1;
          // Each of the restart reading's DOWNs was audited inside simulate(): K counted rises in W.
          expect(x.restartDowns).toBeGreaterThan(0);
        }
        expect(inside).toBeGreaterThanOrEqual(90);
      });
    }
  }
});

describe("the seven loops whose period changes", () => {
  const loops: Record<string, (s: number) => Crash[]> = {
    "1 minute for 30 minutes, then 6": () => [
      ...loopCrashes(600, 0, 2400),
      ...loopCrashes(2400, 360, H + 1),
    ],
    "7 minutes for 60 minutes, then 2": () => [
      ...loopCrashes(600, 420, 4200),
      ...loopCrashes(4200, 120, H + 1),
    ],
    "each run drawn from 0 to 7 minutes": (s) => {
      const r = rng(900 + s);
      return variableLoop(600, H + 1, () => r() * 420);
    },
    "4 minutes +/- 30%": (s) => {
      const r = rng(900 + s);
      return variableLoop(600, H + 1, () => 240 * (0.7 + 0.6 * r()));
    },
    "6 minutes +/- 30%": (s) => {
      const r = rng(900 + s);
      return variableLoop(600, H + 1, () => 360 * (0.7 + 0.6 * r()));
    },
    "7 minutes +/- 30%": (s) => {
      const r = rng(900 + s);
      return variableLoop(600, H + 1, () => 420 * (0.7 + 0.6 * r()));
    },
    "7 minutes +/- 10%": (s) => {
      const r = rng(900 + s);
      return variableLoop(600, H + 1, () => 420 * (0.9 + 0.2 * r()));
    },
  };
  for (const [name, make] of Object.entries(loops)) {
    for (const state of BOTH) {
      test(`${name}, ${state ? "with" : "without"} a state series: one DOWN, no RECOVERED, in every run`, () => {
        for (let s = 0; s < SEEDS; s += 1) {
          const x = simulate(timeline({ crashes: make(s) }), {
            horizon: H,
            seed: 19000 + s,
            state,
          });
          expect(x.opens).toBe(1);
          expect(x.resolves).toBe(0);
        }
      });
    }
  }
});

describe("what it does not catch, and the marginal periods", () => {
  for (const period of [9, 10, 12, 14, 15, 16]) {
    for (const state of BOTH) {
      test(`a loop of period ${period} min opens nothing in ${SEEDS} of ${SEEDS} runs, ${state ? "with" : "without"} a state series`, () => {
        for (let s = 0; s < SEEDS; s += 1) {
          const x = simulate(timeline({ crashes: loopOfPeriod(600, period, H + 1) }), {
            horizon: H,
            seed: 1000 + s,
            state,
          });
          expect(x.opens).toBe(0);
        }
      });
    }
  }

  for (const period of [7.5, 8]) {
    test(`period ${period} min is marginal: once open, no RECOVERED while the loop continues`, () => {
      for (const state of BOTH) {
        for (let s = 0; s < SEEDS; s += 1) {
          const x = simulate(timeline({ crashes: loopOfPeriod(600, period, H + 1) }), {
            horizon: H,
            seed: 1000 + s,
            state,
          });
          expect(x.opens).toBeLessThanOrEqual(1);
          expect(x.resolves).toBe(0);
        }
      }
    });
  }
});
