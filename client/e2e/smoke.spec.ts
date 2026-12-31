import { expect, test } from "@playwright/test";

test("the Overview loads from the built bundle", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a lazily loaded board renders on navigation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Practices" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Practices" })).toBeVisible();
});

test.describe("service page layout", () => {
  const tops = (boxes: Array<{ y: number } | null>) => new Set(boxes.map((b) => Math.round(b!.y)));

  for (const width of [1440, 1280, 390]) {
    test(`one heading, the design's layout and no sideways scroll at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/services/svc-alpha");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(["svc-alpha"]);
      await expect(page.getByText("repo-foxtrot", { exact: true })).toBeVisible();
      const tiles = await page.locator(".kpis > .tile").all();
      const rows = tops(await Promise.all(tiles.map((t) => t.boundingBox())));
      expect(rows.size).toBe(width > 900 ? 1 : 2);
      const box = async (card: string) =>
        (await page.locator(`.columns .card.${card}`).boundingBox())!;
      const [traffic, comparison, people, delivery, practices] = await Promise.all(
        ["traffic", "comparison", "people", "delivery", "practices"].map(box),
      );
      // What sits under a card starts one gap below it, whatever the other column's height.
      const follows = (below: typeof traffic, above: typeof traffic) =>
        expect(Math.round(below!.y - above!.y - above!.height)).toBe(20);
      if (width > 900) {
        expect(comparison!.x).toBeGreaterThan(traffic!.x + traffic!.width);
        expect(comparison!.y).toBe(traffic!.y);
        follows(people, traffic);
        follows(delivery, comparison);
        follows(practices, delivery);
      } else {
        follows(comparison, traffic);
        follows(people, comparison);
        follows(delivery, people);
        follows(practices, delivery);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("phone nav overlay", () => {
  test.use({ viewport: { width: 600, height: 800 } });

  test("traps the page behind it and closes on the scrim and Escape", async ({ page }) => {
    await page.goto("/");
    const toggle = page.getByRole("button", { name: "Expand navigation" });
    await toggle.click();
    await expect(page.locator("main")).toHaveAttribute("inert", "");
    // Tabbing never reaches the page behind the overlay.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest("main"))).toBe(false);
    }
    await page.keyboard.press("Escape");
    await expect(page.locator("main")).not.toHaveAttribute("inert", "");

    await toggle.click();
    await page.locator(".scrim").click({ position: { x: 590, y: 400 } });
    await expect(page.locator("main")).not.toHaveAttribute("inert", "");
    await expect(page.locator(".scrim")).toHaveCount(0);
  });
});

for (const path of ["/", "/services"]) {
  for (const width of [390, 1280, 1440]) {
    // happy-dom does no layout, so only a real browser can see a clipped column.
    test(`every 24 h bar fits its card on ${path} at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await page.locator("tbody tr").first().waitFor();
      const clipped = await page.locator("tbody tr .cells").evaluateAll((all) =>
        all.filter((bars) => {
          const card = bars.closest("section")!.getBoundingClientRect();
          const own = bars.getBoundingClientRect();
          return own.width === 0 || own.left < card.left || own.right > card.right;
        }),
      );
      expect(clipped).toHaveLength(0);
    });
  }
}

// Which columns are drawn follows the card's width, which only a real browser knows.
for (const [path, width, columns] of [
  ["/services", 1280, 7],
  ["/services", 1440, 7],
  ["/services", 1024, 4],
  ["/", 1440, 4],
  ["/", 1920, 4],
] as const) {
  test(`${path} at ${width} px draws ${columns} columns, none past the card`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    await page.locator("tbody tr").first().waitFor();
    await expect(page.locator("thead th:visible")).toHaveCount(columns);
    const overflow = await page
      .locator("table")
      .evaluate((table) => table.scrollWidth - table.parentElement!.clientWidth);
    expect(overflow).toBe(0);
  });
}

// Placement, hover, focus and touch are the browser's: happy-dom does no layout and no focus order.
for (const path of ["/", "/services"]) {
  for (const width of [390, 1280, 1440]) {
    test(`the services legend opens inside the window on ${path} at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const button = page.getByRole("button", { name: "Services legend" });
      const note = page.getByRole("tooltip");
      await expect(note).toBeHidden();
      await button.hover();
      await expect(note).toBeVisible();
      const box = (await note.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(900);
      expect(box.width).toBeGreaterThanOrEqual(240);
      // Nothing is on top of it or clipping it.
      for (const [x, y] of [
        [box.x + 4, box.y + 4],
        [box.x + box.width - 4, box.y + box.height - 4],
      ] as const) {
        const own = await page.evaluate(
          ([px, py]) => !!document.elementFromPoint(px!, py!)?.closest('[role="tooltip"]'),
          [x, y],
        );
        expect(own).toBe(true);
      }
      // The pointer can travel from the button into the note.
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 20 });
      await expect(note).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(note).toBeHidden();
    });
  }
}

test("the services legend works from the keyboard", async ({ page }) => {
  await page.goto("/");
  const button = page.getByRole("button", { name: "Services legend" });
  const note = page.getByRole("tooltip");
  await expect(button).toHaveAccessibleDescription(/Grey block: unprobed. Hollow: no data/);
  await button.waitFor();
  // Reached by Tab, so the focus ring is the keyboard's.
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if (await button.evaluate((b) => b === document.activeElement)) break;
  }
  await expect(button).toBeFocused();
  await expect(note).toBeVisible();
  expect(await button.evaluate((b) => getComputedStyle(b).outlineStyle)).toBe("solid");
  await page.keyboard.press("Escape");
  await expect(note).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(note).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(note).toBeHidden();
});

test("the services legend flips above the button at the bottom of the window", async ({ page }) => {
  await page.goto("/");
  const button = page.getByRole("button", { name: "Services legend" });
  // Cut the window off just under the button.
  const at = (await button.boundingBox())!;
  await page.setViewportSize({ width: 1280, height: Math.ceil(at.y + at.height) + 10 });
  await button.hover();
  const note = (await page.getByRole("tooltip").boundingBox())!;
  const trigger = (await button.boundingBox())!;
  expect(note.y).toBeGreaterThanOrEqual(0);
  expect(note.y + note.height).toBeLessThanOrEqual(trigger.y);
  await page.mouse.move(note.x + 20, note.y + note.height / 2, { steps: 20 });
  await expect(page.getByRole("tooltip")).toBeVisible();
});

test.describe("the services legend by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("opens on a tap and closes on a second tap or a tap elsewhere", async ({ page }) => {
    await page.goto("/");
    const button = page.getByRole("button", { name: "Services legend" });
    const note = page.getByRole("tooltip");
    await button.tap();
    await expect(note).toBeVisible();
    await note.tap();
    await expect(note).toBeVisible();
    await button.tap();
    await expect(note).toBeHidden();
    await button.tap();
    await expect(note).toBeVisible();
    await page.getByRole("heading", { level: 1 }).tap();
    await expect(note).toBeHidden();
  });
});

test.describe("an unprobed service", () => {
  const sentence = "No health endpoint is registered.";

  for (const path of ["/", "/services"]) {
    test(`${path} keeps the label and shows the sentence only in its tooltip`, async ({ page }) => {
      await page.goto(path);
      const row = page.getByRole("row").filter({ hasText: "svc-charlie" });
      await expect(row.getByText("Unprobed")).toBeVisible();
      const note = row.getByRole("tooltip");
      await expect(note).toBeHidden();
      const trigger = row.getByRole("button", { name: "Unprobed" });
      await expect(trigger).toHaveText("?Unprobed");
      // The text, not only the glyph, is the target.
      await row.getByText("Unprobed", { exact: true }).hover();
      await expect(note).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(note).toBeHidden();
      await trigger.focus();
      await expect(note).toBeVisible();
      await expect(note).toHaveText(sentence);
      await page.keyboard.press("Escape");
      await expect(note).toBeHidden();
    });
  }
});

// The same tooltip on the Services page and the Overview's card for a reading with no value; the
// sentence is never printed in a cell and the rows stay as they were.
for (const [path, width] of [
  ["/services", 1440],
  ["/services", 1280],
  ["/", 1440],
] as const) {
  test(`a gap's reason is a tooltip on its label on ${path} at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    const row = page.locator("tbody tr", { hasText: "svc-echo" }).first();
    await row.waitFor();
    const sentence = "No sample in the last 24 hours.";
    const trigger = row.locator("td.p95").getByRole("button", { name: "Unavailable" });
    await expect(trigger).toBeVisible();
    // Printed nowhere in the table, and no native title to compete with the tooltip.
    await expect(page.locator("tbody .detail")).toHaveCount(0);
    await expect(page.locator("tbody").getByText(sentence).locator("visible=true")).toHaveCount(0);
    await expect(row.locator("td[title]")).toHaveCount(0);
    await expect(trigger).toHaveAccessibleDescription(sentence);
    await trigger.hover();
    await expect(page.getByRole("tooltip").filter({ hasText: sentence })).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip").filter({ hasText: sentence })).toBeHidden();
    await trigger.focus();
    await expect(page.getByRole("tooltip").filter({ hasText: sentence })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip").filter({ hasText: sentence })).toBeHidden();
    // Inside the card, and nothing scrolls sideways.
    await trigger.hover();
    const box = (await page.getByRole("tooltip").filter({ hasText: sentence }).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });
}

test("on the Services page a reason wraps to at most two lines and an ordinary row stays one", async ({
  page,
}) => {
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/services");
    await page.locator("tbody tr").first().waitFor();
    const heights = await page
      .locator("tbody tr")
      .evaluateAll((rows) =>
        Object.fromEntries(
          rows.map((r) => [r.querySelector("a")!.textContent, r.getBoundingClientRect().height]),
        ),
      );
    expect(heights["svc-alpha"]).toBe(44);
    for (const h of Object.values(heights)) expect(h).toBeLessThanOrEqual(2 * 44);
  }
});
