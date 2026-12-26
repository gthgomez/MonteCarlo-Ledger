import { test } from "node:test";
import assert from "node:assert/strict";
import { UI_MAX_HORIZON_DAYS } from "../assumptions";
import { purchaseChoices, type Context } from "../planning";
import { comparisonRows, purchasePreview, purchaseVerdict, type PurchaseOption } from "../purchase-preview";

function household(): Context {
  return {
    asOf: "2028-01-03",
    reserve: 10000,
    state: {
      version: "2.3", updated_at: "2028-01-03T12:00:00Z", current_balance_cents: 45000,
      transactions: [], bill_occurrences: [], liabilities: [],
      payments: [{ id: 1, name: "Utilities", amount_cents: 32000, recurrence: "One-time", due_date: "2028-01-05" }],
      incomes: [{
        id: 1, name: "Pay", amount_cents: 25000, frequency: "One-time",
        last_payday: "2027-12-31", next_payday: "2028-01-07",
      }],
    },
  };
}

test("same ending cash, different lows, including a bill that makes waiting insufficient", () => {
  const ctx = household();
  const original = structuredClone(ctx);
  const plan = purchasePreview(ctx, 8000, true);
  assert.deepEqual(ctx, original);
  assert.equal(plan.opening, 45000);
  assert.equal(plan.payday, "2028-01-07");
  assert.equal(plan.delayedPayday, "2028-01-10");
  assert.equal(plan.now.cause, "Utilities");
  assert.equal(plan.now.date, "2028-01-05");
  assert.equal(plan.now.margin, -5000);
  assert.equal(plan.beforeLatePay?.low, 5000);
  assert.equal(plan.beforeLatePay?.date, plan.payday);
  assert.equal(plan.wait?.margin, 3000);
  assert.deepEqual(plan.now.rows.map(r => r.balance_after_cents), [37000, 5000, 30000]);
  assert.deepEqual(plan.wait?.rows.map(r => r.balance_after_cents), [13000, 38000, 30000]);
  ctx.state.payments.push({ id: 2, name: "Books", amount_cents: 4500, recurrence: "One-time", due_date: "2028-01-06" });
  const withBooks = purchasePreview(ctx, 8000, true);
  assert.equal(withBooks.now.low, 500);
  assert.equal(withBooks.wait?.low, 8500);
  assert.equal(withBooks.wait?.cause, "Books");
  assert.equal(withBooks.wait?.belowReserve, "2028-01-06");
  assert.equal(withBooks.wait?.margin, -1500);
  assert.equal(plan.wait?.low, 13000);
});

test("saved comparison summaries match Home without retaining the preview's ledger events", () => {
  const ctx = household();
  const onTime = purchasePreview(ctx, 8000, false);
  const late = purchasePreview(ctx, 8000, true);
  const saved = purchaseChoices(ctx, 8000);
  function summary({ start, date, cause, low, end, exhausted, belowReserve }: PurchaseOption) {
    return { start, date, cause, low, end, exhausted, belowReserve };
  }
  assert.deepEqual(saved.now, summary(onTime.now));
  assert.deepEqual(saved.after, summary(onTime.wait!));
  assert.deepEqual(saved.beforeLatePay, summary(late.beforeLatePay!));
  assert.deepEqual(saved.waitForLatePay, summary(late.wait!));
  assert.equal(purchasePreview(ctx, 3000, false).now.margin, 0);
  assert.equal(purchasePreview(ctx, 3001, false).now.margin, -1);
});

test("both choices delay the full first payday group but keep later pay and posted rows fixed", () => {
  const ctx = household();
  const pay = ctx.state.incomes[0];
  ctx.state.incomes.push(
    { ...pay, id: 2, name: "Second job", amount_cents: 5000 },
    { ...pay, id: 3, name: "Later job", next_payday: "2028-01-08", amount_cents: 1000 },
  );
  ctx.state.payments[0].due_date = "2028-01-08";
  ctx.state.payments[0].amount_cents = 50000;
  ctx.state.transactions.push(
    { id: 1, date: "2028-01-07", type: "Income", description: "Posted", amount_cents: 4000 },
    { id: 2, date: "2028-01-08", type: "Adjustment", description: "Correction", amount_cents: -1 },
  );
  ctx.state.current_balance_cents += 3999;
  const normal = purchasePreview(ctx, 8000, false);
  const delay = purchasePreview(ctx, 8000, true);
  assert.equal(delay.opening, 45000);
  assert.equal(normal.now.low, 21999);
  assert.equal(delay.now.low, -8001);
  assert.equal(delay.wait?.low, -1);
  assert.equal(delay.wait?.cause, "Correction");
  assert.equal(delay.now.end, normal.now.end);
  for (const option of [delay.now, delay.wait!]) {
    assert.deepEqual(option.rows.filter(r => r.type === "income").map(r => [r.name, r.date]), [
      ["Posted", "2028-01-07"], ["Later job", "2028-01-08"],
      ["Second job", "2028-01-10"], ["Pay", "2028-01-10"],
    ]);
  }
});

test("payday today follows contract order and a real matching Purchase stays in both options", () => {
  const ctx = household();
  ctx.state.incomes[0].next_payday = ctx.asOf;
  ctx.state.payments.push({ id: 2, name: "Purchase", due_date: ctx.asOf, amount_cents: 8000, recurrence: "One-time" });
  const onTime = purchasePreview(ctx, 8000, false);
  assert.deepEqual(onTime.now, onTime.wait);
  assert.equal(onTime.now.rows[0].type, "income");
  const late = purchasePreview(ctx, 8000, true);
  assert.equal(late.now.low, -3000);
  assert.equal(late.now.purchaseIndex, 1);
  assert.equal(late.wait?.low, 5000);
  assert.equal(late.wait?.purchaseIndex, 3);
  assert.deepEqual(late.beforeLatePay, late.now);
  const otherEvents = (p: PurchaseOption) => p.rows
    .filter((_, i) => i !== p.purchaseIndex)
    .map(r => [r.date, r.name, r.amount_cents]);
  assert.deepEqual(otherEvents(late.now), otherEvents(late.wait!));
});

test("a future posted deposit alone cannot be delayed or offered as a scheduled payday", () => {
  const ctx = household();
  ctx.state.incomes = [];
  ctx.state.transactions.push({ id: 1, date: "2028-01-07", type: "Income", description: "Pay", amount_cents: 25000 });
  ctx.state.current_balance_cents += 25000;
  const plan = purchasePreview(ctx, 8000, true);
  assert.equal(plan.payday, null);
  assert.equal(plan.delayedPayday, null);
  assert.equal(plan.wait, null);
  assert.equal(plan.beforeLatePay, null);
  assert.equal(plan.now.end, 30000);
});

test("respect the selected window, including a deposit postponed beyond its final date", () => {
  const ctx = household();
  assert.equal(purchasePreview(ctx, 8000, false, 1).now.low, 37000);
  assert.equal(purchasePreview(ctx, 8000, false, 4).payday, null);
  const edge = purchasePreview(ctx, 8000, true, 5);
  assert.equal(edge.payday, edge.until);
  assert.equal(edge.wait, null);
  assert.equal(edge.beforeLatePay?.end, 5000);
  assert.equal(edge.now.end, 5000);
  assert.equal(purchasePreview(ctx, 8000, false, 5).wait?.end, 30000);
  assert.equal(purchasePreview(ctx, 8000, true, 8).wait?.end, 30000);
  ctx.state.incomes[0].next_payday = "2029-05-01";
  assert.equal(purchasePreview(ctx, 8000, false).wait, null);
  assert.equal(purchasePreview(ctx, 8000, true, UI_MAX_HORIZON_DAYS).wait?.start, "2029-05-04");
});

test("the delay counts leap day and waiting still includes a shortfall in opening cash", () => {
  const ctx = household();
  ctx.asOf = "2028-02-26";
  ctx.state.current_balance_cents = -1;
  ctx.state.payments = [];
  ctx.state.incomes[0].next_payday = "2028-02-27";
  const plan = purchasePreview(ctx, 100, true, 5);
  assert.equal(plan.wait?.start, "2028-03-01");
  assert.equal(plan.wait?.low, -1);
  assert.equal(plan.wait?.date, ctx.asOf);
  assert.equal(plan.wait?.exhausted, ctx.asOf);
  assert.equal(plan.wait?.cause, "Opening cash");
});

test("fail closed on unsupported amounts, overflow and invalid windows", () => {
  const ctx = household();
  for (const cents of [0, -1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => purchasePreview(ctx, cents, false));
  }
  for (const days of [0, 1.5, UI_MAX_HORIZON_DAYS + 1]) {
    assert.throws(() => purchasePreview(ctx, 1, false, days));
  }
  ctx.reserve = Number.MAX_SAFE_INTEGER;
  assert.throws(() => purchasePreview(ctx, 13001, false), /MONEY_OVERFLOW/);
});

test("the exact schedule cannot override a withheld or smaller spending margin", () => {
  const plan = purchasePreview(household(), 3000, true);
  assert.equal(purchaseVerdict(plan, 3000), "fits");
  assert.equal(purchaseVerdict(plan, 2999), "review");
  assert.equal(purchaseVerdict(plan, null), "review");
  assert.equal(purchaseVerdict(purchasePreview(household(), 3001, true), 9000), "wait");
  assert.equal(purchaseVerdict(purchasePreview(household(), 30000, true), 9000), "both-short");
});

test("the date sheet compares balances after each shared event and each separate purchase", () => {
  const ctx = household();
  ctx.state.payments[0].name = "Purchase";
  const rows = comparisonRows(purchasePreview(ctx, 8000, true));
  assert.deepEqual(rows.map(r => [r.today, r.later]), [
    [45000,45000], [37000,45000], [5000,13000], [30000,38000], [30000,30000],
  ]);
  ctx.state.incomes[0].next_payday = ctx.asOf;
  const same = purchasePreview(ctx, 8000, false);
  assert.equal(purchaseVerdict(same, 9000), "confirm");
  assert.deepEqual(comparisonRows(same).map(r => r.later), [45000,70000,62000,30000]);
  ctx.state.incomes = [];
  const missing = purchasePreview(ctx, 8000, false);
  assert.equal(purchaseVerdict(missing, 9000), "short");
  assert.deepEqual(comparisonRows(missing).map(r => r.later), [null,null,null]);
});
