import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { openSection } from "./helpers/nav";
import { DEFAULT_ASSUMPTIONS } from "../src/lib/assumptions";
import { LEDGER_STORAGE_KEY } from "../src/lib/persistence";
import { exportDecisions } from "../src/lib/decision-file";
import { purchaseChoices, type Context } from "../src/lib/planning";

const instant = "2028-01-03T12:00:00Z";
const example: Context = {
  asOf:"2028-01-03", reserve:10000, state: {
    version:"2.3", updated_at:instant, current_balance_cents:45000,
    transactions:[{id:"opening", type:"Adjustment", amount_cents:45000, date:"2028-01-03"}],
    payments:[{id:1,name:"Utilities",amount_cents:32000,recurrence:"One-time",due_date:"2028-01-05"}],
    incomes:[{id:1,name:"Pay",amount_cents:25000,frequency:"One-time",
      last_payday:"2027-12-31",next_payday:"2028-01-07"}], bill_occurrences:[], liabilities:[],
  },
};
const phrase = "only synthetic test choices";
test.use({ timezoneId:"UTC", locale:"en-US" });
test("compare payday safely, carry an encrypted file, and retain read access for free",async({page})=>{
  test.setTimeout(65000);
  await page.clock.setFixedTime(new Date(instant));
  await page.addInitScript(({example,key,defaults})=>{
    localStorage.setItem(key,JSON.stringify(example.state));
    localStorage.setItem("montecarlo_financial_assumptions",JSON.stringify({...defaults,reserveCents:example.reserve}));
  },{example,key:LEDGER_STORAGE_KEY,defaults:DEFAULT_ASSUMPTIONS});
  await page.goto("/");
  await openSection(page,"Plan");
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const input=(text:string)=>page.getByLabel(text,{exact:true});
  let contents:string;
  if(process.env.NEXT_PUBLIC_DECISION_PILOT === "study"){
    await input("Choice name").fill("Bus pass");
    await input("Cost today ($)").fill("80");
    await button("Compare with payday").click();
    const panel=page.getByRole("region",{name:"Comparison preview"});
    await expect(panel).toContainText("$50.00 low");
    await expect(panel).toContainText("$130.00 low");
    await expect(panel).toContainText("2028-01-10");
    await button("Add to file").click();
    await button("Include weekly review").click();
    await expect(page.getByText("No changes since this review.")).toBeVisible();
    await input("New file password").fill(phrase);
    await input("Repeat file password").fill(phrase);
    const downloading=page.waitForEvent("download");
    await button("Download encrypted choices").click();
    contents=readFileSync(await (await downloading).path(),"utf8");
    expect(contents).not.toContain("Bus pass");
    await page.reload();
    await openSection(page,"Plan");
    await expect(page.getByText(/Bus pass · Saved/)).toHaveCount(0);
  } else {
    await expect(button("Compare with payday")).toHaveCount(0);
    await page.getByText("Open a saved comparison",{exact:true}).click();
    contents=await exportDecisions({saved:[{name:"Bus pass", result:purchaseChoices(example,8000)}],review:null},phrase);
  }
  await input("Comparison file").setInputFiles({name:"test.json",mimeType:"application/json",buffer:Buffer.from(contents)});
  await input("Comparison password").fill("wrong");
  await button("Check file").click();
  await expect(page.getByText(/Cannot open this comparison/)).toBeVisible();
  await input("Comparison password").fill(phrase);
  await button("Check file").click();
  await button("Open in this tab").click();
  await page.getByText(/Bus pass · Saved/).click();
  await expect(page.getByText("Historical snapshot.",{exact:false})).toBeVisible();
  await expect(button("Download encrypted choices")).toBeVisible();
  await expect(button("Rename choice")).toHaveCount(process.env.NEXT_PUBLIC_DECISION_PILOT === "study"?1:0);
  expect(await page.evaluate(k=>localStorage.getItem(k),LEDGER_STORAGE_KEY)).toBe(JSON.stringify(example.state));
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("Bus pass");
  await button("Close file").click();
  await expect(page.getByText(/Bus pass · Saved/)).toHaveCount(0);
});

test("the fictional payday example works offline and never writes a plan",async({page,context})=>{
  await page.goto("/payday");
  await page.getByRole("button",{name:"Try the example"}).click();
  await context.setOffline(true);
  const results = page.getByRole("region",{name:"Example results"});
  await expect(results.getByText("$50.00",{exact:true})).toHaveCount(2);
  await expect(results).toContainText("$130.00");
  await page.getByRole("checkbox",{name:/Add \$45/}).check();
  await expect(results).toContainText("$15.00 below cushion");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByRole("button",{name:"Reset example"}).click();
  expect(await page.evaluate(k=>localStorage.getItem(k),LEDGER_STORAGE_KEY)).toBeNull();
  await context.setOffline(false);
  await page.getByRole("link",{name:"Start privately"}).click();
  await expect(page.getByRole("button",{name:"Enter my own numbers"})).toBeVisible();
});

test("a second origin previews a new bill twice, preserves history, and can stop reviews",async({page})=>{
  test.skip(process.env.NEXT_PUBLIC_DECISION_PILOT!=="study","Needs the isolated study editor");
  test.setTimeout(75000);
  const {review}=await import("../src/lib/planning");
  const saved=await exportDecisions({saved:[{name:"Tickets",result:purchaseChoices(example,8000)}],
    review:review(example,0)},phrase);
  const later=structuredClone(example);
  later.state.updated_at="2028-01-03T15:00:00Z";
  later.state.payments.push({id:2,name:"Books",amount_cents:4500,recurrence:"One-time",due_date:"2028-01-06"});
  await page.clock.setFixedTime(new Date(later.state.updated_at));
  await page.goto("/");
  const second = new URL(page.url());
  second.hostname="localhost";
  await page.goto(second.href);
  await page.evaluate(({key,defaults,later})=>{
    localStorage.setItem(key,JSON.stringify(later.state));
    localStorage.setItem("montecarlo_financial_assumptions",JSON.stringify({...defaults,reserveCents:later.reserve}));
  },{key:LEDGER_STORAGE_KEY,defaults:DEFAULT_ASSUMPTIONS,later});
  for(let i=0;i<2;i++){
    await page.reload();
    await openSection(page,"Plan");
    const act=(name:string)=>page.getByRole("button",{name,exact:true}).click();
    await page.getByLabel("Comparison file",{exact:true}).setInputFiles({
      name:"saved.json",mimeType:"application/json",buffer:Buffer.from(saved)});
    await page.getByLabel("Comparison password").fill(phrase);
    await act("Check file");
    if(!i){
      await act("Cancel opening");
      await expect(page.getByText(/Tickets · Saved/)).toHaveCount(0);
      await page.getByLabel("Comparison file",{exact:true}).setInputFiles({
        name:"saved.json",mimeType:"application/json",buffer:Buffer.from(saved)});
      await page.getByLabel("Comparison password").fill(phrase);
      await act("Check file");
    }
    await act("Open in this tab");
    await expect(page.getByText(/Schedule change.*Books/)).toBeVisible();
    await page.getByText(/Tickets · Saved/).click();
    await expect(page.getByText(/Older plan/)).toBeVisible();
    await act("Preview on current plan");
    const preview=page.getByRole("region",{name:"Comparison preview"});
    await expect(preview).toContainText("$85.00 low");
    await expect(preview).toContainText("$15.00 below reserve");
    await act("Dismiss preview");
    await expect(page.getByText("$130.00 low",{exact:true}).first()).toBeVisible();
    if(i){
      await act("Duplicate choice");
      await expect(page.getByText(/Copy Tickets · Saved/)).toBeVisible();
      await page.getByLabel("Saved choice name",{exact:true}).first().fill("Transit");
      await page.getByRole("button",{name:"Rename choice"}).first().click();
      await expect(page.getByText(/Transit · Saved/)).toBeVisible();
      await act("Remove review from this tab");
      await expect(page.getByText(/Schedule change.*Books/)).toHaveCount(0);
      page.once("dialog",d=>d.accept());
    }
    await act("Close file");
    expect(await page.evaluate(k=>localStorage.getItem(k),LEDGER_STORAGE_KEY)).toBe(JSON.stringify(later.state));
  }
});
