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
/**
 * How long after its newest line the clock may keep closing minutes. Past this a silent log
 * is indistinguishable from a dead Traefik or a log written somewhere else, and zero is a
 * claim: the minutes stay a gap until lines resume.
 */
export const IDLE_CLOSE_MS = 10 * MINUTE_MS;
/** A router with no line for this long stops getting explicit zeros (renamed, retired). */
export const ROUTER_FORGET_MS = 7 * 24 * 60 * MINUTE_MS;
/** Distinct routers tracked. Router names come from Traefik config, so more is a runaway. */
export const MAX_ROUTERS = 500;
/** Rotation generations looked for beside the live file (.1 ... .14). */
const MAX_ROTATIONS = 14;
/** A gzip modified this recently may still be being written by logrotate, not corrupt. */
const GZ_SETTLE_MS = 5 * MINUTE_MS;

/** Where a reader stopped: the file (by inode, and by its first bytes since a rename or gzip
 * changes the inode) and the byte after the last line it counted. */
export interface Position {
  inode: number;
  offset: number;
  headLen: number;
  headSha1: string;
}

/** Minutes (epoch ms, inclusive) the collector did not observe and must not write, not even
 * as zeros. `to` is null while the gap is still open (its far end is not yet read). */
export interface Gap {
  from: number;
  to: number | null;
}

export interface RollupState {
  pos: Position;
  /** Start (epoch ms) of the newest minute already emitted. */
  lastCompleteMinute: number | null;
  /** Newest log time read: what "the log is alive" is measured from. */
  lastLine: number | null;
  /** Routers seen in an emitted minute, with the newest such minute. Only these get zeros. */
  routers: Record<string, number>;
  gaps: Gap[];
  /** The newest rotated file as of the last run, to notice Traefik writing to it. */
  rotated: { ino: number; size: number } | null;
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
  /** Dropped as belonging to a minute already written or inside a gap. */
  late: number;
  /** Dropped because the router cap was reached. */
  routerOverflow: number;
  minutesEmitted: number;
  rotatedRead: boolean;
  /** Rotated files that could not be read (missing, corrupt): their minutes are gaps. */
  segmentsLost: number;
  /** Idle stretches longer than IDLE_CLOSE_MS in the log: gaps, never zeros. */
  idleGaps: number;
  atEof: boolean;
}

export interface ChunkResult {
  samples: SampleInput[];
  next: RollupState;
  stats: ChunkStats;
  /** Seconds from the end of the newest emitted minute to now: how far behind the log we are. */
  lagSeconds: number | null;
}

/** The log cannot be read, or cannot be read honestly; the run is `unavailable` and nothing advances. */
export class SourceUnreadable extends Error {}

interface Segment {
  path: string;
  gz: boolean;
  /** 0 when unknown (a gzip no longer has its original inode). */
  inode: number;
  /** A rotated file will not grow, so its unterminated tail is a whole line. */
  finished: boolean;
  start: number;
  limit: number;
  head: Buffer;
  mtimeMs: number;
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
const ceilMinute = (ms: number) => floorMinute(ms + MINUTE_MS - 1);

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

/** Rotation generation n (1 = newest) as logrotate names it: `.1` plain under delaycompress,
 * `.2.gz` and older compressed; or `.1.gz` without delaycompress. Derived from the configured
 * rotated path so a custom name carries through. */
function rotationPaths(input: ChunkInput, n: number): string[] {
  if (n === 1) return [input.rotatedPath, `${input.rotatedPath}.gz`];
  const stem = input.rotatedPath.replace(/\.1$/, "");
  return [`${stem}.${n}.gz`, `${stem}.${n}`];
}

async function headOf(path: string, gz: boolean): Promise<Buffer> {
  try {
    return await readHead(path, gz);
  } catch {
    return Buffer.alloc(0); // half-written gzip: matches nothing, and reading it will say so
  }
}

interface Plan {
  segments: Segment[];
  /** Unread history that no longer exists: its minutes are a gap. */
  lost: boolean;
  rotated: { ino: number; size: number } | null;
}

async function planSegments(input: ChunkInput): Promise<Plan> {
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
    mtimeMs: st.mtimeMs,
  });
  const rotSt = await statFile(input.rotatedPath);
  const rotated = rotSt ? { ino: rotSt.ino, size: rotSt.size } : null;
  const pos = input.state?.pos;
  if (!pos) return { segments: [live(0)], lost: false, rotated };

  if (st.ino === pos.inode && st.size >= pos.offset && headMatches(head, pos)) {
    // Nothing new in the live file while the newest rotation grows: Traefik is writing to the
    // renamed file (a missed reopen after logrotate), so a quiet live file is not a quiet edge.
    const was = input.state?.rotated;
    if (
      st.size === pos.offset &&
      was &&
      rotated &&
      was.ino === rotated.ino &&
      rotated.size > was.size
    ) {
      throw new SourceUnreadable(
        "log not being written at the live path (the rotated file is growing)",
      );
    }
    return { segments: [live(pos.offset)], lost: false, rotated };
  }
  // A different file is at the path. Nothing was consumed from the old one at offset 0.
  if (pos.offset === 0) return { segments: [live(0)], lost: false, rotated };

  const found = new Map<number, Segment>();
  let ours = 0;
  for (let n = 1; n <= MAX_ROTATIONS; n++) {
    for (const path of rotationPaths(input, n)) {
      const rs = await statFile(path);
      if (!rs) continue;
      const gz = path.endsWith(".gz");
      const h = await headOf(path, gz);
      found.set(n, {
        path,
        gz,
        inode: gz ? 0 : rs.ino,
        finished: true,
        start: 0,
        limit: gz ? Infinity : rs.size,
        head: h,
        mtimeMs: rs.mtimeMs,
      });
      if (ours === 0 && headMatches(h, pos) && (gz || rs.size >= pos.offset)) ours = n;
      break;
    }
  }
  if (ours > 0) {
    // Everything newer than our file, in order, then the live file: a second rotation while
    // the collector was down must not skip the file in between.
    const chain: Segment[] = [];
    for (let n = ours; n >= 1; n--) {
      const seg = found.get(n);
      if (!seg) {
        throw new SourceUnreadable(
          `rotated history gap: generation ${n} is missing between the saved position and the live file`,
        );
      }
      chain.push(n === ours ? { ...seg, start: pos.offset } : seg);
    }
    return { segments: [...chain, live(0)], lost: false, rotated };
  }
  // Our file is gone. Read what rotations exist (contiguous from the newest) and call the rest a gap.
  const chain: Segment[] = [];
  for (let n = 1; found.has(n); n++) chain.unshift(found.get(n)!);
  return { segments: [...chain, live(0)], lost: true, rotated };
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
  const plan = await planSegments(input);
  const { segments } = plan;
  const prev = input.state;
  const lastComplete = prev?.lastCompleteMinute ?? null;
  const horizonMinute = floorMinute(input.horizonMs);
  const stats: ChunkStats = {
    linesRead: 0,
    skippedOlder: 0,
    malformed: 0,
    unrouted: 0,
    oversizedName: 0,
    late: 0,
    routerOverflow: 0,
    minutesEmitted: 0,
    rotatedRead: segments.length > 1,
    segmentsLost: 0,
    idleGaps: 0,
    atEof: false,
  };

  const lastSeen = new Map<string, number>(Object.entries(prev?.routers ?? {}));
  const knownAtStart = lastSeen.size;
  const gaps: Gap[] = (prev?.gaps ?? []).map((g) => ({ ...g }));
  // Lines in a minute at or before this are never counted: written already, or inside a gap.
  let lateFloor = lastComplete ?? -Infinity;
  for (const g of gaps) if (g.to !== null) lateFloor = Math.max(lateFloor, g.to);

  const buckets = new Map<number, Bucket>();
  const firstSeen = new Map<string, number>(); // routers not yet in `lastSeen`, by first minute
  let watermark = prev?.lastLine ?? -Infinity; // newest log time read, skipped lines included
  let scanned = 0;
  let parsed = 0;
  const startedAt = performance.now();
  // A position is hashed from the file head, so it is built once at the end, not per line.
  let end = { seg: 0, offset: segments[0]!.start };
  let budgetHit = false;

  const minBucket = () => {
    let m = Infinity;
    for (const k of buckets.keys()) if (k < m) m = k;
    return m;
  };
  const openGap = () => gaps.find((g) => g.to === null);
  /** The minutes from here on are unobserved until a later line closes the gap. */
  const startGap = (from: number) => {
    if (openGap()) return;
    for (const k of [...buckets.keys()]) if (k >= from) buckets.delete(k);
    gaps.push({ from, to: null });
  };
  const nextUnwritten = () =>
    Math.max(lastComplete ?? horizonMinute - MINUTE_MS, lateFloor) + MINUTE_MS;
  if (plan.lost) {
    stats.segmentsLost++;
    startGap(lastComplete === null ? 0 : lastComplete + MINUTE_MS);
  }
  const observe = (t: number) => {
    // A silence longer than the clock may bridge: the minutes in its middle are a gap.
    if (Number.isFinite(watermark) && t - watermark > 2 * IDLE_CLOSE_MS) {
      const from = ceilMinute(watermark + IDLE_CLOSE_MS);
      const to = floorMinute(t - IDLE_CLOSE_MS) - MINUTE_MS;
      if (from <= to && to >= horizonMinute && to > lateFloor) {
        gaps.push({ from, to });
        stats.idleGaps++;
      }
    }
    if (t > watermark) watermark = t;
  };

  // The soft budget only stops a run once a minute can complete, or a flood inside one
  // minute would make every run re-read the same chunk and never advance.
  const mayStop = () =>
    buckets.size === 0 ||
    floorMinute(watermark - COMPLETE_LAG_MS) >=
      (lastComplete !== null ? lastComplete + MINUTE_MS : minBucket());

  scan: for (let si = 0; si < segments.length; si++) {
    const seg = segments[si]!;
    end = { seg: si, offset: seg.start };
    let n = 0;
    try {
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
          observe(quick);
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
        observe(p.time);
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
        const open = openGap();
        if (open) {
          // The first line after unread history: its minute may straddle the hole, so it is
          // part of the gap too.
          open.to = minute;
          lateFloor = Math.max(lateFloor, minute);
        }
        if (minute <= lateFloor) {
          stats.late++;
          continue;
        }
        if (!lastSeen.has(p.router) && !firstSeen.has(p.router)) {
          if (knownAtStart + firstSeen.size >= MAX_ROUTERS) {
            stats.routerOverflow++;
            continue;
          }
        }
        let bucket = buckets.get(minute);
        if (!bucket) {
          bucket = { routers: new Map(), at: { seg: si, offset: line.start } };
          buckets.set(minute, bucket);
        }
        const seen = firstSeen.get(p.router);
        if (!lastSeen.has(p.router) && (seen === undefined || minute < seen)) {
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
          // An aborted request has a request and a status but no latency worth reporting.
          if (!p.aborted) cell.durations.push(p.ms);
        }
      }
    } catch (e) {
      if (!seg.finished || input.signal.aborted || e instanceof SourceUnreadable) throw e;
      // A rotated file that cannot be read to its end (corrupt, truncated): what is left of
      // it is lost. Not retried forever, and its minutes are a gap, never zeros. A gzip
      // modified a moment ago may just be mid-write, so that one waits.
      if (seg.gz && input.nowMs - seg.mtimeMs < GZ_SETTLE_MS) {
        throw new SourceUnreadable("rotated file is still being compressed");
      }
      stats.segmentsLost++;
      const newest = buckets.size > 0 ? Math.max(...buckets.keys()) : nextUnwritten();
      startGap(newest);
    }
  }
  stats.atEof = !budgetHit;

  // Complete minutes: the log has been read a full lag past them. At the end of the file
  // "read past" means the clock, but only for IDLE_CLOSE_MS after the newest line: beyond that
  // a silent log may be a dead Traefik, and the minutes are left a gap.
  const ref = !Number.isFinite(watermark)
    ? null
    : stats.atEof
      ? Math.max(watermark, Math.min(input.nowMs, watermark + IDLE_CLOSE_MS))
      : watermark;
  const reachable = ref === null ? null : floorMinute(ref - COMPLETE_LAG_MS);
  const startMinute = lastComplete !== null ? lastComplete + MINUTE_MS : minBucket();
  const first = Number.isFinite(startMinute) ? Math.max(startMinute, horizonMinute) : null;
  const stillOpen = openGap();
  let last =
    first === null || reachable === null
      ? null
      : Math.min(reachable, first + (MAX_MINUTES_PER_RUN - 1) * MINUTE_MS);
  if (last !== null && stillOpen) last = Math.min(last, stillOpen.from - MINUTE_MS);
  const inGap = (m: number) => gaps.some((g) => m >= g.from && (g.to === null || m <= g.to));

  const samples: SampleInput[] = [];
  let nextLast = lastComplete;
  if (first !== null && last !== null && last >= first) {
    const joining = [...firstSeen].sort((a, b) => a[1] - b[1]);
    let j = 0;
    for (let m = first; m <= last; m += MINUTE_MS) {
      while (j < joining.length && joining[j]![1] <= m)
        lastSeen.set(joining[j]![0], joining[j++]![1]);
      if (inGap(m)) continue;
      stats.minutesEmitted++;
      const ts = new Date(m);
      const cells = buckets.get(m)?.routers;
      for (const [subject, seenAt] of lastSeen) {
        const c = cells?.get(subject);
        if (c) {
          lastSeen.set(subject, m);
        } else if (m - seenAt > ROUTER_FORGET_MS) {
          continue; // retired: absent is not zero for a router that is gone
        }
        // A router that has appeared before and was covered by this read but sent nothing
        // is a measured zero, not a gap (docs/collectors/traefik.md).
        samples.push({ subject, metric: METRIC.requests, ts, value: c?.n ?? 0 });
        if (c && c.n > 0) {
          samples.push({ subject, metric: "errors_5xx", ts, value: c.e5xx });
          if (c.durations.length > 0) {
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
        }
        if (c && c.ws > 0) samples.push({ subject, metric: "ws_upgrades", ts, value: c.ws });
      }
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

  const routers: Record<string, number> = {};
  for (const [r, ls] of lastSeen) {
    if (last === null || last - ls <= ROUTER_FORGET_MS) routers[r] = ls;
  }
  const lagFrom = nextLast ?? last ?? reachable;
  return {
    samples,
    next: {
      pos: positionAt(segments[resume.seg]!, resume.offset),
      lastCompleteMinute: nextLast,
      lastLine: Number.isFinite(watermark) ? watermark : null,
      routers,
      gaps: gaps.filter((g) => g.to === null || nextLast === null || g.to > nextLast),
      rotated: plan.rotated,
    },
    stats,
    lagSeconds: lagFrom === null ? null : Math.max(0, (input.nowMs - (lagFrom + MINUTE_MS)) / 1000),
  };
}
