import { stat } from "node:fs/promises";
import type { SampleInput } from "../../../store/samples";
import { METRIC } from "../../../store/types";
import { parseLine, quickLineTime } from "./parse";
import { HEAD_BYTES, readHead, readLines, sha1 } from "./reader";

export const MINUTE_MS = 60_000;
/** A minute is complete once the log has been read this far past its end (docs/collectors/traefik.md). */
export const COMPLETE_LAG_MS = 2 * MINUTE_MS;
/** Emitted per run at most, so an idle gap or a backfill cannot build a million-sample batch. */
export const MAX_MINUTES_PER_RUN = 1440;

/** Where a reader stopped: the file (by inode, and by its first bytes since a rename or gzip
 * changes the inode) and the byte after the last line it counted. */
export interface Position {
  inode: number;
  offset: number;
  headLen: number;
  headSha1: string;
}

export interface RollupState {
  pos: Position;
  /** Start (epoch ms) of the newest minute already emitted. */
  lastCompleteMinute: number | null;
  /** Routers seen in an emitted minute: only these get an explicit zero. */
  routers: string[];
}

export interface ChunkInput {
  path: string;
  /** The newest rotation, `<path>.1` unless configured. */
  rotatedPath: string;
  state: RollupState | null;
  nowMs: number;
  /** Lines older than this are skipped unparsed: the store would refuse their samples. */
  horizonMs: number;
  maxScanBytes: number;
  maxParseBytes: number;
  maxRunMs: number;
  signal: AbortSignal;
}

export interface ChunkStats {
  linesRead: number;
  skippedOlder: number;
  malformed: number;
  unrouted: number;
  oversizedName: number;
  late: number;
  minutesEmitted: number;
  rotatedRead: boolean;
  /** The old file could not be found, so a rotation's unread tail is gone. */
  rotatedLost: boolean;
  atEof: boolean;
}

export interface ChunkResult {
  samples: SampleInput[];
  next: RollupState;
  stats: ChunkStats;
  /** Seconds from the end of the newest emitted minute to now: how far behind the log we are. */
  lagSeconds: number | null;
}

/** The log cannot be read; the run is `unavailable` and nothing advances. */
export class SourceUnreadable extends Error {}

interface Segment {
  path: string;
  gz: boolean;
  inode: number;
  /** A rotated file will not grow, so its unterminated tail is a whole line. */
  finished: boolean;
  start: number;
  limit: number;
  head: Buffer;
}

interface Cell {
  n: number;
  e5xx: number;
  ws: number;
  durations: number[];
}

interface Bucket {
  routers: Map<string, Cell>;
  /** Where its first line sits: if it is still open at the end of the run, the next run
   * resumes here so the minute is rebuilt whole. */
  at: { seg: number; offset: number };
}

const floorMinute = (ms: number) => ms - (((ms % MINUTE_MS) + MINUTE_MS) % MINUTE_MS);

async function statFile(path: string) {
  try {
    const st = await stat(path);
    return st.isFile() ? st : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new SourceUnreadable(`cannot stat ${(e as NodeJS.ErrnoException).code ?? "access log"}`);
  }
}

const headMatches = (head: Buffer, pos: Position) =>
  head.length >= pos.headLen && sha1(head.subarray(0, pos.headLen)) === pos.headSha1;

function positionAt(seg: Segment, offset: number): Position {
  const headLen = Math.min(HEAD_BYTES, offset);
  return { inode: seg.inode, offset, headLen, headSha1: sha1(seg.head.subarray(0, headLen)) };
}

/** The file the saved position points into, once it has been renamed (and maybe gzipped).
 * Matched by inode when it is still plain, and by its first bytes always: a gzip has a new
 * inode, and an unrelated older rotation must never be read as ours. */
async function findRotated(input: ChunkInput, pos: Position): Promise<Segment | null> {
  const candidates = [input.rotatedPath, `${input.rotatedPath}.gz`, `${input.path}.2.gz`].filter(
    (p, i, all) => all.indexOf(p) === i,
  );
  for (const path of candidates) {
    const st = await statFile(path);
    if (!st) continue;
    const gz = path.endsWith(".gz");
    if (!gz && (st.ino !== pos.inode || st.size < pos.offset)) continue;
    let head: Buffer;
    try {
      head = await readHead(path, gz);
    } catch {
      continue; // half-written gzip: not ours to read yet
    }
    if (!headMatches(head, pos)) continue;
    return {
      path,
      gz,
      inode: pos.inode,
      finished: true,
      start: pos.offset,
      limit: gz ? Infinity : st.size,
      head,
    };
  }
  return null;
}

async function planSegments(input: ChunkInput): Promise<{ segments: Segment[]; lost: boolean }> {
  const st = await statFile(input.path);
  if (!st) throw new SourceUnreadable("access log not found (is the volume mounted?)");
  let head: Buffer;
  try {
    head = await readHead(input.path, false);
  } catch (e) {
    throw new SourceUnreadable(`cannot read access log (${(e as NodeJS.ErrnoException).code})`);
  }
  const live = (start: number): Segment => ({
    path: input.path,
    gz: false,
    inode: st.ino,
    finished: false,
    start,
    limit: st.size,
    head,
  });
  const pos = input.state?.pos;
  if (!pos) return { segments: [live(0)], lost: false };
  if (st.ino === pos.inode && st.size >= pos.offset && headMatches(head, pos)) {
    return { segments: [live(pos.offset)], lost: false };
  }
  // A different file is at the path. Nothing was consumed from the old one at offset 0.
  if (pos.offset === 0) return { segments: [live(0)], lost: false };
  const old = await findRotated(input, pos);
  return { segments: old ? [old, live(0)] : [live(0)], lost: old === null };
}

/** Nearest-rank percentile of an ascending array. */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

/**
 * Reads one bounded chunk of the log from the saved position and turns every COMPLETE
 * minute in it into samples. Pure with respect to the store: it returns the next state and
 * the caller commits it only once the samples are written.
 */
export async function rollupChunk(input: ChunkInput): Promise<ChunkResult> {
  const { segments, lost } = await planSegments(input);
  const prev = input.state;
  const known = new Set(prev?.routers ?? []);
  const lastComplete = prev?.lastCompleteMinute ?? null;
  const stats: ChunkStats = {
    linesRead: 0,
    skippedOlder: 0,
    malformed: 0,
    unrouted: 0,
    oversizedName: 0,
    late: 0,
    minutesEmitted: 0,
    rotatedRead: segments.length > 1,
    rotatedLost: lost,
    atEof: false,
  };

  const buckets = new Map<number, Bucket>();
  const firstSeen = new Map<string, number>(); // routers not in `known`, by first minute
  let watermark = -Infinity; // newest log time read, skipped lines included
  let firstOpen: number | null = null;
  let scanned = 0;
  let parsed = 0;
  const startedAt = performance.now();
  // A position is hashed from the file head, so it is built once at the end, not per line.
  let end = { seg: 0, offset: segments[0]!.start };
  let budgetHit = false;

  // The soft budget only stops a run once a minute can complete, or a flood inside one
  // minute would make every run re-read the same chunk and never advance.
  const mayStop = () =>
    buckets.size === 0 ||
    floorMinute(watermark - COMPLETE_LAG_MS) >=
      (lastComplete !== null ? lastComplete + MINUTE_MS : firstOpen!);

  scan: for (let si = 0; si < segments.length; si++) {
    const seg = segments[si]!;
    end = { seg: si, offset: seg.start };
    let n = 0;
    for await (const line of readLines(seg.path, seg.gz, seg.start, seg.limit)) {
      if (!line.terminated && !seg.finished) break; // a line still being written
      if ((++n & 1023) === 0) input.signal.throwIfAborted();
      if (
        (scanned >= input.maxScanBytes ||
          parsed >= input.maxParseBytes ||
          performance.now() - startedAt >= input.maxRunMs) &&
        mayStop()
      ) {
        budgetHit = true;
        break scan;
      }
      scanned += line.end - line.start;
      stats.linesRead++;
      const quick = quickLineTime(line.text);
      if (quick !== null && quick < input.horizonMs) {
        stats.skippedOlder++;
        watermark = Math.max(watermark, quick);
        end = { seg: si, offset: line.end };
        continue;
      }
      parsed += line.end - line.start;
      const p = parseLine(line.text, quick);
      end = { seg: si, offset: line.end };
      if (p.kind === "malformed") {
        stats.malformed++;
        continue;
      }
      watermark = Math.max(watermark, p.time);
      if (p.time < input.horizonMs) {
        stats.skippedOlder++;
        continue;
      }
      if (p.kind === "unrouted") {
        stats.unrouted++;
        continue;
      }
      if (p.kind === "oversized_name") {
        stats.oversizedName++;
        continue;
      }
      const minute = floorMinute(p.time);
      if (lastComplete !== null && minute <= lastComplete) {
        stats.late++;
        continue;
      }
      let bucket = buckets.get(minute);
      if (!bucket) {
        bucket = { routers: new Map(), at: { seg: si, offset: line.start } };
        buckets.set(minute, bucket);
        firstOpen ??= minute;
      }
      const seen = firstSeen.get(p.router);
      if (!known.has(p.router) && (seen === undefined || minute < seen)) {
        firstSeen.set(p.router, minute);
      }
      let cell = bucket.routers.get(p.router);
      if (!cell) {
        cell = { n: 0, e5xx: 0, ws: 0, durations: [] };
        bucket.routers.set(p.router, cell);
      }
      if (p.upgrade) {
        cell.ws++;
      } else {
        cell.n++;
        if (p.status >= 500 && p.status <= 599) cell.e5xx++;
        cell.durations.push(p.ms);
      }
    }
  }
  stats.atEof = !budgetHit;

  // Complete minutes: the log has been read a full lag past them. At the end of the file
  // "read past" means the clock, because a router that went quiet writes no later line.
  const ref = stats.atEof ? Math.max(watermark, input.nowMs) : watermark;
  const reachable = Number.isFinite(ref) ? floorMinute(ref - COMPLETE_LAG_MS) : null;
  const startMinute =
    lastComplete !== null ? lastComplete + MINUTE_MS : firstOpen !== null ? firstOpen : null;
  const first = startMinute === null ? null : Math.max(startMinute, floorMinute(input.horizonMs));
  const last =
    first === null || reachable === null
      ? null
      : Math.min(reachable, first + (MAX_MINUTES_PER_RUN - 1) * MINUTE_MS);

  const samples: SampleInput[] = [];
  const nextRouters = new Set(known);
  let nextLast = lastComplete;
  if (first !== null && last !== null && last >= first) {
    const joining = [...firstSeen].sort((a, b) => a[1] - b[1]);
    let j = 0;
    const active = [...known];
    for (let m = first; m <= last; m += MINUTE_MS) {
      while (j < joining.length && joining[j]![1] <= m) active.push(joining[j++]![0]);
      const ts = new Date(m);
      const cells = buckets.get(m)?.routers;
      for (const subject of active) {
        const c = cells?.get(subject);
        // A router that has appeared before and was covered by this read but sent nothing
        // is a measured zero, not a gap (docs/collectors/traefik.md).
        samples.push({ subject, metric: METRIC.requests, ts, value: c?.n ?? 0 });
        if (c) nextRouters.add(subject);
        if (c && c.n > 0) {
          samples.push({ subject, metric: "errors_5xx", ts, value: c.e5xx });
          const sorted = c.durations.sort((a, b) => a - b);
          samples.push({
            subject,
            metric: METRIC.latencyP50Ms,
            ts,
            value: percentile(sorted, 0.5),
          });
          samples.push({
            subject,
            metric: METRIC.latencyP95Ms,
            ts,
            value: percentile(sorted, 0.95),
          });
        }
        if (c && c.ws > 0) samples.push({ subject, metric: "ws_upgrades", ts, value: c.ws });
      }
      stats.minutesEmitted++;
    }
    nextLast = last;
  }

  // Resume at the earliest minute still open so it is rebuilt whole; else where we stopped.
  let resume = end;
  let resumeKey: [number, number] | null = null;
  for (const [minute, b] of buckets) {
    if (nextLast !== null && minute <= nextLast) continue;
    const key: [number, number] = [b.at.seg, b.at.offset];
    if (!resumeKey || key[0] < resumeKey[0] || (key[0] === resumeKey[0] && key[1] < resumeKey[1])) {
      resumeKey = key;
      resume = b.at;
    }
  }

  const lagFrom = nextLast ?? last ?? reachable;
  return {
    samples,
    next: {
      pos: positionAt(segments[resume.seg]!, resume.offset),
      lastCompleteMinute: nextLast,
      routers: [...nextRouters].sort(),
    },
    stats,
    lagSeconds: lagFrom === null ? null : Math.max(0, (input.nowMs - (lagFrom + MINUTE_MS)) / 1000),
  };
}
