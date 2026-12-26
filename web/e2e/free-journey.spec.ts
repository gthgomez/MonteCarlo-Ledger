import { test, expect, type Page } from "@playwright/test";
import { ASSUMPTIONS_STORAGE_KEY } from "../src/lib/assumptions";
import { BUDGET_TARGETS_KEY } from "../src/lib/budget-targets";
import { DEMO_MODE_KEY, LEDGER_STORAGE_KEY } from "../src/lib/persistence";
import type { LedgerState } from "../src/lib/types";
import { openCloudVault, openSection } from "./helpers/nav";

test.use({ timezoneId: "UTC", locale: "en-US", reducedMotion: "reduce" });
test.setTimeout(75000);
const date = new Date("2027-03-01T12:00:00Z");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const metric = (page: Page, name: string) => page.getByRole("heading", { name, exact: true }).locator("..");
const read = (page: Page): Promise<LedgerState> =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key)!), LEDGER_STORAGE_KEY);

async function start(page: Page, cash: string, reserve: string, bill = "") {
  await button(page, "Enter my own numbers").click();
  await page.getByLabel("Money you have now ($)").fill(cash);
  await page.getByLabel("Cash to keep in reserve ($)").fill(reserve);
  if (bill) {
    await page.getByLabel("A regular bill").fill("Rent");
    await page.getByLabel("Bill amount ($)").fill(bill);
    await page.getByLabel("Due day").fill("3");
  }
}

async function submit(page: Page) {
  await button(page, "Save and show my plan").click();
  await expect(button(page, "Enter my own numbers")).toHaveCount(0);
  await expect(metric(page, "Money available now")).toBeVisible();
}

test("the pay warning is dated, conditional, keyboard accessible and readable at 200% text", async ({ page }) => {
  await page.clock.setFixedTime(date);
  await page.goto("/");
  await start(page, "100", "50", "250");
  await page.getByLabel("Paycheck name").fill("Shift");
  await page.getByLabel("Take-home amount ($)").fill("300");
  await page.getByLabel("How often").selectOption("Weekly");
  await page.getByLabel("Next payday").fill("2027-03-02");
  await button(page, "Save and show my plan").focus();
  await page.keyboard.press("Enter");
  const warning = metric(page, "Wait for pay");
  await expect(warning).toContainText(/Shift.*Mar 2, 2027.*Rent.*Mar 3, 2027.*-\$150\.00.*\$200\.00.*\$50\.00/);
  await expect(page.getByText(/Within your plan|you could spend|Cautious amount to spend/i)).toHaveCount(0);
  await expect(metric(page, "Lowest point if the schedule is exact")).toContainText("$100.00");
  await expect(metric(page, "Reserve")).toContainText("$50.00");
  await page.reload();
  await expect(warning).toBeVisible();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const size of [100, 200]) {
      await page.evaluate(value => document.documentElement.style.fontSize = value + "%", size);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await warning.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await expect(button(page, "Check a purchase")).toBeVisible();
    }
  }
  await button(page, "Check a purchase").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
});

test("skip pay, back, failed reserve writes, restart, stale tabs and reset never blend plans", async ({page, context}) => {
  await page.clock.setFixedTime(date);
  await page.goto("/");
  const sibling = await context.newPage();
  await sibling.goto("/");
  await start(sibling, "999", "0");
  await start(page, "500", "100", "20");
  await button(page, "Back to sample overview").click();
  expect(await read(page)).toBeNull();
  await button(page, "Enter my own numbers").click();
  await page.evaluate(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, v) {
      if (k === key) {
        Storage.prototype.setItem = set;
        throw Error("test quota");
      }
      set.call(this, k, v);
    };
  }, ASSUMPTIONS_STORAGE_KEY);
  await button(page, "Save and show my plan").click();
  await expect(page.getByText(/previous saved data is intact/i).first()).toBeVisible();
  expect(await read(page)).toBeNull();
  await submit(page);
  await expect(metric(page, "Cautious amount to spend")).toBeVisible();
  await expect(sibling.getByText("Saved ledger changed", {exact:true})).toBeVisible();
  await button(sibling, "Save and show my plan").click();
  await expect(sibling.getByText(/Nothing was replaced/i).first()).toBeVisible();
  await sibling.close();
  await page.reload();
  await expect(metric(page, "Money available now")).toContainText("$500.00");
  const state = await read(page);
  expect(state.transactions).toHaveLength(1);
  expect(state.incomes).toEqual([]);
  expect(state.payments.map(row => row.name)).toEqual(["Rent"]);
  expect(await page.evaluate(k => localStorage.getItem(k), DEMO_MODE_KEY)).toBeNull();
  await page.getByText(/Set a cash cushion/).click();
  await page.getByLabel("Cash to protect").fill("300");
  await page.evaluate(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, v) {
      if (k === key) throw Error("test quota");
      set.call(this, k, v);
    };
  }, ASSUMPTIONS_STORAGE_KEY);
  await button(page, "Update cushion and pay range").click();
  await expect(page.getByText(/Cash cushion changes were not saved/)).toBeVisible();
  await expect(metric(page, "Cautious amount to spend")).toHaveCount(0);
  await page.reload();
  await expect(metric(page, "Reserve")).toContainText("$100.00");
  await button(page, "Search and commands").click();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("dialog").getByRole("button", {name:/^Use sample/}).click();
  await expect(button(page, "Enter my own numbers")).toBeVisible();
  await page.reload();
  await start(page, "50", "0");
  await submit(page);
  expect((await read(page)).payments).toEqual([]);
});

test("an open offline tab records once, reconciles without a new debit and undoes once", async ({page,context}) => {
  const began = Date.now();
  await page.clock.setFixedTime(date);
  await page.goto("/");
  await start(page, "500", "0");
  await submit(page);
  await context.setOffline(true);
  await openSection(page, "Money");
  await page.getByLabel("Amount ($)", {exact:true}).fill("12.34");
  await button(page, "Record this").dblclick();
  await expect(button(page, "Undo last Money change")).toBeVisible();
  await page.getByLabel("Balance you want recorded").fill("487.66");
  await expect(page.getByText(/This already matches/)).toBeVisible();
  await button(page, "Reconcile Ledger").click();
  await expect(page.getByText(/No adjustment was added/)).toBeVisible();
  expect((await read(page)).current_balance_cents).toBe(48766);
  expect((await read(page)).transactions).toHaveLength(2);
  console.info("Automated launch through reconciliation, ms", Date.now() - began);
  page.once("dialog", dialog => dialog.accept());
  await button(page, "Undo last Money change").click();
  await expect(button(page, "Undo last Money change")).toHaveCount(0);
  expect((await read(page)).current_balance_cents).toBe(50000);
  await context.setOffline(false);
});

test("March rent survives two cross-origin restores and reopens once without touching April", async ({ page, context }) => {
  await page.clock.setFixedTime(date);
  await page.goto("/");
  await start(page, "500", "100.01", "120");
  await submit(page);
  await openSection(page, "Bills");
  const march = "Rent due Mar 3, 2027";
  const april = "Rent due Apr 3, 2027";
  await page.getByRole("listitem", {name:march}).getByRole("button", {name:"Mark paid", exact:true}).click();
  await expect(page.getByText("1 marked paid", {exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole("listitem", {name:april})).toBeVisible();
  const original = await read(page);
  expect(original.current_balance_cents).toBe(38000);
  expect(original.transactions).toHaveLength(2);
  expect(original.bill_occurrences[0].transaction_id).toBe(original.transactions[1].id);
  const password = "local synthetic test only";
  await openCloudVault(page);
  await button(page, "Local JSON Backup").click();
  await page.getByLabel("Web backup password").fill(password);
  const pendingFile = page.waitForEvent("download");
  await button(page, "Download encrypted Web backup").click();
  const backup = await (await pendingFile).path();
  const other = await context.newPage();
  const address = new URL("/", page.url());
  expect(address.hostname).toBe("127.0.0.1");
  address.hostname = "localhost";
  await other.clock.setFixedTime(date);
  await other.goto(address.href);
  await expect(button(other, "Enter my own numbers")).toBeVisible();
  expect(await read(other)).toBeNull();
  await openCloudVault(other);
  await button(other, "Local JSON Backup").click();
  const input = other.locator('dialog input[type="file"]');
  const field = other.getByLabel("Web backup password");
  await field.fill("wrong synthetic value");
  await input.setInputFiles(backup);
  await expect(other.getByText(/Cannot open this backup/)).toBeVisible();
  expect(await read(other)).toBeNull();
  for (let restore = 1; restore <= 2; restore++) {
    await field.fill(password);
    let preview = "";
    other.once("dialog", async dialog => { preview = dialog.message(); await dialog.accept(); });
    await input.setInputFiles(backup);
    await expect(other.getByText("Successfully imported ledger backup file!")).toBeVisible();
    expect(preview).toContain("2 transactions");
    expect(preview).toContain("$100.01 reserve");
    await other.reload();
    await expect(metric(other, "Reserve")).toContainText("$100.01");
    expect(await read(other)).toEqual(original);
    if (restore === 1) {
      await openCloudVault(other);
      await button(other, "Local JSON Backup").click();
    }
  }
  await openSection(other, "Money");
  other.once("dialog", dialog => dialog.accept());
  await button(other, "Delete Rent").click();
  await expect(button(other, "Delete Rent")).toHaveCount(0);
  expect((await read(other)).current_balance_cents).toBe(50000);
  await openSection(other, "Bills");
  await other.reload();
  await expect(other.getByRole("listitem", {name:march})).toHaveCount(1);
  await expect(other.getByRole("listitem", {name:april})).toHaveCount(1);
  expect(await read(page)).toEqual(original);

  // A failed budget write must roll back both forecast settings and ledger.
  await openCloudVault(other);
  await button(other, "Local JSON Backup").click();
  const before = await read(other);
  await other.evaluate(key => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k,v) {
      if (k === key) throw Error("simulated quota");
      original.call(this,k,v);
    };
  }, BUDGET_TARGETS_KEY);
  await field.fill(password);
  other.once("dialog", dialog => dialog.accept());
  await input.setInputFiles(backup);
  await expect(other.getByText(/previous saved data is intact/i)).toBeVisible();
  await other.reload();
  await expect(other.getByRole("listitem", {name:march})).toHaveCount(1);
  expect(await read(other)).toEqual(before);
});

test("730 days stays available with the controlling event outside the 30-day preview", async ({ page }) => {
  await page.clock.setFixedTime(date);
  await page.goto("/");
  await start(page, "500", "10.01");
  await submit(page);
  await openSection(page, "Bills");
  await page.getByLabel("Bill name").fill("Later fee");
  await page.getByLabel("Amount ($)",{exact:true}).fill("52.53");
  await page.getByLabel("How often").selectOption("One-time");
  await page.getByLabel("Next date").fill("2028-07-01");
  await button(page, "Add bill").click();
  await expect(button(page, "Edit Later fee")).toBeVisible();
  await openSection(page, "Advanced");
  await page.getByLabel("Plan window (days, 1–730)").fill("730");
  await page.getByLabel("Unexpected expense chance each check (%)").fill("0");
  await button(page, "Update results").click();
  await expect(page.getByText(/42 \/ 500 \/ 730 days/)).toBeVisible();
  await openSection(page, "Home");
  await page.reload();
  const low = metric(page, "Lowest point if the schedule is exact");
  await expect(low).toContainText("$447.47");
  await expect(low).toContainText(/Jul 1, 2028.*730-day.*Later fee/);
  await expect(metric(page, "Cautious amount to spend")).toContainText("$437.46");
  await expect(page.getByText(/No payments or income are scheduled in this period/)).toBeVisible();
});

test("overlapping CSVs keep one duplicate out and a cold offline tab does not invent a ledger", async ({page, context}) => {
  await page.clock.setFixedTime(date);
  await page.goto("/");
  await start(page, "500", "0");
  await submit(page);
  for (const [rows, count] of [
    ["2027-03-01,Cafe,-12.34\n2027-03-01,Bus,-2.50", 2],
    ["2027-03-01,Bus,-2.50\n2027-03-01,Bakery,-3.45", 1],
  ] as const) {
    await openSection(page, "Money");
    await page.getByText("Import a CSV statement", { exact: true }).click();
    await page.getByLabel("Statement file").setInputFiles({
      name: "local.csv", mimeType: "text/csv", buffer: Buffer.from("Date,Merchant,Amount\n" + rows),
    });
    await button(page, "Select unmatched entries without warnings").click();
    await expect(page.getByText("Adding " + count + " of 2", {exact:false})).toBeVisible();
    await button(page, "Confirm import").click();
    await expect(page.getByText("Added " + count + " entries", {exact:false})).toBeVisible();
    await page.reload();
  }
  expect((await read(page)).transactions).toHaveLength(4);
  expect((await read(page)).current_balance_cents).toEqual(48171);
  const cold = await context.newPage();
  await context.setOffline(true);
  await expect(cold.goto("/?fresh=offline")).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
  await context.setOffline(false);
  await cold.goto("/");
  await expect(metric(cold, "Money available now")).toContainText("$481.71");
});

test("an interrupted sample transition is recoverable and a plain import clears a legacy sample marker", async ({page}) => {
  await page.clock.setFixedTime(date);
  await page.goto("/");
  await start(page, "400", "100", "15");
  await submit(page);
  const saved = await read(page);
  await page.evaluate(key => localStorage.setItem(key, "switching"), DEMO_MODE_KEY);
  await page.reload();
  await expect(page.getByText(/Sample status is uncertain/)).toBeVisible();
  await expect(page.getByText("Download raw data")).toBeVisible();
  await expect(button(page, "Enter my own numbers")).toHaveCount(0);
  expect(await read(page)).toEqual(saved);
  page.once("dialog", dialog => dialog.accept());
  await button(page,"Replace with sample data (explicit)").click();
  await expect(button(page, "Enter my own numbers")).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), DEMO_MODE_KEY)).toBe("1");
  await openCloudVault(page);
  await button(page,"Local JSON Backup").click();
  page.once("dialog", dialog => dialog.accept());
  await page.locator('dialog input[type="file"]').setInputFiles({
    name: "cash.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)),
  });
  await expect(page.getByText("Successfully imported ledger backup file!")).toBeVisible();
  await page.reload();
  expect(await read(page)).toEqual(saved);
  await expect(metric(page,"Money available now")).toContainText("$400.00");
  await expect(button(page,"Enter my own numbers")).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), DEMO_MODE_KEY)).toBeNull();
});
