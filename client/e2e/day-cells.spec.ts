import { expect, test } from "@playwright/test";

// SATL-146: a gap hour and an unprobed run are legible and unlike each other, in both themes.
for (const scheme of ["light", "dark"] as const) {
  test(`gap and unprobed cells are drawn apart in ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/services");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    const style = (state: string) =>
      page
        .locator(`.cell[data-state="${state}"]`)
        .first()
        .evaluate((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, border: s.borderTopStyle, width: s.borderTopWidth };
        });
    const gap = await style("no data");
    const unprobed = await style("unprobed");
    // Outline against fill: a shape difference, so colour is not the only signal.
    expect(gap.border).toBe("solid");
    expect(gap.width).toBe("1px");
    expect(gap.bg).toBe("rgba(0, 0, 0, 0)");
    expect(unprobed.border).toBe("none");
    expect(unprobed.bg).not.toBe("rgba(0, 0, 0, 0)");
    const ok = await style("healthy");
    expect(unprobed.bg).not.toBe(ok.bg);
  });
}
