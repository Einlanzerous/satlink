import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { HOST_METRIC } from "@satlink/shared";
import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { Collector } from "../../types.js";

export const HWMON_ROOT = "/sys/class/hwmon";
/** Inside the collector's 5 s, so a hung chip cannot cost the others' readings. */
export const TEMP_CHIP_TIMEOUT_MS = 2_000;

/** GPU temperatures are stored by host-gpu, on the card's subject. */
const GPU_CHIP = "amdgpu";
const ABSOLUTE_ZERO_MILLI_C = -273_150;
const PCI_ADDRESS = /(?<=\/)[0-9a-f]{4,}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7](?=\/)/g;
const PLATFORM_DEVICE = /\/devices\/platform\/(.+?)\/hwmon(?:\/|$)/;

type Read = (path: string) => Promise<string>;

/** Filled as the reads arrive, so that what came before a blocked one is kept. */
interface Chip {
  id?: string;
  sensors: { name: string; value: number }[];
  failure?: string;
}

const cause = (err: unknown) => (err as NodeJS.ErrnoException).code ?? (err as Error).message;
const trimNewline = (text: string) => text.replace(/\n$/, "");

/**
 * A name for a chip that survives a reboot: never the `hwmonN`, `thermal_zoneN` or `nvmeN`
 * number. It is the driver's chip name plus the PCI or platform address of its device. A
 * thermal zone's hwmon name can carry the zone number, so the zone's type is used instead,
 * with its ACPI path where it has one.
 */
async function chipId(dir: string, read: Read): Promise<string | undefined> {
  const real = await realpath(dir);
  const parent = dirname(real);
  if (/^thermal_zone\d+$/.test(basename(parent))) {
    const type = trimNewline(await read(join(parent, "type")));
    const acpi = await read(join(parent, "device", "path")).then(
      trimNewline,
      (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return undefined;
        throw err;
      },
    );
    return [type, acpi].filter(Boolean).join("/");
  }
  const name = trimNewline(await read(join(dir, "name")));
  if (name === GPU_CHIP) return undefined;
  const address = real.match(PCI_ADDRESS)?.at(-1) ?? PLATFORM_DEVICE.exec(real)?.[1];
  return [name, address].filter(Boolean).join("/");
}

async function readChip(dir: string, read: Read, chip: Chip): Promise<void> {
  let path = dir;
  try {
    chip.id = await chipId(dir, read);
    if (chip.id === undefined) return;
    const files = new Set(await readdir(dir));
    for (const file of [...files].sort()) {
      const n = /^temp(\d+)_input$/.exec(file)?.[1];
      if (n === undefined) continue;
      try {
        // A label that exists but cannot be read skips the sensor: falling back to the
        // index would file the reading under a second series.
        let name = `temp${n}`;
        if (files.has(`temp${n}_label`)) {
          path = join(dir, `temp${n}_label`);
          name = trimNewline(await read(path)) || name;
        }
        path = join(dir, file);
        const text = trimNewline(await read(path));
        const milli = Number(text);
        if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(milli)) {
          chip.failure ??= `${path} is not a number`;
        } else if (milli < ABSOLUTE_ZERO_MILLI_C) {
          chip.failure ??= `${path} is below absolute zero`;
        } else {
          chip.sensors.push({ name, value: milli / 1000 });
        }
      } catch (err) {
        chip.failure ??= `cannot read ${path}: ${cause(err)}`;
      }
    }
  } catch (err) {
    chip.failure ??= `cannot read chip at ${path}: ${cause(err)}`;
  }
}

export interface TempsDeps {
  root?: string;
  readFile?: Read;
  chipTimeoutMs?: number;
  now?: () => Date;
}

/**
 * Every temperature under /sys/class/hwmon except the GPU's. Chips are read side by side,
 * each under its own bound, and one sensor at a time within a chip. A sysfs read can block
 * in the kernel and cannot be cancelled, so a chip with an unsettled read is remembered and
 * left alone until it settles: at most one read per chip is ever outstanding.
 */
export function createTempsCollector(deps: TempsDeps = {}): Collector {
  const root = deps.root ?? HWMON_ROOT;
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  const chipTimeoutMs = deps.chipTimeoutMs ?? TEMP_CHIP_TIMEOUT_MS;
  const now = deps.now ?? clock.now;
  const pending = new Map<string, Chip>();

  async function bounded(dir: string): Promise<{ chip: Chip; blocked: boolean }> {
    const stuck = pending.get(dir);
    // Its id still counts towards ambiguity; its old values are not this run's.
    if (stuck) return { chip: { id: stuck.id, sensors: [] }, blocked: true };
    const chip: Chip = { sensors: [] };
    pending.set(dir, chip);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), chipTimeoutMs);
    });
    const work = readChip(dir, read, chip).then(() => {
      pending.delete(dir);
      return false;
    });
    const blocked = await Promise.race([work, deadline]);
    clearTimeout(timer);
    // A copy: a read that settles later must not add to a returned batch.
    return { chip: { ...chip, sensors: [...chip.sensors] }, blocked };
  }

  return {
    name: "host-temps",
    intervalMs: 60_000,
    timeoutMs: 5_000,
    async collect() {
      let entries: string[];
      try {
        entries = await readdir(root);
      } catch (err) {
        return { unavailable: `cannot list ${root}: ${cause(err)}` };
      }
      const results = await Promise.all(
        entries
          .filter((e) => /^hwmon\d+$/.test(e))
          .sort()
          .map((e) => bounded(join(root, e))),
      );
      const ts = now();
      // Two chips under one id, or two sensors under one name, cannot be told apart across
      // boots, so neither is stored.
      const ids = results.map((r) => r.chip.id);
      const sharedIds = new Set(ids.filter((id, i) => ids.indexOf(id) !== i));
      const readings = results.flatMap(({ chip }) =>
        chip.sensors.map((s) => ({
          chipId: chip.id,
          subject: `host:temp:${chip.id}/${s.name}`,
          value: s.value,
        })),
      );
      const subjects = readings.map((r) => r.subject);
      const samples: SampleInput[] = readings
        .filter(
          (r) =>
            !sharedIds.has(r.chipId) &&
            subjects.indexOf(r.subject) === subjects.lastIndexOf(r.subject),
        )
        .map(({ subject, value }) => ({ subject, metric: HOST_METRIC.tempC, ts, value }));
      if (samples.length > 0) return { samples };

      const why = [
        results.find((r) => r.chip.failure)?.chip.failure,
        results.some((r) => r.blocked) ? "a sensor read is still pending" : undefined,
        readings.length > 0 ? "sensor names are ambiguous" : undefined,
      ].filter(Boolean);
      return { unavailable: [`no temperature readable under ${root}`, ...why].join("; ") };
    },
  };
}
