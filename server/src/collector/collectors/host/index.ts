import type { Env } from "../../../env.js";
import type { Collector } from "../../types.js";
import { createBackupCollector } from "./backup.js";
import { createDiskCollector } from "./disk.js";
import { createGpuCollector } from "./gpu.js";
import { createMemoryCollector } from "./memory.js";

/**
 * Four independent collectors (disk per mount, memory, GPU, backup) rather than one with
 * four parts: a collector returns a single `samples` or `unavailable`, so one broken
 * source (no rocm-smi in the container) would otherwise hide the three that work, and
 * backup polls every 5 minutes against 60 seconds for the rest.
 */
export function createHostCollectors(env: Env): Collector[] {
  return [
    ...env.HOST_DISK_MOUNTS.map((m) => createDiskCollector(m)),
    createMemoryCollector(),
    createGpuCollector({ rocmSmiBin: env.HOST_ROCM_SMI_BIN, apertureUrl: env.HOST_APERTURE_URL }),
    createBackupCollector({ statePath: env.HOST_BACKUP_STATE_PATH }),
  ];
}
