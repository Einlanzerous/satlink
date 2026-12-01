import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createTempsCollector,
  HWMON_ROOT,
  type TempsDeps,
} from "../../src/collector/collectors/host/temps";

const NOW = new Date("2026-01-10T04:00:00Z");
const ctx = { signal: new AbortController().signal };
const errno = (code: string) => Object.assign(new Error(code), { code });

// The shapes of the board's own tree.
const CPU = "devices/platform/coretemp.0/hwmon";
const NVME_A = "devices/pci0000:00/0000:00:1b.4/0000:05:00.0/nvme";
const NVME_B = "devices/pci0000:00/0000:00:1d.0/0000:40:00.0/nvme";
const NIC =
  "devices/pci0000:00/0000:00:1c.4/0000:3f:00.0/mdio_bus/r8169-0-3f00/r8169-0-3f00:00/hwmon";
const GPU = "devices/pci0000:00/0000:00:01.0/0000:03:00.0/hwmon";
const ZONE = "devices/virtual/thermal";

let tmp: string;
let root: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "hwmon-")));
  root = join(tmp, "class");
  mkdirSync(root);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function files(dir: string, contents: Record<string, string>) {
  for (const [file, value] of Object.entries(contents)) {
    mkdirSync(dirname(join(tmp, dir, file)), { recursive: true });
    writeFileSync(join(tmp, dir, file), `${value}\n`);
  }
}
/** A chip as sysfs shows it: `class/hwmonN` is a symlink into the device tree. */
function chip(n: number, parent: string, contents: Record<string, string>) {
  files(`${parent}/hwmon${n}`, contents);
  symlinkSync(join(tmp, parent, `hwmon${n}`), join(root, `hwmon${n}`));
}
const nvme = (n: number, parent: string, disk: number, milli: string) =>
  chip(n, `${parent}/nvme${disk}`, {
    name: "nvme",
    temp1_label: "Composite",
    temp1_input: milli,
  });
function zone(n: number, hwmon: number, type: string, milli: string, acpi?: string) {
  const dir = `${ZONE}/thermal_zone${n}`;
  files(dir, { type, ...(acpi ? { "device/path": acpi } : {}) });
  chip(hwmon, dir, { name: `${type}_${n}`, temp1_input: milli });
}

/** The board, with the kernel's numbers chosen by the caller. */
function board(h: number[], disks: [number, number], zones: [number, number]) {
  zone(zones[0], h[0]!, "acpitz", "27800", "\\_TZ_.TZ00");
  chip(h[1]!, NIC, { name: "r8169_0_3f00:00", temp1_input: "36000" });
  nvme(h[2]!, NVME_A, disks[0], "41850");
  nvme(h[3]!, NVME_B, disks[1], "49850");
  zone(zones[1], h[4]!, "pch_cometlake", "54000");
  chip(h[5]!, CPU, {
    name: "coretemp",
    temp1_label: "Package id 0",
    temp1_input: "56000",
    temp2_label: "Core 0",
    temp2_input: "0",
    temp1_max: "80000",
  });
  chip(h[6]!, GPU, { name: "amdgpu", temp1_label: "edge", temp1_input: "22000" });
}
const BOARD = {
  "host:temp:acpitz/\\_TZ_.TZ00/temp1": 27.8,
  "host:temp:r8169_0_3f00:00/0000:3f:00.0/temp1": 36,
  "host:temp:nvme/0000:05:00.0/Composite": 41.85,
  "host:temp:nvme/0000:40:00.0/Composite": 49.85,
  "host:temp:pch_cometlake/temp1": 54,
  "host:temp:coretemp/coretemp.0/Package id 0": 56,
  "host:temp:coretemp/coretemp.0/Core 0": 0,
};

const temps = (deps: TempsDeps = {}) => createTempsCollector({ root, now: () => NOW, ...deps });
const bySubject = async (c: ReturnType<typeof temps>) => {
  const r = await c.collect(ctx);
  if (!("samples" in r)) throw new Error(r.unavailable);
  expect(r.samples.every((s) => s.metric === "temp_c" && s.ts === NOW)).toBe(true);
  return Object.fromEntries(r.samples.map((s) => [s.subject, s.value]));
};
const real = (path: string) => readFile(path, "utf8");
/** Reads the fake tree, except that paths containing `part` do what `instead` does. */
const except = (part: string, instead: () => Promise<string>) => (path: string) =>
  path.includes(part) ? instead() : real(path);
const failing = (part: string, code: string) =>
  except(part, async () => {
    throw errno(code);
  });
const without = (...parts: string[]) =>
  Object.fromEntries(Object.entries(BOARD).filter(([s]) => !parts.some((p) => s.includes(p))));
const unavailable = async (reason: RegExp, deps: TempsDeps = {}) => {
  const r = await temps(deps).collect(ctx);
  expect(r).not.toHaveProperty("samples");
  expect((r as { unavailable: string }).unavailable).toMatch(reason);
};

test("the default root is the kernel's", () => {
  expect(HWMON_ROOT).toBe("/sys/class/hwmon");
});

describe("subjects", () => {
  test("every sensor but the GPU's, in degrees, a read 0 included", async () => {
    board([0, 1, 2, 3, 4, 5, 6], [0, 1], [0, 1]);
    expect(await bySubject(temps())).toEqual(BOARD);
  });

  test("do not move when hwmon, nvme and thermal zone numbers do", async () => {
    board([6, 3, 5, 0, 2, 1, 4], [1, 0], [3, 2]);
    expect(await bySubject(temps())).toEqual(BOARD);
  });

  test("two chips that cannot be told apart are both left out, even if one fails", async () => {
    board([0, 1, 2, 3, 4, 5, 6], [0, 1], [0, 1]);
    zone(5, 7, "pch_cometlake", "60000");
    expect(await bySubject(temps())).toEqual(without("pch_cometlake"));
    const readFile = failing("hwmon7/temp1_input", "EIO");
    expect(await bySubject(temps({ readFile }))).toEqual(without("pch_cometlake"));
  });

  test("two sensors of one chip under one label are both left out", async () => {
    chip(0, CPU, {
      name: "coretemp",
      temp1_label: "Core 0",
      temp1_input: "1000",
      temp2_label: "Core 0",
      temp2_input: "2000",
    });
    await unavailable(/sensor names are ambiguous$/);
  });
});

describe("unreadable", () => {
  beforeEach(() => board([0, 1, 2, 3, 4, 5, 6], [0, 1], [0, 1]));

  test.each(["ENOENT", "EACCES", "EIO", "ENODATA"])(
    "%s on one sensor drops only that sensor",
    async (code) => {
      const readFile = failing("hwmon5/temp1_input", code);
      expect(await bySubject(temps({ readFile }))).toEqual(without("Package id 0"));
    },
  );

  test.each(["", "n/a", "1.5", "9".repeat(30), "-273151"])(
    "a sensor holding %p is dropped, never stored as 0",
    async (text) => {
      const readFile = except("hwmon2/temp1_input", async () => `${text}\n`);
      expect(await bySubject(temps({ readFile }))).toEqual(without("05:00.0"));
    },
  );

  test("a negative temperature is kept", async () => {
    const readFile = except("hwmon4/temp1_input", async () => "-5000\n");
    expect((await bySubject(temps({ readFile })))["host:temp:pch_cometlake/temp1"]).toBe(-5);
  });

  test("an unreadable label drops the sensor rather than renaming it", async () => {
    const readFile = failing("hwmon5/temp1_label", "EIO");
    expect(await bySubject(temps({ readFile }))).toEqual(without("Package id 0"));
  });

  test.each([
    ["the chip name", "hwmon2/name", "05:00.0"],
    ["the zone type", "thermal_zone1/type", "pch_cometlake"],
    ["the zone's ACPI path", "thermal_zone0/device/path", "acpitz"],
  ])("without %s the chip is dropped, not renamed", async (_name, part, gone) => {
    const readFile = failing(part, "EACCES");
    expect(await bySubject(temps({ readFile }))).toEqual(without(gone));
  });

  test("nothing readable is unavailable with a reason", async () => {
    await unavailable(/^no temperature readable under .*; cannot read .*: EACCES$/, {
      readFile: failing("input", "EACCES"),
    });
  });

  test("a missing root, or one with no chips, is unavailable", async () => {
    await unavailable(/^cannot list .*: ENOENT$/, { root: join(tmp, "absent") });
    await unavailable(/^no temperature readable under .*$/, { root: join(tmp, "devices") });
  });
});

describe("blocked reads", () => {
  test("one blocked chip costs no other, is not read again until it settles", async () => {
    board([0, 1, 2, 3, 4, 5, 6], [0, 1], [0, 1]);
    const blocked = Promise.withResolvers<string>();
    let reads = 0;
    const c = temps({
      chipTimeoutMs: 20,
      readFile: except("hwmon5/temp2_input", () =>
        ++reads === 1 ? blocked.promise : Promise.resolve("45000\n"),
      ),
    });
    const first = await c.collect(ctx);
    // The chip's sensor read before the blocked one is kept.
    expect((first as { samples: unknown[] }).samples).toHaveLength(6);
    expect(await bySubject(c)).toEqual(without("coretemp"));
    expect(await bySubject(c)).toEqual(without("coretemp"));
    expect(reads).toBe(1);
    blocked.resolve("0\n");
    await Bun.sleep(0);
    expect((first as { samples: unknown[] }).samples).toHaveLength(6);
    expect(await bySubject(c)).toEqual({ ...BOARD, "host:temp:coretemp/coretemp.0/Core 0": 45 });
    expect(reads).toBe(2);
  });

  test("every chip blocked is unavailable, then pending", async () => {
    nvme(0, NVME_A, 0, "41850");
    let reads = 0;
    const c = temps({
      chipTimeoutMs: 20,
      readFile: except("temp1_input", () => {
        reads += 1;
        return new Promise<string>(() => {});
      }),
    });
    for (let i = 0; i < 2; i++) {
      expect(await c.collect(ctx)).toEqual({
        unavailable: `no temperature readable under ${root}; a sensor read is still pending`,
      });
    }
    expect(reads).toBe(1);
  });
});
