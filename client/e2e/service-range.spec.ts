import { expect, test, type Page } from "@playwright/test";

// The built bundle in Firefox against the synthetic mock (SATL-66 row 1). The range control sits in
// the Traffic card; only the plot waits for a range, the tiles and the control stay.
const control = (page: Page) => page.getByRole("group", { name: "Chart time range" });
const title = (page: Page) => page.locator(".traffic h2");
const plot = (page: Page) => page.locator(".traffic svg[role=img]");
const isServiceRead = (url: URL, range: string) =>
  url.pathname === "/api/services/svc-alpha" && url.searchParams.get("range") === range;

test("each preset draws a plot under a title naming it, the URL carries the choice, a reload keeps it", async ({
  page,
}) => {
  await page.goto("/services/svc-alpha");
  await expect(plot(page)).toBeVisible();
  await expect(title(page)).toHaveText("Requests and errors, last 24 h");
  for (const [label, range] of [
    ["1 h", "1h"],
    ["3 h", "3h"],
    ["24 h", "24h"],
    ["3 d", "3d"],
  ] as const) {
    await control(page).getByRole("button", { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`range=${range}`));
    await expect(title(page)).toHaveText(`Requests and errors, last ${label}`);
    await expect(control(page).getByRole("button", { name: label })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(plot(page)).toBeVisible();
    await expect(plot(page)).toHaveAttribute("aria-label", new RegExp(`last ${label}`));
  }
  await page.reload();
  await expect(control(page).getByRole("button", { name: "3 d" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(title(page)).toHaveText("Requests and errors, last 3 d");
  await expect(plot(page)).toBeVisible();
});

test("the 3 d plot has its own ticks, date at midnight, and ends in now", async ({ page }) => {
  await page.goto("/services/svc-alpha?range=3d");
  await expect(plot(page)).toBeVisible();
  const ticks = page.locator(".traffic .xaxis span");
  await expect(ticks.last()).toHaveText("now");
  expect(await ticks.count()).toBeGreaterThanOrEqual(5);
  // three days always cross local midnight at least twice, and the tick there is a date
  const texts = await ticks.allTextContents();
  expect(texts.filter((t) => /^\d{1,2} [A-Z][a-z]{2}$/.test(t)).length).toBeGreaterThanOrEqual(2);
});

for (const mode of ["held open", "answered 503"] as const) {
  test(`with the 3 d read ${mode} the control, the focus and the tiles stay and no plot is drawn; 24 h by keyboard draws it`, async ({
    page,
  }) => {
    await page.goto("/services/svc-alpha");
    await expect(plot(page)).toBeVisible();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) => isServiceRead(url, "3d"),
      async (route) => {
        if (mode === "held open") await gate;
        return mode === "held open"
          ? route.abort()
          : route.fulfill({ status: 503, json: { error: "service unavailable" } });
      },
    );
    const three = control(page).getByRole("button", { name: "3 d" });
    await three.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/range=3d/);
    await expect(title(page)).toHaveText("Requests and errors, last 3 d");
    await expect(control(page)).toBeVisible();
    await expect(three).toBeFocused();
    await expect(page.locator(".kpis")).toBeVisible();
    await expect(plot(page)).toHaveCount(0);
    await expect(page.locator(".traffic .plot-state")).toContainText("Loading the last 3 d");

    // the keyboard: back to 24 h with Shift+Tab, Enter
    await page.keyboard.press("Shift+Tab");
    await expect(control(page).getByRole("button", { name: "24 h" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(title(page)).toHaveText("Requests and errors, last 24 h");
    await expect(plot(page)).toBeVisible();
    release();
  });
}
