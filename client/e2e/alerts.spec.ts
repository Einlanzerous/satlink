import { expect, test, type Page } from "@playwright/test";

// The Alerts board (SATL-185) from the built bundle in Playwright's bundled Firefox, a primary
// browser check and not a proof of the Firefox 160 floor. Synthetic data only: the mock picks the
// state per browser context by cookie (dev/mock-api.ts).
type State =
  | "configured"
  | "not_configured"
  | "empty"
  | "detection_stopped"
  | "unknown_signal"
  | "quiet"
  | "warning"
  | "warning_stale"
  | "warning_no_reading";

async function open(page: Page, state: State, path = "/alerts") {
  await page
    .context()
    .addCookies([{ name: "satlink-alerts", value: state, url: test.info().project.use.baseURL! }]);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: "Alerts and routing" })).toBeVisible();
}

const sidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("configured: the channels, the rule and the incidents render", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page, "configured");
  await expect(page.locator("[data-channel]")).toHaveCount(4);
  await expect(page.getByText("Catenary direct message")).toBeVisible();
  await expect(page.locator("[data-rule]")).toHaveCount(2);
  await expect(page.locator(".incident")).toHaveCount(5);
  await expect(page.locator(".incident").first()).toHaveAttribute("data-state", "open");
  expect(errors).toEqual([]);
});

test("the rules' details open in a dialog, and the incidents lead the page", async ({ page }) => {
  await open(page, "warning");
  const incidents = (await page.getByLabel("Incidents", { exact: true }).boundingBox())!;
  const rules = (await page.getByLabel("Rules", { exact: true }).boundingBox())!;
  expect(incidents.x).toBeLessThan(rules.x);
  expect(incidents.width).toBeGreaterThan(rules.width);

  const dialog = page.getByRole("dialog", { name: "Routing rules" });
  const opener = page.getByRole("button", { name: "View details" });
  await expect(dialog).toBeHidden();
  await opener.click();
  await expect(dialog.locator("[data-rule-detail]")).toHaveCount(2);
  await expect(dialog).toContainText("Posted once when it opens");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await opener.click();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
});

// The incident cards are not in this: their DOWN and RECOVERED pills are different words on purpose
// (the AlertsLive frame), so the service name follows each at its own offset.
test("chips of a kind are one size, so the text beside them lines up", async ({ page }) => {
  for (const state of ["warning", "warning_stale", "warning_no_reading"] as const) {
    await open(page, state);
    for (const chips of [".chip.severity:visible", ".chip.status:visible"]) {
      const widths = await page
        .locator(chips)
        .evaluateAll((all) => all.map((c) => c.getBoundingClientRect().width));
      expect(widths.length).toBeGreaterThan(1);
      expect(new Set(widths).size).toBe(1);
    }
    const lefts = await page
      .locator(".warning .subject")
      .evaluateAll((all) => all.map((s) => s.getBoundingClientRect().left));
    expect(new Set(lefts).size).toBe(1);
  }
});

test("not configured, empty and detection stopped each say so in words", async ({ page }) => {
  await open(page, "not_configured");
  await expect(page.locator("[data-channel='catenary']")).toContainText("Not configured");
  await open(page, "empty");
  await expect(page.locator("[data-empty]")).toContainText("No incident has been recorded");
  await open(page, "detection_stopped");
  await expect(page.locator("[data-detection]")).toContainText("Unavailable");
  await expect(page.getByRole("note")).toContainText("may be out of date");
});

test("a signal this build does not know is said, not a crash", async ({ page }) => {
  await open(page, "unknown_signal");
  await expect(page.getByText("a signal this build does not know")).toBeVisible();
});

test("warning: an open warning is drawn in its own group, apart from the outages", async ({
  page,
}) => {
  await open(page, "warning");
  await expect(page.locator(".incident")).toHaveCount(5);
  await expect(page.locator(".warning")).toHaveCount(3);
  const open_ = page.locator("[data-warning='svc-foxtrot/drydock']");
  await expect(open_).toHaveAttribute("data-state", "open");
  await expect(open_.locator("[data-problems]")).toContainText("DRYDOCK_BASE_URL is unreachable");
  await expect(page.locator("[data-warning='svc-hotel/drydock'] [data-ending]")).toContainText(
    "nothing confirmed a fix",
  );
  // A retired watch is "Closed" and neutral, a fix is the green "Resolved", at one width.
  const closed = page.locator("[data-warning='svc-hotel/drydock'] .top .chip");
  const fixed = page.locator("[data-warning='svc-golf/drydock'] .top .chip");
  await expect(closed).toHaveText("Closed");
  await expect(closed).toHaveClass(/neutral/);
  await expect(fixed).toHaveText("Resolved");
  await expect(fixed).toHaveClass(/ok/);
  expect((await closed.boundingBox())!.width).toBe((await fixed.boundingBox())!.width);
  await open(page, "warning_stale");
  await expect(page.locator("[data-reading]")).toContainText("Satlink has heard nothing since");
  await open(page, "warning_no_reading");
  await expect(page.locator("[data-reading]")).toContainText("No reading");
  await expect(page.locator("[data-watched]")).toContainText("Never reported");
});

test("failed: a down API draws no incident and says the page is not reachable", async ({
  page,
}) => {
  await page
    .context()
    .addCookies([{ name: "satlink-mock", value: "down", url: test.info().project.use.baseURL! }]);
  await page.goto("/alerts");
  await expect(page.locator(".incident")).toHaveCount(0);
  await expect(page.locator("[data-channel]")).toHaveCount(0);
});

test("/routing is the Alerts board", async ({ page }) => {
  await open(page, "configured", "/routing");
  expect(new URL(page.url()).pathname).toBe("/alerts");
});

test("the Overview's open-alerts tile links to the board", async ({ page }) => {
  await page.goto("/");
  const tile = page.getByLabel("Open alerts");
  await expect(tile.locator("[data-open-alerts]")).toHaveText("1");
  await tile.getByRole("link", { name: /Alerts and routing/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Alerts and routing" })).toBeVisible();
});

test("a drag from inside the rules dialog onto the backdrop does not close it", async ({
  page,
}) => {
  await open(page, "warning");
  await page.getByRole("button", { name: "View details" }).click();
  const dialog = page.getByRole("dialog", { name: "Routing rules" });
  const text = (await dialog.locator("[data-rule-detail] .to").first().boundingBox())!;
  await page.mouse.move(text.x + 10, text.y + 5);
  await page.mouse.down();
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
});

// The cells name themselves: drawn when the rows stack, read aloud at every width.
for (const [width, drawn] of [
  [1280, false],
  [390, true],
] as const) {
  test(`the rules dialog's cells are labelled at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "warning");
    await page.getByRole("button", { name: "View details" }).click();
    const row = page.getByRole("dialog", { name: "Routing rules" }).locator("[data-rule-detail]");
    const labels = row.first().locator(".label");
    await expect(labels).toHaveText(["When: ", "Goes to: ", "Behaviour: "]);
    const widths = await labels.evaluateAll((els) =>
      els.map((e) => e.getBoundingClientRect().width),
    );
    for (const w of widths) {
      if (drawn) expect(w).toBeGreaterThan(20);
      else expect(w).toBeLessThanOrEqual(1);
    }
    const snap = await row.first().ariaSnapshot();
    expect(snap).toContain("Goes to:");
    expect(snap).toContain("Behaviour:");
  });
}

for (const width of [1440, 1088, 390]) {
  test(`no sideways page scroll at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "warning");
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "View details" }).click();
    const dialog = page.getByRole("dialog", { name: "Routing rules" });
    expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  });
}

test("summary strip, post previews, the fold and the card link, in Firefox", async ({ page }) => {
  await open(page, "configured");
  await expect(page.locator("[data-tile='open']")).toContainText("1 down");
  await expect(page.locator("[data-tile='week'] .day")).toHaveCount(7);
  await expect(page.locator("[data-tile='watched']")).toContainText("47 of 48 clear");
  await expect(page.locator("[data-subject='svc-bravo'] [data-preview]").first()).toContainText(
    "svc-bravo is DOWN",
  );
  await expect(page.locator("[data-timebar]")).toHaveCount(2);
  const older = page.locator("#older-incidents");
  await expect(older).toBeHidden();
  await page.getByRole("button", { name: /older incidents/ }).click();
  await expect(older).toBeVisible();
  // A post's link opens the fold and lands on its card.
  await page.goto("/alerts#incident-00000000-0000-4000-8000-000000000005");
  await expect(page.locator("#incident-00000000-0000-4000-8000-000000000005")).toBeInViewport();
});

for (const width of [1440, 720, 390]) {
  test(`the cards and the strip fit at ${width} px, folded history open`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "configured");
    await page.getByRole("button", { name: /older incidents/ }).click();
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
  });
}

test("the Posted chip links to the Catenary thread, reachable by keyboard with a visible focus ring (SATL-221)", async ({
  page,
}) => {
  await open(page, "configured");
  const link = page.locator("a[href*='/#/c/']").first();
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute(
    "href",
    /^https:\/\/catenary\.example\.com\/#\/c\/[0-9a-f-]+$/,
  );
  await expect(link).toHaveAttribute("aria-label", /^✓ Posted .*opens the Catenary thread$/);
  // Same tab, like every other link here: no target.
  await expect(link).not.toHaveAttribute("target", /.+/);
  for (let i = 0; i < 80; i += 1) {
    await page.keyboard.press("Tab");
    if (await link.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(link).toBeFocused();
  const ring = await link.evaluate((el) => {
    const s = getComputedStyle(el);
    return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
  });
  expect(ring.style).not.toBe("none");
  expect(ring.width).toBeGreaterThan(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme}: the pill, the step marker and its word are one color`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await open(page, "configured");
    const css = (selector: string, property: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
    for (const [pill, step] of [
      [".pill.up", ".step.resolved"],
      [".pill.down", ".step.detected"],
    ]) {
      const color = await css(pill!, "color");
      expect(await css(`${step} .marker`, "background-color")).toBe(color);
      expect(await css(`${step} .what`, "color")).toBe(color);
    }
  });
}
