// The restart reading on hand-written samples (SATL-196). Minutes are counted from M0; the samples
// are given oldest first and handed over newest first, as the store returns them. The rule's figures
// are those of the thresholds ruling's option A, which the constants in judge.ts carry.

import { DOCKER_HEALTH_CODES, PROBE_STATE_CODES } from "@satlink/shared";
import { describe, expect, test } from "bun:test";

import {
  RESTART_G_MS,
  RESTART_K,
  RESTART_LOOKBACK_MS,
  RESTART_Q_MS,
  RESTART_SAMPLE_CAP,
  RESTART_W_MS,
  judge,
  judgeRestarts,
  type IncidentContext,
  type JudgedSample,
  type SourceSamples,
} from "../../src/alerts/judge";

const M0 = Date.parse("2026-12-20T12:00:00Z");
const at = (minutes: number) => new Date(M0 + minutes * 60_000);

/** [minute, count, container id], oldest first. */
type Pt = readonly [number, number, string?];
const counts = (pts: readonly Pt[]): JudgedSample[] =>
  pts.map(([m, v, id]) => ({ ts: at(m), value: v, labels: { container_id: id ?? "a" } })).reverse();

/** One sample a minute from `from` to `to` (inclusive), the count stepping up at each listed minute. */
function steady(
  from: number,
  to: number,
  risesAt: readonly number[] = [],
  start = 0,
  id = "a",
): Pt[] {
  const out: Pt[] = [];
  let n = start;
  for (let m = from; m <= to; m += 1) {
    if (risesAt.includes(m)) n += 1;
    out.push([m, n, id]);
  }
  return out;
}

const NONE: IncidentContext = { openSignal: null, resolvedAt: null };
const held = (signal: string): IncidentContext => ({ openSignal: signal, resolvedAt: null });
const kind = (pts: readonly Pt[], now: number, inc: IncidentContext = NONE) =>
  judgeRestarts(counts(pts), at(now), inc).verdict.kind;

describe("constants (option A of the thresholds ruling)", () => {
  test("K 3, G 2.5 min, W 15 min, Q 10 min, a lookback of 2 x W and a bounded read", () => {
    expect(RESTART_K).toBe(3);
    expect(RESTART_G_MS).toBe(150_000);
    expect(RESTART_W_MS).toBe(15 * 60_000);
    expect(RESTART_Q_MS).toBe(10 * 60_000);
    expect(RESTART_LOOKBACK_MS).toBe(2 * RESTART_W_MS);
    expect(RESTART_SAMPLE_CAP).toBe(39);
  });
});

describe("rises, resets and the burst", () => {
  test("three rises a G apart open; the first counted rise is `since`, and N is their growth", () => {
    const v = judgeRestarts(counts(steady(0, 10, [2, 5, 8])), at(10), NONE);
    expect(v.verdict).toEqual({
      kind: "down",
      since: at(2),
      detail: "Container keeps restarting (3 restarts in the last 15 min)",
      source: "restarts",
    });
  });

  test("a count that jumps by 9 in one sample is one rise", () => {
    const pts: Pt[] = [
      [0, 0],
      [1, 0],
      [2, 9],
      [5, 10],
      [8, 11],
      [10, 11],
    ];
    // rises at 2 (by 9), 5 and 8: three rises, N = 9 + 1 + 1.
    const v = judgeRestarts(counts(pts), at(10), NONE).verdict;
    expect(v.kind).toBe("down");
    if (v.kind === "down") expect(v.detail).toContain("11 restarts");
    // Two rises, one of them by 9, are two rises.
    expect(
      kind(
        [
          [0, 0],
          [1, 0],
          [2, 9],
          [6, 10],
          [9, 10],
          [10, 10],
        ],
        10,
      ),
    ).toBe("up");
    expect(
      kind(
        [
          [0, 0],
          [1, 0],
          [2, 9],
          [3, 9],
          [4, 9],
          [5, 9],
        ],
        5,
      ),
    ).toBe("up");
  });

  test("rises closer together than G are counted once", () => {
    // 2 and 3 are one minute apart: counted 2, then 6: two counted rises.
    expect(kind(steady(0, 8, [2, 3, 6]), 8)).not.toBe("down");
    // A third counted rise 2.5 minutes after the first is enough.
    const pts: Pt[] = [
      [0, 0],
      [1, 0],
      [2, 1],
      [3, 2],
      [4.5, 3],
      [9, 4],
      [10, 4],
    ];
    expect(kind(pts, 10)).toBe("down");
    // 2.4 minutes is not.
    const close: Pt[] = [
      [0, 0],
      [1, 0],
      [2, 1],
      [4.4, 2],
      [6, 3],
      [9, 3],
    ];
    expect(kind(close, 9)).not.toBe("down");
  });

  test("a new container_id is a reset, never a rise, also when first seen with a count above 0", () => {
    // Two rises of `a`, then `b` appears with a count of 7: the burst is `b`'s, which has no rise.
    const pts: Pt[] = [
      [0, 0],
      [1, 1],
      [4, 2],
      [6, 7, "b"],
      [7, 7, "b"],
      [10, 7, "b"],
    ];
    expect(kind(pts, 10)).not.toBe("down");
    // Three rises of `b` after its reset open; the ones before the reset are not counted.
    const loop: Pt[] = [
      [0, 0],
      [1, 1],
      [4, 2],
      [6, 7, "b"],
      [7, 8, "b"],
      [10, 9, "b"],
      [13, 10, "b"],
    ];
    const v = judgeRestarts(counts(loop), at(13), NONE).verdict;
    expect(v).toMatchObject({ kind: "down", since: at(7) });
  });

  test("a lower count under the same container_id is a reset", () => {
    const pts: Pt[] = [
      [0, 5],
      [3, 6],
      [6, 7],
      [8, 0],
      [9, 0],
      [10, 0],
    ];
    expect(kind(pts, 10)).not.toBe("down");
    const after: Pt[] = [
      [0, 5],
      [3, 6],
      [6, 0],
      [9, 1],
      [12, 2],
      [15, 3],
    ];
    expect(judgeRestarts(counts(after), at(15), NONE).verdict).toMatchObject({
      kind: "down",
      since: at(9),
    });
  });

  test("a rise first seen after a hole in the samples is placed at the newer sample", () => {
    const pts: Pt[] = [
      [0, 0],
      [1, 1],
      [4, 2],
      [5, 2],
      [13, 7],
      [14, 7],
    ];
    // The count moved by 5 somewhere between minutes 5 and 13: one rise, at 13.
    const v = judgeRestarts(counts(pts), at(14), NONE).verdict;
    expect(v).toMatchObject({ kind: "down", since: at(1) });
    if (v.kind === "down") expect(v.detail).toContain("(7 restarts");
  });

  test("a rise at resolvedAt is outside the burst, one a millisecond later is inside; null cuts nothing", () => {
    const pts = steady(0, 10, [2, 5, 8]);
    const resolvedAt = at(2);
    const cut = (r: Date | null) =>
      judgeRestarts(counts(pts), at(10), { openSignal: null, resolvedAt: r }).verdict.kind;
    expect(cut(null)).toBe("down");
    expect(cut(resolvedAt)).not.toBe("down"); // the rise at minute 2 is the RECOVERED's own moment
    expect(cut(new Date(resolvedAt.getTime() - 1))).toBe("down");
  });

  test("two rises 14 minutes apart are in one burst: there is no quiet cut", () => {
    // Rises at 3, 9 and 17; the newest sample is at 17 and the window is 15 minutes.
    expect(kind(steady(0, 17, [3, 9, 17]), 17)).toBe("down");
  });
});

describe("opening is the only down", () => {
  test("with 2 counted rises in the burst it is not down, whatever else is in the lookback", () => {
    expect(kind(steady(0, 10, [3, 7]), 10)).not.toBe("down");
    expect(kind(steady(0, 10, [3, 7]), 10, held("restarts"))).not.toBe("down");
    expect(kind(steady(0, 10, [3, 7]), 10, held("probe"))).not.toBe("down");
    // Two old rises in the lookback and one new one: the window holds only two.
    expect(kind(steady(0, 40, [3, 7, 39]), 40)).not.toBe("down");
  });

  test("2 counted rises before resolvedAt and 1 after is not down, 3 after is", () => {
    const resolvedAt = at(8);
    const run = (pts: Pt[]) =>
      judgeRestarts(counts(pts), at(20), { openSignal: null, resolvedAt }).verdict.kind;
    expect(run(steady(0, 20, [3, 6, 12]))).not.toBe("down");
    expect(run(steady(0, 20, [3, 6, 10, 13, 16]))).toBe("down");
  });

  test("N is the growth of the rises counted from, not newest minus oldest: a redeploy inside the window", () => {
    // Container `a` went 38 -> 40, then a redeploy: `b` starts at 0 and climbs to 3 inside the window.
    const pts: Pt[] = [
      [0, 38],
      [1, 39],
      [3, 40],
      [5, 0, "b"],
      [7, 1, "b"],
      [10, 2, "b"],
      [13, 3, "b"],
      [14, 3, "b"],
    ];
    const v = judgeRestarts(counts(pts), at(14), NONE).verdict;
    expect(v).toMatchObject({ kind: "down", since: at(7) });
    if (v.kind === "down")
      expect(v.detail).toBe("Container keeps restarting (3 restarts in the last 15 min)");
    // Newest minus oldest would read -35; the rises of `a` before the reset are not counted.
  });

  test("N leaves out rises at or before the RECOVERED and rises older than the window", () => {
    // Rises at 2, 12, 15, 18 (by 1, 1, 1, 4 in the last): resolvedAt is minute 1, the newest sample is 20.
    const pts: Pt[] = [
      [0, 0],
      [2, 1],
      [12, 2],
      [15, 3],
      [18, 7],
      [20, 7],
    ];
    const v = judgeRestarts(counts(pts), at(20), { openSignal: null, resolvedAt: at(1) }).verdict;
    // The window is (5, 20]: rises at 12, 15 and 18 count; the one at 2 is older than W.
    expect(v).toMatchObject({ kind: "down", since: at(12) });
    if (v.kind === "down") expect(v.detail).toContain("(6 restarts");
  });
});

describe("holding does not return down", () => {
  const quiet = steady(0, 30, [2, 6, 10]); // three counted rises; the last at minute 10

  test("no incident: up on 2 fresh samples, unknown otherwise", () => {
    expect(kind(steady(0, 3), 3)).toBe("up");
    expect(kind(steady(0, 3), 6)).toBe("unknown"); // the newest sample is older than 2 minutes
    expect(
      kind(
        [
          [0, 0],
          [4, 0],
        ],
        4,
      ),
    ).toBe("unknown"); // a hole of 4 minutes
    expect(kind([[3, 0]], 3)).toBe("unknown"); // one sample
    expect(
      kind(
        [
          [0, 0],
          [1, 0],
        ],
        3,
      ),
    ).toBe("up"); // exactly 2 minutes old
    expect(
      kind(
        [
          [0, 0],
          [1, 0],
        ],
        3.01,
      ),
    ).toBe("unknown");
  });

  test("no incident: the evidence in the lookback is not looked at", () => {
    expect(kind(steady(0, 12, [2, 6, 10]).slice(0, 8), 7)).toBe("up"); // two rises, fresh
    expect(judgeRestarts(counts(quiet.slice(0, 12)), at(11), NONE).held).toBe(false);
  });

  test("a restart incident (signal `restarts`): unknown while the newest rise is less than Q old", () => {
    // Last rise at 10; at 19.9 it is 9.9 minutes old, at 20 it is Q.
    expect(kind(quiet.slice(0, 20), 19, held("restarts"))).toBe("unknown");
    expect(kind(quiet.slice(0, 21), 20, held("restarts"))).toBe("up");
  });

  test("a restart incident: unknown while a reset is less than Q old", () => {
    const pts: Pt[] = [...steady(0, 12, [2, 6, 10]), [13, 0, "b"], ...steady(14, 22, [], 0, "b")];
    expect(kind(pts, 22, held("restarts"))).toBe("unknown"); // reset at 13, 9 minutes ago
    expect(kind([...pts, [23, 0, "b"]], 23, held("restarts"))).toBe("up");
  });

  test("a restart incident: unknown while the oldest sample in the lookback is less than Q old", () => {
    // Quiet for a long while, but the samples began 9 minutes ago: a hole is not quiet.
    const young = steady(21, 30);
    expect(kind(young, 30, held("restarts"))).toBe("unknown");
    expect(kind(steady(20, 30), 30, held("restarts"))).toBe("up");
  });

  test("an incident that another reading opened over K counted rises in the lookback is held the same way", () => {
    // At minute 18 the window (3, 18] holds two counted rises (6 and 10): not down, held until minute 20.
    expect(kind(quiet.slice(0, 19), 18, held("probe"))).toBe("unknown");
    expect(kind(quiet.slice(0, 21), 20, held("probe"))).toBe("up");
    // The rises count without regard to resolvedAt.
    const v = judgeRestarts(counts(quiet.slice(0, 19)), at(18), {
      openSignal: "probe",
      resolvedAt: at(12),
    });
    expect(v.verdict.kind).toBe("unknown");
    expect(v.held).toBe(true);
  });

  test("an incident that is not a restart incident: up on 2 fresh samples", () => {
    expect(kind(steady(0, 12, [3, 7]), 12, held("probe"))).toBe("up");
    expect(kind(steady(0, 12, [3, 7]), 12, held("container"))).toBe("up");
  });

  test("a held reading is up with the older of the 2 newest samples as `since`", () => {
    const v = judgeRestarts(counts(quiet.slice(0, 22)), at(21), held("restarts")).verdict;
    expect(v).toEqual({ kind: "up", since: at(20) });
  });
});

describe("absence is not zero", () => {
  test("nothing inside the lookback: no say, except over the incident this reading opened", () => {
    expect(judgeRestarts([], at(0), NONE)).toEqual({ verdict: { kind: "unknown" }, held: false });
    expect(judgeRestarts([], at(0), held("probe")).held).toBe(false);
    expect(judgeRestarts([], at(0), held("restarts"))).toEqual({
      verdict: { kind: "unknown" },
      held: true,
    });
  });

  test("both sides of the lookback edge", () => {
    const sample = (m: number) => counts([[m, 0]]);
    // A sample exactly 30 minutes old is inside; one a millisecond older is not.
    const edge = new Date(at(30).getTime());
    const inside = judgeRestarts(sample(0), edge, held("restarts"));
    const outside = judgeRestarts(sample(0), new Date(edge.getTime() + 1), held("restarts"));
    // Inside it is a sample that is stale (unknown, held); outside it is nothing at all (unknown, held).
    expect(inside.held && outside.held).toBe(true);
    // The difference shows when the reading has an opinion: two fresh samples at the edge are up.
    const two = counts([
      [0, 0],
      [0.5, 0],
    ]);
    expect(judgeRestarts(two, at(0.5), NONE).verdict.kind).toBe("up");
    // A rise exactly at the edge is in the lookback: three of them 2.5 minutes apart, newest sample fresh.
    const lookbackRise: Pt[] = [
      [0, 0],
      [1, 1],
      [4, 2],
      [7, 3],
      [8, 3],
    ];
    expect(kind(lookbackRise, 8)).toBe("down");
    expect(judgeRestarts(counts(lookbackRise), at(8), NONE).verdict.kind).toBe("down");
    // At 31 minutes the first sample has left the lookback: the rises at 1, 4 and 7 are older than W anyway.
    expect(kind(lookbackRise, 31)).toBe("unknown");
  });

  test("a series whose newest sample is older than 2 minutes is unknown", () => {
    expect(kind(steady(0, 10, [2, 5, 8]), 12.1)).toBe("unknown");
    expect(kind(steady(0, 10, [2, 5, 8]), 12)).toBe("down");
  });

  test("a missing count is never read as 0: a count of 0 is a measurement, an empty series is not", () => {
    // A container at 0 after 5: a reset, not 5 restarts gone.
    expect(
      kind(
        [
          [0, 5],
          [1, 0],
          [2, 0],
        ],
        2,
      ),
    ).toBe("up");
    // An empty series with a restart incident open is unknown, so it cannot resolve.
    const r: SourceSamples[] = [
      {
        source: "container",
        samples: [
          { ts: at(0), value: DOCKER_HEALTH_CODES.healthy, labels: null },
          { ts: at(-1), value: DOCKER_HEALTH_CODES.healthy, labels: null },
        ],
      },
      { source: "restarts", samples: [] },
    ];
    expect(judge(r, at(0), NONE).kind).toBe("up");
    expect(judge(r, at(0), held("restarts")).kind).toBe("unknown");
    expect(judge(r, at(0), held("probe")).kind).toBe("up");
  });
});

/** A probed service: its probe is healthy or not, its container has no healthcheck (`none`). */
describe("a service whose container has no healthcheck keeps the RECOVERED it has today", () => {
  const probe = (states: readonly number[], from = 0): JudgedSample[] =>
    states.map((value, i) => ({ ts: at(from + i), value, labels: null })).reverse();
  const none = (from: number, to: number): JudgedSample[] =>
    Array.from({ length: to - from + 1 }, (_, i) => ({
      ts: at(from + i),
      value: DOCKER_HEALTH_CODES.none,
      labels: null,
    })).reverse();
  const P = PROBE_STATE_CODES;

  test("the end time is the probe's, not one docker tick later, whatever the count's sample times", () => {
    // The probe is healthy at minutes 3 and 4; the count is sampled 40 s later than the probe.
    const p = probe([P.unreachable, P.unreachable, P.unreachable, P.healthy, P.healthy]);
    const docker = counts(Array.from({ length: 5 }, (_, i) => [i + 0.67, 0] as Pt));
    const base: SourceSamples[] = [
      { source: "probe", samples: p },
      { source: "container", samples: none(0, 4) },
    ];
    const withCounts: SourceSamples[] = [...base, { source: "restarts", samples: docker }];
    const now = at(4.9);
    const today = judge(base, now, held("probe"));
    const now2 = judge(withCounts, now, held("probe"));
    expect(today).toEqual({ kind: "up", since: at(3) });
    expect(now2).toEqual(today);
  });

  test("a silent docker collector does not block it: a stale count leaves the probe's verdict alone", () => {
    const p = probe([P.unreachable, P.unreachable, P.unreachable, P.healthy, P.healthy]);
    const old = counts([
      [-20, 0],
      [-19, 0],
      [-18, 0],
    ]);
    const base: SourceSamples[] = [
      { source: "probe", samples: p },
      { source: "container", samples: none(0, 4) },
    ];
    const withCounts: SourceSamples[] = [...base, { source: "restarts", samples: old }];
    expect(judge(withCounts, at(4), held("probe"))).toEqual(judge(base, at(4), held("probe")));
    expect(judge(withCounts, at(4), held("probe")).kind).toBe("up");
  });

  test("a hold does apply: three restarts in the lookback keep a probe incident open past the probe's recovery", () => {
    const p = probe(
      [P.unreachable, P.unreachable, P.unreachable, P.healthy, P.healthy, P.healthy],
      13,
    );
    const docker = counts(steady(0, 18, [2, 6, 10]));
    const r: SourceSamples[] = [
      { source: "probe", samples: p },
      { source: "restarts", samples: docker },
    ];
    expect(judge(r, at(18), held("probe")).kind).toBe("unknown");
    expect(judge(r, at(18), NONE).kind).toBe("up");
  });

  test("a container-only service with no healthcheck is judged on its restarts alone", () => {
    const r = (pts: Pt[], now: number, inc: IncidentContext) =>
      judge(
        [
          { source: "container", samples: none(0, now) },
          { source: "restarts", samples: counts(pts) },
        ],
        at(now),
        inc,
      );
    expect(r(steady(0, 10, [2, 5, 8]), 10, NONE).kind).toBe("down");
    // `none` does not apply, so nothing else is up: quiet and fresh, the restarts reading is the verdict.
    expect(r(steady(0, 30, [2, 5, 8]), 30, held("restarts")).kind).toBe("up");
  });
});

describe("`starting` has no rule of its own", () => {
  test("a health of `starting` for 30 minutes with no restart opens nothing, at any evaluation", () => {
    const starting = (upTo: number): JudgedSample[] =>
      Array.from({ length: upTo + 1 }, (_, m) => ({
        ts: at(m),
        value: DOCKER_HEALTH_CODES.starting,
        labels: null,
      })).reverse();
    for (let m = 3; m <= 30; m += 1) {
      const all = starting(m).slice(0, 3);
      const v = judge(
        [
          { source: "container", samples: all },
          { source: "restarts", samples: counts(steady(Math.max(0, m - 29), m)) },
        ],
        at(m),
        NONE,
      );
      expect(v.kind).toBe("unknown");
    }
  });
});
