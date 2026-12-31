import { expect, test } from "@playwright/test";

// SATL-99: the KPI tiles once pushed the Overview sideways on a narrow phone. The bug is gone;
// this keeps it gone at the widths the panel supports.
test.describe("overview layout", () => {
  for (const width of [320, 360, 390, 480]) {
    test(`no sideways scroll and every KPI tile inside the viewport at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
      await expect(page.getByRole("region", { name: "Key figures" })).toBeVisible();
      const m = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        tileRights: [...document.querySelectorAll(".kpis > .tile")].map(
          (t) => Math.round(t.getBoundingClientRect().right) - window.innerWidth,
        ),
      }));
      expect(m.tileRights).toHaveLength(4);
      expect(m.overflow).toBeLessThanOrEqual(0);
      for (const right of m.tileRights) expect(right).toBeLessThanOrEqual(0);
    });
  }
});
