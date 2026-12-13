import { describe, expect, test } from "bun:test";
import { MIN_PRS_FOR_SHARE, shareOf } from "../../src/collector/collectors/pr-rounds/shares";

describe("pr-rounds shares", () => {
  test("the minimum is 5", () => {
    expect(MIN_PRS_FOR_SHARE).toBe(5);
  });

  test("no pull requests is no share, never 0%", () => {
    expect(shareOf(0, 0)).toEqual({ n: 0, of: 0, share: null, reason: "no_prs" });
  });

  test("just below the minimum states the counts and no percentage", () => {
    expect(shareOf(2, 4)).toEqual({ n: 2, of: 4, share: null, reason: "too_few_prs" });
  });

  test("at the minimum the share is stated with its denominator", () => {
    expect(shareOf(2, 5)).toEqual({ n: 2, of: 5, share: 0.4, reason: null });
  });

  test("all of them and none of them", () => {
    expect(shareOf(14, 14).share).toBe(1);
    expect(shareOf(0, 14)).toEqual({ n: 0, of: 14, share: 0, reason: null });
  });
});
