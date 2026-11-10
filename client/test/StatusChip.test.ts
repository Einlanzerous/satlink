import { mount } from "@vue/test-utils";
import { describe, expect, test } from "vitest";
import { PRACTICE_CELL_STATES, SERVICE_HEALTH_STATES } from "@satlink/shared";
import StatusChip from "../src/components/StatusChip.vue";

// Glyphs and colours for the four practice states are the design's legend.
const EXPECTED = {
  healthy: { glyph: "✓", tone: "ok", label: "Healthy" },
  unhealthy: { glyph: "✕", tone: "bad", label: "Unhealthy" },
  unreachable: { glyph: "!", tone: "warn", label: "Unreachable" },
  unprobed: { glyph: "?", tone: "neutral", label: "Unprobed" },
  present: { glyph: "✓", tone: "ok", label: "Present" },
  stale: { glyph: "!", tone: "warn", label: "Stale" },
  missing: { glyph: "✕", tone: "bad", label: "Missing" },
  not_applicable: { glyph: "–", tone: "neutral", label: "Not applicable" },
  unreadable: { glyph: "?", tone: "neutral", label: "Unreadable" },
} as const;

describe("StatusChip", () => {
  for (const state of [...SERVICE_HEALTH_STATES, ...PRACTICE_CELL_STATES]) {
    test(`renders ${state} with its own glyph, tone and label`, () => {
      const wrapper = mount(StatusChip, { props: { state } });
      const want = EXPECTED[state];
      expect(wrapper.attributes("data-state")).toBe(state);
      expect(wrapper.classes()).toContain(`tone-${want.tone}`);
      expect(wrapper.find(".glyph").text()).toBe(want.glyph);
      expect(wrapper.text()).toContain(want.label);
    });
  }

  test("covers every stored state and nothing else", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(
      [...SERVICE_HEALTH_STATES, ...PRACTICE_CELL_STATES].sort(),
    );
  });

  test("unprobed and unreadable never share a tone with a healthy reading", () => {
    for (const state of ["unprobed", "unreadable", "unreachable"] as const) {
      const wrapper = mount(StatusChip, { props: { state } });
      expect(wrapper.classes()).not.toContain("tone-ok");
    }
  });

  test("compact form keeps the label for assistive tech", () => {
    const wrapper = mount(StatusChip, { props: { state: "stale", compact: true } });
    expect(wrapper.classes()).toContain("compact");
    expect(wrapper.find(".sr-only").text()).toBe("Stale");
    expect(wrapper.attributes("title")).toBe("Stale");
  });
});
