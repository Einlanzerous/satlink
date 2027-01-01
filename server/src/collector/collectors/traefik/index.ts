import type { Env } from "../../../env";
import { clock, DAY_MS, floorToHour, WRITE_HORIZON_DAYS, type Db } from "../../../store/types";
import type { SampleInput } from "../../../store/samples";
import type { Collector } from "../../types";
import {
  COMPLETE_LAG_MS,
  MINUTE_MS,
  rollupChunk,
  SourceUnreadable,
  type RollupState,
} from "./rollup";
import { dbRollupStore, type RollupStore } from "./state";

export const TRAEFIK_COLLECTOR = "traefik-rollup";
export const TRAEFIK_INTERVAL_MS = 60_000;
/** The chunk's own time budget is well inside this; it is a ceiling, not a target. */
export const TRAEFIK_TIMEOUT_MS = 50_000;
/**
 * How old the newest sample of a healthy collector can be before the next run replaces it, beyond
 * its own interval: a minute is written only once it is complete (`COMPLETE_LAG_MS` past its end),
 * and it is stamped with its start, so the newest sample is never fresher than the lag plus up to
 * one minute of flooring.
 */
export const TRAEFIK_SAMPLE_LAG_MS = COMPLETE_LAG_MS + MINUTE_MS;
/** The collector's own series: how far behind the log it is. Not a router. */
export const LAG_SUBJECT = "collector:traefik-rollup";
export const LAG_METRIC = "lag_seconds";

export interface TraefikOptions {
  path: string | undefined;
  rotatedPath?: string | undefined;
  store: RollupStore;
  log?: (line: string) => void;
  maxScanBytes?: number;
  maxParseBytes?: number;
  maxRunMs?: number;
}

/**
 * The Traefik access-log rollup (SATL-21, docs/collectors/traefik.md). Each run reads one
 * bounded chunk from the saved position and returns the samples of every complete minute in
 * it. The position is NOT saved by the run that produced the samples: collect() cannot know
 * the store write succeeded. It is held, and committed at the start of the next run once
 * the run history shows that write ended ok; if it did not, the chunk is simply read again
 * (a repeated sample is ignored by the store, so a re-read can neither double count nor lose).
 */
export function traefikCollector(opts: TraefikOptions): Collector {
  const log = opts.log ?? (() => {});
  // `wrote` is false for a chunk that advanced without producing samples (nothing but malformed
  // lines), which has no write to confirm.
  let pending: { state: RollupState; at: Date; wrote: boolean } | null = null;
  return {
    name: TRAEFIK_COLLECTOR,
    intervalMs: TRAEFIK_INTERVAL_MS,
    timeoutMs: TRAEFIK_TIMEOUT_MS,
    async collect({ signal }) {
      if (!opts.path) return { unavailable: "TRAEFIK_ACCESS_LOG_PATH is not set" };
      let state = await opts.store.load();
      if (pending) {
        if (!pending.wrote || (await opts.store.wroteSince(pending.at))) {
          await opts.store.save(pending.state);
          state = pending.state;
        }
        pending = null;
      }
      const now = clock.now();
      let chunk;
      try {
        chunk = await rollupChunk({
          path: opts.path,
          rotatedPath: opts.rotatedPath ?? `${opts.path}.1`,
          state,
          nowMs: now.getTime(),
          horizonMs: floorToHour(new Date(now.getTime() - WRITE_HORIZON_DAYS * DAY_MS)).getTime(),
          maxScanBytes: opts.maxScanBytes ?? 256 * 1024 * 1024,
          maxParseBytes: opts.maxParseBytes ?? 8 * 1024 * 1024,
          maxRunMs: opts.maxRunMs ?? 30_000,
          signal,
        });
      } catch (e) {
        if (e instanceof SourceUnreadable) return { unavailable: e.message };
        throw e;
      }
      const s = chunk.stats;
      // Counts only: a line's path, address or user agent never reaches a log.
      log(
        `read ${s.linesRead} lines, skipped ${s.skippedOlder} older than the horizon, ` +
          `${s.malformed} malformed, ${s.unrouted} unrouted, ${s.late} late, ` +
          `${s.oversizedName} oversized router names, ${s.minutesEmitted} minutes emitted, ` +
          `${s.routerOverflow} dropped for the router cap, ${s.idleGaps} idle gaps` +
          `${s.rotatedRead ? ", rotated file read" : ""}${s.segmentsLost > 0 ? `, ROTATED FILE LOST (${s.segmentsLost})` : ""}` +
          `${s.atEof ? "" : ", more to read"}`,
      );
      const samples: SampleInput[] = chunk.samples;
      if (chunk.lagSeconds !== null) {
        // Also what keeps a quiet tick from being an empty (error) run.
        samples.push({
          subject: LAG_SUBJECT,
          metric: LAG_METRIC,
          ts: new Date(Math.floor(now.getTime() / 60_000) * 60_000),
          value: chunk.lagSeconds,
        });
      }
      if (samples.length === 0) {
        // Nothing usable yet, but the lines read are consumed: carry on past them, or a long
        // run of malformed lines would hold the position for ever.
        if (s.linesRead > 0) pending = { state: chunk.next, at: now, wrote: false };
        return { unavailable: "no usable lines in this chunk yet" };
      }
      pending = { state: chunk.next, at: now, wrote: true };
      return { samples };
    },
  };
}

/** Registered even without config: the collector then reports why it cannot run. */
export function createTraefikCollector(deps: { env: Env; db: Db }): Collector {
  return traefikCollector({
    path: deps.env.TRAEFIK_ACCESS_LOG_PATH,
    rotatedPath: deps.env.TRAEFIK_ACCESS_LOG_ROTATED_PATH,
    store: dbRollupStore(deps.db, TRAEFIK_COLLECTOR, clock.now),
    log: (m) => console.log(`[traefik-rollup] ${m}`),
  });
}
