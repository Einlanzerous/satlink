import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { HOST_METRIC } from "@satlink/shared";
import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { Collector } from "../../types.js";

export const GPU_SYSFS_ROOT = "/sys/class/drm";
/** Inside the collector's 5 s, so a hung sensor cannot cost the VRAM reading. */
export const GPU_SENSOR_TIMEOUT_MS = 2_000;

/** `cardN` only: connector entries (`card1-DP-3`) and render nodes are not cards. */
const CARD = /^card\d+$/;
const BYTES = /^\d+$/;
const INTEGER = /^-?\d+$/;
const TEMP_METRIC = new Map<string, string>([
  ["edge", HOST_METRIC.gpuTempEdgeC],
  ["junction", HOST_METRIC.gpuTempJunctionC],
  ["mem", HOST_METRIC.gpuTempMemC],
]);

type Read = (path: string) => Promise<string>;

interface Card {
  /** The card's `device` directory. */
  dir: string;
  pci: string;
  used: number;
  total: number;
}
type VramRead = { cards: Card[] } | { unreadable: string };
type Sensor = Omit<SampleInput, "ts">;

const cause = (err: unknown) => (err as NodeJS.ErrnoException).code ?? (err as Error).message;
const trimNewline = (text: string) => text.replace(/\n$/, "");

/**
 * Every card with a VRAM total, or why the read cannot be trusted: one bad card fails the
 * whole read, because the cards left over would take its subject.
 */
async function readVram(root: string, read: Read): Promise<VramRead> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (err) {
    return { unreadable: `cannot list ${root}: ${cause(err)}` };
  }
  const cards: Card[] = [];
  // One read at a time, so a read blocked in the kernel is the only one outstanding.
  for (const entry of entries.filter((e) => CARD.test(e)).sort()) {
    const dir = join(root, entry, "device");
    const totalPath = join(dir, "mem_info_vram_total");
    let totalText: string;
    try {
      totalText = await read(totalPath);
    } catch (err) {
      // Only the read's own ENOENT means a card with no VRAM figure (an integrated GPU).
      // An existence check first would turn EACCES into a skip.
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      return { unreadable: `cannot read ${totalPath}: ${cause(err)}` };
    }
    const ueventPath = join(dir, "uevent");
    let uevent: string;
    try {
      uevent = await read(ueventPath);
    } catch (err) {
      return { unreadable: `cannot read ${ueventPath}: ${cause(err)}` };
    }
    const pci = /^PCI_SLOT_NAME=(\S+)$/m.exec(uevent)?.[1];
    if (!pci) return { unreadable: `${ueventPath} names no PCI address` };
    let usedText: string;
    try {
      usedText = await read(join(dir, "mem_info_vram_used"));
    } catch (err) {
      return { unreadable: `cannot read VRAM of ${pci}: ${cause(err)}` };
    }
    const [t, u] = [trimNewline(totalText), trimNewline(usedText)];
    if (!BYTES.test(t) || !BYTES.test(u)) {
      return { unreadable: `VRAM of ${pci} is not a byte count` };
    }
    const total = Number(t);
    const used = Number(u);
    if (total === 0) return { unreadable: `VRAM total of ${pci} is 0` };
    if (used > total) return { unreadable: `VRAM used of ${pci} exceeds its total` };
    cards.push({ dir, pci, used, total });
  }
  if (cards.length === 0) return { unreadable: `no card under ${root} reports VRAM` };
  return { cards };
}

/**
 * Optional readings, pushed to `out` as each arrives so that those read before a blocked
 * one are kept. A missing, unreadable or invalid file adds nothing.
 */
async function readSensors(
  cards: ReadonlyArray<{ dir: string; subject: string }>,
  read: Read,
  out: Sensor[],
): Promise<void> {
  const text = (path: string) => read(path).then(trimNewline, () => undefined);
  const list = (path: string) =>
    readdir(path).then(
      (names) => names.sort(),
      () => [],
    );
  // A safe integer stays inside the store's value bound after scaling: a garbage sensor
  // must not get the batch that carries VRAM refused.
  const integer = async (path: string) => {
    const t = await text(path);
    if (t === undefined || !INTEGER.test(t)) return undefined;
    const n = Number(t);
    return Number.isSafeInteger(n) ? n : undefined;
  };
  for (const { dir, subject } of cards) {
    const busy = await integer(join(dir, "gpu_busy_percent"));
    if (busy !== undefined && busy >= 0 && busy <= 100) {
      out.push({ subject, metric: HOST_METRIC.gpuBusyPercent, value: busy });
    }
    // Globbed and matched by label: neither the hwmon number nor the temp file index is relied on.
    for (const name of await list(join(dir, "hwmon"))) {
      if (!/^hwmon\d+$/.test(name)) continue;
      const hwmon = join(dir, "hwmon", name);
      for (const file of await list(hwmon)) {
        const n = /^temp(\d+)_label$/.exec(file)?.[1];
        if (n === undefined) continue;
        const metric = TEMP_METRIC.get((await text(join(hwmon, file))) ?? "");
        if (metric === undefined) continue;
        const milli = await integer(join(hwmon, `temp${n}_input`));
        if (milli !== undefined) out.push({ subject, metric, value: milli / 1000 });
      }
      const micro = await integer(join(hwmon, "power1_average"));
      if (micro !== undefined && micro >= 0) {
        out.push({ subject, metric: HOST_METRIC.gpuPowerW, value: micro / 1e6 });
      }
      // Last, so that a blocked fan read costs no other sensor of this card. 0 is a stopped fan.
      const rpm = await integer(join(hwmon, "fan1_input"));
      if (rpm !== undefined && rpm >= 0) {
        out.push({ subject, metric: HOST_METRIC.gpuFanRpm, value: rpm });
      }
    }
  }
}

export interface GpuDeps {
  root?: string;
  readFile?: Read;
  sensorTimeoutMs?: number;
  now?: () => Date;
}

/**
 * VRAM and sensors from the amdgpu driver's sysfs files. Subjects follow PCI address
 * order, not the `cardN` number, which can change across a reboot: the lowest address is
 * `host:gpu`, the nth above it `host:gpu:cardN`.
 *
 * A sysfs read can block in the kernel (a GPU reset) and cannot be cancelled, and the
 * runtime frees the collector's slot at its deadline. So the run's signal is not passed
 * to the reads (an abort could settle the promise while the read stays blocked), and an
 * unsettled read is remembered so that no further one piles up behind it.
 */
export function createGpuCollector(deps: GpuDeps = {}): Collector {
  const root = deps.root ?? GPU_SYSFS_ROOT;
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  const sensorTimeoutMs = deps.sensorTimeoutMs ?? GPU_SENSOR_TIMEOUT_MS;
  const now = deps.now ?? clock.now;
  let pendingVram: Promise<VramRead> | undefined;
  let pendingSensors: Promise<void> | undefined;

  async function sensors(cards: Parameters<typeof readSensors>[0]): Promise<Sensor[]> {
    if (pendingSensors) return [];
    const out: Sensor[] = [];
    pendingSensors = readSensors(cards, read, out).finally(() => {
      pendingSensors = undefined;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, sensorTimeoutMs);
    });
    await Promise.race([pendingSensors, deadline]);
    clearTimeout(timer);
    // A copy: a read that settles later must not add to a returned batch.
    return [...out];
  }

  return {
    name: "host-gpu",
    intervalMs: 60_000,
    timeoutMs: 5_000,
    async collect() {
      if (pendingVram) return { unavailable: "previous GPU read still pending" };
      pendingVram = readVram(root, read).finally(() => {
        pendingVram = undefined;
      });
      const vram = await pendingVram;
      if ("unreadable" in vram) return { unavailable: vram.unreadable };
      const ts = now();
      const cards = vram.cards
        .sort((a, b) => (a.pci < b.pci ? -1 : 1))
        .map((c, i) => ({ ...c, subject: i === 0 ? "host:gpu" : `host:gpu:card${i}` }));
      const memory: SampleInput[] = cards.flatMap((c) => [
        { subject: c.subject, metric: HOST_METRIC.gpuMemUsedBytes, ts, value: c.used },
        { subject: c.subject, metric: HOST_METRIC.gpuMemTotalBytes, ts, value: c.total },
      ]);
      return { samples: [...memory, ...(await sensors(cards)).map((s) => ({ ...s, ts }))] };
    },
  };
}
