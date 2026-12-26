import { test } from "node:test";
import assert from "node:assert/strict";
import { purchaseChoices, review, reviewDifferences, type Context } from "../planning";
import { exportDecisions, importDecisions, type Decisions } from "../decision-file";

function household(): Context {
  return { asOf:"2028-01-03", reserve:10000,
    state:{ version:"2.3", updated_at:"2028-01-03T12:00:00Z", current_balance_cents:45000,
      transactions:[], bill_occurrences:[], liabilities:[],
      payments:[{id:1,name:"Utilities",amount_cents:32000,recurrence:"One-time",due_date:"2028-01-05"}],
      incomes:[{id:1,name:"Pay",amount_cents:25000,frequency:"One-time",
        last_payday:"2027-12-31",next_payday:"2028-01-07"}] } };
}
test("a date is not a deposit, revisiting a decision leaves the original intact",()=>{
  const ctx=household();
  const prior=structuredClone(ctx);
  const results=purchaseChoices(ctx,8000);
  assert.deepEqual(ctx,prior);
  assert.deepEqual([results.now.low,results.after?.low,results.nextMonth.low,
    results.beforeLatePay?.low,results.waitForLatePay?.low],[5000,13000,13000,5000,13000]);
  assert.equal(results.beforeLatePay?.belowReserve,"2028-01-07");
  const old=review(ctx,0);
  ctx.state.payments.push({id:2,name:"Textbooks",recurrence:"One-time",due_date:"2028-01-06",amount_cents:4500});
  assert.equal(purchaseChoices(ctx,8000).after?.low,8500);
  assert.equal(results.after?.low,13000);
  const change=reviewDifferences(old,review(ctx,0));
  assert.equal(change.total,-4500);
  assert.equal(change.lines[0].group,"Schedule change");
  assert.match(change.lines[0].label,/Textbooks/);
  const next=review({...ctx,asOf:"2028-01-10"},0);
  assert.ok(reviewDifferences(old,next).lines.every(l=>l.group==="Left window"));
  ctx.state.incomes=[];
  assert.equal(purchaseChoices(ctx,8000).after,null);
  assert.throws(()=>purchaseChoices(ctx,0));
});
test("private file opens on a separate client without ledger, pass or stored password",async()=>{
  const ctx=household();
  const book:Decisions={saved:[{result:purchaseChoices(ctx,8000),name:"Undisclosed choice"}],review:review(ctx,0)};
  const password="fixture-password-only";
  const file=await exportDecisions(book,password);
  assert.doesNotMatch(file,/Undisclosed|Utilities|fixture-password/);
  assert.deepEqual(await importDecisions(file,password),book);
  await assert.rejects(importDecisions(file,"wrong"));
  const damaged=JSON.parse(file);
  damaged.ciphertext_b64=(damaged.ciphertext_b64[0]==="A"?"B":"A")+damaged.ciphertext_b64.slice(1);
  await assert.rejects(importDecisions(JSON.stringify(damaged),password));
  await assert.rejects(importDecisions("x".repeat(1_000_001),password));
  await assert.rejects(exportDecisions({...book,saved:Array(21).fill(book.saved[0])},password));
  await assert.rejects(exportDecisions(book,"too short"));
  await assert.rejects(exportDecisions({...book,review:{...book.review!,end:1}},password));
  assert.deepEqual(await importDecisions(file,password),book);
});

test("comparison files reject non-observation fields and contradictory timing or totals", async () => {
  const ctx = household();
  const valid = purchaseChoices(ctx, 8000);
  const password = "synthetic-only-password";
  const pack = (result: typeof valid): Decisions => ({ saved: [{ name: "Choice", result }], review: null });
  for (const invalid of [
    { ...valid, revision: "" },
    { ...valid, now: { ...valid.now, start: "2028-01-04" } },
    { ...valid, nextMonth: { ...valid.nextMonth, start: "2028-01-31" } },
    { ...valid, now: { ...valid.now, belowReserve: "2028-01-06" } },
    { ...valid, now: { ...valid.now, low: 0, exhausted: "2028-01-06" } },
    { ...valid, after: null, beforeLatePay: null },
    { ...valid, beforeLatePay: { ...valid.beforeLatePay!, start: "2028-01-09" } },
    { ...valid, waitForLatePay: null },
    { ...valid, waitForLatePay: { ...valid.waitForLatePay!, start: "2028-01-11" } },
    { ...valid, nextMonth: { ...valid.nextMonth, end: valid.now.end + 1 } },
    { ...valid, now: { ...valid.now, ledger: ctx.state } },
  ]) await assert.rejects(exportDecisions(pack(invalid), password));
  const extra = { ...pack(valid), access: "test-only" };
  await assert.rejects(exportDecisions(extra, password));
  const file = await exportDecisions(pack(valid), password);
  await assert.rejects(importDecisions(JSON.stringify({ ...JSON.parse(file), access: "test" }), password));
  ctx.state.incomes[0].next_payday = valid.until;
  const edge = purchaseChoices(ctx, 8000);
  assert.ok(edge.beforeLatePay);
  assert.equal(edge.waitForLatePay, null);
  const saved = await exportDecisions(pack(edge), password);
  assert.deepEqual(await importDecisions(saved, password), pack(edge));
  ctx.state.incomes = [];
  const none = pack(purchaseChoices(ctx, 8000));
  assert.deepEqual(await importDecisions(await exportDecisions(none, password), password), none);
});

test("first week without scheduled pay can breach even if the three-day check clears", async()=>{
  const ctx = household();
  ctx.state.incomes[0].next_payday=ctx.asOf;
  ctx.state.payments[0].due_date="2028-01-09";
  ctx.state.payments[0].amount_cents=39000;
  const result=purchaseChoices(ctx,8000);
  assert.equal(result.now.low,23000);
  assert.equal(result.beforeLatePay?.low,23000);
  assert.equal(result.pendingWeek?.low,-2000);
  assert.equal(result.pendingWeek?.date,"2028-01-09");
  const book={review:null,saved:[{name:"Transit",result}]};
  const password="synthetic-only-password";
  assert.deepEqual(await importDecisions(await exportDecisions(book,password),password),book);
  await assert.rejects(exportDecisions({review:null,saved:[{name:"Invalid",result:{...result,pendingWeek:null}}]},password));
  ctx.state.payments[0].due_date="2028-01-10";
  assert.equal(purchaseChoices(ctx,8000).pendingWeek?.low,37000);
  ctx.state.incomes[0].next_payday="2028-01-10";
  assert.equal(purchaseChoices(ctx,8000).pendingWeek,null);
});

test("reduced shifts, a canceled bill and a cash correction explain ending cash exactly once",()=>{
  const ctx=household();
  const original=review(ctx,0);
  const prior=structuredClone(original);
  ctx.state.payments=[];
  ctx.state.current_balance_cents-=1234;
  ctx.state.incomes[0].amount_cents=19000;
  const changed=review(ctx,0);
  const details=reviewDifferences(original,changed);
  assert.deepEqual(details.lines.map(row=>row.amount).sort((a,b)=>a-b),[-6000,-1234,32000]);
  assert.equal(details.total,24766);
  assert.equal(details.lines.filter(row=>row.group==="Schedule change").length,2);
  assert.equal(details.lines.filter(row=>row.group==="Opening balance").length,1);
  assert.deepEqual(original,prior);
  assert.equal(reviewDifferences(changed,review(ctx,0)).lines.length,0);
});
