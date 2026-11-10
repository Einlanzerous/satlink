import { describe, expect, test } from "bun:test";
import { summarizeAhead } from "../../src/ledger";

const NOW = 1_800_000_000;

describe("summarizeAhead", () => {
  test("equal: comparable, not ahead", () => {
    expect(
      summarizeAhead([{ comparable: true, releasesAhead: 0, aheadSinceTs: null }], NOW),
    ).toEqual({ ahead: 0, comparable: 1, oldestAgeS: null });
  });
  test("dev ahead: counted, aged from when it was first seen", () => {
    expect(
      summarizeAhead([{ comparable: true, releasesAhead: 2, aheadSinceTs: NOW - 86_400 }], NOW),
    ).toEqual({ ahead: 1, comparable: 1, oldestAgeS: 86_400 });
  });
  test("dev behind is zero releases ahead: comparable, not counted", () => {
    expect(
      summarizeAhead([{ comparable: true, releasesAhead: 0, aheadSinceTs: null }], NOW).ahead,
    ).toBe(0);
  });
  test("an unobserved environment is not comparable and never counted ahead", () => {
    expect(
      summarizeAhead([{ comparable: false, releasesAhead: 3, aheadSinceTs: NOW - 10 }], NOW),
    ).toEqual({ ahead: 0, comparable: 0, oldestAgeS: null });
  });
  test("the oldest of several ahead services sets the age", () => {
    const r = summarizeAhead(
      [
        { comparable: true, releasesAhead: 1, aheadSinceTs: NOW - 100 },
        { comparable: true, releasesAhead: 1, aheadSinceTs: NOW - 500 },
        { comparable: true, releasesAhead: 0, aheadSinceTs: null },
      ],
      NOW,
    );
    expect(r).toEqual({ ahead: 2, comparable: 3, oldestAgeS: 500 });
  });
  test("ahead with no date is counted but has no age; a future date is age zero", () => {
    expect(
      summarizeAhead([{ comparable: true, releasesAhead: 1, aheadSinceTs: null }], NOW),
    ).toEqual({ ahead: 1, comparable: 1, oldestAgeS: null });
    expect(
      summarizeAhead([{ comparable: true, releasesAhead: 1, aheadSinceTs: NOW + 60 }], NOW)
        .oldestAgeS,
    ).toBe(0);
  });
  test("no services is zero of zero", () => {
    expect(summarizeAhead([], NOW)).toEqual({ ahead: 0, comparable: 0, oldestAgeS: null });
  });
});
