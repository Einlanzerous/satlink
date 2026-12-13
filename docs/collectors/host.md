# Host collectors (SATL-20)

`server/src/collector/collectors/host/`, registered by one line in `collector/registry.ts`.
Independent collectors, because a collector returns one `samples` or one `unavailable`:
a box with no GPU must not hide disk and memory, and backup polls
every 5 minutes against 60 seconds for the rest. Metric names and backup result codes are in
`shared/src/host.ts`. An unreadable source writes nothing; a collector that has nothing at all to
write is `unavailable` with a reason. Where one collector reads several sources (system,
temperatures, GPU sensors), a failed one is left out of an otherwise ok run.

| collector           | subject                      | metrics                                              | every |
| ------------------- | ---------------------------- | ---------------------------------------------------- | ----- |
| `host-disk:<mount>` | `host:<mount>`               | `disk_used_bytes`, `disk_total_bytes`                | 60 s  |
| `host-memory`       | `host:memory`                | `mem_used_bytes`, `mem_total_bytes`                  | 60 s  |
| `host-system`       | `host:system`                | `cpu_busy_percent`, `load_{1,5,15}m`, `uptime_s`     | 60 s  |
| `host-temps`        | `host:temp:<chip>/<sensor>`  | `temp_c`                                             | 60 s  |
| `host-gpu`          | `host:gpu`, `host:gpu:cardN` | `gpu_mem_used_bytes`, `gpu_mem_total_bytes`, sensors | 60 s  |
| `host-backup`       | `backup:<destination>`       | `backup_result`, `backup_last_success_epoch_s`       | 5 min |

Timeouts are 5 s.

## Disk

`statfs` per mount, one collector per mount so each has its own run history and reason.
Total is every block, used is total minus free: `df`'s definition, reserved blocks count as used.
Env: `HOST_DISK_MOUNTS`, comma-separated absolute paths, default `/mnt/ssd_storage,/data,/`.
**Deployment must bind those paths into the container.** A path that is not a bind mount
statfs-es the container's overlay: a real number about the wrong disk, which nothing here can
detect. A path that does not exist is `unavailable`. `statfs` on a stale NFS mount blocks in the
kernel and cannot be killed: the collector timeout bounds the run (it is recorded `error`) and frees
the slot, so the collector remembers the unsettled call and, while it is pending, a run is `unavailable`
("previous statfs of <mount> still pending") without starting another (SATL-155). It reads again once the
call settles. At most one blocked call per mount.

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

## System

Shown on The box (SATL-142). `/proc/stat`, `/proc/loadavg` and `/proc/uptime`, which inside the container are
the host's unless the runtime virtualises `/proc`: no mount, privilege or env var.

- `cpu_busy_percent`, 0 to 100 over all CPUs together: the busy share of the ticks between this run
  and the previous one, from the aggregate `cpu` line. Busy is user, nice, system, irq, softirq and
  steal; idle is idle plus iowait; guest time is already inside user and nice.
- `load_1m`, `load_5m`, `load_15m`: the first three fields of `loadavg`, not divided by the CPU count.
- `uptime_s`: the first field of `uptime`, the host's seconds since boot.

**No utilisation sample**, never a 0, when there is nothing sound to compare: the first run of a
process (the previous reading is held in memory only); a previous reading more than 120 s old or not
older by the clock, as after failed runs; any busy counter, or idle plus iowait, lower than before (a
counter reset; iowait alone may step back); or no ticks between the readings. The next run compares
against the newest reading. A measured 0 is stored.

**Unavailable** only when nothing at all can be written, with a reason naming each file that failed.
Otherwise a missing, unreadable or unparseable file adds no sample and the run carries no reason.

## Temperatures

Shown on The box (SATL-142). Every `temp*_input` of every chip under `/sys/class/hwmon` (millidegrees,
stored as °C), which the container sees through Docker's read-only `/sys`. On the board: CPU package
and cores (`coretemp`), both NVMe drives, the network card, the chipset (`pch_cometlake`) and the
ACPI thermal zone. Chips named `amdgpu` are skipped: the GPU collector stores those. So an AMD
integrated GPU, which that collector skips for having no VRAM figure, has no temperature stored.

**Subjects** are `host:temp:<chip>/<sensor>` and use no `hwmonN`, `nvmeN` or `thermal_zoneN` number,
which can change between boots.

| chip kind           | `<chip>`                                     | on the board          |
| ------------------- | -------------------------------------------- | --------------------- |
| behind a PCI device | `name` / the nearest PCI address             | `nvme/0000:05:00.0`   |
| platform device     | `name` / the device under `devices/platform` | `coretemp/coretemp.0` |
| thermal zone        | zone `type` / its ACPI `device/path`, if any | `acpitz/\_TZ_.TZ00`   |
| anything else       | `name`                                       | none                  |

A thermal zone's own hwmon name can end in the zone number (`pch_cometlake_1`), hence the type.
`<sensor>` is the `temp*_label` text (`Package id 0`, `Core 0`, `Composite`), or `temp<index>` for a
sensor with no or an empty label. Spaces and backslashes are kept as read.

**No sample** for a sensor whose input is missing, fails (`EIO`, `ENODATA` and the like), is not a
whole number or is below absolute zero, or whose label exists and cannot be read; for a chip whose
name, zone type or ACPI path cannot be read; and for chips or sensors that would share a subject
(both are left out). A read 0 is stored, as is any other number the driver reports. The other
sensors are still written, and the run carries no reason, so anything that draws one needs its own
gap handling. **Unavailable** when the root cannot be listed or no sensor at all can be written.

**Blocked reads.** Chips are read side by side, each under a 2 s bound, one sensor at a time. A chip
with a read still unsettled is skipped until it settles, so at most one read per chip is outstanding;
what it returned before blocking is kept for that run, and its later sensors are not read.

**Limits.** A PCI address can move when hardware is added or moved, which starts a new series. Two
sensors behind one PCI device that differ only by their bus address (such as I2C memory-module
sensors) share a chip name and are left out.

## Row volume

On the board: `host-system` 5 series, `host-temps` 14 (nine of them `coretemp`), the GPU fan 1. At one
a minute that is 20 × 1440 = 28,800 raw rows a day (less one utilisation row per restart), about
864,000 held for the 30-day retention, and 480 hourly rollup rows a day, kept forever (about 175,000
a year). No weighted metric and no migration: the existing rollup and retention cover them.

## GPU

The amdgpu driver's sysfs files under `/sys/class/drm`, which the container already sees through
Docker's read-only `/sys`: no tool in the image, device, mount, privilege or env var. A runtime that
masks the PCI device tree makes the tile `unavailable`. Only AMD cards that publish these files are read.

Every `cardN` entry is looked at (not connectors or render nodes).
`device/mem_info_vram_total` and `device/mem_info_vram_used` are decimal bytes with a trailing
newline. A card whose read of the total fails with `ENOENT`, and only that, has no VRAM figure (an
integrated GPU) and is skipped.

**Subjects.** Cards are ordered by PCI address (`PCI_SLOT_NAME` in `device/uevent`), because the
`cardN` number can change across a reboot. The first is `host:gpu` (`card0` on the board), the one
at index n above it is `host:gpu:card{n}`.

**Unavailable**, with no samples and a reason naming the path or PCI address and the error: the root
cannot be listed; no card exposes a VRAM total; on any card with VRAM, a read fails (other than the
skip above, so including a missing `used` file, `EACCES`, `EPERM` and `EINVAL`), a value is not all
digits, the total is 0, used exceeds total, or there is no PCI address; or the previous VRAM read has
not finished. A used figure of 0 with a positive total is a measurement and is stored.

**Blocked reads.** A sysfs read can block in the kernel (a GPU reset) and cannot be cancelled. At the
5 s timeout the run is recorded `error` and the slot is freed, so the collector remembers the
unsettled read and reports `previous GPU read still pending` without starting another.

**Sensors** are shown on The box (SATL-142). They are read after VRAM, on the card's subject, under their own
2 s bound with their own pending-read guard: while an earlier sensor read is unsettled they are skipped
and VRAM is still written. Each is optional: a missing, unreadable or non-numeric file adds no sample,
and the run carries no reason for it, so anything that draws one needs its own gap handling. A read 0
is stored.

| metric                | file under `device/`                     | stored as        |
| --------------------- | ---------------------------------------- | ---------------- |
| `gpu_busy_percent`    | `gpu_busy_percent`                       | %, 0 to 100 only |
| `gpu_temp_edge_c`     | `hwmon/hwmon*/temp*_input`, label `edge` | m°C / 1000       |
| `gpu_temp_junction_c` | the same, label `junction`               | m°C / 1000       |
| `gpu_temp_mem_c`      | the same, label `mem`                    | m°C / 1000       |
| `gpu_power_w`         | `hwmon/hwmon*/power1_average`            | µW / 1e6         |
| `gpu_fan_rpm`         | `hwmon/hwmon*/fan1_input`                | RPM, 0 or more   |

A card that publishes only `power1_input` stores no power. A fan speed of 0 is a stopped fan and is
stored. The fan is read after the other sensors of its card, so a blocked fan read costs none of them.

**Limits.** One sample a minute misses short peaks. With two or more cards with VRAM, a card whose
total file disappears is skipped: its last sample stays on the board, flagged stale, for up to the
24 h read window, and another card can move into `host:gpu`. A card added at a lower PCI address
moves it too.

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
