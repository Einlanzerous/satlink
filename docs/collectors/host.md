# Host collectors (SATL-20)

`server/src/collector/collectors/host/`, registered by one line in `collector/registry.ts`.
Four independent collectors, because a collector returns one `samples` or one `unavailable`:
a box without `rocm-smi` in the container must not hide disk and memory, and backup polls
every 5 minutes against 60 seconds for the rest. Metric names and backup result codes are in
`shared/src/host.ts`. Every unreadable source is `unavailable` with a reason and writes nothing.

| collector           | subject                        | metrics                                        | every |
| ------------------- | ------------------------------ | ---------------------------------------------- | ----- |
| `host-disk:<mount>` | `host:<mount>`                 | `disk_used_bytes`, `disk_total_bytes`          | 60 s  |
| `host-memory`       | `host:memory`                  | `mem_used_bytes`, `mem_total_bytes`            | 60 s  |
| `host-gpu`          | `host:gpu:cardN` or `host:gpu` | `gpu_mem_used_bytes`, `gpu_mem_total_bytes`    | 60 s  |
| `host-backup`       | `backup:<destination>`         | `backup_result`, `backup_last_success_epoch_s` | 5 min |

Timeouts are 5 s (10 s for the GPU, which may try two sources of 4 s each).

## Disk

`statfs` per mount, one collector per mount so each has its own run history and reason.
Total is every block, used is total minus free: `df`'s definition, reserved blocks count as used.
Env: `HOST_DISK_MOUNTS`, comma-separated absolute paths, default `/mnt/ssd_storage,/data,/`.
**Deployment must bind those paths into the container.** A path that is not a bind mount
statfs-es the container's overlay: a real number about the wrong disk, which nothing here can
detect. A path that does not exist is `unavailable`.

## Memory

`/proc/meminfo`. Used is `MemTotal - MemAvailable`: the kernel's estimate of what a new
workload can get without swapping, so droppable page cache does not read as pressure. Without
`MemAvailable` the read is `unavailable`; there is no `MemFree` fallback (it counts cache as
used). Inside a container this is the host's figure unless the runtime virtualises `/proc`.
Per-container memory belongs to the Docker collector (SATL-19).

## GPU

1. `rocm-smi --showmeminfo vram --json` (`HOST_ROCM_SMI_BIN`, default `rocm-smi`), one subject
   per `cardN`. rocm-smi is authoritative for VRAM (construct-server `docs/comfyui.md`).
2. Else Aperture's `GET <HOST_APERTURE_URL>/api/system/resources`, field `gpu.vramUsed` and
   `gpu.vramTotal`, subject `host:gpu` (Aperture does not name cards). Unset URL: no fallback.
   GET only, 4 s timeout, redirects refused.

Both failing is `unavailable`, and the reason names each source. The container image has no
rocm-smi, so in the container the Aperture fallback is the normal path; set `HOST_APERTURE_URL`.

## Backup

Reads `HOST_BACKUP_STATE_PATH` (default `/var/lib/construct-backup/state.json`), the file
`backup-nightly.sh` writes; the scripts themselves are never run. One subject per destination.
`backup_last_success_epoch_s` is `last_success_at` in epoch seconds, absent while the
destination has never succeeded. `backup_result`: 1 ok, 2 missed (`consecutive_misses > 0`),
3 attempted with no success yet, 4 never run. No code is 0. A malformed destination makes the
whole file `unavailable`, since skipping it would drop the one that is failing. The directory
is mode 0700, so the container user must be able to read it.

## Forecast

`server/src/forecast.ts`, `forecastDiskFull(series, totalBytes)`, a pure read-time helper over
the daily `disk_used_bytes` series (the reader, SATL-28, picks the daily value per day and the
latest `disk_total_bytes`). Least squares over real days; needs 30 distinct UTC days with a
sample, else `not_enough_history` (with the count); slope <= 0 is `not_filling`; otherwise days
to full from the fitted line at the newest day.
Raw samples are pruned after 30 days; hourly rollups are kept forever, so the reader should
build the daily series from rollups, not raw rows, or the 30-day floor sits on the retention edge.
