// After a RECOVERED, fewer than K new counted restarts open nothing from the restart reading
// (SATL-196). The seeded model of restart-loop-model.ts, 100 seeds per cell, the real judge().
// One test per cell, so each stays far inside the unit tier's per-test timeout.

import { describe, expect, test } from "bun:test";

import { RESTART_G_MS, RESTART_LOOKBACK_MS } from "../../src/alerts/judge";
import {
  SEEDS,
  blip,
  loopCrashes,
  loopOfPeriod,
  one,
  simulate,
  timeline,
  type RunOptions,
} from "./restart-loop-model";

const GAPS = RESTART_LOOKBACK_MS / 60_000; // one crash at each whole minute, 1 to the lookback
const SP = RESTART_G_MS / 1000 + 90; // restarts G + 90 s apart
const D = 3 * SP + 240; // the outage's length: room for 3 such restarts, the last 5 minutes before its end

type Opener = "probe" | "container" | "state" | "restarts";
type Fix = "in place" | "recreate" | "manual start" | "reboot";

describe("the product matrix: the reading that opened the outage x restarts in it x how it ended x one crash", () => {
  const cells: [Opener, number, Fix][] = [];
  for (const opener of ["probe", "container", "state", "restarts"] as const) {
    for (const n of [0, 1, 2, 3]) {
      if (opener === "restarts" && n < 3) continue; // it opens with 3
      for (const fix of ["in place", "recreate", "manual start", "reboot"] as const) {
        cells.push([opener, n, fix]);
      }
    }
  }

  test("52 cells", () => expect(cells).toHaveLength(52));

  for (const [opener, n, fix] of cells) {
    test(`${opener} with ${n} restarts, ended ${fix}: exactly one DOWN and one RECOVERED at every gap`, () => {
      const bad: string[] = [];
      for (let g = 1; g <= GAPS; g += 1) {
        for (let s = 0; s < SEEDS; s += 1) {
          const t0 = 1800;
          const end = t0 + D;
          const fixAt = fix === "reboot" ? end + 384 : end;
          const crashes = [0, 1, 2]
            .slice(0, n)
            .map((i) => end - 300 - i * SP)
            .reverse()
            .map(one);
          const t = fixAt + g * 60;
          // A state outage ends with the container exited for its last 4.5 minutes; the others fail throughout.
          const span: [number, number][] = opener === "state" ? [[end - 270, end]] : [[t0, end]];
          const opts: RunOptions = {
            horizon: t + 2400,
            seed: 30000 + s,
            state: true,
            probe: opener === "probe",
            probeBad: opener === "probe" ? span : undefined,
            healthBad: opener === "container" ? span : undefined,
            exited: opener === "state" ? span : undefined,
            holes: fix === "reboot" ? [[end, fixAt]] : undefined,
          };
          const boot = fix === "reboot" ? [one(fixAt - 0.8), one(fixAt - 0.6)] : [];
          const resets =
            fix === "recreate"
              ? [{ at: fixAt, newId: true }]
              : fix === "manual start"
                ? [{ at: fixAt, newId: false }]
                : fix === "reboot"
                  ? [{ at: fixAt - 1, newId: false }]
                  : [];
          const x = simulate(timeline({ crashes: [...crashes, ...boot, one(t)], resets }), opts);
          if (x.opens !== 1 || x.resolves !== 1)
            bad.push(`gap ${g} seed ${s}: ${x.opens} DOWN ${x.resolves} RECOVERED`);
        }
      }
      expect(bad.slice(0, 5)).toEqual([]);
    });
  }
});

describe("the review's cases", () => {
  // A probed service crash-loops through a dependency outage, the probe opens and resolves, then ONE crash.
  for (const d of [180, 210, 240, 270]) {
    test(`a ${d} s dependency outage, then one crash 3, 5, 7, 9, 12 or 14 minutes after it heals`, () => {
      for (const g of [3, 5, 7, 9, 12, 14]) {
        let second = 0;
        for (let s = 0; s < SEEDS; s += 1) {
          const t = 2400 + d + g * 60;
          const x = simulate(timeline({ crashes: [...loopCrashes(2400, 0, 2400 + d), one(t)] }), {
            horizon: t + 2400,
            seed: 31000 + s,
            state: true,
            probe: true,
          });
          const firstRecovered = x.resT[0] ?? Infinity;
          if (x.openT.some((at, i) => at > firstRecovered && x.sigs[i] === "restarts")) second += 1;
        }
        expect(second).toBe(0);
      }
    });
  }

  test("a probe outage from minute 40 to 46 with restarts at 40 and 44, on a plain 60 s grid: one crash at each minute from 47 to 47 + lookback gives one DOWN (probe) and one RECOVERED", () => {
    const bad: string[] = [];
    for (let m = 47; m <= 47 + GAPS; m += 1) {
      const x = simulate(timeline({ crashes: [one(2410), one(2650), one(m * 60 + 10)] }), {
        horizon: 3 * 3600,
        seed: 1,
        jitter: false,
        state: true,
        probe: true,
        probeBad: [[2400, 2760]],
      });
      if (x.opens !== 1 || x.resolves !== 1 || x.sigs[0] !== "probe")
        bad.push(`minute ${m}: ${JSON.stringify(x.sigs)} ${x.resolves}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("a loop that was fixed does not post again on one crash", () => {
  for (const period of [1, 2, 4, 7]) {
    for (const how of ["in place", "recreate"] as const) {
      test(`a loop of period ${period} min for 60 minutes, fixed ${how}, then ONE more crash at each gap from 1 to the lookback plus 4 minutes`, () => {
        const bad: string[] = [];
        for (let g = 1; g <= GAPS + 4; g += 1) {
          for (let s = 0; s < SEEDS; s += 1) {
            const cr = loopOfPeriod(600, period, 4200);
            const fixAt = how === "recreate" ? cr.at(-1)!.crashT + 60 : cr.at(-1)!.crashT;
            const t = fixAt + g * 60;
            const resets = how === "recreate" ? [{ at: fixAt, newId: true }] : [];
            const x = simulate(timeline({ crashes: [...cr, one(t)], resets }), {
              horizon: t + 2400,
              seed: 11000 + s,
              state: s % 2 === 0,
            });
            // No second DOWN; the crash before RECOVERED leaves exactly one DOWN and one RECOVERED, and so does the crash after it.
            if (x.opens !== 1 || x.resolves !== 1)
              bad.push(`gap ${g} seed ${s}: ${x.opens}/${x.resolves}`);
          }
        }
        expect(bad.slice(0, 5)).toEqual([]);
      });
    }
  }

  // The literal case of the review, on a plain 60 s grid with no jitter.
  for (const how of ["in place", "recreate"] as const) {
    test(`a 1-minute loop whose last crash is at t=25 min, fixed ${how}: one extra crash at each minute from 27 to 75 opens nothing`, () => {
      const cr = loopCrashes(0, 0, 25 * 60 + 1);
      const resets = how === "recreate" ? [{ at: 26 * 60, newId: true }] : [];
      const bad: number[] = [];
      for (let m = 27; m <= 75; m += 1) {
        const x = simulate(timeline({ crashes: [...cr, one(m * 60 + 10)], resets }), {
          horizon: 4 * 3600,
          seed: 1,
          jitter: false,
          state: true,
        });
        if (x.opens !== 1) bad.push(m);
      }
      expect(bad).toEqual([]);
      const ctl = simulate(timeline({ crashes: cr, resets }), {
        horizon: 4 * 3600,
        seed: 1,
        jitter: false,
        state: true,
      });
      expect(ctl.opens).toBe(1);
      expect(ctl.resolves).toBe(1);
    });
  }
});

describe("a loop after a RECOVERED is still caught", () => {
  const fix = 3600 + 900;
  const base = [one(fix - 300), one(fix - 20)]; // a probe outage with 2 restarts in it, ended in place

  for (const j of [1, 2, 3]) {
    test(`${j} more crash(es) G + 90 s apart, 5 minutes after the outage ends: ${j < 3 ? "no second DOWN" : "a second DOWN from the restart reading in every run"}`, () => {
      let second = 0;
      for (let s = 0; s < SEEDS; s += 1) {
        const more = Array.from({ length: j }, (_, i) => one(fix + 300 + i * SP));
        const x = simulate(timeline({ crashes: [...base, ...more] }), {
          horizon: fix + 5400,
          seed: 35000 + s,
          state: true,
          probe: true,
          probeBad: [[3600, fix]],
        });
        if (x.opens > 1 && x.sigs[1] === "restarts") second += 1;
        if (j < 3) expect(x.opens).toBe(1);
      }
      expect(second).toBe(j < 3 ? 0 : SEEDS);
    });
  }

  for (const period of [2, 4, 7]) {
    test(`a steady loop of period ${period} min that starts 5 minutes after the outage ends is opened by the restart reading in every run`, () => {
      for (let s = 0; s < SEEDS; s += 1) {
        const x = simulate(
          timeline({ crashes: [...base, ...loopOfPeriod(fix + 300, period, fix + 300 + 7200)] }),
          {
            horizon: fix + 7200,
            seed: 36000 + s,
            state: true,
            probe: true,
            probeSlow: 0,
            probeBad: [[3600, fix]],
          },
        );
        expect(x.opens).toBe(2);
        expect(x.sigs[1]).toBe("restarts");
      }
    });
  }

  for (const period of [2, 4, 7]) {
    test(`a loop of period ${period} min on a probed service with an unrelated 4-minute probe outage in its first 20 minutes ends every run with an incident open, after at most 2 DOWNs and 1 RECOVERED`, () => {
      for (let s = 0; s < SEEDS; s += 1) {
        const a = 600 + s * 12;
        const x = simulate(timeline({ crashes: loopOfPeriod(600, period, 4 * 3600 + 1) }), {
          horizon: 4 * 3600,
          seed: 34000 + s,
          state: true,
          probe: true,
          probeSlow: 0,
          probeBad: [[a, a + 240]],
        });
        expect(x.opens).toBeGreaterThan(x.resolves);
        expect(x.opens).toBeLessThanOrEqual(2);
        expect(x.resolves).toBeLessThanOrEqual(1);
      }
    });
  }

  test("blip helper sanity: a blip is a crash loop that lasts as long as it is asked to", () => {
    expect(blip(0, 60).length).toBeGreaterThan(5);
  });
});
