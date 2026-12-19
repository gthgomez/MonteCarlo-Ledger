import { expect, test } from "@playwright/test";
import { openSection } from "./helpers/nav";

test("statement preview, interrupted review, split pay, undo and receipt overlap stay local", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-10T12:00:00Z"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  await page.getByLabel("Money you have now ($)").fill("800");
  await page.getByLabel("Paycheck name").fill("Weekend work");
  await page.getByLabel("Take-home amount ($)").fill("400");
  await page.getByLabel("How often").selectOption("Weekly");
  await page.getByLabel("Next payday").fill("2027-01-10");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await openSection(page, "Money");
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("montecarlo_ledger_state_v2")!));
  async function preview() {
    await page.getByText("Import a CSV statement", { exact: true }).click();
    await page.getByLabel("Statement file").setInputFiles({
      name: "local.csv", mimeType: "text/csv",
      buffer: Buffer.from("Date,Merchant,Amount\n2027-01-10,Shift,210\n2027-01-10,Shift,150\n2027-01-10,Cafe,-4.51"),
    });
    await page.getByRole("button", { name: "Select unmatched entries without warnings" }).click();
    await expect(page.getByText(/Adding 3 of 3/)).toBeVisible();
  }
  await preview();
  expect((await read()).current_balance_cents).toBe(80000);
  await page.reload();
  await openSection(page, "Money");
  await page.context().setOffline(true);
  await preview();
  for (const match of await page.getByLabel("Paycheck match").all()) await match.selectOption("0");
  await expect(page.getByText(/difference -\$40.00 · next 2027-01-17/)).toBeVisible();
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByText(/Added 3 entries/)).toBeVisible();
  expect((await read()).current_balance_cents).toBe(115549);
  expect((await read()).incomes[0].next_payday).toBe("2027-01-17");
  await page.getByText("Add a receipt", { exact: true }).click();
  await page.getByLabel("Merchant", { exact: true }).fill("Cafe");
  await page.getByLabel("Receipt text (optional)").fill("Tax 0.51\nTotal 4.51");
  await page.getByRole("button", { name: "Preview receipt" }).click();
  await expect(page.getByText("Possible duplicate in ledger")).toBeVisible();
  await page.getByRole("button", { name: "Cancel preview" }).click();
  await page.getByRole("button", { name: /Undo last import/ }).click();
  await expect(page.getByText("Import undone.")).toBeVisible();
  expect((await read()).current_balance_cents).toBe(80000);
  expect((await read()).incomes[0].next_payday).toBe("2027-01-10");
});

test("ambiguous transfer language requires an explicit choice and cannot create locked history", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  await page.getByLabel("Money you have now ($)").fill("100");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await openSection(page, "Money");
  await page.getByText("Import a CSV statement", { exact: true }).click();
  await page.getByLabel("Statement file").setInputFiles({
    name: "warning.csv", mimeType: "text/csv",
    buffer: Buffer.from("Date,Merchant,Amount\n2025-01-01,Airport transfer,-25\n2025-01-01,Transfer to savings,-60\n2025-01-01,Cafe,-3"),
  });
  await page.getByRole("button", { name: "Select unmatched entries without warnings" }).click();
  await expect(page.getByText(/Adding 1 of 3/)).toBeVisible();
  await expect(page.getByLabel("Review Transfer to savings")).toHaveValue("");
  await page.getByLabel("Review Airport transfer").selectOption("Expense");
  await expect(page.getByText(/Adding 2 of 3/)).toBeVisible();
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByText(/Added 2 entries/)).toBeVisible();
  await page.reload();
  const ledger = await page.evaluate(() => JSON.parse(localStorage.getItem("montecarlo_ledger_state_v2")!));
  expect(ledger.current_balance_cents).toBe(7200);
  expect(ledger.transactions).toHaveLength(3);
  expect(ledger.transactions[1]).toMatchObject({ type: "Expense", description: "Airport transfer", amount_cents: -2500 });
});

test("merchant learning survives restart, clears without deleting history and never selects a charge", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  await page.getByLabel("Money you have now ($)").fill("100");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await openSection(page, "Money");
  const learn = page.getByLabel(/Suggest categories from/);
  await learn.check();
  async function receipt() {
    await page.getByText("Add a receipt", { exact: true }).click();
    await page.getByLabel("Merchant", {exact:true}).fill("West Cafe");
    await page.getByLabel("Final charge ($)").fill("6.00");
    await page.getByRole("button",{name:"Preview receipt"}).click();
  }
  await receipt();
  const category = page.getByRole("group",{name:/^Record 1 /}).getByLabel("Category",{exact:true});
  await category.fill("Lunch");
  await page.getByRole("button",{name:"Select unmatched entries without warnings"}).click();
  await page.getByRole("button",{name:"Confirm import"}).click();
  await expect(page.getByText(/Added 1 entr/)).toBeVisible();
  await page.reload();
  await openSection(page,"Money");
  await expect(learn).toBeChecked();
  await receipt();
  await expect(category).toHaveValue("Lunch");
  await expect(page.getByText("Possible duplicate in ledger")).toBeVisible();
  await expect(page.getByRole("button",{name:"Confirm import"})).toHaveCount(0);
  await page.getByRole("button",{name:"Cancel preview"}).click();
  await page.getByRole("button",{name:"Reset merchant rules"}).click();
  await expect(learn).not.toBeChecked();
  await receipt();
  await expect(category).toHaveValue("Spending");
  await expect(page.getByText("Possible duplicate in ledger")).toBeVisible();
});
