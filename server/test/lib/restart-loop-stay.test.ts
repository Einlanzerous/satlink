// An incident that a loop holds open stays open while the loop continues (SATL-196): the one the
// restart reading opened, and the one another reading opened over a running loop. Seeded model, the
// real judge(), 100 runs per cell, option A's figures.

import { describe, expect, test } from "bun:test";

import {
  FOUR_HOURS,
  SEEDS,
  loopOfPeriod,
  one,
  simulate,
  timeline,
  type RunOptions,
} from "./restart-loop-model";

const BOTH = [true, false] as const;
const H = FOUR_HOURS;

describe("an incident the restart reading opened", () => {
  const periods = [1, 4, 5, 6, 7, 7.5];

  for (const period of periods) {
    test(`period ${period} min: no RECOVERED when samples are missing for 3, 5, 8, 15, 35 or 70 minutes`, () => {
      for (const state of BOTH) {
        for (const h of [3, 5, 8, 15, 35, 70]) {
          for (let s = 0; s < SEEDS; s += 1) {
            const a = 7200 + s * 13;
            const x = simulate(timeline({ crashes: loopOfPeriod(600, period, H + 1) }), {
              horizon: H,
              seed: 9000 + s,
              state,
              holes: [[a, a + h * 60]],
            });
            expect(x.resolves).toBe(0);
            expect(x.opens).toBe(1);
          }
        }
      }
    });

    test(`period ${period} min: no RECOVERED when the whole process is stopped for 1, 3, 10 or 35 minutes, late in the loop or before it opens`, () => {
      for (const d of [1, 3, 10, 35]) {
        for (let s = 0; s < SEEDS; s += 1) {
          for (const a of [7200 + s * 17, 600 + s * 15]) {
            const stop: [number, number] = [a, a + d * 60];
            const x = simulate(timeline({ crashes: loopOfPeriod(600, period, H + 1) }), {
              horizon: H,
              seed: 15000 + s,
              state: s % 2 === 0,
              holes: [stop],
              evalOff: [stop],
            });
            // A loop of 7.5 minutes may open late: a stop before it opens can push that past the run, never to two.
            expect(x.opens).toBeLessThanOrEqual(1);
            expect(x.resolves).toBe(0);
            if (period <= 7) expect(x.opens).toBe(1);
          }
        }
      }
    });

    test(`period ${period} min: no RECOVERED when the loop is redeployed unfixed (a new container_id, count 0) at a random moment`, () => {
      for (const state of BOTH) {
        for (let s = 0; s < SEEDS; s += 1) {
          const at = 3600 + ((s * 7.7) % 40) * 60 + s;
          const crashes = [...loopOfPeriod(600, period, at), ...loopOfPeriod(at, period, H + 1)];
          const x = simulate(timeline({ crashes, resets: [{ at, newId: true }] }), {
            horizon: H,
            seed: 8000 + s,
            state,
          });
          expect(x.resolves).toBe(0);
        }
      }
    });
  }

  for (const period of [1, 4, 7]) {
    test(`period ${period} min: the host reboots during it (6.4 minutes missing, count reset, restarts at boot): one DOWN, no RECOVERED`, () => {
      for (let s = 0; s < SEEDS; s += 1) {
        const a = 5400 + s * 11;
        const boot = a + 60;
        const crashes = [
          ...loopOfPeriod(600, period, a),
          one(boot + 20),
          one(boot + 30),
          one(boot + 45),
          ...loopOfPeriod(boot + 60, period, H + 1),
        ];
        const x = simulate(timeline({ crashes, resets: [{ at: boot, newId: false }] }), {
          horizon: H,
          seed: 23000 + s,
          state: s % 2 === 0,
          holes: [[a, a + 386]],
        });
        expect(x.opens).toBe(1);
        expect(x.resolves).toBe(0);
      }
    });

    test(`period ${period} min, with a state series: the container sits exited for 5 minutes, is started by hand (count 0, same id) and loops again: no RECOVERED`, () => {
      for (let s = 0; s < SEEDS; s += 1) {
        const a = 5400 + s * 11;
        const crashes = [...loopOfPeriod(600, period, a), ...loopOfPeriod(a + 300, period, H + 1)];
        const x = simulate(timeline({ crashes, resets: [{ at: a + 300, newId: false }] }), {
          horizon: H,
          seed: 21000 + s,
          state: true,
          exited: [[a, a + 300]],
        });
        expect(x.opens).toBe(1);
        expect(x.resolves).toBe(0);
      }
    });
  }
});

describe("an incident another reading opened over a running loop does not resolve while the loop continues", () => {
  const OPEN = 3600;
  // The loop has run since minute 0; the evaluator's first 50 minutes are not seen, so the incident is the other reading's.
  const over = (o: Partial<RunOptions>): RunOptions => ({
    horizon: H,
    seed: 0,
    preOpenAt: 3000,
    preSig: "state",
    ...o,
  });

  for (const period of [1, 2, 4, 5, 6, 7]) {
    for (const state of BOTH) {
      test(`period ${period} min, ${state ? "with" : "without"} a state series: no RECOVERED in ${SEEDS} runs`, () => {
        for (let s = 0; s < SEEDS; s += 1) {
          const x = simulate(timeline({ crashes: loopOfPeriod(0, period, H + 1) }), {
            ...over({ seed: 2000 + s, state }),
            preOpenAt: OPEN,
          });
          expect(x.resolves).toBe(0);
        }
      });
    }
  }

  for (const period of [1, 2, 3, 4, 5, 6, 7]) {
    test(`period ${period} min: none when the loop is redeployed unfixed at a random moment`, () => {
      for (const state of BOTH) {
        for (let s = 0; s < SEEDS; s += 1) {
          const at = 3600 + ((s * 7.7) % 40) * 60 + s;
          const crashes = [...loopOfPeriod(600, period, at), ...loopOfPeriod(at, period, H + 1)];
          const x = simulate(timeline({ crashes, resets: [{ at, newId: true }] }), {
            ...over({ seed: 8000 + s, state }),
            evalOff: [[0, 3000]],
          });
          expect(x.resolves).toBe(0);
        }
      }
    });

    test(`period ${period} min: none when samples are missing for 3, 5 or 8 minutes`, () => {
      for (const state of BOTH) {
        for (const h of [3, 5, 8]) {
          for (let s = 0; s < SEEDS; s += 1) {
            const a = 3900 + s * 13;
            const x = simulate(timeline({ crashes: loopOfPeriod(0, period, H + 1) }), {
              ...over({ seed: 14000 + s, state }),
              preOpenAt: OPEN,
              holes: [[a, a + h * 60]],
            });
            expect(x.resolves).toBe(0);
          }
        }
      }
    });
  }
});
