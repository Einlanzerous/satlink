import { expect, test, type Page } from "@playwright/test";

// The mock breaks the API for this context alone, by cookie (dev/mock-api.ts).
const mock = (page: Page, mode: "down" | "signin" | "ok") =>
  page
    .context()
    .addCookies([{ name: "satlink-mock", value: mode, url: test.info().project.use.baseURL! }]);

// Marks the document, so a test can tell whether the page was loaded afresh.
const mark = (page: Page) => page.evaluate(() => void (window.name = "same-document"));
const sameDocument = async (page: Page) =>
  (await page.evaluate(() => window.name)) === "same-document";

// Runs the page's timers and waits for the read it starts, so no step races its answer.
async function readAfter(page: Page, ms: number) {
  const answered = page.waitForResponse((r) => r.url().includes("/api/overview"));
  await page.clock.runFor(ms);
  await (await answered).finished();
}

test("a failing API is quiet until the threshold, stays in view, and recovers without a load", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.clock.install();
  await page.goto("/");
  await page.locator("tbody tr").first().waitFor();
  await mark(page);
  const note = page.locator(".connection");

  await mock(page, "down");
  await readAfter(page, 31_000);
  await readAfter(page, 2_100);
  await readAfter(page, 5_100);
  await expect(note).toHaveCount(0);
  await readAfter(page, 10_100);
  await expect(note).toContainText("The Satlink server reported an error.");
  await expect(note).toContainText("Showing the last good data from");
  await expect(note.getByRole("button", { name: "Reload page" })).toBeVisible();
  await expect(page.locator(".outdated")).toHaveCount(0);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await expect(note).toBeInViewport({ ratio: 1 });
  // Nothing on the board is drawn over it.
  const covered = await note.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return !el.contains(document.elementFromPoint(box.x + 10, box.y + box.height / 2));
  });
  expect(covered).toBe(false);

  await mock(page, "ok");
  await readAfter(page, 30_100);
  await expect(note).toHaveCount(0);
  await expect(page.getByText("Updates have resumed")).toBeVisible();
  expect(await sameDocument(page)).toBe(true);
});

test("a redirected sign-in reloads once, then says so with the button", async ({ page }) => {
  await page.goto("/");
  await page.locator("tbody tr").first().waitFor();
  let loads = 0;
  page.on("load", () => loads++);

  // Coming back online reads at once, so no timer is faked and the redirect is the real one.
  await mock(page, "signin");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => loads, { timeout: 15_000 }).toBe(1);

  const note = page.locator(".connection");
  await expect(note).toContainText("Your sign-in appears to have ended.", { timeout: 15_000 });
  await expect(note).not.toContainText("could not be reached");
  await expect(note.getByRole("button", { name: "Reload page" })).toBeVisible();
  await page.waitForTimeout(4_000);
  expect(loads).toBe(1);
});

test("a board whose files cannot load is held, then loads styled by itself", async ({ page }) => {
  await page.goto("/");
  await page.locator("tbody tr").first().waitFor();
  await mark(page);
  const stylesheet = /\/assets\/PracticesBoard-.*\.css$/;
  let refused = 0;
  await page.route(stylesheet, (route) => {
    refused++;
    return route.abort();
  });
  await page.route("**/api/version", (route) => route.abort());

  await page.getByRole("link", { name: "Practices" }).click();
  await expect.poll(() => refused).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await expect(page.locator(".held-note")).toContainText("The page you chose opens", {
    timeout: 30_000,
  });
  expect(await sameDocument(page)).toBe(true);

  await page.unroute(stylesheet);
  await page.unroute("**/api/version");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("heading", { level: 1, name: "Practices" })).toBeVisible();
  await expect(page.locator("table")).toBeVisible();
  // The board's own stylesheet is applied.
  await expect(page.locator(".pill").first()).toHaveCSS("min-height", "36px");
  await expect.poll(() => page.evaluate(() => window.name)).toBe("");
});

test("a board whose files fail again after its one load says so, and loads on the reader's button", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("tbody tr").first().waitFor();
  const stylesheet = /\/assets\/PracticesBoard-.*\.css$/;
  await page.route(stylesheet, (route) => route.abort());

  // The server answers, so the one automatic load happens; the stylesheet fails in it too.
  await page.getByRole("link", { name: "Practices" }).click();
  const note = page.locator(".held-note");
  await expect(note).toContainText("could not be loaded", { timeout: 30_000 });
  await expect(note).not.toContainText("opens when the server answers");
  await expect(note.getByRole("button", { name: "Reload page" })).toBeVisible();
  // Words, never a board or a number.
  await expect(page.locator("table")).toHaveCount(0);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

  // Nothing loops: the page stays put until the reader chooses.
  let loads = 0;
  page.on("load", () => loads++);
  await page.waitForTimeout(3_000);
  expect(loads).toBe(0);

  // The button tries once, and says so again while the files are still out of reach.
  await note.getByRole("button", { name: "Reload page" }).click();
  await expect.poll(() => loads).toBe(1);
  await expect(note).toContainText("could not be loaded");

  await page.unroute(stylesheet);
  await note.getByRole("button", { name: "Reload page" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Practices" })).toBeVisible();
  await expect(page.locator("table")).toBeVisible();
  await expect(page.locator(".held-note")).toHaveCount(0);
});
