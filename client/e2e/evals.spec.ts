import { expect, test, type Page } from "@playwright/test";

// The Evals board (SATL-165) from the built bundle in Playwright's bundled Firefox, a primary
// browser check and not a proof of the Firefox 160 floor. Synthetic data only: the mock picks the
// state per browser context by cookie (dev/mock-api.ts).
async function open(page: Page, state: string) {
  await page
    .context()
    .addCookies([{ name: "satlink-evals", value: state, url: test.info().project.use.baseURL! }]);
  await page.goto("/evals");
  await expect(page.getByRole("heading", { name: "Plan reviewer" })).toBeVisible();
}

const sidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const width of [1440, 1088, 390]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the board draws its figures and labels the rest, with no sideways scroll", async ({
      page,
    }) => {
      await open(page, "value");
      await expect(page.getByRole("rowheader", { name: /Turn budget exhausted/ })).toBeVisible();
      await expect(page.getByText("Not wired", { exact: true })).toHaveCount(4);
      await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
      expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
    });
  });
}

test("an unavailable reviewer draws no table", async ({ page }) => {
  await open(page, "unavailable");
  await expect(page.getByRole("table")).toHaveCount(0);
});
