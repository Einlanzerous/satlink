import { expect, test, type Page } from "@playwright/test";

// The Delivery board (SATL-143) from the built bundle in Playwright's bundled Firefox, a primary
// browser check and not a proof of the Firefox 160 floor. Synthetic data only (dev/mock-api.ts).
const sidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** The distinct left edges of what a selector matches, to whole pixels. */
const lefts = async (page: Page, selector: string) =>
  new Set(
    await page
      .locator(selector)
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left))),
  );

for (const width of [1440, 1088, 390]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("values line up behind fixed-width chips, with no sideways page scroll", async ({
      page,
    }) => {
      await page.goto("/delivery");
      await expect(page.getByRole("heading", { name: "Versions, prod and dev" })).toBeVisible();
      for (const col of ["prod", "dev", "deploy"]) {
        const value = `.versions td[data-col='${col}'] .mono`;
        expect((await lefts(page, value)).size).toBe(1);
      }
      expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
    });
  });
}

test("a card is as tall as its rows", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.goto("/delivery");
  const card = page.locator(".attention");
  await expect(card).toBeVisible();
  const spare = await card.evaluate((el) => {
    const last = el.lastElementChild!.getBoundingClientRect();
    return el.getBoundingClientRect().bottom - last.bottom;
  });
  // The card's own padding and border, nothing stretched beneath the table.
  expect(spare).toBeLessThanOrEqual(20);
});
