import { expect, test } from "bun:test";
import { TIMED_OUT, withTimeout } from "../../src/lib/with-timeout";

test("resolves with the value when work beats the deadline", async () => {
  expect(await withTimeout(Promise.resolve(7), 1000)).toBe(7);
});

test("resolves the sentinel when work never settles", async () => {
  expect(await withTimeout(new Promise<number>(() => {}), 20)).toBe(TIMED_OUT);
});

test("rejects when work rejects before the deadline", async () => {
  await expect(withTimeout(Promise.reject(new Error("x")), 1000)).rejects.toThrow("x");
});

test("a rejection after the deadline is swallowed, not unhandled", async () => {
  let reject!: (e: Error) => void;
  const late = new Promise<number>((_, r) => (reject = r));
  expect(await withTimeout(late, 10)).toBe(TIMED_OUT);
  reject(new Error("late"));
  await Bun.sleep(10);
});
