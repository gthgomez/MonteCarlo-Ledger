import { expect, test } from "@playwright/test";

test("edit a paycheck estimate and record the actual receipt separately", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-10T12:00:00Z"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  await page.getByLabel("Money you have now ($)").fill("800");
  await page.getByLabel("Paycheck name").fill("Weekend work");
  await page.getByLabel("Take-home amount ($)").fill("400");
  await page.getByLabel("How often").selectOption("Weekly");
  await page.getByLabel("Next payday").fill("2027-01-10");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await page.getByRole("button", { name: "Money", exact: true }).click();
  const edit = page.getByRole("button", { name: "Edit Weekend work", exact: true });
  await expect(edit).toBeVisible({ timeout: 3_000 });
  await edit.click();
  const editor = page.getByRole("form", { name: "Edit Weekend work" });
  await editor.getByLabel("Usual take-home amount ($)").fill("400.001");
  await editor.getByRole("button", { name: "Save paycheck" }).click();
  await expect(editor.getByRole("alert")).toHaveText(/two decimal places/);
  await editor.getByLabel("Usual take-home amount ($)").fill("400");
  await editor.getByLabel("Next paycheck estimate ($)").fill("350");
  await editor.getByRole("button", { name: "Save paycheck" }).click();
  await expect(page.getByText(/Next estimated paycheck \$350\.00/)).toBeVisible();

  const readLedger = () => page.evaluate(() => JSON.parse(localStorage.getItem("montecarlo_ledger_state_v2")!));
  const estimated = await readLedger();
  expect(estimated.current_balance_cents).toBe(80_000);
  expect(estimated.transactions).toHaveLength(1);
  expect(estimated.incomes[0]).toMatchObject({ amount_cents: 40_000, expected_amount: 35_000 });

  await page.getByRole("button", { name: "Record receipt for Weekend work" }).click();
  await expect(page.getByLabel("Amount received ($)")).toHaveValue("350.00");
  await page.getByLabel("Amount received ($)").fill("340");
  await page.getByRole("button", { name: "Save receipt" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Recorded \$340\.00 received/ })).toBeVisible();
  const recorded = await readLedger();
  expect(recorded.current_balance_cents).toBe(114_000);
  expect(recorded.incomes[0]).toMatchObject({ id: estimated.incomes[0].id, next_payday: "2027-01-17", expected_amount: null });
  expect(recorded.transactions.at(-1)).toMatchObject({ amount_cents: 34_000, date: "2027-01-10", type: "Income" });
  await page.reload();
  await expect(page.getByText(/next Jan 17, 2027/)).toBeVisible();
  expect(await readLedger()).toEqual(recorded);
});
