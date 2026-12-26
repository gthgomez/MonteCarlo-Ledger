import { test, expect } from "@playwright/test";
import { openSection } from "./helpers/nav";
import { LEDGER_STORAGE_KEY } from "../src/lib/persistence";
import { VAULT_ID_STORAGE_KEY } from "../src/lib/sync-state";

test("private check-in, cushion, undo, diagnostics and free continuation", async ({page}) => {
  test.setTimeout(75000);
  await page.goto("/");
  await page.getByRole("button", {name:"Enter my own numbers"}).click();
  await page.getByLabel("Money you have now ($)").fill("500");
  await page.getByLabel("A regular bill").fill("Sample bill");
  await page.getByLabel("Bill amount ($)").fill("30");
  await page.getByRole("button",{name:"Save and show my plan"}).click();
  await page.getByText("Set a cash cushion",{exact:false}).click();
  await page.getByLabel("Cash to protect").fill("250.01");
  await page.getByRole("button",{name:"Update cushion and pay range"}).click();
  await expect(page.getByText(/Saved. Check the updated estimate/)).toBeVisible();
  await page.reload();
  await page.getByText("Set a cash cushion",{exact:false}).click();
  await expect(page.getByLabel("Cash to protect")).toHaveValue("250.01");
  const balance = () => page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).current_balance_cents,LEDGER_STORAGE_KEY);
  await openSection(page,"Money");
  await page.getByLabel("Amount ($)",{exact:true}).fill("12.34");
  await page.getByRole("button",{name:"Record this",exact:true}).click();
  const undo=page.getByRole("button",{name:"Undo last Money change"});
  await expect(undo).toBeVisible();
  expect(await balance()).toBe(48766);
  page.once("dialog",d=>d.accept());
  await undo.click();
  await expect(undo).toHaveCount(0);
  expect(await balance()).toBe(50000);
  await page.evaluate(key=>localStorage.setItem(key,"synthetic-id"),VAULT_ID_STORAGE_KEY);
  await openSection(page,"Advanced");
  await page.getByText("Privacy controls and support").click();
  await page.getByRole("button",{name:"Show diagnostic summary"}).click();
  await expect(page.locator("code").filter({hasText:"webLocks"})).not.toContainText(/synthetic-id|Sample bill|50000/);
  page.once("dialog",d=>d.accept());
  await page.getByRole("button",{name:"Forget vault on this browser"}).click();
  await expect(page.getByText(/Vault details removed/)).toBeVisible();
  expect(await page.evaluate(k=>localStorage.getItem(k),VAULT_ID_STORAGE_KEY)).toBeNull();
  await openSection(page,"Home");
  await page.getByText("Time a daily check-in").click();
  await page.getByRole("button",{name:"Use the local timer"}).click();
  await page.getByRole("button",{name:"Finish check-in"}).click();
  await expect(page.getByText(/Time since opening/)).toBeVisible();
  // The modeled low is already below reserve. Even a research offer must stay hidden.
  await expect(page.getByRole("heading",{name:/gap to your safety reserve/i})).toBeVisible();
  await expect(page.getByRole("button",{name:"Stay free"})).toHaveCount(0);
  expect(await balance()).toBe(50000);
});

test("only a completed, non-warning check-in may display the optional price exercise", async ({page}) => {
  await page.goto("/");
  await page.getByRole("button",{name:"Enter my own numbers"}).click();
  await page.getByLabel("Money you have now ($)").fill("5000");
  await page.getByLabel("Cash to keep in reserve ($)").fill("100");
  await page.getByLabel("A regular bill").fill("Utilities");
  await page.getByLabel("Bill amount ($)").fill("30");
  await page.getByRole("button",{name:"Save and show my plan"}).click();
  await page.getByRole("heading",{name:"Money available now"}).waitFor();
  await page.getByText("Time a daily check-in").click();
  await page.getByRole("button",{name:"Use the local timer"}).click();
  await expect(page.getByRole("button",{name:"Stay free"})).toHaveCount(0);
  await page.getByRole("button",{name:"Finish check-in"}).click();
  if (["month","year"].includes(process.env.NEXT_PUBLIC_PILOT_PRICE ?? "")) {
    await expect(page.getByText(/Plus renews/)).toContainText(
      process.env.NEXT_PUBLIC_PILOT_PRICE==="month"?"February 15, 2027":"January 15, 2028");
    await page.getByRole("button",{name:"Stay free"}).click();
    await expect(page.getByText("Continuing free.")).toBeVisible();
  } else await expect(page.getByText(/Plus renews/)).toHaveCount(0);
  expect(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)!).current_balance_cents,LEDGER_STORAGE_KEY)).toBe(500000);
});

test("cash warning and transfer controls reflow at 320px with doubled text", async ({page}) => {
  await page.setViewportSize({width:320,height:860});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.goto("/");
  await page.getByRole("button",{name:"Enter my own numbers"}).click();
  await page.getByLabel("Money you have now ($)").fill("500");
  await page.getByLabel("A regular bill").fill("Tuition");
  await page.getByLabel("Bill amount ($)").fill("300");
  await page.getByRole("button",{name:"Save and show my plan"}).click();
  await page.getByText("Set a cash cushion",{exact:false}).click();
  await page.getByLabel("Cash to protect").fill("250");
  await page.getByRole("button",{name:"Update cushion and pay range"}).click();
  await expect(page.getByText(/Saved. Check the updated estimate/)).toBeVisible();
  await page.reload();
  await page.getByText("Set a cash cushion",{exact:false}).waitFor();
  await page.evaluate(()=>{document.documentElement.style.fontSize="200%"});
  const width = () => page.evaluate(()=>document.documentElement.scrollWidth);
  await expect.poll(width).toBe(320);
  await openSection(page,"Money");
  await page.getByText("Transfers between my accounts",{exact:true}).click();
  await expect(page.getByLabel("Transfer date")).toBeVisible();
  await expect.poll(width).toBe(320);
  await page.getByText("Add a receipt",{exact:true}).click();
  await expect(page.getByLabel("Final charge ($)")).toBeVisible();
  await expect.poll(width).toBe(320);
});
