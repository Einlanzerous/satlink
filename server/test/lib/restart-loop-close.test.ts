// Closing (SATL-196): a loop that was fixed posts exactly one RECOVERED, about Q after its last
// restart, and a hole or a stop during the wait does not lose it. Seeded model, the real judge(),
// option A's figures.

import { describe, expect, test } from "bun:test";

import { SEEDS, loopOfPeriod, one, simulate, timeline } from "./restart-loop-model";

const BOTH = [true, false] as const;
/** Minutes from the last restart (or the recreate) to the RECOVERED: the table's p5 to p95, widened by a minute. */
const WITHIN: [number, number] = [10.6 - 1, 12.6 + 1];

describe("a loop that was fixed", () => {
  for (const period of [1, 4, 7]) {
    for (const how of ["in place", "recreate"] as const) {
      test(`period ${period} min fixed ${how}: exactly one DOWN and one RECOVERED, 10.6-12.6 minutes after the fix in at least 90 of ${SEEDS} runs`, () => {
        for (const state of BOTH) {
          let inside = 0;
          for (let s = 0; s < SEEDS; s += 1) {
            const cr = loopOfPeriod(600, period, 4200);
            const fix = how === "recreate" ? 4200 : cr.at(-1)!.crashT;
            const x = simulate(
              timeline({
                crashes: cr,
                resets: how === "recreate" ? [{ at: 4200, newId: true }] : [],
              }),
              { horizon: 3 * 3600, seed: 7000 + s, state },
            );
            expect(x.opens).toBe(1);
            expect(x.resolves).toBe(1);
            const minutes = (x.resT[0]! - fix) / 60;
            expect(minutes).toBeGreaterThan(0);
            if (minutes >= WITHIN[0] && minutes <= WITHIN[1]) inside += 1;
          }
          expect(inside).toBeGreaterThanOrEqual(90);
        }
      });
    }
  }

  test("a loop ended by a host reboot posts exactly one RECOVERED after the samples return", () => {
    let inside = 0;
    for (let s = 0; s < SEEDS; s += 1) {
      const a = 5400 + s * 11;
      const boot = a + 60;
      const crashes = [...loopOfPeriod(600, 4, a), one(boot + 20), one(boot + 30), one(boot + 45)];
      const x = simulate(timeline({ crashes, resets: [{ at: boot, newId: false }] }), {
        horizon: 3 * 3600,
        seed: 23000 + s,
        state: s % 2 === 0,
        holes: [[a, a + 386]],
      });
      expect(x.opens).toBe(1);
      expect(x.resolves).toBe(1);
      const minutes = (x.resT[0]! - (a + 386)) / 60;
      // Q after the restarts at boot, measured from the return of the samples.
      if (minutes >= 10.5 - 1 && minutes <= 12.4 + 1) inside += 1;
    }
    expect(inside).toBeGreaterThanOrEqual(90);
  });

  for (const period of [1, 7]) {
    for (const how of ["in place", "recreate"] as const) {
      test(`period ${period} min fixed ${how}: samples missing for 3, 5, 8 or 15 minutes starting during the quiet wait still leave one DOWN and one RECOVERED`, () => {
        for (const h of [3, 5, 8, 15]) {
          for (let s = 0; s < SEEDS; s += 1) {
            const cr = loopOfPeriod(600, period, 4200);
            const fix = how === "recreate" ? 4200 : cr.at(-1)!.crashT;
            const a = fix + (s % 12) * 60 + s;
            const x = simulate(
              timeline({
                crashes: cr,
                resets: how === "recreate" ? [{ at: 4200, newId: true }] : [],
              }),
              { horizon: 3 * 3600, seed: 18000 + s, state: s % 2 === 0, holes: [[a, a + h * 60]] },
            );
            expect(x.opens).toBe(1);
            expect(x.resolves).toBe(1);
          }
        }
      });
    }

    test(`period ${period} min fixed in place: the whole process stopped for 1, 3, 10 or 35 minutes during the quiet wait still leaves one DOWN and one RECOVERED`, () => {
      for (const d of [1, 3, 10, 35]) {
        for (let s = 0; s < SEEDS; s += 1) {
          const cr = loopOfPeriod(600, period, 4200);
          const fix = cr.at(-1)!.crashT;
          const a = fix + (s % 10) * 60 + s;
          const stop: [number, number] = [a, a + d * 60];
          const x = simulate(timeline({ crashes: cr }), {
            horizon: 3 * 3600,
            seed: 16000 + s,
            state: s % 2 === 0,
            holes: [stop],
            evalOff: [stop],
          });
          expect(x.opens).toBe(1);
          expect(x.resolves).toBe(1);
        }
      }
    });
  }
});
