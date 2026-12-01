import type { Env } from "../../../env.js";
import type { Collector } from "../../types.js";
import { createBackupCollector } from "./backup.js";
import { createDiskCollector } from "./disk.js";
import { createGpuCollector } from "./gpu.js";
import { createMemoryCollector } from "./memory.js";
import { createSystemCollector } from "./system.js";
import { createTempsCollector } from "./temps.js";

/**
 * Independent collectors (disk per mount, memory, system, temperatures, GPU, backup) rather
 * than one with several parts: a collector returns a single `samples` or `unavailable`, so one broken
 * source (a box with no GPU) would otherwise hide the ones that work, and
 * backup polls every 5 minutes against 60 seconds for the rest.
 */
export function createHostCollectors(env: Env): Collector[] {
  return [
    ...env.HOST_DISK_MOUNTS.map((m) => createDiskCollector(m)),
    createMemoryCollector(),
    createSystemCollector(),
    createTempsCollector(),
    createGpuCollector(),
    createBackupCollector({ statePath: env.HOST_BACKUP_STATE_PATH }),
  ];
}
