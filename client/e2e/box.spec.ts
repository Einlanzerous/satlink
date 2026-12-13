import { expect, test } from "@playwright/test";

// happy-dom does no layout, so only a real browser can see a clipped card or an uneven column.
for (const width of [390, 900, 1440]) {
  test(`The box has no sideways scroll at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/box");
    await expect(page.getByRole("heading", { level: 1, name: "The box" })).toBeVisible();
    await expect(page.locator(".containers tbody tr")).toHaveCount(6);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
}

test("the range toggle redraws the charts", async ({ page }) => {
  await page.goto("/box");
  await page.getByRole("button", { name: "30 d" }).click();
  await expect(page).toHaveURL(/range=30d/);
  await expect(page.locator('[data-chart="cpu"]')).toContainText("30 d ago");
});

test("a card is as tall as its content, not as its neighbour", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/box");
  const containers = (await page.locator(".containers").boundingBox())!;
  const storage = (await page.locator(".storage").boundingBox())!;
  expect(storage.x).toBeGreaterThan(containers.x + containers.width);
  expect(Math.round(storage.height)).not.toBe(Math.round(containers.height));
});
