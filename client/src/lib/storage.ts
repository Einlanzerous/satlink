import {
  STORAGE_TONE_ORDER,
  storageTone,
  type BoxCard,
  type DiskForecastView,
  type Reading,
  type DiskMount,
  type StorageTone,
} from "@satlink/shared";

// The storage tile's rules (SATL-62), pure so the component only draws. A drive is a number
// only when its reading is a consistent `value`; every other reading stays itself and none of
// them feeds a total or a colour (CLAUDE.md invariants 15 and 16).

export interface ReadDrive {
  kind: "read";
  mount: string;
  usedBytes: number;
  totalBytes: number;
  freeBytes: number;
  /** Free as a percent, floored to two decimals so a figure beside a threshold is not rounded onto it. */
  freePercent: number;
  usedFraction: number;
  tone: StorageTone;
  forecast: DiskForecastView;
  deviceId: number | null;
  /** The mount this path shares a filesystem with, when it is counted under that one instead. */
  duplicateOf: string | null;
}

export interface OtherDrive {
  kind: "other";
  mount: string;
  /** Unavailable, not wired (or unprobed): drawn by ReadingView as itself. */
  reading: Reading<DiskMount>;
}

/** A `value` whose numbers contradict each other. It is not read, and not a number. */
export interface InconsistentDrive {
  kind: "inconsistent";
  mount: string;
}

export type Drive = ReadDrive | OtherDrive | InconsistentDrive;

export interface StorageSummary {
  drives: Drive[];
  /** Configured paths, whatever their state. */
  configured: number;
  /** Paths with a readable value, duplicates included. */
  readable: number;
  /** The drives that make the totals: readable and one per filesystem. */
  counted: ReadDrive[];
  /** Readable paths that are the same filesystem as an earlier one. */
  duplicates: number;
  /** Counted drives with no device id, while there is more than one counted drive. */
  undeduplicable: number;
  /** Null when nothing is readable: no total is invented. */
  totals: { usedBytes: number; totalBytes: number; freeBytes: number; freePercent: number } | null;
  /** The worst counted drive; its tone is the card's. Null when nothing is readable. */
  worst: ReadDrive | null;
}

export function floorPercent(fraction: number): number {
  return Math.floor(fraction * 10000 + 1e-9) / 100;
}

function readDrive(mount: string, v: DiskMount): ReadDrive | null {
  const { usedBytes, totalBytes } = v;
  if (!(totalBytes > 0) || !(usedBytes >= 0) || usedBytes > totalBytes) return null;
  const freeBytes = totalBytes - usedBytes;
  return {
    kind: "read",
    mount,
    usedBytes,
    totalBytes,
    freeBytes,
    freePercent: floorPercent(freeBytes / totalBytes),
    usedFraction: usedBytes / totalBytes,
    tone: storageTone(usedBytes, totalBytes),
    forecast: v.forecast,
    deviceId: v.deviceId,
    duplicateOf: null,
  };
}

/** Higher on the scale first: red over yellow over ok, then the least free. */
function higher(a: ReadDrive, b: ReadDrive): boolean {
  const ta = STORAGE_TONE_ORDER.indexOf(a.tone);
  const tb = STORAGE_TONE_ORDER.indexOf(b.tone);
  if (ta !== tb) return ta > tb;
  return a.freeBytes / a.totalBytes < b.freeBytes / b.totalBytes;
}

/**
 * Two paths report the same device id exactly when they are one filesystem (`st_dev`, written
 * by the host-disk collector), so the first in configured order is counted and the rest are
 * marked with it. A drive without an id is never merged: that would be a guess.
 */
export function summarizeStorage(disks: BoxCard["disks"]): StorageSummary {
  const drives: Drive[] = [];
  const counted: ReadDrive[] = [];
  const byDevice = new Map<number, ReadDrive>();
  let duplicates = 0;

  for (const d of disks) {
    const r = d.reading;
    if (r.kind !== "value") {
      drives.push({ kind: "other", mount: d.mount, reading: r });
      continue;
    }
    const drive = readDrive(d.mount, r.value);
    if (drive === null) {
      drives.push({ kind: "inconsistent", mount: d.mount });
      continue;
    }
    const first = drive.deviceId === null ? undefined : byDevice.get(drive.deviceId);
    if (first !== undefined) {
      drive.duplicateOf = first.mount;
      duplicates += 1;
    } else {
      counted.push(drive);
      if (drive.deviceId !== null) byDevice.set(drive.deviceId, drive);
    }
    drives.push(drive);
  }

  let worst: ReadDrive | null = null;
  for (const d of counted) if (worst === null || higher(d, worst)) worst = d;

  let totals: StorageSummary["totals"] = null;
  if (counted.length > 0) {
    const usedBytes = counted.reduce((n, d) => n + d.usedBytes, 0);
    const totalBytes = counted.reduce((n, d) => n + d.totalBytes, 0);
    totals = {
      usedBytes,
      totalBytes,
      freeBytes: totalBytes - usedBytes,
      freePercent: floorPercent((totalBytes - usedBytes) / totalBytes),
    };
  }

  return {
    drives,
    configured: disks.length,
    readable: counted.length + duplicates,
    counted,
    duplicates,
    undeduplicable: counted.length > 1 ? counted.filter((d) => d.deviceId === null).length : 0,
    totals,
    worst,
  };
}

/** The tone in words, so colour is never the only signal. */
export const TONE_WORD: Record<StorageTone, string> = {
  ok: "OK",
  yellow: "Low",
  red: "Critical",
};

export function drivesReadableText(s: StorageSummary): string | null {
  return s.readable < s.configured ? `${s.readable} of ${s.configured} drives readable` : null;
}
