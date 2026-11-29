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
