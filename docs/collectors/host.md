# Host collectors (SATL-20)

`server/src/collector/collectors/host/`, registered by one line in `collector/registry.ts`.
Four independent collectors, because a collector returns one `samples` or one `unavailable`:
a box without `rocm-smi` in the container must not hide disk and memory, and backup polls
every 5 minutes against 60 seconds for the rest. Metric names and backup result codes are in
`shared/src/host.ts`. Every unreadable source is `unavailable` with a reason and writes nothing.

| collector           | subject                              | metrics                                        | every |
| ------------------- | ------------------------------------ | ---------------------------------------------- | ----- |
| `host-disk:<mount>` | `host:<mount>`                       | `disk_used_bytes`, `disk_total_bytes`          | 60 s  |
| `host-memory`       | `host:memory`                        | `mem_used_bytes`, `mem_total_bytes`            | 60 s  |
| `host-gpu`          | `host:gpu` (card0), `host:gpu:cardN` | `gpu_mem_used_bytes`, `gpu_mem_total_bytes`    | 60 s  |
| `host-backup`       | `backup:<destination>`               | `backup_result`, `backup_last_success_epoch_s` | 5 min |

Timeouts are 5 s (10 s for the GPU, which may try two sources of 4 s each).

## Disk

`statfs` per mount, one collector per mount so each has its own run history and reason.
Total is every block, used is total minus free: `df`'s definition, reserved blocks count as used.
Env: `HOST_DISK_MOUNTS`, comma-separated absolute paths, default `/mnt/ssd_storage,/data,/`.
**Deployment must bind those paths into the container.** A path that is not a bind mount
statfs-es the container's overlay: a real number about the wrong disk, which nothing here can
detect. A path that does not exist is `unavailable`. `statfs` on a stale NFS mount blocks in the
kernel and cannot be killed: the collector timeout bounds the run (it is recorded `error` and the
slot stays held), an accepted limit.

**Device id (SATL-62).** A third sample, `disk_device_id` (`stat(mount).dev`), lets the Overview count two
configured paths on one filesystem once. It is left out (never written as 0) when the `stat` fails or reports 0,
and that never makes the disk reading `unavailable`. A btrfs subvolume has its own `st_dev` while sharing space, so
subvolumes of one pool are not merged: the total can double-count them.

**Percent for the Overview card.** `df`'s Use% divides used by used + available to non-root
users, which the series does not carry (it has used and total). The reader should show
`used / total` and say so; it will read a few points lower than `df` on a disk with a root
reserve (ext4 default 5%).

## Memory

`/proc/meminfo`. Used is `MemTotal - MemAvailable`: the kernel's estimate of what a new
workload can get without swapping, so droppable page cache does not read as pressure. Without
`MemAvailable` the read is `unavailable`; there is no `MemFree` fallback (it counts cache as
used). Inside a container this is the host's figure unless the runtime virtualises `/proc`.
Per-container memory is NOT in this PR, although the ticket's What line lists it: it is deferred to SATL-45.

## GPU

1. `rocm-smi --showmeminfo vram --json` (`HOST_ROCM_SMI_BIN`, default `rocm-smi`), one subject
   per `cardN`; `card0` is subject `host:gpu`, others `host:gpu:cardN`. rocm-smi is authoritative for VRAM (construct-server `docs/comfyui.md`).
2. Else Aperture's `GET <HOST_APERTURE_URL>/api/system/resources`, field `gpu.vramUsed` and
   `gpu.vramTotal`, subject `host:gpu` (Aperture shells out to rocm-smi, so this is the same card and the same series
   as `card0`; a fallback does not start a second series). A small iGPU that rocm-smi lists would
   appear as its own card with its own tiny VRAM total. Unset URL: no fallback.
   GET only, 4 s timeout, redirects refused.

Both failing is `unavailable`, and the reason names each source. The container image has no
rocm-smi, so in the container the Aperture fallback is the normal path; set `HOST_APERTURE_URL`.

## Backup

Reads `HOST_BACKUP_STATE_PATH` (default `/var/lib/construct-backup/state.json`), the file
`backup-nightly.sh` writes; the scripts themselves are never run. One subject per destination.
`backup_last_success_epoch_s` is `last_success_at` in epoch seconds, absent while the
destination has never succeeded. `backup_result`: 1 ok, 2 missed (`consecutive_misses > 0`),
3 the latest attempt is not a success (never succeeded yet, or `last_attempt_at` newer than
`last_success_at`: a run killed before it recorded its miss leaves exactly that, and a run in
progress reads this way until it finishes), 4 never run. No code is 0. A malformed destination makes the
whole file `unavailable`, since skipping it would drop the one that is failing. The directory
is mode 0700, so the container user must be able to read it.

## Forecast

`server/src/forecast.ts`, `forecastDiskFull(series, totalBytes, now)`, a pure read-time helper over
the daily `disk_used_bytes` series (the reader, SATL-28, picks the daily value per day and the
latest `disk_total_bytes`; `now` is injected). Least squares over real days of the segment since
the last cleanup: a day-over-day fall larger than 2% of the disk ends the segment, because
rollups are kept forever and an old delete would otherwise flatten every later slope to "not
filling". The segment needs 30 distinct UTC days with a sample, else `not_enough_history` (with
the count), which includes regrowth after a cleanup shorter than 30 days; so does a newest point
more than 2 days older than `now`. Slope <= 0, or a fill date beyond 10 years (jitter), is
`not_filling`; NaN or non-positive inputs are `not_forecastable`. Otherwise days to full from the
fitted line at the newest day. Gradual cleanups under the threshold still lower the slope.
Raw samples are pruned after 30 days; hourly rollups are kept forever, so the reader should
build the daily series from rollups, not raw rows, or the 30-day floor sits on the retention edge.
