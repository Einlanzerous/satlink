import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { coalesced } from "../../src/lib/coalesced";
import { clock } from "../../src/store/types";

const realNow = clock.now;
let t = 1_000_000;
beforeEach(() => {
  t = 1_000_000;
  clock.now = () => new Date(t);
});
afterEach(() => {
  clock.now = realNow;
});

const make = (over: Partial<Parameters<typeof coalesced<string>>[0]> = {}) => {
  const built: string[] = [];
  const get = coalesced<string>({
    ttlMs: 100,
    timeoutMs: 1_000,
    maxEntries: 2,
    build: async (k) => {
      built.push(k);
      await new Promise((r) => setTimeout(r, 5));
      return `${k}#${built.length}`;
    },
    ...over,
  });
  return { get, built };
};

describe("coalesced", () => {
  test("concurrent callers of one key share one build, then the TTL serves it", async () => {
    const { get, built } = make();
    const all = await Promise.all([get("a"), get("a"), get("a")]);
    expect(new Set(all).size).toBe(1);
    expect(built).toEqual(["a"]);
    t += 99;
    await get("a");
    expect(built).toHaveLength(1);
    t += 1;
    await get("a");
    expect(built).toHaveLength(2);
  });

  test("a clock that moved backwards is expired, not a build from the future", async () => {
    const { get, built } = make();
    await get("a");
    t -= 1;
    await get("a");
    expect(built).toHaveLength(2);
  });

  test("the cache holds at most maxEntries builds, the oldest going first", async () => {
    const { get, built } = make({ ttlMs: 10_000 });
    for (const k of ["a", "b", "c"]) await get(k);
    expect(built).toEqual(["a", "b", "c"]);
    await get("c");
    await get("b");
    expect(built).toHaveLength(3);
    // "a" was evicted by "c"
    await get("a");
    expect(built).toEqual(["a", "b", "c", "a"]);
  });

  test("a failed build is not cached and fails every waiter", async () => {
    let fail = true;
    const get = coalesced<string>({
      ttlMs: 100,
      timeoutMs: 1_000,
      maxEntries: 2,
      build: async () => {
        await new Promise((r) => setTimeout(r, 5));
        if (fail) throw new Error("boom");
        return "ok";
      },
    });
    const settled = await Promise.allSettled([get("a"), get("a")]);
    expect(settled.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    fail = false;
    expect(await get("a")).toBe("ok");
  });

  test("a build past the deadline is a rejection, and its slot stays taken until it settles", async () => {
    let starts = 0;
    const get = coalesced<string>({
      ttlMs: 100,
      timeoutMs: 10,
      maxEntries: 2,
      build: async () => {
        starts += 1;
        await new Promise((r) => setTimeout(r, 60));
        return "late";
      },
    });
    expect(get("a")).rejects.toThrow("read timed out");
    expect(get("a")).rejects.toThrow("read timed out");
    await new Promise((r) => setTimeout(r, 20));
    expect(starts).toBe(1);
  });
});
