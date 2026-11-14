import { expect, test } from "bun:test";
import { STORAGE_RED_FREE_FRACTION, STORAGE_YELLOW_FREE_FRACTION, storageTone } from "../src/index";

const TOTAL = 10_000;
/** A drive of TOTAL bytes with `freeBytes` free. */
const tone = (freeBytes: number) => storageTone(TOTAL - freeBytes, TOTAL);

test("the thresholds are the owner's: 15% free is yellow, 7% free is red", () => {
  expect(STORAGE_YELLOW_FREE_FRACTION).toBe(0.15);
  expect(STORAGE_RED_FREE_FRACTION).toBe(0.07);
});

test("yellow boundary: exactly 15% free is yellow, a byte more is ok", () => {
  expect(tone(1501)).toBe("ok");
  expect(tone(1500)).toBe("yellow");
  expect(tone(1499)).toBe("yellow");
});

test("red boundary: exactly 7% free is red, a byte more is yellow", () => {
  expect(tone(701)).toBe("yellow");
  expect(tone(700)).toBe("red");
  expect(tone(699)).toBe("red");
});

test("the boundaries hold at real sizes, where the ratio is not exact in binary", () => {
  const GIB = 1024 ** 3;
  for (const [pct, name] of [
    [15, "yellow"],
    [7, "red"],
  ] as const) {
    const total = 100 * GIB;
    const free = (total * pct) / 100;
    expect(storageTone(total - free, total)).toBe(name);
    expect(storageTone(total - free + 1, total)).toBe(name);
    expect(storageTone(total - free - 1, total)).toBe(pct === 15 ? "ok" : "yellow");
  }
});

test("full and empty drives", () => {
  expect(storageTone(TOTAL, TOTAL)).toBe("red");
  expect(storageTone(0, TOTAL)).toBe("ok");
});

test("an impossible reading has no colour: it throws instead of guessing", () => {
  expect(() => storageTone(1, 0)).toThrow(RangeError);
  expect(() => storageTone(11, 10)).toThrow(RangeError);
  expect(() => storageTone(-1, 10)).toThrow(RangeError);
  expect(() => storageTone(Number.NaN, 10)).toThrow(RangeError);
});
