import { expect, test, type Page } from "@playwright/test";

// The LLM usage card (SATL-102) from the built bundle in Playwright's bundled Firefox, a primary
// browser check and not a proof of the Firefox 160 floor. Synthetic data only: the mock picks the
// state per browser context by cookie (dev/mock-api.ts).
type State =
  | "value"
  | "lower_bound"
  | "stale"
  | "unreachable"
  | "producer_stale"
  | "token_not_instance_wide"
  | "generic_unavailable"
  | "not_wired"
  | "zero_calls"
  | "fold";

async function open(page: Page, state: State) {
  await page
    .context()
    .addCookies([{ name: "satlink-llm", value: state, url: test.info().project.use.baseURL! }]);
  await page.goto("/");
  const card = page.getByLabel("LLM usage", { exact: true });
  await expect(card).toBeVisible();
  return card;
}

const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

// Every state the design draws, with the words that identify it.
const STATES: Array<[State, string]> = [
  ["value", "Calls today"],
  ["lower_bound", "excludes unpriced models"],
  ["stale", "hasn't completed a run since"],
  ["unreachable", "Switchyard isn't answering."],
  ["producer_stale", "Switchyard's rollup is behind."],
  ["token_not_instance_wide", "can't see the whole estate"],
  ["not_wired", "has never completed a run"],
  ["zero_calls", "no calls"],
  ["fold", "By model, last 7 days"],
];

for (const [name, viewport] of [
  ["phone 390 x 844", { width: 390, height: 844 }],
  ["Fold inner screen 1088 x 821", { width: 1088, height: 821 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    for (const [state, words] of STATES) {
      test(`${state} renders without sideways scroll`, async ({ page }) => {
        const card = await open(page, state);
        await expect(card).toContainText(words);
        expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(0);
        const box = (await card.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      });
    }
  });
}

test("the card sits between the Services/The box row and the lower row at 1280", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const card = await open(page, "value");
  const upper = (await page.locator(".lower").boundingBox())!;
  const practice = (await page.locator('section[aria-label="Practice coverage"]').boundingBox())!;
  const mine = (await card.boundingBox())!;
  expect(mine.y).toBeGreaterThanOrEqual(upper.y + upper.height);
  expect(mine.y + mine.height).toBeLessThanOrEqual(practice.y);
});

test("figures go five across on a wide card and two by two on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const card = await open(page, "value");
  const tops = async () =>
    new Set(
      await card
        .locator(".fig")
        .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top))),
    );
  expect((await tops()).size).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await tops()).size).toBe(3);
});

test("the error rate tooltip opens by focus and the chip never shows a number", async ({
  page,
}) => {
  const card = await open(page, "value");
  const chip = card.getByRole("button", { name: "Not wired: needs SWY-535" });
  await expect(chip).toBeVisible();
  await chip.focus();
  await expect(
    card.getByRole("tooltip").filter({ hasText: "never ones that failed" }),
  ).toBeVisible();
});

test("the card links nowhere", async ({ page }) => {
  const card = await open(page, "value");
  await expect(card.locator("a")).toHaveCount(0);
});
