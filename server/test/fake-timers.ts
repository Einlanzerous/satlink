import type { Timers } from "../src/collector/scheduler";

export interface FakeTimers extends Timers {
  /** Delay of every setTimeout ever made, in order. */
  delays: number[];
  /** Move time forward, firing due timers in order and letting promises settle after each. */
  advance(ms: number): Promise<void>;
  pending(): number;
}

// setImmediate runs after the microtask queue drains, so awaiting it lets every
// promise chain the fired timer started run to its next real suspension.
const settle = () => new Promise<void>((r) => setImmediate(r));

export function fakeTimers(startIso = "2026-06-01T00:00:00Z"): FakeTimers {
  let nowMs = new Date(startIso).getTime();
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const delays: number[] = [];

  return {
    delays,
    now: () => new Date(nowMs),
    setTimeout(fn, ms) {
      const id = nextId++;
      delays.push(ms);
      timers.set(id, { at: nowMs + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    pending: () => timers.size,
    async advance(ms) {
      const target = nowMs + ms;
      for (;;) {
        let due: [number, { at: number; fn: () => void }] | null = null;
        for (const entry of timers) {
          if (entry[1].at <= target && (due === null || entry[1].at < due[1].at)) due = entry;
        }
        if (due === null) break;
        timers.delete(due[0]);
        nowMs = Math.max(nowMs, due[1].at);
        due[1].fn();
        await settle();
      }
      nowMs = target;
      await settle();
    },
  };
}

export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
