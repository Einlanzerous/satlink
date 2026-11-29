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
