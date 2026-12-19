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

test("plain JSON replacement requires approval and detaches the previous vault", async ({page}) => {
  await page.goto("/");
  await page.evaluate(({key,ledger})=>{
    localStorage.setItem(key, JSON.stringify(ledger));
    localStorage.removeItem("montecarlo_demo_mode_v1");
    localStorage.setItem("montecarlo_vault_id","old-household");
  },{key:LEDGER_STORAGE_KEY,ledger:SAMPLE_LEDGER_STATE});
  await page.reload();
  await openCloudVault(page);
  await page.getByRole("button",{name:"Local JSON Backup"}).click();
  const input=page.locator('dialog input[type="file"]');
  const original=await page.evaluate(k=>localStorage.getItem(k),LEDGER_STORAGE_KEY);
  const replacement={...SAMPLE_LEDGER_STATE,updated_at:"2027-01-01T00:00:00Z"};
  const file={name:"backup.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(replacement))};
  page.once("dialog",d=>d.dismiss());
  await input.setInputFiles(file);
  await expect(page.getByRole("alert").filter({hasText:"Replacement cancelled"})).toBeVisible();
  expect(await page.evaluate(k=>localStorage.getItem(k),LEDGER_STORAGE_KEY)).toBe(original);
  expect(await page.evaluate(()=>localStorage.getItem("montecarlo_vault_id"))).toBe("old-household");
  page.once("dialog",d=>d.accept());
  await input.setInputFiles(file);
  await expect(page.getByText("Successfully imported ledger backup file!")).toBeVisible();
  expect(await page.evaluate(()=>localStorage.getItem("montecarlo_vault_id"))).toBeNull();
});
