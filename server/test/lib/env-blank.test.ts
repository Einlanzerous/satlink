import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { blankAsDefault, blankAsUnset } from "../../src/lib/env-blank";

describe("blankAsDefault (var has a default)", () => {
  const schema = blankAsDefault(z.coerce.number().int().positive().default(4015));

  test.each([undefined, "", "   "])("%p falls through to the default", (raw) => {
    expect(schema.parse(raw)).toBe(4015);
  });

  test("a real value wins", () => {
    expect(schema.parse("8080")).toBe(8080);
  });

  test("only blank is forgiven: garbage still fails", () => {
    expect(() => schema.parse("abc")).toThrow();
    expect(() => schema.parse("-1")).toThrow();
  });
});

describe("blankAsUnset (optional, no default)", () => {
  const schema = blankAsUnset(z.string().min(1));

  test.each([undefined, "", "  \t"])("%p becomes undefined", (raw) => {
    expect(schema.parse(raw)).toBeUndefined();
  });

  test("a real value passes through", () => {
    expect(schema.parse("x")).toBe("x");
  });
});

describe("required (neither helper)", () => {
  test("a blank fails loudly", () => {
    expect(() => z.url().parse("")).toThrow();
  });
});
