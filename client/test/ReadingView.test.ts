import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Reading, Unprobed, UnavailableReason } from "@satlink/shared";
import { UNAVAILABLE_REASONS } from "@satlink/shared";
import ReadingView from "../src/components/ReadingView.vue";
import { describeReading, REASON_TEXT, type AnyReading } from "../src/lib/reading";

const base = { source: "probe", asOf: "2026-11-10T12:00:00.000Z", stale: false };
const value: Reading<number> = { kind: "value", value: 42, ...base };
const unprobed: Unprobed = { kind: "unprobed", ...base };
const notWired: Reading<number> = { kind: "not_wired", ticket: "SATL-9", note: "No alerts yet." };
const unavailable: Reading<number> = {
  kind: "unavailable",
  source: "probe",
  reason: "collector_error",
  asOf: "2026-11-10T12:00:00.000Z",
  lastGoodAt: "2026-11-10T11:30:00.000Z",
  stale: false,
};

// A new kind in the shared types makes this table fail to compile until a case is added here,
// the same way describeReading and ReadingView do.
const BY_KIND = {
  value,
  unprobed,
  not_wired: notWired,
  unavailable,
} satisfies Record<AnyReading<number>["kind"], AnyReading<number>>;

// The view prints a bare HH:MM only for today. The fixtures above are fixed instants, so the clock
// is pinned to the same day: without this the suite passes on the day it is written and fails after.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-10T13:00:00.000Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

function render(reading: AnyReading<number>) {
  return mount(ReadingView<number>, {
    props: { reading },
    slots: { value: `<template #value="{ value }"><b class="v">{{ value }} ms</b></template>` },
  });
}

describe("ReadingView", () => {
  test("every kind renders its own state", () => {
    for (const [kind, reading] of Object.entries(BY_KIND)) {
      expect(render(reading).attributes("data-kind")).toBe(kind);
      expect(describeReading(reading)).toBeDefined();
    }
  });

  test("a value shows the value with its unit and no stale mark", () => {
    const w = render(value);
    expect(w.get(".v").text()).toBe("42 ms");
    expect(w.find(".stale-mark").exists()).toBe(false);
  });

  test("a stale value stays visible and is marked with the time", () => {
    const w = render({ ...value, stale: true });
    expect(w.get(".v").text()).toBe("42 ms");
    expect(w.get(".stale-mark").text()).toMatch(/^stale, as of \d\d:\d\d$/);
  });

  test("unprobed is its own look: neutral, never the healthy tone", () => {
    const w = render(unprobed);
    const chip = w.get("[data-state]");
    expect(chip.attributes("data-state")).toBe("unprobed");
    expect(chip.classes()).toContain("tone-neutral");
    expect(chip.classes()).not.toContain("tone-ok");
    expect(w.text()).toContain("Unprobed");
    expect(w.text()).not.toMatch(/healthy/i);
    expect(w.find(".v").exists()).toBe(false);
  });

  test("unprobed keeps its label and puts the sentence in a tooltip, in the full and compact view", () => {
    for (const compact of [false, true]) {
      const w = mount(ReadingView<number>, { props: { reading: unprobed, compact } });
      const sentence = describeReading(unprobed).detail;
      expect(sentence).toBe("No health endpoint is registered.");
      // Visible text is the label alone; the sentence is only in the tooltip, described by the button.
      expect(w.get(".chip").text()).toContain("Unprobed");
      expect(w.find(".detail").exists()).toBe(false);
      const note = w.get('[role="tooltip"]');
      expect(note.text()).toBe(sentence);
      // The whole chip is the one trigger: glyph and text inside a single button, no icon beside it.
      const buttons = w.findAll("button");
      expect(buttons).toHaveLength(1);
      const button = buttons[0]!;
      expect(button.text()).toBe("?Unprobed");
      // Name is the visible text (the glyph is aria-hidden); no aria-label that could drop it.
      expect(button.attributes("aria-label")).toBeUndefined();
      expect(button.get(".glyph").attributes("aria-hidden")).toBe("true");
      expect(button.attributes("aria-describedby")).toBe(note.attributes("id"));
      expect(w.find("svg").exists()).toBe(false);
      expect(w.findAll(".chip, .label, .detail").map((e) => e.text())).not.toContain(sentence);
    }
  });

  test("hovering the text, not only the glyph, opens the tooltip; Escape closes it", async () => {
    const w = mount(ReadingView<number>, { props: { reading: unprobed }, attachTo: document.body });
    const note = w.get('[role="tooltip"]').element as HTMLElement;
    expect(note.style.display).toBe("none");
    // pointerenter does not bubble: the chip is the tip's root, so entering any part of it (text
    // included) is this event on it. The e2e hovers the text itself.
    await w.get(".chip").trigger("pointerenter", { pointerType: "mouse" });
    expect(note.style.display).not.toBe("none");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await w.vm.$nextTick();
    expect(note.style.display).toBe("none");
    w.unmount();
  });

  test("not_wired says what wires it and draws no value", () => {
    const w = render(notWired);
    expect(w.text()).toContain("Not wired");
    expect(w.text()).toContain("SATL-9");
    expect(w.text()).toContain("No alerts yet.");
    expect(w.find(".v").exists()).toBe(false);
  });

  test("unavailable gives the reason class in words and the last good time", () => {
    const w = render(unavailable);
    expect(w.text()).toContain("Unavailable");
    expect(w.text()).toContain(REASON_TEXT.collector_error);
    expect(w.text()).toMatch(/Last good \d\d:\d\d\./);
    expect(w.text()).not.toContain("collector_error");
    expect(w.find(".v").exists()).toBe(false);
  });

  test("every unavailable reason has words of its own", () => {
    const texts = UNAVAILABLE_REASONS.map((r: UnavailableReason) => REASON_TEXT[r]);
    expect(new Set(texts).size).toBe(UNAVAILABLE_REASONS.length);
    expect(texts.every((t) => t.length > 10)).toBe(true);
  });

  test("compact keeps the label and moves the explanation into the shared InfoTip", () => {
    for (const reading of [notWired, unavailable]) {
      const sentence = describeReading(reading).detail;
      const w = mount(ReadingView<number>, { props: { reading, compact: true } });
      expect(w.find(".detail").exists()).toBe(false);
      expect(w.find("[title]").exists()).toBe(false);
      const note = w.get('[role="tooltip"]');
      expect(note.text()).toBe(sentence);
      // One button, named by the visible label alone, no icon beside it.
      const button = w.get("button");
      expect(w.findAll("button")).toHaveLength(1);
      expect(button.text()).toBe(describeReading(reading).label);
      expect(button.attributes("aria-label")).toBeUndefined();
      expect(button.attributes("aria-describedby")).toBe(note.attributes("id"));
      expect(w.find("svg").exists()).toBe(false);
      expect(button.find("[data-kind]").exists()).toBe(false);
    }
  });

  test("not compact still prints the sentence, with no tooltip", () => {
    const w = render(notWired);
    expect(w.get(".detail").text()).toContain("No alerts yet.");
    expect(w.find("button").exists()).toBe(false);
  });

  test("a compact stale unavailable reading keeps its as-of mark printed", () => {
    const stale: AnyReading<number> = { ...unavailable, stale: true, asOf: "2026-01-01T10:00:00Z" };
    const w = mount(ReadingView<number>, { props: { reading: stale, compact: true } });
    expect(w.get(".stale-mark").text()).toContain("stale, as of");
    expect(w.get("button").text()).not.toContain("stale");
  });
});
