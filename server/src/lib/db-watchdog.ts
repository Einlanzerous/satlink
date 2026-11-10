// Database liveness watchdog: exit on sustained database failure.
//
// Bun resolves a hostname once per process and never again (postgres-js hands the
// name to `net.connect` on every attempt, and the cache is below that, inside Bun).
// When the database container is recreated and its address moves, a long-lived
// process keeps dialling the dead address for ever, while a fresh process connects
// first try. There is no supported flush, so the fix is to exit and let
// `restart: unless-stopped` start a new process (switchyard SWY-267).
//
// The state machine is a pure factory with injected deps, so it is tested without
// timers, a database or a process to kill. `startDbWatchdog` is the real wiring and
// is called only from index.ts: nothing here runs on import.

export type DbWatchdogDeps = {
  /** One bounded probe: true if the database answered. Must not hang. */
  ping: () => Promise<boolean>;
  /** Consecutive failures that count as sustained. */
  threshold: number;
  onSustainedFailure: (failure: { failures: number; elapsedMs: number }) => void;
  now?: () => number;
  log?: (message: string) => void;
};

export type DbWatchdog = {
  check: () => Promise<boolean>;
  readonly failures: number;
};

export function createDbWatchdog(deps: DbWatchdogDeps): DbWatchdog {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.warn(m));
  let failures = 0;
  let firstFailureAt = 0;
  // Latched so reaching the threshold once calls back exactly once, not on every
  // later tick of the same outage.
  let fired = false;

  return {
    get failures() {
      return failures;
    },
    async check() {
      // A ping that throws is a failed ping. Left uncounted, a rejecting ping would
      // keep the streak at zero for the whole outage the watchdog exists for.
      let ok: boolean;
      try {
        ok = await deps.ping();
      } catch (err) {
        log(`[db-watchdog] probe threw, counting it as a failure: ${String(err)}`);
        ok = false;
      }
      const at = now();
      if (ok) {
        if (failures > 0) {
          log(`[db-watchdog] database answered again after ${failures} failed ping(s)`);
        }
        failures = 0;
        firstFailureAt = 0;
        fired = false;
        return true;
      }
      if (failures === 0) firstFailureAt = at;
      failures += 1;
      log(`[db-watchdog] database did not answer (${failures}/${deps.threshold})`);
      if (failures >= deps.threshold && !fired) {
        fired = true;
        deps.onSustainedFailure({ failures, elapsedMs: at - firstFailureAt });
      }
      return false;
    },
  };
}

/**
 * Probe every `intervalMs` and call `onSustainedFailure` after `threshold`
 * consecutive failures. Returns a stop function. A tick that lands while the
 * previous probe is still out is skipped, not stacked: counting two failures for
 * one unanswered moment would shorten the threshold unasked.
 */
export function startDbWatchdog(deps: DbWatchdogDeps & { intervalMs: number }): () => void {
  const watchdog = createDbWatchdog(deps);
  let inflight = false;
  const timer = setInterval(() => {
    if (inflight) return;
    inflight = true;
    void watchdog.check().finally(() => {
      inflight = false;
    });
  }, deps.intervalMs);
  return () => clearInterval(timer);
}
