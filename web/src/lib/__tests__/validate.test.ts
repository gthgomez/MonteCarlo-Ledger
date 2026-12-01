import test from "node:test";
import assert from "node:assert/strict";
import { parseLedgerState } from "../validate";

function base(overrides: Record<string, unknown> = {}) {
  return {
    version: "2.0",
    updated_at: "2026-11-07T00:00:00.000Z",
    current_balance_cents: 0,
    incomes: [],
    payments: [],
    transactions: [],
    bill_occurrences: [],
    liabilities: [],
    ...overrides,
  };
}

test("accepts a zero-balance ledger (the old import guard rejected it)", () => {
  const result = parseLedgerState(base());
  assert.equal(result.ok, true);
});

test("accepts negative balances and preserves expected_amount", () => {
  const result = parseLedgerState(
    base({
      current_balance_cents: -500,
      incomes: [
        {
          id: "inc-1",
          name: "Pay",
          amount_cents: 220_000,
          frequency: "Bi-weekly",
          last_payday: "2026-10-09",
          next_payday: "2026-10-23",
          expected_amount: 235_000,
        },
      ],
      transactions: [
        { id: 1, amount_cents: -500, type: "Expense", date: "2026-10-01" },
      ],
    })
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.state.incomes[0].expected_amount, 235_000);
    assert.equal(result.state.current_balance_cents, -500);
  }
});

test("rejects unsupported versions", () => {
  const result = parseLedgerState(base({ version: "9.9" }));
  assert.equal(result.ok, false);
});

test("rejects non-integer money", () => {
  const result = parseLedgerState(base({ current_balance_cents: 1.5 }));
  assert.equal(result.ok, false);
});

test("rejects a balance that disagrees with the transaction ledger", () => {
  const result = parseLedgerState(
    base({
      current_balance_cents: 0,
      transactions: [
        { id: 1, amount_cents: 500, type: "Income", date: "2026-10-01" },
      ],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects duplicate identifiers", () => {
  const result = parseLedgerState(
    base({
      current_balance_cents: 0,
      transactions: [
        { id: 1, amount_cents: 100, type: "Income", date: "2026-10-01" },
        { id: 1, amount_cents: -100, type: "Expense", date: "2026-10-02" },
      ],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects an occurrence that references an unknown payment", () => {
  const result = parseLedgerState(
    base({
      current_balance_cents: 0,
      bill_occurrences: [
        { id: 1, payment_id: "missing", due_date: "2026-10-01", paid: false },
      ],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects impossible calendar dates", () => {
  const result = parseLedgerState(
    base({
      current_balance_cents: 100,
      transactions: [
        { id: 1, amount_cents: 100, type: "Income", date: "2026-02-30" },
      ],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects a snapshot with a missing required collection", () => {
  for (const key of ["incomes", "payments", "transactions", "bill_occurrences"]) {
    const snapshot = base();
    delete (snapshot as Record<string, unknown>)[key];
    const result = parseLedgerState(snapshot);
    assert.equal(result.ok, false, `missing ${key} must be rejected`);
    if (!result.ok) assert.match(result.error, new RegExp(key));
  }
});

test("accepts legacy snapshots without liabilities", () => {
  const snapshot = base();
  delete (snapshot as Record<string, unknown>).liabilities;
  const result = parseLedgerState(snapshot);
  assert.equal(result.ok, true);
});

test("rejects a missing balance instead of treating it as zero", () => {
  const snapshot = base();
  delete (snapshot as Record<string, unknown>).current_balance_cents;
  const result = parseLedgerState(snapshot);
  assert.equal(result.ok, false);
});

test("rejects null or wrongly-typed collections", () => {
  const nulled = parseLedgerState(base({ transactions: null }));
  assert.equal(nulled.ok, false);
  const wrongType = parseLedgerState(base({ payments: { not: "an array" } }));
  assert.equal(wrongType.ok, false);
});

test("rejects unknown top-level financial records instead of discarding them", () => {
  const result = parseLedgerState(base({ debt_accounts: [{ id: "x", balance_cents: 100 }] }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /unsupported fields/);
});

test("rejects unknown debt-related fields inside a row", () => {
  const result = parseLedgerState(
    base({
      liabilities: [
        {
          id: "l1",
          name: "Card",
          balance_cents: 100,
          apr_basis_points: 1999,
          min_payment_cents: 10,
          secret_extra_balance_cents: 50,
        },
      ],
    })
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /unsupported fields/);
});

test("rejects duplicate liability identifiers", () => {
  const liability = {
    id: "l1",
    name: "Card",
    balance_cents: 100,
    apr_basis_points: 1999,
    min_payment_cents: 10,
  };
  const result = parseLedgerState(base({ liabilities: [liability, { ...liability }] }));
  assert.equal(result.ok, false);
});

test("rejects a linked payment that is stale, duplicated, or incompatible", () => {
  const liability = { id: "l1", name: "Loan", balance_cents: 100, apr_basis_points: 0, min_payment_cents: 10, linked_payment_id: "missing" };
  const result = parseLedgerState(base({ version: "2.2", liabilities: [liability] }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /unknown payment/);
});

test("legacy snapshots reject durable debt identity fields", () => {
  const result = parseLedgerState(base({ liabilities: [{ id: "l1", name: "Loan", balance_cents: 100, apr_basis_points: 0, min_payment_cents: 10, is_active: false }] }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /version 2\.2/);
});

test("accepts a unique monthly linked payment in version 2.2", () => {
  const result = parseLedgerState(base({
    version: "2.2",
    payments: [{ id: "p1", name: "Loan draft", amount_cents: 10, due_day: 1, recurrence: "Monthly" }],
    liabilities: [{ id: "l1", name: "Loan", balance_cents: 100, apr_basis_points: 0, min_payment_cents: 10, linked_payment_id: "p1" }],
  }));
  assert.equal(result.ok, true);
});

test("rejects duplicate bill-occurrence identifiers", () => {
  const result = parseLedgerState(
    base({
      payments: [
        { id: "p1", name: "Rent", amount_cents: 100, recurrence: "Monthly", due_day: 1 },
      ],
      bill_occurrences: [
        { id: "o1", payment_id: "p1", due_date: "2026-10-01", paid: false },
        { id: "o1", payment_id: "p1", due_date: "2026-11-01", paid: false },
      ],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects fractional cents", () => {
  const result = parseLedgerState(
    base({
      current_balance_cents: 1.5,
      transactions: [{ id: 1, amount_cents: 1.5, type: "Income", date: "2026-10-01" }],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects an occurrence with an invalid transaction reference", () => {
  const result = parseLedgerState(
    base({
      payments: [
        { id: "p1", name: "Rent", amount_cents: 100, recurrence: "Monthly", due_day: 1 },
      ],
      bill_occurrences: [
        { id: "o1", payment_id: "p1", due_date: "2026-10-01", paid: true, transaction_id: "nope" },
      ],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects a future unsupported snapshot version", () => {
  assert.equal(parseLedgerState(base({ version: "3.0" })).ok, false);
});

test("rejects liability amounts that are not non-negative integers", () => {
  const result = parseLedgerState(
    base({
      liabilities: [
        {
          id: "l1",
          name: "Card",
          balance_cents: 1.5,
          apr_basis_points: 1999,
          min_payment_cents: 100,
        },
      ],
    })
  );
  assert.equal(result.ok, false);
});

test("rejects malformed optional revolving liability fields", () => {
  const badPercent = parseLedgerState(
    base({
      liabilities: [
        {
          id: "l1",
          name: "Card",
          balance_cents: 1000,
          apr_basis_points: 1999,
          min_payment_cents: 100,
          kind: "revolving",
          min_payment_percent_bps: 1.5,
        },
      ],
    })
  );
  assert.equal(badPercent.ok, false);

  const badDue = parseLedgerState(
    base({
      liabilities: [
        {
          id: "l1",
          name: "Card",
          balance_cents: 1000,
          apr_basis_points: 1999,
          min_payment_cents: 100,
          due_day_of_month: 0,
        },
      ],
    })
  );
  assert.equal(badDue.ok, false);
});

test("2.3 keeps a linked historical amount separate from a quarterly template", () => {
  const snapshot = {
    version: "2.3", updated_at: "2027-01-31T00:00:00Z", current_balance_cents: -7_500,
    incomes: [], liabilities: [],
    payments: [{ id: "internet", name: "Internet", amount_cents: 8_500, recurrence: "Quarterly", due_date: "2027-01-31" }],
    transactions: [{ id: "receipt", amount_cents: -7_500, date: "2027-01-31", type: "Expense" }],
    bill_occurrences: [{
      id: "paid", payment_id: "internet", due_date: "2027-01-31", paid: true, transaction_id: "receipt",
      amount_cents: 7_500,
    }],
  };
  assert.equal(parseLedgerState(snapshot).ok, true);
  assert.equal(parseLedgerState({ ...snapshot, version: "2.2" }).ok, false);
  assert.equal(parseLedgerState({ ...snapshot, bill_occurrences: [{ ...snapshot.bill_occurrences[0], amount_cents: 8_500 }] }).ok, false);
  assert.equal(parseLedgerState({ ...snapshot, payments: [{ ...snapshot.payments[0], recurrence: "Custom" }] }).ok, false);
});
