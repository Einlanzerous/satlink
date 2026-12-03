import { stat as fsStat, statfs } from "node:fs/promises";
import { HOST_METRIC } from "@satlink/shared";
import { clock } from "../../../store/types.js";
import type { Collector } from "../../types.js";

/** The fields of node's `StatsFs` this reader uses; tests inject a function returning them. */
export interface FsStats {
  bsize: number;
  blocks: number;
  bfree: number;
}
export type StatFs = (path: string) => Promise<FsStats>;
/** The device id of a path (`st_dev`); tests inject one. */
export type DeviceOf = (path: string) => Promise<number>;

export type DiskParse = { used: number; total: number } | { unreadable: string };

/**
 * `df`'s definition: total is every block, used is total minus free (reserved blocks
 * count as used). Not `bavail`: that would make a full-for-users ext4 disk with its 5%
 * root reserve look 5% emptier than `df` and the forecast would run late.
 */
export function parseFsStats(s: FsStats): DiskParse {
  const nums = [s.bsize, s.blocks, s.bfree];
  if (!nums.every((n) => Number.isFinite(n) && n >= 0)) {
    return { unreadable: "statfs returned a non-numeric field" };
  }
  // A pseudo filesystem reports zero blocks; a ratio over it would be a claim about nothing.
  if (s.blocks === 0 || s.bsize === 0) return { unreadable: "filesystem reports zero total size" };
  if (s.bfree > s.blocks) return { unreadable: "statfs reports more free blocks than blocks" };
  return { used: (s.blocks - s.bfree) * s.bsize, total: s.blocks * s.bsize };
}

export interface DiskDeps {
  statfs?: StatFs;
  deviceOf?: DeviceOf;
  now?: () => Date;
}

/**
 * One collector per mount, so a mount that is absent is `unavailable` with its own
 * reason in the run history while the others keep writing. The subject carries the
 * mount path, which is what distinguishes the series.
 *
 * Caveat the code cannot see: inside a container a path that is not a bind mount
 * statfs-es the container's own overlay, a real but wrong number. docs/collectors/host.md
 * says which mounts the deployment must bind.
 */
export function createDiskCollector(mount: string, deps: DiskDeps = {}): Collector {
  const stat = deps.statfs ?? (statfs as StatFs);
  const deviceOf = deps.deviceOf ?? (async (p: string) => (await fsStat(p)).dev);
  const now = deps.now ?? clock.now;
  // statfs on a stale network mount blocks in the kernel and cannot be cancelled, and the run's
  // timeout only frees the slot. Remember the unsettled call so a later tick does not start
  // another behind it (same guard as the GPU collector).
  let pending: Promise<FsStats> | undefined;
  return {
    name: `host-disk:${mount}`,
    intervalMs: 60_000,
    timeoutMs: 5_000,
    async collect() {
      if (pending) return { unavailable: `previous statfs of ${mount} still pending` };
      let raw: FsStats;
      try {
        const call = (async () => stat(mount))();
        pending = call;
        const clear = () => {
          pending = undefined;
        };
        call.then(clear, clear);
        raw = await call;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        return { unavailable: `cannot statfs ${mount}: ${code ?? (err as Error).message}` };
      }
      const parsed = parseFsStats(raw);
      if ("unreadable" in parsed) return { unavailable: `${mount}: ${parsed.unreadable}` };
      const ts = now();
      const subject = `host:${mount}`;
      const samples: Array<{ subject: string; metric: string; ts: Date; value: number }> = [
        { subject, metric: HOST_METRIC.diskUsedBytes, ts, value: parsed.used },
        { subject, metric: HOST_METRIC.diskTotalBytes, ts, value: parsed.total },
      ];
      // The id only serves the Overview's "same filesystem, counted once". Failing to read it must not
      // hide a good reading, and 0 is not a device (anonymous filesystems), so it is left out, never zero.
      try {
        const dev = await deviceOf(mount);
        if (Number.isSafeInteger(dev) && dev > 0) {
          samples.push({ subject, metric: HOST_METRIC.diskDeviceId, ts, value: dev });
        }
      } catch {
        // absent id: the Overview reports deviceId null
      }
      return { samples };
    },
  };
}
