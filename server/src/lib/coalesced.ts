import { clock } from "../store/types.js";
import { TIMED_OUT, withTimeout } from "./with-timeout.js";

export interface CoalescedOptions<V> {
  /** How long a finished build is served again. */
  ttlMs: number;
  /** How long a caller waits for a build; the queries behind it cannot be cancelled. */
  timeoutMs: number;
  /** The most finished builds kept. The oldest goes first, so memory never depends on the callers. */
  maxEntries: number;
  build: (key: string) => Promise<V>;
}

/**
 * A read-through cache for builds that are expensive and shared by everyone: concurrent callers of
 * one key share one in-flight build, and a finished build is served again for the TTL. A failed or
 * timed-out build is never cached; `withTimeout` cannot cancel its queries, so the slot stays taken
 * until they settle and a hung database costs one build per key, not one per caller. The caller is
 * responsible for only passing keys it has validated: the cache bounds its own size but is not a
 * filter.
 */
export function coalesced<V>(
  opts: CoalescedOptions<V>,
): ((key: string) => Promise<V>) & { size: () => number } {
  const built = new Map<string, { at: number; value: V }>();
  const inflight = new Map<string, Promise<V>>();

  const get = async (key: string): Promise<V> => {
    const hit = built.get(key);
    // A clock that moved backwards counts as expired rather than serving a "future" build.
    const age = hit ? clock.now().getTime() - hit.at : Infinity;
    if (hit && age >= 0 && age < opts.ttlMs) return hit.value;

    let work = inflight.get(key);
    if (!work) {
      const started = clock.now().getTime();
      work = opts
        .build(key)
        .then((value) => {
          // Re-inserting moves the key to the back of the Map's insertion order.
          built.delete(key);
          built.set(key, { at: started, value });
          while (built.size > opts.maxEntries) built.delete(built.keys().next().value!);
          return value;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, work);
    }
    const result = await withTimeout(work, opts.timeoutMs);
    if (result === TIMED_OUT) throw new Error("read timed out");
    return result;
  };
  return Object.assign(get, { size: () => built.size });
}
