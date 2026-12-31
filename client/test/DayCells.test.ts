import { mount } from "@vue/test-utils";
import { expect, test } from "vitest";
import type { StatusCell } from "@satlink/shared";
import DayCells from "../src/components/DayCells.vue";

// SATL-146 / invariant 16: a gap and an unprobed hour are named in the accessible text and
// carry their own state, so neither can be mistaken for a healthy hour.
test("a gap and an unprobed hour are counted in words and never healthy", () => {
  const cells = [
    { hour: "2026-12-30T10:00:00.000Z", kind: "unprobed" },
    { hour: "2026-12-30T11:00:00.000Z", kind: "unprobed" },
    { hour: "2026-12-30T12:00:00.000Z", kind: "unavailable", reason: "no_data" },
  ] as unknown as StatusCell[];
  const w = mount(DayCells, { props: { cells } });
  expect(w.attributes("aria-label")).toBe("Last 3 hours: 2 unprobed, 1 no data");
  expect(w.findAll('[data-state="healthy"]')).toHaveLength(0);
  expect(w.findAll('[data-state="unprobed"]')).toHaveLength(2);
  expect(w.findAll('[data-state="no data"]')).toHaveLength(1);
});
