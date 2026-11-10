import { describe, expect, test } from "bun:test";
import { createDbWatchdog } from "../../src/lib/db-watchdog";

function harness(pings: Array<boolean | "throw">, threshold = 3) {
  const fired: Array<{ failures: number; elapsedMs: number }> = [];
  let t = 0;
  const queue = [...pings];
  const watchdog = createDbWatchdog({
    ping: async () => {
      const next = queue.shift();
      if (next === "throw") throw new Error("ping rejected");
      return next ?? true;
    },
    threshold,
    onSustainedFailure: (f) => fired.push(f),
    now: () => (t += 1000),
    log: () => {},
  });
  return { watchdog, fired };
}

describe("db watchdog", () => {
  test("fires once when failures reach the threshold, with the streak length", async () => {
    const { watchdog, fired } = harness([false, false, false, false, false]);
    for (let i = 0; i < 5; i++) await watchdog.check();
    expect(fired).toEqual([{ failures: 3, elapsedMs: 2000 }]);
  });

  test("a success resets the streak", async () => {
    const { watchdog, fired } = harness([false, false, true, false, false]);
    for (let i = 0; i < 5; i++) await watchdog.check();
    expect(fired).toEqual([]);
    expect(watchdog.failures).toBe(2);
  });

  test("a recovered outage can fire again", async () => {
    const { watchdog, fired } = harness([false, false, false, true, false, false, false], 3);
    for (let i = 0; i < 7; i++) await watchdog.check();
    expect(fired).toHaveLength(2);
  });

  test("a ping that throws counts as a failure", async () => {
    const { watchdog, fired } = harness(["throw", "throw", "throw"]);
    for (let i = 0; i < 3; i++) expect(await watchdog.check()).toBe(false);
    expect(fired).toHaveLength(1);
  });

  test("never fires while the database keeps answering", async () => {
    const { watchdog, fired } = harness([true, true, true, true]);
    for (let i = 0; i < 4; i++) await watchdog.check();
    expect(fired).toEqual([]);
  });
});
