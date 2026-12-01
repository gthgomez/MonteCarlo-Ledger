import { expect, test } from "@playwright/test";
import { openCloudVault } from "./helpers/nav";

const ledgerKey = "montecarlo_ledger_state_v2";
const asOf = "2027-01-10";

test("correct a bill in place and protect its payment history", async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${asOf}T12:00:00Z`));
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  await page.getByLabel("Money you have now ($)").fill("1500");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await page.getByRole("button", { name: "Bills", exact: true }).click();
  await page.getByLabel("Bill name").fill("Rnet");
  await page.getByLabel("Amount ($)").fill("12000");
  await page.getByLabel(/Due day/).fill("15");
  await page.getByRole("button", { name: "Add bill" }).click();
  await expect(page.getByRole("button", { name: "Remove Rnet" })).toBeVisible();

  const readLedger = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), ledgerKey);
  const original = (await readLedger()).payments[0];
  const edit = page.getByRole("button", { name: "Edit Rnet", exact: true });
  await expect(edit).toBeVisible({ timeout: 3_000 });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Edit bill" });
  await expect(dialog.getByLabel("Bill name")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await edit.click();
  await dialog.getByLabel("Bill name").fill("Rent");
  await dialog.getByLabel("Amount ($)").fill("1200");
  await dialog.getByLabel("Due day").fill("17");
  await dialog.getByRole("button", { name: "Save bill" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved changes to Rent." })).toBeVisible();
  const corrected = (await readLedger()).payments[0];
  expect(corrected).toMatchObject({ id: original.id, name: "Rent", amount_cents: 120_000, due_day: 17, due_date: "2027-01-17" });

  await page.getByRole("button", { name: "Home", exact: true }).click();
  const exactLow = page.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..").locator("p").first();
  // $1,500 opening cash and $1,200 on Jan 17, Feb 17 and Mar 17.
  await expect(exactLow).toHaveText("-$2,100.00");
  await page.getByRole("button", { name: "Bills", exact: true }).click();
  await page.getByRole("listitem", { name: "Rent due Jan 17, 2027" }).getByRole("button", { name: "Mark paid" }).click();
  await expect(page.getByText("1 marked paid", { exact: true })).toBeVisible();
  const paid = await readLedger();
  expect(paid.current_balance_cents).toBe(30_000);
  expect(paid.bill_occurrences[0]).toMatchObject({ payment_id: original.id, original_due_date: "2027-01-17", transaction_id: paid.transactions[1].id });

  await page.getByRole("button", { name: "Edit Rent", exact: true }).click();
  await dialog.getByLabel("Bill name").fill("Apartment rent");
  await dialog.getByLabel("Amount ($)").fill("1250");
  await dialog.getByRole("button", { name: "Save bill" }).click();
  await expect(page.getByRole("button", { name: "Edit Apartment rent", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Edit Apartment rent", exact: true })).toBeVisible();
  const restored = await readLedger();
  expect(restored.payments[0]).toMatchObject({ id: original.id, amount_cents: 125_000 });
  expect(restored.bill_occurrences).toEqual([{ ...paid.bill_occurrences[0], amount_cents: 120_000 }]);
  expect(restored.transactions).toEqual(paid.transactions);
  await page.getByText("Payment history", { exact: true }).click();
  await expect(page.getByText("Due Jan 17, 2027 · Marked paid")).toBeVisible();
  await expect(page.getByText("This bill has payment history.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Apartment rent", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  // The $1,200 receipt left $300. The next two payments are $1,250 each.
  await expect(exactLow).toHaveText("-$2,200.00");
});

test("nonmonthly bills keep their cash dates and survive JSON export and restore", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(`${asOf}T12:00:00Z`));
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  await page.getByLabel("Money you have now ($)").fill("2000");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await page.getByRole("button", { name: "Bills", exact: true }).click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add bill", exact: true }) });
  const obligations = [
    { name: "Water", amount: "120", frequency: "Quarterly", date: "2027-01-31" },
    { name: "Car insurance", amount: "600", frequency: "Semiannual", date: "2027-01-20" },
    { name: "Annual membership", amount: "99", frequency: "Annual", date: "2027-05-05" },
    { name: "Clinic", amount: "250", frequency: "One-time", date: "2027-01-14" },
    { name: "Wheel service", amount: "25", frequency: "Custom", date: "2027-01-11", interval: "50" },
    { name: "School lunch", amount: "10", frequency: "Semi-monthly", date: "2027-01-15" },
    { name: "Office parking", amount: "20", frequency: "Bi-monthly", date: "2027-01-31" },
  ];
  await page.getByRole("button", { name: "Add or manage bills" }).click();
  await expect(form.getByLabel("Bill name")).toBeFocused();
  for (const { name, amount, frequency, date, interval } of obligations) {
    await form.getByLabel("Bill name").fill(name);
    await form.getByLabel("Amount ($)").fill(amount);
    await form.getByLabel("How often").selectOption(frequency);
    await form.getByLabel("Next date").fill(date);
    if (interval) await form.getByLabel("Days between payments").fill(interval);
    if (frequency === "Quarterly") {
      await expect(form.getByText(/First due Jan 31, 2027\. Then Apr 30, 2027 and Jul 31, 2027/)).toBeVisible();
    }
    await form.getByRole("button", { name: "Add bill", exact: true }).click();
    await expect(page.getByRole("button", { name: `Edit ${name}`, exact: true })).toBeVisible();
  }
  await expect(page.getByText(/“Annual membership”.*\$99\.00.*May 5, 2027/)).toBeVisible();
  await expect(page.getByRole("listitem", { name: "Wheel service due Mar 2, 2027", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Home", exact: true }).click();
  const exactLow = page.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..").locator("p").first();
  // Jan 10–Apr 9 has one $120, one $600, one $250, two $25, six $10 and two $20 debits.
  await expect(exactLow).toHaveText("$880.00");

  const snapshotPath = testInfo.outputPath("nonmonthly-ledger.json");
  await page.getByRole("button", { name: "Search and commands" }).click();
  const commandMenu = page.getByRole("dialog", { name: "Search and commands" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    commandMenu.getByRole("button", { name: /^Export/ }).click(),
  ]);
  await download.saveAs(snapshotPath);
  const restoredContext = await page.context().browser()!.newContext();
  try {
    const restored = await restoredContext.newPage();
    await restored.clock.setFixedTime(new Date(`${asOf}T12:00:00Z`));
    await restored.goto(new URL("/", page.url()).href);
    await openCloudVault(restored, /Cloud Vault/);
    await restored.getByRole("button", { name: "Local JSON Backup", exact: true }).click();
    restored.on("dialog", (dialog) => dialog.accept());
    await restored.locator('input[type="file"]').setInputFiles(snapshotPath);
    await expect(restored.getByText("Successfully imported ledger backup file!")).toBeVisible();
    await restored.keyboard.press("Escape");
    await restored.getByRole("button", { name: "Home", exact: true }).click();
    await expect(restored.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..").locator("p").first())
      .toHaveText("$880.00");
    await restored.reload();
    await expect(restored.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..").locator("p").first())
      .toHaveText("$880.00");
  } finally {
    await restoredContext.close();
  }
});

test("one higher electric bill changes the next payment and not the monthly amount", async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${asOf}T12:00:00Z`));
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  await page.getByLabel("Money you have now ($)").fill("500");
  await page.getByLabel("A regular bill").fill("Electricity");
  await page.getByLabel("Bill amount ($)").fill("80");
  await page.getByLabel("Due day", { exact: true }).fill("20");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await page.getByRole("button", { name: "Bills", exact: true }).click();
  const january = page.getByRole("listitem", { name: "Electricity due Jan 20, 2027" });
  await january.getByText("Change this payment amount", { exact: true }).click();
  await january.getByLabel("New payment amount ($)").fill("145.001");
  await january.getByRole("button", { name: "Save payment amount" }).click();
  await expect(january.getByRole("alert")).toHaveText("Enter a positive payment amount with no more than two decimal places.");
  await january.getByLabel("New payment amount ($)").fill("145");
  await january.getByRole("button", { name: "Save payment amount" }).click();
  await expect(january).toContainText("$145.00");
  await expect(page.getByRole("listitem", { name: "Electricity due Feb 20, 2027" })).toContainText("$80.00");

  await page.getByRole("button", { name: "Duplicate Electricity", exact: true }).click();
  const copy = page.getByRole("dialog", { name: "Duplicate bill" });
  await expect(copy.getByLabel("Bill name")).toHaveValue("Electricity (copy)");
  await expect(copy.getByLabel("Amount ($)")).toHaveValue("80.00");
  await copy.getByRole("button", { name: "Add bill copy" }).click();
  const removeCopy = page.getByRole("button", { name: "Remove Electricity (copy)", exact: true });
  page.once("dialog", (dialog) => dialog.dismiss());
  await removeCopy.click();
  await expect(removeCopy).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await removeCopy.click();
  await expect(removeCopy).toHaveCount(0);

  await page.getByRole("button", { name: "Home", exact: true }).click();
  const exactLow = page.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..").locator("p").first();
  // $500 - $145 - $80 - $80.
  await expect(exactLow).toHaveText("$195.00");
  await page.reload();
  await expect(exactLow).toHaveText("$195.00");
});

test("record early and late actual payments against their original bill dates", async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${asOf}T12:00:00Z`));
  await page.goto("/");
  await page.getByRole("button", { name: "Enter my own numbers" }).click();
  // The entered balance already reflects Internet, but the other two expenses still need recording.
  await page.getByLabel("Money you have now ($)").fill("500");
  await page.getByRole("button", { name: "Save and show my plan" }).click();
  await page.getByRole("button", { name: "Bills", exact: true }).click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add bill", exact: true }) });
  for (const [name, amount, dueDate] of [
    ["Clinic", "80", "2027-01-20"],
    ["Electricity", "35", "2027-01-06"],
    ["Internet", "20", "2027-01-25"],
  ]) {
    await form.getByLabel("Bill name").fill(name);
    await form.getByLabel("Amount ($)").fill(amount);
    await form.getByLabel("How often").selectOption("One-time");
    await form.getByLabel("Next date").fill(dueDate);
    await form.getByRole("button", { name: "Add bill", exact: true }).click();
    await expect(page.getByRole("button", { name: `Edit ${name}`, exact: true })).toBeVisible();
  }
  const readLedger = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), ledgerKey);
  const early = page.getByRole("listitem", { name: "Clinic due Jan 20, 2027" });
  await expect(early.getByText("Record a payment from another date", { exact: true })).toBeVisible({ timeout: 3_000 });
  await early.getByText("Record a payment from another date", { exact: true }).click();
  await early.getByLabel("Date you paid").fill("2027-01-11");
  await early.getByRole("button", { name: "Record dated payment" }).click();
  await expect(page.getByText("Enter a payment date on or before today.", { exact: true })).toBeVisible();
  expect((await readLedger()).current_balance_cents).toBe(50_000);
  await early.getByLabel("Date you paid").fill("2027-01-08");
  await early.getByRole("button", { name: "Record dated payment" }).click();
  await expect(early).toHaveCount(0);

  const late = page.getByRole("listitem", { name: "Electricity due Jan 6, 2027" });
  await late.getByRole("radio", { name: /I paid it, but the payment is not recorded/ }).check();
  await late.getByLabel("Date you paid").fill("2027-01-09");
  await late.getByRole("checkbox", { name: /I confirm this payment/ }).check();
  await late.getByRole("button", { name: "Record new expense" }).click();
  await expect(late).toHaveCount(0);

  const reflected = page.getByRole("listitem", { name: "Internet due Jan 25, 2027" });
  const markReflected = async () => {
    await reflected.getByText("Record a payment from another date", { exact: true }).click();
    await reflected.getByRole("button", { name: "Payment is already in my balance" }).click({ timeout: 3_000 });
    await expect(reflected).toHaveCount(0);
    expect((await readLedger()).current_balance_cents).toBe(38_500);
  };
  await markReflected();
  await page.getByText("Payment history", { exact: true }).click();
  await page.getByRole("button", { name: "Reopen payment for Internet" }).click();
  await expect(reflected).toBeVisible();
  const exactLow = page.getByRole("heading", { name: "Lowest point if the schedule is exact" }).locator("..").locator("p").first();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(exactLow).toHaveText("$365.00");
  await page.getByRole("button", { name: "Bills", exact: true }).click();
  await markReflected();
  await page.reload();
  const saved = await readLedger();
  expect(saved.current_balance_cents).toBe(38_500);
  expect(saved.transactions.slice(1)).toMatchObject([
    { date: "2027-01-08", amount_cents: -8_000 },
    { date: "2027-01-09", amount_cents: -3_500 },
  ]);
  expect(saved.bill_occurrences).toMatchObject([
    { original_due_date: "2027-01-20", transaction_id: saved.transactions[1].id, paid: true },
    { original_due_date: "2027-01-06", transaction_id: saved.transactions[2].id, paid: true },
    { original_due_date: "2027-01-25", transaction_id: null, paid: true },
  ]);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(exactLow).toHaveText("$385.00");
});
