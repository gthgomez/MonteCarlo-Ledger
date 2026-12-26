import { test, expect, type Locator, type Page } from "@playwright/test";
import { LEDGER_STORAGE_KEY } from "../src/lib/persistence";
import type { LedgerState } from "../src/lib/types";

test.use({ timezoneId: "UTC", locale: "en-US", reducedMotion: "reduce" });
test.setTimeout(60000);

const read = (page: Page): Promise<LedgerState> =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key)!), LEDGER_STORAGE_KEY);

async function reach(target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 100; i++) {
    if (await target.evaluate(el => document.activeElement === el)) return;
    await target.page().keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

async function press(page: Page, name: string) {
  await reach(page.getByRole("button", { name, exact: true }));
  await page.keyboard.press("Enter");
}

async function enter(page: Page, name: string, value: string) {
  const field = page.getByLabel(name, { exact: true });
  await reach(field);
  await page.keyboard.press("Control+a");
  await page.keyboard.type(value);
  await expect(field).toHaveValue(value);
}

async function marchDate(page: Page, label: string, day: string) {
  const field = page.getByLabel(label, { exact: true });
  await reach(field);
  await page.keyboard.type("03" + day + "2027");
  await expect(field).toHaveValue("2027-03-" + day);
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-03-01T12:00:00Z"));
  await page.goto("/");
  await press(page, "Enter my own numbers");
  await enter(page, "Money you have now ($)", "500");
  await enter(page, "Cash to keep in reserve ($)", "250");
});

test("MC2-33 keyboard rehearsal with one bill, late pay and a separate purchase comparison", async ({ page }) => {
  await press(page, "Save and show my plan");
  await press(page, "Bills");
  await enter(page, "Bill name", "Tuition");
  await enter(page, "Amount ($)", "300");
  const frequency = page.getByRole("combobox", { name: "How often" });
  await reach(frequency);
  await page.keyboard.press("Home");
  await expect(frequency).toHaveValue("One-time");
  await marchDate(page, "Next date", "15");
  await press(page, "Add bill");
  await expect(page.getByRole("button", { name: "Edit Tuition" })).toBeVisible();
  await press(page, "Home");
  const low = page.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..");
  await expect(low).toContainText(/\$200\.00.*Mar 15, 2027.*Tuition/);
  await expect(page.getByText(/The schedule reaches .*Mar 15, 2027, .*below/).first()).toContainText(
    "$50.00 below your $250.00 reserve"
  );
  await press(page, "Money");
  await enter(page, "Name", "Shift");
  await enter(page, "Take-home amount ($)", "300");
  await reach(frequency);
  await page.keyboard.press("End");
  await expect(frequency).toHaveValue("One-time");
  await marchDate(page, "Next payday", "14");
  await press(page, "Add income");
  await expect.poll(async () => (await read(page)).incomes.length).toBe(1);
  await press(page, "Home");
  const before = await read(page);
  expect(before.current_balance_cents).toBe(50000);
  expect(before.transactions).toHaveLength(1);
  await expect(page.getByRole("heading", { name: "Wait for pay" }).locator("..")).toContainText(
    /Shift.*Mar 14, 2027.*Tuition.*Mar 15, 2027.*\$200\.00.*\$50\.00 below your \$250\.00 reserve/
  );
  await press(page, "Check a purchase");
  const purchase = page.getByRole("tab", { name: "Can I afford a purchase?" });
  await reach(purchase);
  await page.keyboard.press("ArrowRight");
  const delay = page.getByRole("slider", { name: /Paycheck arrives late by/ });
  await reach(delay);
  await page.keyboard.press("Home");
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  await expect(delay).toHaveValue("7");
  const panel = page.getByRole("tabpanel");
  await expect(panel).toContainText("The scheduled low is $200.00 on Mar 15, 2027 after Tuition");
  await expect(panel).toContainText("$50.00 below your $250.00 reserve");
  expect(await read(page)).toEqual(before);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowLeft");
  await enter(page, "Or type an amount ($)", "650");
  await expect(panel).toContainText("The scheduled low is -$150.00 on Mar 1, 2027 after Simulated Purchase");
  await expect(panel).toContainText("$400.00 below your $250.00 reserve");
  expect(await read(page)).toEqual(before);
  await press(page, "Home");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Money available now" }).locator("..")).toContainText("$500.00");
  expect(await read(page)).toEqual(before);
});

test("MC2-33 monthly starter negative control repeats on April and May 15", async ({ page }) => {
  await enter(page, "A regular bill", "Tuition");
  await enter(page, "Bill amount ($)", "300");
  await enter(page, "Due day", "15");
  await press(page, "Save and show my plan");
  const low = page.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..");
  await expect(low).toContainText(/-\$400\.00.*May 15, 2027.*Tuition/);
  await expect(page.getByText(/The schedule reaches .*May 15, 2027, .*below/).first()).toContainText(
    "$650.00 below your $250.00 reserve"
  );
});
