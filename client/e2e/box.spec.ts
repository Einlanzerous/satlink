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

for (const width of [390, 1440]) {
  test(`the tiles, and the chart cards, are one size each at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/box");
    for (const selector of [".tiles > *", ".charts > *"]) {
      await expect(page.locator(selector).first()).toBeVisible();
      const sizes = await page.locator(selector).evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect();
          return `${Math.round(r.width)}x${Math.round(r.height)}`;
        }),
      );
      expect(new Set(sizes).size).toBe(1);
    }
  });
}

test("hovering a chart shows the value and the time, inside the card", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/box");
  const card = page.locator('[data-chart="memory"]');
  const plot = card.locator(".plot");
  for (const share of [0.01, 0.99]) {
    const box = (await plot.boundingBox())!;
    await page.mouse.move(box.x + box.width * share, box.y + box.height / 2);
    await expect(card.locator(".readout")).toBeVisible();
    for (const label of [".readout", "time"]) {
      const at = (await card.locator(label).boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width + 1);
    }
  }
});
