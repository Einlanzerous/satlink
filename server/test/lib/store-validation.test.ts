import { expect, test } from "bun:test";
import { insertSamples } from "../../src/store/samples";
import { rollupHour } from "../../src/store/rollup";
import type { Db } from "../../src/store/types";

// A handle that fails loudly if touched: these refusals must happen before any write.
const untouchable = new Proxy({} as Db, {
  get() {
    throw new Error("the database was touched");
  },
});
const ts = new Date("2026-01-01T10:00:00Z");

test.each([
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
  ["-Infinity", Number.NEGATIVE_INFINITY],
])("insertSamples refuses %s before touching the database", async (_name, value) => {
  const ok = { subject: "svc", metric: "m", ts, value: 1 };
  await expect(
    insertSamples(untouchable, [ok, { subject: "svc", metric: "bad", ts, value }]),
  ).rejects.toThrow(/non-finite value for svc\/bad/);
});

test("insertSamples refuses a non-number value (no coercion to 0)", async () => {
  const value = null as unknown as number;
  await expect(
    insertSamples(untouchable, [{ subject: "s", metric: "m", ts, value }]),
  ).rejects.toThrow(/non-finite/);
});

test("insertSamples refuses a value that would overflow an hour's sum, and a negative weight", async () => {
  await expect(
    insertSamples(untouchable, [{ subject: "s", metric: "m", ts, value: 1.7e308 }]),
  ).rejects.toThrow(/out-of-range/);
  await expect(
    insertSamples(untouchable, [{ subject: "s", metric: "requests", ts, value: -1 }]),
  ).rejects.toThrow(/negative weight/);
});

test("insertSamples refuses an invalid timestamp", async () => {
  const bad = { subject: "s", metric: "m", ts: new Date("nope"), value: 1 };
  await expect(insertSamples(untouchable, [bad])).rejects.toThrow(/invalid timestamp/);
});

test("rollupHour refuses an unaligned hour", async () => {
  await expect(rollupHour(untouchable, new Date("2026-01-01T10:30:00Z"))).rejects.toThrow(
    /UTC hour boundary/,
  );
});
