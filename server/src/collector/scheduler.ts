import type { RunRecord } from "../store/runs";

/** What one run of a task reports. A throw or a timeout is recorded as `error`. */
export type TaskOutcome =
  | { status: "ok"; samplesWritten: number; note?: string }
  | { status: "unavailable"; reason: string };

/** A unit of scheduled work: a collector run or a store-maintenance job. */
export interface Task {
  name: string;
  kind: "collector" | "maintenance";
  intervalMs: number;
  /** Deadline for the whole run. A run that hits it is recorded `error` and its signal fires. */
  timeoutMs: number;
  /**
   * Keep the slot occupied after the deadline until the run actually settles. For a run
   * ending in a store write, which cannot be aborted: freeing the slot would let the next
   * run write concurrently with it. The deadline still records `error` on time.
   */
  holdSlotUntilSettled?: boolean;
  run(signal: AbortSignal): Promise<TaskOutcome>;
}

/** Injectable so tests drive time by hand. */
export interface Timers {
  now(): Date;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: Timers = {
  now: () => new Date(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Ticks drift by up to +-10% of the interval so collectors do not all fire together. */
export const JITTER_FRACTION = 0.1;

export const MAX_TIMER_MS = 2_147_483_647;

export interface TaskStatus {
  name: string;
  kind: Task["kind"];
  intervalMs: number;
  running: boolean;
  /** Ticks that found the previous run still going. Not queued, not in run history. */
  skippedTicks: number;
  lastSkippedAt: Date | null;
}

export interface SchedulerDeps {
  tasks: readonly Task[];
  /** Called once per finished run. A failure here is logged, never propagated. */
  record: (run: RunRecord) => Promise<void>;
  timers?: Timers;
  random?: () => number;
  log?: (message: string) => void;
}

export interface Scheduler {
  start(): void;
  /**
   * Stop scheduling, then wait up to `deadlineMs` for in-flight runs. Runs still
   * going at the deadline are aborted and named in `abandoned`.
   */
  stop(deadlineMs: number): Promise<{ abandoned: string[] }>;
  status(): TaskStatus[];
}

interface Slot {
  task: Task;
  timer: unknown;
  inFlight: Promise<void> | null;
  controller: AbortController | null;
  skippedTicks: number;
  lastSkippedAt: Date | null;
}

const TIMED_OUT = Symbol("timed-out");
const MAX_REASON = 500;

function reasonOf(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const trimmed = text.trim();
  return (trimmed === "" ? "unknown error" : trimmed).slice(0, MAX_REASON);
}

/**
 * Runs each task on its own timer chain. The properties that matter, and why:
 *
 * - Isolation: every run is awaited inside its own try/catch and each task has its
 *   own timer, so one task throwing or hanging touches no other.
 * - No overlap: the next tick is scheduled BEFORE the run starts, and a tick that
 *   finds the previous run in flight is counted as skipped, never queued. A queue
 *   behind a hung source would fire a burst of stale reads when it recovered.
 * - A timeout records `error` and fires the run's AbortSignal. Normally it also frees
 *   the slot: the abandoned promise's eventual result is dropped (tasks check the
 *   signal before they write) and its rejection is handled, so a task that ignores
 *   the signal costs at most one lingering promise per interval, not a crash. A task
 *   that ends in a write (`holdSlotUntilSettled`) keeps the slot until it settles.
 */
export function createScheduler(deps: SchedulerDeps): Scheduler {
  const timers = deps.timers ?? realTimers;
  const random = deps.random ?? Math.random;
  const log = deps.log ?? (() => {});

  const names = new Set<string>();
  for (const t of deps.tasks) {
    if (t.name.trim() === "") throw new Error("a task needs a name");
    if (names.has(t.name)) throw new Error(`duplicate task name: ${t.name}`);
    names.add(t.name);
    for (const field of ["intervalMs", "timeoutMs"] as const) {
      const v = t[field];
      // Over 2^31-1 ms Bun clamps a timer to 1ms, which would be a hot loop.
      if (!(Number.isFinite(v) && v > 0 && v <= MAX_TIMER_MS)) {
        throw new Error(`task ${t.name}: ${field} must be in (0, ${MAX_TIMER_MS}]`);
      }
    }
  }

  const slots: Slot[] = deps.tasks.map((task) => ({
    task,
    timer: null,
    inFlight: null,
    controller: null,
    skippedTicks: 0,
    lastSkippedAt: null,
  }));
  let stopped = true;

  const schedule = (slot: Slot, delayMs: number) => {
    slot.timer = timers.setTimeout(() => tick(slot), delayMs);
  };

  function tick(slot: Slot): void {
    if (stopped) return;
    const { intervalMs } = slot.task;
    schedule(slot, intervalMs * (1 + (random() * 2 - 1) * JITTER_FRACTION));
    if (slot.inFlight) {
      slot.skippedTicks += 1;
      slot.lastSkippedAt = timers.now();
      log(`${slot.task.name}: tick skipped, previous run still in flight`);
      return;
    }
    slot.inFlight = execute(slot).finally(() => {
      slot.inFlight = null;
      slot.controller = null;
    });
  }

  async function execute(slot: Slot): Promise<void> {
    const { task } = slot;
    const startedAt = timers.now();
    const controller = new AbortController();
    slot.controller = controller;

    let timeoutHandle: unknown;
    const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
      timeoutHandle = timers.setTimeout(() => resolve(TIMED_OUT), task.timeoutMs);
    });
    // An async wrapper, so a synchronous throw from run() is a rejection too.
    const work = (async () => task.run(controller.signal))();
    work.catch(() => {}); // an abandoned run may reject later; that must not be unhandled

    let timedOut = false;
    let outcome: TaskOutcome | { status: "error"; reason: string };
    try {
      const raced = await Promise.race([work, deadline]);
      if (raced === TIMED_OUT) {
        timedOut = true;
        const reason = `timed out after ${task.timeoutMs}ms`;
        controller.abort(new Error(reason));
        outcome = { status: "error", reason };
      } else {
        outcome = raced;
      }
    } catch (err) {
      outcome = { status: "error", reason: reasonOf(err) };
    } finally {
      timers.clearTimeout(timeoutHandle);
    }

    const finishedAt = timers.now();
    const base = { collector: task.name, startedAt, finishedAt };
    const run: RunRecord =
      outcome.status === "ok"
        ? {
            ...base,
            status: "ok",
            samplesWritten: outcome.samplesWritten,
            ...(outcome.note ? { reason: outcome.note } : {}),
          }
        : outcome.status === "unavailable"
          ? { ...base, status: "unavailable", reason: outcome.reason }
          : { ...base, status: "error", reason: outcome.reason };
    try {
      await deps.record(run);
    } catch (err) {
      log(`${task.name}: could not record a ${run.status} run: ${reasonOf(err)}`);
    }
    // The deadline already recorded this run; for a write that cannot be aborted, the slot
    // stays held until it truly finishes, so the next run cannot overlap it at the database.
    if (timedOut && task.holdSlotUntilSettled)
      await work.then(
        () => {},
        () => {},
      );
  }

  return {
    start() {
      if (!stopped) throw new Error("scheduler already started");
      stopped = false;
      // The first run lands within one jitter window, so a restart does not make
      // every collector hit its source in the same instant.
      for (const slot of slots) {
        schedule(slot, random() * slot.task.intervalMs * JITTER_FRACTION);
      }
    },

    async stop(deadlineMs) {
      stopped = true;
      for (const slot of slots) {
        if (slot.timer !== null) timers.clearTimeout(slot.timer);
        slot.timer = null;
      }
      const flying = slots.filter((s) => s.inFlight);
      if (flying.length === 0) return { abandoned: [] };

      let deadlineHandle: unknown;
      const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
        deadlineHandle = timers.setTimeout(() => resolve(TIMED_OUT), deadlineMs);
      });
      const settled = Promise.all(flying.map((s) => s.inFlight)).then(() => "settled" as const);
      const winner = await Promise.race([settled, deadline]);
      timers.clearTimeout(deadlineHandle);
      if (winner === "settled") return { abandoned: [] };

      const stuck = flying.filter((s) => s.inFlight);
      for (const s of stuck) s.controller?.abort(new Error("scheduler stopping"));
      return { abandoned: stuck.map((s) => s.task.name) };
    },

    status() {
      return slots.map((s) => ({
        name: s.task.name,
        kind: s.task.kind,
        intervalMs: s.task.intervalMs,
        running: s.inFlight !== null,
        skippedTicks: s.skippedTicks,
        lastSkippedAt: s.lastSkippedAt,
      }));
    },
  };
}
