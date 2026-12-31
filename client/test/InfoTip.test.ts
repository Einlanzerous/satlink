import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createMemoryHistory } from "vue-router";
import { afterEach, describe, expect, test } from "vitest";
import { syntheticOverview } from "../dev/seed";
import InfoTip from "../src/components/InfoTip.vue";
import ServicesTable from "../src/components/ServicesTable.vue";
import { createAppRouter } from "../src/router";

const mounted: VueWrapper[] = [];
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

function tip() {
  const w = mount(InfoTip, {
    props: { label: "Legend" },
    slots: { default: "What it means." },
    attachTo: document.body,
  });
  mounted.push(w);
  const button = w.get("button");
  const note = w.get('[role="tooltip"]');
  const shown = () => (note.element as HTMLElement).style.display !== "none";
  return { w, button, note, shown };
}
const escape = async (init: KeyboardEventInit = {}) => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", ...init }));
  await nextTick();
};

describe("InfoTip", () => {
  test("is closed at first, with the button already described by the note", () => {
    const { button, note, shown } = tip();
    expect(shown()).toBe(false);
    expect(button.attributes("aria-label")).toBe("Legend");
    expect(button.attributes("aria-describedby")).toBe(note.attributes("id"));
    expect(note.text()).toBe("What it means.");
  });

  test("a hovering mouse opens it and leaving closes it", async () => {
    const { w, shown } = tip();
    await w.trigger("pointerenter", { pointerType: "mouse" });
    expect(shown()).toBe(true);
    await w.trigger("pointerleave", { pointerType: "mouse" });
    expect(shown()).toBe(false);
  });

  test("a touch is not a hover: a tap opens it and a second tap closes it", async () => {
    const { w, button, shown } = tip();
    await w.trigger("pointerenter", { pointerType: "touch" });
    expect(shown()).toBe(false);
    await button.trigger("click");
    await w.trigger("pointerleave", { pointerType: "touch" });
    expect(shown()).toBe(true);
    await button.trigger("click");
    expect(shown()).toBe(false);
  });

  test("a click pins it past the mouse leaving", async () => {
    const { w, button, shown } = tip();
    await w.trigger("pointerenter", { pointerType: "mouse" });
    await button.trigger("click");
    await w.trigger("pointerleave", { pointerType: "mouse" });
    expect(shown()).toBe(true);
  });

  test("focus opens it, focus leaving closes it, focus moving into the note does not", async () => {
    const { button, note, shown } = tip();
    await button.trigger("focus");
    expect(shown()).toBe(true);
    await button.trigger("focusout", { relatedTarget: note.element });
    expect(shown()).toBe(true);
    await button.trigger("focusout", { relatedTarget: document.body });
    expect(shown()).toBe(false);
  });

  test("Escape closes it however it was opened, but not while an input method is composing", async () => {
    const { w, button, shown } = tip();
    await w.trigger("pointerenter", { pointerType: "mouse" });
    await button.trigger("focus");
    await button.trigger("click");
    await escape({ isComposing: true });
    expect(shown()).toBe(true);
    await escape();
    expect(shown()).toBe(false);
    await button.trigger("click");
    expect(shown()).toBe(true);
  });

  test("a press elsewhere closes it and a press on the note does not", async () => {
    const { button, note, shown } = tip();
    await button.trigger("click");
    await note.trigger("pointerdown");
    expect(shown()).toBe(true);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await nextTick();
    expect(shown()).toBe(false);
  });
});

describe("the services legend", () => {
  test("is behind the info button and says what the bars draw", async () => {
    const router = createAppRouter(createMemoryHistory());
    await router.push("/services");
    const seed = syntheticOverview("prod");
    const w = mount(ServicesTable, {
      props: { services: seed.services, env: seed.env, generatedAt: seed.generatedAt },
      global: { plugins: [router] },
    });
    mounted.push(w);
    const button = w.get('button[aria-label="Services legend"]');
    const note = w.get(`[id="${button.attributes("aria-describedby")}"]`);
    expect(note.findAll("li").map((li) => li.text())).toEqual([
      "Bars: last 24 h, one cell per hour.",
      "Shorter: a failed probe (shortest: unhealthy).",
      "Grey block: unprobed. Hollow: no data. Never a good hour.",
      "Blue chip: dev is ahead.",
    ]);
    expect((note.element as HTMLElement).style.display).toBe("none");
  });
});
