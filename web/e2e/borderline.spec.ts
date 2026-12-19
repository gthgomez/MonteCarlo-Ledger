import { expect, test } from "@playwright/test";
import { DEFAULT_ASSUMPTIONS } from "../src/lib/assumptions";
import { openSection } from "./helpers/nav";

test.use({ timezoneId: "UTC", locale: "en-US", reducedMotion: "reduce" });

test("MC-F10 withholds a positive sampled margin and a purchase explains the first obligation", async ({ page }) => {
  const ledger = {
    version: "2.3", current_balance_cents: 13_850, updated_at: "2027-02-01T12:00:00Z",
    transactions: [{ id: "cash", type: "Adjustment", amount_cents: 13_850, date: "2027-02-01" }],
    payments: [{ id: "bill", name: "Zulu", recurrence: "One-time", amount_cents: 5_500, due_date: "2027-02-02" }],
    liabilities: [{
      id: "debt", name: "Alpha", balance_cents: 3_000, min_payment_cents: 3_000,
      apr_basis_points: 0, due_day_of_month: 2,
    }],
    incomes: [], bill_occurrences: [],
  };
  const assumptions = {
    ...DEFAULT_ASSUMPTIONS, seed: 1, expenseVariationMin: -10, expenseVariationMax: 10,
    surpriseProbabilityPpm: 500_000, surpriseAmountMin: 900, surpriseAmountMax: 1_400,
  };
  await page.clock.setFixedTime(new Date("2027-02-01T12:00:00Z"));
  await page.addInitScript(({ ledger, assumptions }) => {
    localStorage.setItem("montecarlo_ledger_state_v2", JSON.stringify(ledger));
    localStorage.setItem("montecarlo_financial_assumptions", JSON.stringify(assumptions));
  }, { ledger, assumptions });
  await page.goto("/");
  const hero = page.getByRole("heading", { name: "Hold off on extra spending" }).locator("..");
  await expect(hero).toContainText("$0.18");
  await expect(hero).toContainText("sampling error");
  await expect(page.getByText(/you could spend|Within your plan/i)).toHaveCount(0);
  await openSection(page, "Plan");
  await page.getByLabel("Or type an amount ($)").fill("650");
  await expect(page.getByText(/First obligation on or after the purchase date — Alpha, \$30.00/)).toBeVisible();
  await expect(page.getByText(/The scheduled low is -\$596.50/)).toBeVisible();
  await page.getByLabel("Planned purchase date").fill("2027-05-02");
  await expect(page.getByText("EVENT_OUT_OF_HORIZON")).toBeVisible();
  await expect(page.getByText(/First obligation on or after/)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("montecarlo_ledger_state_v2"))).toBe(JSON.stringify(ledger));
});

test("optimistic variation cannot increase room for competing goals beyond scheduled cash", async ({ page }) => {
  const ledger = {
    version: "2.3", current_balance_cents: 50_000, updated_at: "2027-02-01T12:00:00Z",
    transactions: [{ id: "cash", type: "Adjustment", amount_cents: 50_000, date: "2027-02-01" }],
    payments: [{ id: "bill", name: "Rent", recurrence: "One-time", amount_cents: 30_000, due_date: "2027-02-02" }],
    liabilities: [], incomes: [], bill_occurrences: [],
  };
  const assumptions = {
    ...DEFAULT_ASSUMPTIONS, reserveCents: 15_000, expenseVariationMin: -20, expenseVariationMax: -20,
    surpriseProbabilityPpm: 0,
  };
  await page.clock.setFixedTime(new Date("2027-02-01T12:00:00Z"));
  await page.addInitScript(({ ledger, assumptions }) => {
    localStorage.setItem("montecarlo_ledger_state_v2", JSON.stringify(ledger));
    localStorage.setItem("montecarlo_financial_assumptions", JSON.stringify(assumptions));
  }, { ledger, assumptions });
  await page.goto("/");
  const hero = page.getByRole("heading", { name: "Model estimate exceeds the schedule" }).locator("..");
  await expect(hero).toContainText("$110.00");
  await expect(hero).toContainText("leaves only $50.00 above your $150.00 reserve");
  await expect(page.getByText(/you could spend|Within your plan/i)).toHaveCount(0);
  await openSection(page, "Budget");
  await page.getByText("Can I set money aside for two goals?").click();
  await page.getByLabel("First goal ($)").fill("35");
  await page.getByLabel("Second goal ($, optional)").fill("25");
  await expect(page.getByText(/Estimated gap after both goals and reserve.*\$10\.00/)).toBeVisible();
});
