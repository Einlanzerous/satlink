// A deadline for a promise you do not control.
//
// A postgres-js query issued while the server is unreachable is not rejected, it
// is QUEUED, and the pool retries the connection with growing backoff for the life
// of the process. `await sql`SELECT 1`` then blocks for tens of seconds or
// forever, exactly when a health probe most needs an answer. Every database probe
// in this service goes through here.
//
// The timeout is a resolved sentinel rather than a rejection because "we did not
// find out in time" is not "the query failed", and a Symbol cannot collide with
// any value `work` produces, null included.

export const TIMED_OUT = Symbol("timed-out");
export type TimedOut = typeof TIMED_OUT;

/**
 * Resolve with `work`'s value, or `TIMED_OUT` if `ms` elapses first; reject only
 * if `work` rejects before the deadline. `PromiseLike` because postgres-js and
 * drizzle query builders are lazy and only start when `.then` is called, here.
 * A rejection AFTER the deadline is still handled: every timed-out query
 * eventually rejects, and unhandled it would take the process down.
 */
export function withTimeout<T>(work: PromiseLike<T>, ms: number): Promise<T | TimedOut> {
  return new Promise<T | TimedOut>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(TIMED_OUT);
    }, ms);
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
