import { mount } from "@vue/test-utils";
import { describe, expect, test } from "vitest";
import type { BoxCard, DiskForecastView } from "@satlink/shared";
import StorageTile from "../src/components/StorageTile.vue";
import { summarizeStorage } from "../src/lib/storage";
import { syntheticDisks } from "../dev/seed";

const NOW = new Date("2026-11-13T12:00:00Z");
const TOTAL = 10_000;
const FORECAST: DiskForecastView = { kind: "not_filling" };

type Disk = BoxCard["disks"][number];

/** A readable drive of TOTAL bytes with `free` bytes free. */
function disk(mount: string, free: number, deviceId: number | null = null, total = TOTAL): Disk {
  const used = total - free;
  return {
    mount,
    reading: {
      kind: "value",
      source: "disk",
      asOf: NOW.toISOString(),
      stale: false,
      value: {
        mount,
        usedBytes: used,
        totalBytes: total,
        usedFraction: used / total,
        deviceId,
        forecast: FORECAST,
      },
    },
  };
}
const unavailable = (mount: string): Disk => ({
  mount,
  reading: {
    kind: "unavailable",
    source: `host-disk:${mount}`,
    reason: "collector_error",
    asOf: null,
    stale: false,
  },
});
const notWired = (mount: string): Disk => ({
  mount,
  reading: { kind: "not_wired", ticket: "SATL-61", note: "Nothing measures this yet." },
});

const tile = (disks: Disk[]) => mount(StorageTile, { props: { disks } });
const tone = (disks: Disk[]) => tile(disks).get("[data-testid=storage]").attributes("data-tone");

describe("tone thresholds at the boundaries (card and drive)", () => {
  test.each([
    [1501, "ok"],
    [1500, "yellow"],
    [1499, "yellow"],
    [701, "yellow"],
    [700, "red"],
    [699, "red"],
  ])("%d of 10000 bytes free is %s", (free, expected) => {
    const w = tile([disk("/d", free, 1)]);
    expect(w.get("[data-testid=storage]").attributes("data-tone")).toBe(expected);
    expect(summarizeStorage([disk("/d", free, 1)]).counted[0]?.tone).toBe(expected);
  });

  test("the card takes the worst drive's tone, not the total's", () => {
    // 95% free overall, one drive at 5%
    expect(tone([disk("/big", 9_900, 1, 10_000), disk("/small", 5, 2, 100)])).toBe("red");
    expect(tone([disk("/big", 9_900, 1, 10_000), disk("/small", 15, 2, 100)])).toBe("yellow");
  });

  test("collapsed, it names the drive highest on the scale, with the word as well as the colour", () => {
    const w = tile([
      disk("/a", 5_000, 1),
      disk("/b", 1_000, 2),
      disk("/c", 600, 3),
      disk("/d", 650, 4),
    ]);
    const worst = w.get("[data-testid=storage-worst]").text();
    expect(worst).toContain("/c");
    expect(worst).toContain("Critical");
    expect(w.text()).toContain("Critical");
  });

  test("an ok drive is named too, without a warning word", () => {
    const w = tile([disk("/a", 5_000, 1), disk("/b", 4_000, 2)]);
    expect(w.get("[data-testid=storage-worst]").text()).toContain("/b");
    expect(w.text()).not.toMatch(/Low|Critical/);
  });
});

describe("totals", () => {
  test("free and capacity are over the readable drives only", () => {
    const w = tile([disk("/a", 5_000, 1), disk("/b", 2_500, 2), unavailable("/c")]);
    const s = summarizeStorage([disk("/a", 5_000, 1), disk("/b", 2_500, 2), unavailable("/c")]);
    expect(s.totals).toMatchObject({ freeBytes: 7_500, totalBytes: 20_000 });
    expect(w.get("[data-testid=storage-readable]").text()).toContain("2 of 3 drives readable");
  });

  test("no 'N of M' sentence when every drive is readable", () => {
    expect(
      tile([disk("/a", 5_000, 1), disk("/b", 2_500, 2)])
        .find("[data-testid=storage-readable]")
        .exists(),
    ).toBe(false);
  });

  test("an unreadable drive is unavailable in the list: never zero, never missing, no colour", () => {
    const w = tile([disk("/a", 5_000, 1), unavailable("/gone"), notWired("/later")]);
    const items = w.findAll("[data-testid=storage-list] li");
    expect(items).toHaveLength(3);
    expect(items[1]?.text()).toContain("/gone");
    expect(items[1]?.text()).toContain("Unavailable");
    expect(items[1]?.text()).not.toMatch(/\b0(\.0)? ?(GB|TB)|%/);
    expect(items[2]?.text()).toContain("Not wired");
    expect(items[2]?.text()).toContain("SATL-61");
    expect(w.findAll("[data-testid=storage-stack] .seg")).toHaveLength(1);
    expect(w.get("[data-testid=storage-readable]").text()).toContain("1 of 3 drives readable");
  });

  test("an unreadable drive never colours the card", () => {
    expect(tone([disk("/a", 5_000, 1), unavailable("/gone")])).toBe("ok");
  });

  test("nothing readable: no total, no colour, says so", () => {
    const w = tile([unavailable("/a"), notWired("/b")]);
    expect(w.get("[data-testid=storage]").attributes("data-tone")).toBe("none");
    expect(w.find("[data-testid=storage-total]").exists()).toBe(false);
    expect(w.find("[data-testid=storage-stack]").exists()).toBe(false);
    expect(w.get("[data-testid=storage-none]").text()).toContain("No drive could be read");
    expect(w.get("[data-testid=storage-readable]").text()).toContain("0 of 2 drives readable");
  });

  test("no disks configured at all draws no total either", () => {
    const w = tile([]);
    expect(w.find("[data-testid=storage-total]").exists()).toBe(false);
    expect(w.find("[data-testid=storage-readable]").exists()).toBe(false);
  });

  test("a reading that contradicts itself is not a number and not counted", () => {
    const bad = disk("/bad", 0, 9);
    if (bad.reading.kind === "value") bad.reading.value.usedBytes = TOTAL + 1;
    const s = summarizeStorage([disk("/a", 5_000, 1), bad]);
    expect(s.counted).toHaveLength(1);
    expect(s.readable).toBe(1);
    expect(s.drives[1]?.kind).toBe("inconsistent");
  });
});

describe("one filesystem under two paths is counted once", () => {
  const disks = [
    disk("/data", 3_000, 77),
    disk("/data/bind", 3_000, 77),
    disk("/other", 2_000, 78),
  ];

  test("by device id: the total and the bars count it once", () => {
    const s = summarizeStorage(disks);
    expect(s.totals).toMatchObject({ freeBytes: 5_000, totalBytes: 20_000 });
    expect(s.counted.map((d) => d.mount)).toEqual(["/data", "/other"]);
    expect(s.duplicates).toBe(1);
    expect(s.readable).toBe(3);
    const w = tile(disks);
    expect(w.findAll("[data-testid=storage-stack] .seg")).toHaveLength(2);
    expect(w.get("[data-testid=storage-dup]").text()).toContain("counted once");
    expect(w.findAll("[data-testid=storage-list] li")[1]?.text()).toContain(
      "Same filesystem as /data",
    );
    // all three paths are readable: no "N of M" sentence
    expect(w.find("[data-testid=storage-readable]").exists()).toBe(false);
  });

  test("a duplicate cannot colour the card on its own", () => {
    const w = tile([disk("/data", 5_000, 77), disk("/data/bind", 100, 77)]);
    expect(w.get("[data-testid=storage]").attributes("data-tone")).toBe("ok");
  });

  test("without a device id nothing is merged, and the tile says it could not tell", () => {
    const noId = [disk("/a", 3_000, null), disk("/b", 3_000, null)];
    const s = summarizeStorage(noId);
    expect(s.counted).toHaveLength(2);
    expect(s.duplicates).toBe(0);
    expect(s.undeduplicable).toBe(2);
    expect(tile(noId).get("[data-testid=storage-nodev]").text()).toContain(
      "report no filesystem id",
    );
  });

  test("a single drive without an id has nothing to be confused with", () => {
    expect(
      tile([disk("/a", 3_000, null)])
        .find("[data-testid=storage-nodev]")
        .exists(),
    ).toBe(false);
  });
});

describe("the expand control", () => {
  test("collapsed by default, a real button with aria-expanded wired to the list", async () => {
    const w = tile([disk("/a", 5_000, 1), disk("/b", 2_000, 2)]);
    const btn = w.get("button");
    expect(btn.attributes("type")).toBe("button");
    expect(btn.attributes("aria-expanded")).toBe("false");
    const list = w.get("[data-testid=storage-list]");
    expect(btn.attributes("aria-controls")).toBe(list.attributes("id"));
    expect(list.attributes("style")).toContain("display: none");
    expect(btn.text()).toContain("Show 2 drives");

    await btn.trigger("click");
    expect(btn.attributes("aria-expanded")).toBe("true");
    expect(list.attributes("style") ?? "").not.toContain("display: none");
    expect(btn.text()).toContain("Hide 2 drives");
    expect(list.text()).toContain("/a");
    expect(list.text()).toContain("/b");

    await btn.trigger("click");
    expect(btn.attributes("aria-expanded")).toBe("false");
    expect(list.attributes("style")).toContain("display: none");
  });

  test("it is keyboard-reachable: a native button, never tabindex -1", () => {
    const btn = tile([disk("/a", 5_000, 1)]).get("button");
    expect(btn.element.tagName).toBe("BUTTON");
    expect(btn.attributes("tabindex")).toBeUndefined();
    expect(btn.attributes("disabled")).toBeUndefined();
  });

  test("each readable row gives path, used, free and percent, with the same colour rules", async () => {
    const w = tile([disk("/ok", 5_000, 1), disk("/low", 1_500, 2), disk("/crit", 700, 3)]);
    await w.get("button").trigger("click");
    const rows = w.findAll("[data-testid=storage-list] li");
    expect(rows[0]?.text()).toContain("/ok");
    expect(rows[0]?.text()).toMatch(/used of .*free \(50\.00% used, 50\.00% free\)/);
    expect(rows[1]?.text()).toContain("Low");
    expect(rows[1]?.text()).toContain("15.00% free");
    expect(rows[2]?.text()).toContain("Critical");
    expect(rows[2]?.text()).toContain("7.00% free");
  });
});

describe("the mock seed's storage cases", () => {
  test("a dozen drives: one yellow, one red, one unavailable, one not wired, one duplicate", () => {
    const many = syntheticDisks("many", NOW);
    expect(many).toHaveLength(12);
    const s = summarizeStorage(many);
    expect(s.counted.filter((d) => d.tone === "yellow")).toHaveLength(1);
    expect(s.counted.filter((d) => d.tone === "red")).toHaveLength(1);
    expect(s.duplicates).toBe(1);
    expect(s.readable).toBe(10);
    expect(s.worst?.mount).toBe("/pool-06");
    expect(tile(many).get("[data-testid=storage-readable]").text()).toContain("10 of 12");
  });

  test("the levels case sits exactly on the yellow line", () => {
    const s = summarizeStorage(syntheticDisks("levels", NOW));
    expect(s.counted.map((d) => d.tone)).toEqual(["ok", "yellow", "red"]);
  });
});
