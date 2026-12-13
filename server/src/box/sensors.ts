import { HOST_METRIC, type SensorSource } from "@satlink/shared";

// Stored temperature series to words. A temp subject is `host:temp:<chip>/<sensor>`, where
// `<chip>` is the driver name and its device address (docs/collectors/host.md); the GPU's three
// sensors are metrics of their own on the card's subject.

export const TEMP_PREFIX = "host:temp:";

export const GPU_TEMP_LABELS: Record<string, string> = {
  [HOST_METRIC.gpuTempEdgeC]: "GPU edge",
  [HOST_METRIC.gpuTempJunctionC]: "GPU junction",
  [HOST_METRIC.gpuTempMemC]: "GPU memory",
};

export interface TempSubject {
  subject: string;
  chip: string;
  driver: string;
  sensor: string;
}

/** Null for a subject that is not a board temperature. The sensor is what follows the last `/`. */
export function parseTempSubject(subject: string): TempSubject | null {
  if (!subject.startsWith(TEMP_PREFIX)) return null;
  const rest = subject.slice(TEMP_PREFIX.length);
  const cut = rest.lastIndexOf("/");
  if (cut <= 0) return null;
  const chip = rest.slice(0, cut);
  return { subject, chip, driver: chip.split("/")[0]!, sensor: rest.slice(cut + 1) };
}

const CPU_DRIVERS = new Set(["coretemp", "k10temp", "zenpower"]);
const NIC_DRIVER = /^(r8169|r8125|iwlwifi|igc|igb|ixgbe|i40e|ice|mlx\d|atlantic|enp|eth)/;

const sourceOf = (driver: string): SensorSource => {
  if (CPU_DRIVERS.has(driver)) return "cpu";
  if (driver === "nvme" || driver === "drivetemp") return "drive";
  if (NIC_DRIVER.test(driver)) return "nic";
  if (driver.startsWith("pch") || driver === "acpitz") return "board";
  return "other";
};

function words(t: TempSubject, drive: number): string {
  const source = sourceOf(t.driver);
  if (source === "cpu") {
    const core = /^Core (\d+)$/.exec(t.sensor);
    if (core) return `CPU core ${core[1]}`;
    const pkg = /^Package id (\d+)$/.exec(t.sensor);
    if (pkg) return pkg[1] === "0" ? "CPU package" : `CPU package ${pkg[1]}`;
    return `CPU ${t.sensor}`;
  }
  if (t.driver === "nvme") {
    return t.sensor === "Composite" ? `NVMe ${drive}` : `NVMe ${drive}, ${t.sensor}`;
  }
  const generic = /^temp\d+$/.test(t.sensor);
  const name =
    source === "nic"
      ? "Network card"
      : t.driver.startsWith("pch")
        ? "Chipset"
        : t.driver === "acpitz"
          ? "ACPI zone"
          : t.driver;
  return generic ? name : `${name}, ${t.sensor}`;
}

export interface NamedSensor extends TempSubject {
  label: string;
  source: SensorSource;
}

/**
 * Names for a set of board sensors. NVMe drives are numbered by their chip's address order, and
 * two sensors that would read the same get their chip appended, so no two rows look alike.
 */
export function nameSensors(subjects: readonly string[]): NamedSensor[] {
  const parsed = subjects
    .map(parseTempSubject)
    .filter((t): t is TempSubject => t !== null)
    // Chips by code point (a PCI address is hex, which numeric collation misorders), sensors
    // numerically so core 2 comes before core 10.
    .sort((a, b) =>
      a.chip === b.chip
        ? a.sensor.localeCompare(b.sensor, "en", { numeric: true })
        : a.chip < b.chip
          ? -1
          : 1,
    );
  const drives = [...new Set(parsed.filter((t) => t.driver === "nvme").map((t) => t.chip))];
  const named = parsed.map((t) => ({
    ...t,
    label: words(t, drives.indexOf(t.chip) + 1),
    source: sourceOf(t.driver),
  }));
  const count = new Map<string, number>();
  for (const n of named) count.set(n.label, (count.get(n.label) ?? 0) + 1);
  return named.map((n) =>
    count.get(n.label)! > 1 ? { ...n, label: `${n.label} (${n.chip})` } : n,
  );
}

/** The CPU's whole-package sensor, when the board reports one. */
export const cpuPackage = (sensors: readonly NamedSensor[]): NamedSensor | undefined =>
  sensors.find((s) => s.source === "cpu" && (s.sensor === "Package id 0" || s.sensor === "Tctl")) ??
  sensors.find((s) => s.source === "cpu" && s.sensor === "Tdie");

/** The first NVMe drive's headline sensor. */
export const firstNvme = (sensors: readonly NamedSensor[]): NamedSensor | undefined =>
  sensors.find((s) => s.driver === "nvme" && s.sensor === "Composite");
