import { readFile } from "node:fs/promises";
import { BACKUP_RESULT, HOST_METRIC, type BackupResult } from "@satlink/shared";
import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { Collector } from "../../types.js";

export interface DestinationState {
  name: string;
  /** Epoch seconds; null while no run has succeeded. */
  lastSuccessEpochS: number | null;
  result: BackupResult;
}
export type BackupParse = { destinations: DestinationState[] } | { unreadable: string };

/** state.json stores a moment as `%Y-%m-%dT%H:%M:%SZ`, or null for "never happened". */
function epochS(v: unknown): number | null | "bad" {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return "bad";
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? "bad" : Math.floor(ms / 1000);
}

/**
 * The shape backup-nightly.sh writes (construct-server scripts/): `destinations` maps a
 * name to `{last_attempt_at, last_success_at, consecutive_misses}`. Anything else in the
 * file (hub, preflight counters) is not this collector's. A destination that does not
 * parse makes the whole file unreadable: skipping it would drop the one that is failing.
 */
export function parseBackupState(text: string): BackupParse {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { unreadable: "state file is not JSON" };
  }
  const dests = (doc as { destinations?: unknown } | null)?.destinations;
  if (typeof dests !== "object" || dests === null || Array.isArray(dests)) {
    return { unreadable: "state file has no destinations object" };
  }
  const out: DestinationState[] = [];
  for (const [name, raw] of Object.entries(dests)) {
    const d = raw as Record<string, unknown> | null;
    const success = epochS(d?.last_success_at);
    const attempt = epochS(d?.last_attempt_at);
    const misses = d?.consecutive_misses;
    if (
      success === "bad" ||
      attempt === "bad" ||
      !Number.isSafeInteger(misses) ||
      (misses as number) < 0
    ) {
      return { unreadable: `destination ${JSON.stringify(name)} has a malformed record` };
    }
    let result: BackupResult;
    if ((misses as number) > 0) result = BACKUP_RESULT.missed;
    // backup-nightly.sh: a run killed between writing last_success_at and recording its
    // miss leaves last_attempt_at newer than last_success_at and nothing else to read.
    else if (success !== null) {
      result =
        attempt !== null && attempt > success
          ? BACKUP_RESULT.attemptNotSucceeded
          : BACKUP_RESULT.ok;
    } else if (attempt !== null) result = BACKUP_RESULT.attemptNotSucceeded;
    else result = BACKUP_RESULT.neverRun;
    out.push({ name, lastSuccessEpochS: success, result });
  }
  if (out.length === 0) return { unreadable: "state file lists no destinations yet" };
  return { destinations: out };
}

export interface BackupDeps {
  statePath: string;
  read?: (path: string) => Promise<string>;
  now?: () => Date;
}

/**
 * Reads the file only: the backup scripts are never run (they take a lock and the
 * nightly one starts a backup). A destination that never succeeded gets a result and
 * no timestamp sample; there is no "last success" to report and 0 would claim 1970.
 */
export function createBackupCollector(deps: BackupDeps): Collector {
  const read = deps.read ?? ((p: string) => readFile(p, "utf8"));
  const now = deps.now ?? clock.now;
  return {
    name: "host-backup",
    intervalMs: 300_000,
    timeoutMs: 5_000,
    async collect() {
      let text: string;
      try {
        text = await read(deps.statePath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        return { unavailable: `cannot read ${deps.statePath}: ${code ?? (err as Error).message}` };
      }
      const parsed = parseBackupState(text);
      if ("unreadable" in parsed) return { unavailable: parsed.unreadable };
      const ts = now();
      const samples: SampleInput[] = parsed.destinations.flatMap((d) => {
        const subject = `backup:${d.name}`;
        const rows: SampleInput[] = [
          { subject, metric: HOST_METRIC.backupResult, ts, value: d.result },
        ];
        if (d.lastSuccessEpochS !== null) {
          rows.push({
            subject,
            metric: HOST_METRIC.backupLastSuccessEpochS,
            ts,
            value: d.lastSuccessEpochS,
          });
        }
        return rows;
      });
      return { samples };
    },
  };
}
