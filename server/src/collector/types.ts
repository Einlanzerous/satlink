import type { SampleInput } from "../store/samples";

/** What the runtime hands a collector for one run. */
export interface CollectContext {
  /**
   * Fires when the run exceeds `timeoutMs` or the process is stopping. A collector
   * must pass it to anything that can block (fetch, a child process). A result that
   * arrives after it fired is discarded, never written.
   */
  signal: AbortSignal;
}

/**
 * Exactly one of the two. There is no third shape: a collector that cannot read its
 * source says so with a reason and writes nothing, because zero is a claim and an
 * unreadable source supports none (docs/design.md).
 */
export type CollectResult = { samples: SampleInput[] } | { unavailable: string };

export interface Collector {
  /** Unique; it is the key of the run history and of the status API. */
  name: string;
  intervalMs: number;
  /** The whole run, collect plus the store write, is bounded by this. */
  timeoutMs: number;
  collect(ctx: CollectContext): Promise<CollectResult>;
}
