import { expect, test } from "@playwright/test";
import { openCloudVault } from "./helpers/nav";
import { LEDGER_STORAGE_KEY } from "../src/lib/persistence";
import { BUDGET_TARGETS_KEY } from "../src/lib/budget-targets";
import { SAMPLE_LEDGER_STATE } from "../src/lib/types";

test("encrypted file restore requires consent and restores records and targets offline", async ({page}) => {
  await page.goto("/");
  const seed = async (limit: number) => {
    await page.evaluate(({ledgerKey, ledger, targetsKey, limit}) => {
      localStorage.setItem(ledgerKey, JSON.stringify(ledger));
      localStorage.removeItem("montecarlo_demo_mode_v1");
      localStorage.setItem(targetsKey, JSON.stringify({monthlyLimitCents:limit,categories:{}}));
    }, {ledgerKey:LEDGER_STORAGE_KEY,ledger:SAMPLE_LEDGER_STATE,targetsKey:BUDGET_TARGETS_KEY,limit});
    await page.reload();
    await openCloudVault(page);
    await page.getByRole("button",{name:"Local JSON Backup"}).click();
    await page.getByLabel("Web backup password").fill("synthetic savings plan");
  };
  await seed(90900);
  const download = page.waitForEvent("download");
  await page.getByRole("button",{name:"Download encrypted Web backup"}).click();
  const file = await (await download).path();
  await seed(22200);
  await page.context().setOffline(true);
  const limit = () => page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).monthlyLimitCents,BUDGET_TARGETS_KEY);
  const input = page.locator('dialog input[type="file"]');
  page.once("dialog",d=>d.dismiss());
  await input.setInputFiles(file);
  await expect(input).toBeEnabled();
  expect(await limit()).toBe(22200);
  page.once("dialog",d=>d.accept());
  await input.setInputFiles(file);
  await expect(page.getByText("Successfully imported ledger backup file!")).toBeVisible();
  await page.context().setOffline(false);
  await page.reload();
  expect(await limit()).toBe(90900);
});
