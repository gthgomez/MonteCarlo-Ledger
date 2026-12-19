import { deleteCashTransaction, editCashTransaction } from "../ledger-edits";
import test from "node:test";
import assert from "node:assert/strict";
import { activityCsv, decodeStatement, receiptTotal, statement } from "../statement";
import { CATEGORY_PREFERENCE, categoryPreference, expenseRules, bankPreview, importEdit, prepareImport, recurring, reminderDue, review, needsClassification, selectUnmatched } from "../imports";
import { SAMPLE_LEDGER_STATE as state, type TransactionItem } from "../types";

const coffee = { date: "2026-10-18", description: "Cafe", amount_cents: -415 };
const deposit = { ...coffee, description: "Payroll", date: "2026-10-24", amount_cents: 100000 };
const today = "2026-10-26";

test("statement headers, quotes, line endings, locale and debit/credit layouts", () => {
  const csv = 'Posted Date;Merchant;Debit;Credit\r\n29/02/2024;"Cafe;\n""North""";1.234,56;0\r\n01/03/2024;Employer;;3000,20';
  const result = statement(csv, "DMY", true);
  assert.match(result.mapping, /Out ← Debit/);
  assert.deepEqual(result.lines, [
    { date: "2024-02-29", description: 'Cafe;\n"North"', amount_cents: -123456 },
    { date: "2024-03-01", description: "Employer", amount_cents: 300020 },
  ]);
  const tsv = "date\tpayee\tamount\r12/01/2025\tCafe\t($1,000.11)";
  assert.deepEqual(statement(tsv, "MDY", false).lines, [{ ...coffee, date: "2025-12-01", amount_cents: -100011 }]);
  assert.equal(decodeStatement(new Uint8Array([0xe9]).buffer, "windows-1252"), "é");
  assert.throws(() => decodeStatement(new Uint8Array([0xe9]).buffer, "utf-8"));
});

test("malformed, ambiguous, oversized and pending imports reject the entire preview", () => {
  for (const row of ['01/02/2025,Cafe,1', '2026-02-29,Cafe,1', '2026-01-01,"Cafe,1', "2025-01-01,Cafe,1.234",
    '2025-01-01,Cafe,1,2', "2025-01-01,Cafe,90071992547409.92", "2025-01-01,Cafe,-0"]) {
    assert.throws(() => statement("date,merchant,amount\n2025-02-03,Cafe,1\n" + row, "ISO", false));
  }
  for (const input of ["date,merchant,amount,amount\n2025-01-01,Cafe,1,2",
    "date,merchant,debit,credit\n2025-01-01,Cafe,1,2", "date,merchant,amount,status\n2025-01-01,Cafe,1,pending",
    "date,merchant,amount\n" + "2025-01-01,Cafe,1\n".repeat(1001)])
    assert.throws(() => statement(input, "ISO", false));
});

test("duplicate suggestions use counts and retain legitimate purchases across reimport", () => {
  const rows = review([coffee, coffee], state);
  assert.throws(() => prepareImport(state, rows, today));
  rows[0].selected = true;
  const first = prepareImport(state, rows, today);
  const equalAmounts = review([{ ...coffee, description: "Bus" }, coffee], first.after);
  assert.deepEqual(equalAmounts.map(r => r.possibleDuplicate), [false, true]);
  const repeat = review([coffee, coffee], JSON.parse(JSON.stringify(first.after)));
  assert.deepEqual(repeat.map(r => r.possibleDuplicate), [true, false]);
  repeat[1].selected = true;
  const second = prepareImport(first.after, repeat, today);
  assert.equal(second.after.current_balance_cents, 344170);
  assert.equal(second.after.transactions.length, 5);
  assert.equal(review([coffee, coffee], second.after).every(r => r.possibleDuplicate), true);
  assert.equal(importEdit(second.after, first, true).ok, false);
  assert.equal(importEdit(first.after, first).ok, false);
  const undo = importEdit(second.after, second, true);
  assert.ok(undo.ok);
  assert.deepEqual(undo.state.transactions, first.after.transactions);
  assert.equal(undo.state.current_balance_cents, 344585);
});

test("a late split and reduced deposit advances one payday, undo restores it, missing pay stays scheduled", () => {
  const rows = review([deposit, { ...deposit, date: today }, coffee], state);
  for (const row of rows) row.selected = true;
  assert.deepEqual(prepareImport(state, rows, today).after.incomes, state.incomes);
  for (const row of rows.slice(0,2)) { row.schedule = 0; row.payday = "2026-10-23"; }
  const batch = prepareImport(state, rows, today);
  assert.equal(batch.total, 199585);
  assert.equal(batch.after.current_balance_cents, 544585);
  assert.deepEqual(batch.paydays.get(0), { date: "2026-10-23", total: 200000, next: "2026-11-06" });
  assert.equal(batch.after.transactions.length, 6);
  const undo = importEdit(batch.after, batch, true);
  assert.ok(undo.ok);
  assert.deepEqual(undo.state.incomes, state.incomes);
  rows[1].payday = "2026-11-06";
  assert.throws(() => prepareImport(state, rows, today));
  rows[1].payday = "2026-10-23";
  assert.throws(() => prepareImport(state, rows, "2026-10-25"));
  assert.equal(state.current_balance_cents, 345000);
});

test("explicit rule overrides keywords while refunds and transfers stay separate", () => {
  const rules = new Map([["grocery store", "Food"]]);
  const food = { ...coffee, description: "Grocery STORE" };
  assert.equal(review([food], state, rules)[0].category, "Food");
  rules.clear();
  assert.equal(review([food], state, rules)[0].category, "Groceries");
  assert.equal(review([coffee], state)[0].reason, "Unknown merchant");
  for (const description of ["Transfer", "Grocery refund"]) {
    const [row] = review([{ ...deposit, description }], state);
    assert.equal(needsClassification(row), true);
    assert.equal(row.kind, undefined);
  }
});

test("recurring hints ignore skipped months, one-offs, transfers and refunds", () => {
  const records: TransactionItem[] = ["2026-01-31", "2026-02-27", "2026-03-31"].map((date, i) =>
    ({ ...coffee, date, amount_cents: -400-i*10, type: "Expense" }));
  assert.equal(recurring(records)[0].cadence, 30);
  assert.equal(recurring(records.slice(1)).length, 0);
  assert.equal(recurring(records.map(row => ({ ...row, type: "Adjustment" }))).length, 0);
  assert.equal(recurring(records.map(row => ({ ...row, description: "Refund" }))).length, 0);
  records[2].date = "2026-04-30";
  assert.equal(recurring(records).length, 0);
});

test("receipt extraction requires an unambiguous total and export escapes spreadsheet formulas", () => {
  assert.equal(receiptTotal("Subtotal 8\nTax 1\nTip 2\nTOTAL: $11.00"), "11.00");
  assert.equal(receiptTotal("Total 10\nGrand total 12"), "");
  assert.equal(receiptTotal("blurred"), "");
  assert.equal(activityCsv([{ ...coffee, type: "Expense", description: '  =1,"test"', category: "@foo" }]).split("\r\n")[1],
    '"2026-10-18","\'  =1,""test""",-4.15,"\'@foo","Expense"');
});

test("quiet hours, opt-in and repeated reminders", () => {
  assert.equal(reminderDue(false, 12, today), false);
  for (const hour of [7,20,23]) assert.equal(reminderDue(true, hour, today), false);
  assert.equal(reminderDue(true, 8, today), true);
  assert.equal(reminderDue(true, 10, today, today), false);
});

test("disabled bank feed only stages fresh unique posted fixtures", async () => {
  await assert.rejects(bankPreview(), /disconnected/);
  await assert.rejects(bankPreview({ read: async () => ({ fresh: false, entries: [] }) }), /stale/);
  const row = { ...coffee, id: "a", status: "posted" as const };
  assert.deepEqual(await bankPreview({ read: async () => ({
    fresh: true, entries: [{ ...row, status: "pending" }, row, row],
  }) }), [row]);
  await assert.rejects(bankPreview({ read: async () => ({
    fresh: true, entries: [row, { ...row, amount_cents: -500 }],
  }) }), /Conflicting/);
});

test("bulk selection skips ambiguous wording and source kinds, confirmed activity remains reversible after reload", () => {
  const csv = statement("Date,Merchant,Amount,Kind\n2026-10-18,Opening balance,50,Adjustment\n2026-10-18,ACH,-5,Transfer", "ISO", false);
  const rows = selectUnmatched(review([coffee, { ...coffee, description: "Airport transfer" },
    { ...deposit, description: "Shift transfer" }, ...csv.lines], state));
  assert.deepEqual(rows.map(row => row.selected), [true, false, false, false, false]);
  assert.equal(prepareImport(state, rows, today).total, -415);
  rows[1].selected = true;
  assert.throws(() => prepareImport(state, rows, today), /Classify/);
  rows[1].kind = "Income";
  assert.throws(() => prepareImport(state, rows, today), /Classify/);
  rows[1].kind = "Expense";
  rows[2].kind = "Income";
  rows[2].selected = true;
  const batch = prepareImport(state, rows, today);
  assert.equal(batch.total, 99170);
  const reopened = JSON.parse(JSON.stringify(batch.after));
  assert.deepEqual(batch.after.transactions.slice(-2).map(tx => tx.type), ["Expense", "Income"]);
  const edited = editCashTransaction(reopened, reopened.transactions.at(-2).id, { date: today, amountCents: 500 });
  assert.ok(edited.ok);
  assert.equal(edited.state.current_balance_cents, 444085);
  const removed = deleteCashTransaction(edited.state, reopened.transactions.at(-1).id);
  assert.ok(removed.ok);
  assert.equal(removed.state.current_balance_cents, 344085);
});

test("saved category preference stores only a switch and handles unavailable storage or reset", () => {
  const data = new Map<string, string>();
  const store = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  assert.equal(categoryPreference(undefined, store).active, false);
  assert.deepEqual(categoryPreference(true, store), { active: true, verified: true });
  assert.deepEqual([...data], [[CATEGORY_PREFERENCE, "on"]]);
  assert.equal(categoryPreference(undefined, store).active, true);
  assert.deepEqual(categoryPreference(false, { ...store, removeItem() {} }), { active: false, verified: false });
  assert.deepEqual(categoryPreference(false, store), { active: false, verified: true });
  assert.equal(data.size, 0);
  const blocked = { ...store, getItem() { throw Error("blocked"); } };
  assert.deepEqual(categoryPreference(undefined, blocked), { active: false, verified: false });
});

test("historical suggestions use only current posted expenses and follow corrections", () => {
  const line = { ...coffee, description: " Internet   BILL " };
  assert.equal(expenseRules(state, today).has("internet bill"), false, "linked bill excluded");
  const posted = { ...state, bill_occurrences: [] };
  const preview = (ledger: typeof state) => review([line], ledger, undefined, expenseRules(ledger, today))[0];
  assert.equal(preview(posted).category, "Utilities");
  const corrected = editCashTransaction(posted, "tx-2", { amountCents: 7500, date: "2026-10-14", category: "Home" });
  assert.ok(corrected.ok);
  assert.equal(preview(corrected.state).category, "Home");
  assert.equal(preview(state).category, "Spending");
  assert.equal(expenseRules(posted, "2026-10-13").size, 0);
  assert.equal(review([{ ...line, sourceKind: "Refund" }], posted, undefined, expenseRules(posted, today))[0].category, "Spending");
});

test("conflicting expense histories require review in either order and explicit session rules prevail", () => {
  const choices = ["Meals", "Travel", "Travel"].map((category, id) => ({ ...coffee, id, category, type: "Expense" as const }));
  for (const transactions of [choices, choices.slice().reverse()]) {
    const history = expenseRules({ ...state, transactions }, today);
    const [conflict] = selectUnmatched(review([coffee], state, undefined, history));
    assert.equal(conflict.selected, false);
    assert.equal(conflict.category, "");
    assert.throws(() => prepareImport(state, [{ ...conflict, selected: true }], today), /category/);
    const [manual] = review([coffee], state, new Map([["cafe", "Dining"]]), history);
    assert.equal(manual.category, "Dining");
    assert.equal(manual.categoryConflict, false);
  }
});
