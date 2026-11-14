import { describe, expect, test } from "vitest";
import { formatTick, formatTime12 } from "../src/lib/format";

// Local-time constructors, so the cases hold in any TZ the runner has.
const at = (h: number, m = 0, day = 10) => new Date(2026, 10, day, h, m).toISOString();
const now = new Date(2026, 10, 10, 15, 0);

describe("formatTick", () => {
  test.each([
    [0, "12a"],
    [1, "1a"],
    [2, "2a"],
    [8, "8a"],
    [11, "11a"],
    [12, "12p"],
    [13, "1p"],
    [14, "2p"],
    [20, "8p"],
    [23, "11p"],
  ])("hour %i reads %s", (h, text) => {
    expect(formatTick(at(h))).toBe(text);
  });

  test("an hour off the whole hour keeps its minutes", () => {
    expect(formatTick(at(0, 30))).toBe("12:30a");
    expect(formatTick(at(14, 30))).toBe("2:30p");
  });

  test("an unreadable timestamp is empty, never NaN", () => {
    expect(formatTick("nope")).toBe("");
  });
});

describe("formatTime12", () => {
  test("midnight and noon", () => {
    expect(formatTime12(at(0), now)).toBe("12:00 am");
    expect(formatTime12(at(12, 5), now)).toBe("12:05 pm");
  });
  test("afternoon and morning", () => {
    expect(formatTime12(at(14, 3), now)).toBe("2:03 pm");
    expect(formatTime12(at(9, 41), now)).toBe("9:41 am");
  });
  test("another day carries the date", () => {
    expect(formatTime12(at(23, 59, 9), now)).toBe("9 Nov 11:59 pm");
  });
  test("an unreadable timestamp keeps the existing wording", () => {
    expect(formatTime12("nope", now)).toBe("an unknown time");
  });
});
