import { expect, test, type Page } from "@playwright/test";
import { ASSUMPTIONS_STORAGE_KEY, DEFAULT_ASSUMPTIONS, encodeAssumptions } from "../src/lib/assumptions";
import { LEDGER_STORAGE_KEY } from "../src/lib/persistence";
import type { LedgerState } from "../src/lib/types";

const instant = "2028-01-03T12:00:00Z";
test.use({
  timezoneId: "UTC", locale: "en-US", reducedMotion: "reduce",
  isMobile: async ({}, use, info) => use(info.project.name === "mobile"),
  hasTouch: async ({}, use, info) => use(info.project.name === "mobile"),
});
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(instant));
});

async function capture(page: Page, name: string) {
  const testInfo = test.info();
  await testInfo.attach(`${name}-${testInfo.project.name}`, {
    body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
  });
}

function purchase(page: Page) {
  const panel = page.getByRole("region", { name: "Check a purchase" });
  return {
    panel,
    amount: panel.getByRole("textbox", { name: "Purchase ($)" }),
    timing: panel.getByRole("combobox", { name: "Pay arrives" }),
    today: panel.getByText("Buy today", { exact: true }).locator(".."),
    wait: panel.getByText("After pay clears", { exact: true }).locator(".."),
    dates: panel.getByRole("button", { name: "See the dates" }),
  };
}

async function openLedger(page: Page, payday: string | null = "2028-01-07", due = "2028-01-05") {
  const ledger: LedgerState = {
    version: "2.3", updated_at: instant, current_balance_cents: 45_000,
    transactions: [{ id: "opening", type: "Adjustment", amount_cents: 45_000, date: "2028-01-03" }],
    payments: [{ id: 1, name: "Utilities", amount_cents: 32_000, recurrence: "One-time", due_date: due }],
    incomes: payday ? [{
      id: 1, name: "Pay", amount_cents: 25_000, frequency: "One-time",
      last_payday: "2027-12-31", next_payday: payday,
    }] : [],
    bill_occurrences: [], liabilities: [],
  };
  const saved = {
    [LEDGER_STORAGE_KEY]: JSON.stringify(ledger),
    [ASSUMPTIONS_STORAGE_KEY]: encodeAssumptions({
      ...DEFAULT_ASSUMPTIONS, reserveCents: 10_000, surpriseProbabilityPpm: 0,
      incomeVariationMin: 0, incomeVariationMax: 0, expenseVariationMin: 0, expenseVariationMax: 0,
    }),
  };
  await page.addInitScript(values => {
    for (const [key, value] of Object.entries(values)) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }
  }, saved);
  await page.goto("/");
  return saved;
}

test("the sample purchase and both lows fit above the navigation on first load", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const sizes = mobile ? [[390, 844], [320, 740], [412, 915]] : [[1280, 800]];
  const { amount, panel, today, wait } = purchase(page);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    if (mobile) expect(await page.evaluate(() => navigator.maxTouchPoints)).toBeGreaterThan(0);
    await expect(amount).toHaveValue("80.00");
    await capture(page, `sample-purchase-${width}x${height}`);
    await expect(amount).toBeInViewport({ ratio: 1 });
    await expect(panel).toContainText("Lowest balance over 90 days");
    for (const metric of [today, wait]) {
      await expect(metric).toContainText("$");
      await expect.poll(() => metric.evaluate(el => {
        const dock = document.querySelector('nav[aria-label="Primary sections"]')?.getBoundingClientRect();
        return el.getBoundingClientRect().bottom <= (dock?.height ? dock.top : innerHeight);
      }), { message: `Comparison should clear the dock at ${width}px` }).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("a private purchase updates to the cent without changing cash, bills or settings", async ({ page, hasTouch }) => {
  const saved = await openLedger(page);
  const { amount, timing, today, wait, dates, panel } = purchase(page);
  await expect(amount).toHaveValue("");
  await amount.fill("80");
  await timing.selectOption("late");
  await expect(panel.getByText("Wait for pay", { exact: true })).toBeVisible();
  await expect(today).toContainText("$50.00");
  await expect(wait).toContainText("$130.00");
  await capture(page, "wait-for-pay");
  if (hasTouch) await dates.tap();
  else await dates.click();
  const dialog = page.getByRole("dialog", { name: "Balance after each event" });
  const balances = (name: RegExp) => dialog.getByRole("row", { name }).getByRole("cell");
  await expect(balances(/Utilities.*Jan 5/)).toHaveText(["$50.00", "$130.00"]);
  await expect(balances(/Purchase after pay.*Jan 10/)).toHaveText(["$300.00", "$300.00"]);
  await capture(page, "purchase-events");
  await page.keyboard.press("Escape");
  await expect(dates).toBeFocused();

  const paths = page.getByRole("group", { name: "Show a purchase schedule" });
  const chart = page.getByRole("slider", { name: "Inspect the exact schedule by scheduled event" });
  await paths.getByRole("button", { name: "Wait for pay" }).click();
  await chart.press("End");
  await expect(chart).toHaveAttribute("aria-valuetext", /Purchase on Jan 10, 2028.*\$300\.00/);
  await paths.getByRole("button", { name: "Buy today" }).click();
  await chart.press("Home");
  await chart.press("ArrowRight");
  await expect(chart).toHaveAttribute("aria-valuetext", /Purchase on Jan 3, 2028.*\$370\.00/);

  await amount.fill("30");
  await expect(today).toContainText("$100.00");
  await expect(panel.getByText("Fits today", { exact: true })).toBeVisible();
  await amount.fill("30.01");
  await expect(today).toContainText("$99.99");
  await expect(panel.getByText("Wait for pay", { exact: true })).toBeVisible();
  await amount.fill("30.001");
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  await expect(today).toBeHidden();
  await expect(dates).toBeHidden();
  await expect(paths).toBeHidden();
  await amount.fill("80");
  await expect(wait).toContainText("$130.00");
  await page.getByRole("button", { name: "Privacy mode", exact: true }).press("Enter");
  await expect(page.getByText("Privacy mode is on", { exact: true })).toBeVisible();
  await expect(panel).toBeHidden();
  for (const [key, value] of Object.entries(saved)) {
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe(value);
  }
});

test("a delayed paycheck due today shifts both purchase paths", async ({ page }) => {
  await openLedger(page, "2028-01-03");
  const { amount, timing, today, wait, panel } = purchase(page);
  await amount.fill("80");
  await timing.selectOption("ontime");
  await expect(panel.getByText("Check your deposit", { exact: true })).toBeVisible();
  await expect(today).toContainText("$300.00");
  await expect(wait).toContainText("$300.00");
  await timing.selectOption("late");
  await expect(today).toContainText("$50.00");
  await expect(wait).toContainText("$130.00");
});

test("without scheduled pay there is no invented waiting balance", async ({ page }) => {
  await openLedger(page, null);
  const { amount, timing, today, wait } = purchase(page);
  await amount.fill("80");
  await expect(timing).toBeDisabled();
  await expect(today).toContainText("$50.00");
  await expect(wait).toContainText("No payday in range");
  await expect(wait).not.toContainText("$");
});

test("an unresolved bill blocks a purchase verdict", async ({ page }) => {
  await openLedger(page, "2028-01-07", "2028-01-02");
  await expect(page.getByText(/has no linked bill record/).first()).toBeVisible();
  await expect(purchase(page).panel).toBeHidden();
});

test("an open comparison disappears when another tab changes the bill", async ({ page, context }) => {
  await openLedger(page);
  const { amount, dates, today, wait } = purchase(page);
  await amount.fill("80");
  await dates.click();
  const dialog = page.getByRole("dialog", { name: "Balance after each event" });
  await expect(dialog).toBeVisible();
  const sibling = await context.newPage();
  await sibling.goto("/");
  await sibling.evaluate(key => {
    const ledger: LedgerState = JSON.parse(localStorage.getItem(key)!);
    ledger.payments[0].amount_cents = 43_000;
    localStorage.setItem(key, JSON.stringify(ledger));
  }, LEDGER_STORAGE_KEY);
  await expect(page.getByRole("heading", { name: "Saved ledger changed" })).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(today).toBeHidden();
  await expect(wait).toBeHidden();
});

test("a lower pay-timing limit remains usable up to the last cent", async ({ page }) => {
  await openLedger(page, "2028-01-04");
  const { panel, amount, timing } = purchase(page);
  await amount.fill("30");
  await expect(panel.getByText("Fits today", { exact: true })).toBeVisible();
  await amount.fill("30.01");
  await expect(panel.getByText("Check the forecast", { exact: true })).toBeVisible();
  await expect(panel).toContainText("only $30.00 today");
  await timing.selectOption("late");
  await expect(panel.getByText("Wait for pay", { exact: true })).toBeVisible();
  const upcoming = page.getByRole("heading", { name: "Coming up" }).locator("..");
  await expect(upcoming).toContainText("Pay expected Tue, Jan 4 moves to Fri, Jan 7");
  await expect(upcoming.getByRole("list")).toContainText("Jan 4, 2028");
});

test("the price reaches Plan and Money as an unsaved draft", async ({ page }) => {
  const saved = await openLedger(page);
  const { panel, amount } = purchase(page);
  await amount.fill("28.73");
  await panel.getByRole("button", { name: "Review in Plan" }).click();
  await expect(page.getByLabel("Or type an amount ($)")).toHaveValue("28.73");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(amount).toHaveValue("");
  await amount.fill("32.10");
  await page.getByRole("button", { name: "Record a purchase" }).click();
  await expect(page.getByLabel("Amount ($)", { exact: true })).toHaveValue("32.10");
  expect(await page.evaluate(key => localStorage.getItem(key), LEDGER_STORAGE_KEY)).toBe(saved[LEDGER_STORAGE_KEY]);
});

test("enlarged phone text gives the date and amount separate lines", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/");
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  const { amount, timing } = purchase(page);
  await expect(amount).toBeVisible();
  const price = await amount.boundingBox();
  const date = await timing.boundingBox();
  expect(date!.y).toBeGreaterThanOrEqual(price!.y + price!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
