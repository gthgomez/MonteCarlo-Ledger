import { addDaysIso, addMonthsClamped } from "./dates";
import { billFrequencies, billScheduleDates, firstMonthlyBillDate, isBillScheduleDate } from "./bill-schedule";
import { parseLedgerState } from "./validate";
import { nextIncomeDate, unresolvedPastBillSlots } from "./scenario-builder";
import type { IncomeItem, LedgerState, PaymentItem } from "./types";

export type EditResult = { ok: true; state: LedgerState } | { ok: false; error: string };

function clone(state: LedgerState): LedgerState {
  return JSON.parse(JSON.stringify(state)) as LedgerState;
}

function commit(next: LedgerState): EditResult {
  const parsed = parseLedgerState(next);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return { ok: true, state: parsed.state };
}

function nextId(prefix: string, rows: { id?: number | string }[]): string {
  const used = new Set(rows.map((row) => String(row.id)));
  let n = rows.length + 1;
  let id = `${prefix}-${n}`;
  while (used.has(id)) {
    n += 1;
    id = `${prefix}-${n}`;
  }
  return id;
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function occurrenceSlot(occurrence: { due_date: string; original_due_date?: string | null }): string {
  return occurrence.original_due_date || occurrence.due_date;
}

/** Append one paid occurrence for a stable schedule slot, without touching cash. */
function appendPaidOccurrence(
  next: LedgerState,
  paymentId: number | string,
  slotDate: string,
  transactionId: number | string | null,
): void {
  next.bill_occurrences = [
    ...next.bill_occurrences,
    {
      id: nextId("occ", next.bill_occurrences),
      payment_id: paymentId,
      due_date: slotDate,
      paid: true,
      transaction_id: transactionId,
      original_due_date: slotDate,
      is_user_modified: false,
    },
  ];
}

/** Mark one stable payment slot paid, atomically adding its matching expense transaction. */
export function markBillOccurrencePaid(
  state: LedgerState,
  paymentId: number | string,
  slotDate: string,
  transactionDate: string = slotDate,
): EditResult {
  if (!validIsoDate(slotDate) || !validIsoDate(transactionDate)) {
    return { ok: false, error: "Use valid calendar dates for the bill and transaction." };
  }
  const payment = state.payments.find((item) => String(item.id) === String(paymentId));
  if (!payment) return { ok: false, error: "That bill no longer exists." };
  const next = clone(state);
  const occurrence = next.bill_occurrences.find(
    (item) => String(item.payment_id) === String(paymentId) && occurrenceSlot(item) === slotDate,
  );
  if (occurrence?.paid) return { ok: true, state };
  if (!occurrence && !isBillScheduleDate(payment, slotDate)) {
    return { ok: false, error: "This date is no longer on the bill’s schedule. Reopen the bill and try again." };
  }
  const transactionId = nextId("tx", next.transactions);
  const transaction = {
    id: transactionId,
    amount_cents: -(occurrence?.amount_cents ?? payment.amount_cents),
    category: "Bills",
    type: "Expense" as const,
    date: transactionDate,
    description: payment.name,
  };
  next.transactions = [...next.transactions, transaction];
  next.current_balance_cents += transaction.amount_cents;
  if (!Number.isSafeInteger(next.current_balance_cents)) {
    return { ok: false, error: "That payment is outside the supported balance range." };
  }
  if (occurrence) {
    if (occurrence.transaction_id !== undefined && occurrence.transaction_id !== null) {
      return { ok: false, error: "This bill occurrence already has a transaction." };
    }
    occurrence.paid = true;
    occurrence.transaction_id = transactionId;
  } else {
    appendPaidOccurrence(next, paymentId, slotDate, transactionId);
  }
  next.updated_at = new Date().toISOString();
  return commit(next);
}

export interface PostedExpenseMatch {
  id: number | string;
  /** Positive magnitude in integer cents, equal to the bill amount. */
  amountCents: number;
  date: string;
  description: string;
}

/** Canonical key for comparisons; links use the original stored identifier. */
function stableRowId(value: number | string | null | undefined): string | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? String(value) : null;
  if (typeof value === "string" && value.length > 0) return value;
  return null;
}

/**
 * Posted expenses that could be the payment for one unresolved past
 * bill. This is a review aid, not an automatic match: a person must select one
 * explicitly. Candidates use the full exact amount, an Expense with a negative
 * sign, a date on or before `asOf`, a stable id, and no link from any existing
 * occurrence. Paid or moved occurrences already cover their slot through the
 * bill adapter's slot helper, so they never produce candidates.
 */
export function postedExpenseMatchesForPastBill(
  state: LedgerState,
  paymentId: number | string,
  slotDate: string,
  asOf: string,
): PostedExpenseMatch[] {
  if (!validIsoDate(slotDate) || !validIsoDate(asOf)) return [];
  const slot = unresolvedPastBillSlots(state, asOf).find(
    (candidate) => String(candidate.payment.id) === String(paymentId) && candidate.slotDate === slotDate,
  );
  if (!slot) return [];
  const amountCents = slot.amountCents;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return [];
  const referenced = new Set<string>();
  for (const occurrence of state.bill_occurrences) {
    const linkedId = stableRowId(occurrence.transaction_id);
    if (linkedId !== null) referenced.add(linkedId);
  }
  const matches: PostedExpenseMatch[] = [];
  for (const transaction of state.transactions) {
    const id = stableRowId(transaction.id);
    if (id === null || referenced.has(id)) continue;
    if (transaction.type !== "Expense") continue;
    if (!Number.isSafeInteger(transaction.amount_cents) || transaction.amount_cents !== -amountCents) continue;
    if (!validIsoDate(transaction.date) || transaction.date > asOf) continue;
    matches.push({
      id: transaction.id as number | string,
      amountCents,
      date: transaction.date,
      description: (transaction.description || transaction.category || "Recorded expense").trim()
        || "Recorded expense",
    });
  }
  matches.sort(
    (left, right) => right.date.localeCompare(left.date) || String(left.id).localeCompare(String(right.id)),
  );
  return matches;
}

/**
 * Record that an already-posted Expense paid one unresolved past bill slot.
 * The transaction keeps its id, date, amount, and description; the balance is
 * unchanged. Only the bill occurrence is added, with the original due date as
 * both its due date and its stable slot, and `commit` reconciles the ledger.
 * Eligibility is rechecked here so a stale row cannot link the wrong expense.
 */
export function linkPostedExpenseToPastBill(
  state: LedgerState,
  paymentId: number | string,
  slotDate: string,
  transactionId: number | string,
  asOf: string,
): EditResult {
  if (!validIsoDate(slotDate) || !validIsoDate(asOf)) {
    return { ok: false, error: "Use valid calendar dates for the bill and the review date." };
  }
  const transactionKey = stableRowId(transactionId);
  if (transactionKey === null) return { ok: false, error: "Choose a recorded expense to link." };
  const payment = state.payments.find((item) => String(item.id) === String(paymentId));
  if (!payment) return { ok: false, error: "That bill no longer exists." };
  if (!isBillScheduleDate(payment, slotDate)) {
    return { ok: false, error: "That date is not on this bill’s schedule." };
  }
  if (!(slotDate < asOf)) {
    return { ok: false, error: "That bill is not past due yet. Resolve it on its scheduled date." };
  }
  const match = postedExpenseMatchesForPastBill(state, paymentId, slotDate, asOf)
    .find((item) => String(item.id) === transactionKey);
  if (!match) {
    return {
      ok: false,
      error: "That expense no longer qualifies to pay this bill. Refresh the bill list and choose again.",
    };
  }
  const next = clone(state);
  appendPaidOccurrence(next, paymentId, slotDate, match.id);
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/**
 * Mark an unresolved past bill paid without posting a debit because the payment is
 * already included in the starting or reconciled cash balance (for example, it
 * is part of “Money you have now”). Only the paid occurrence is added, with a
 * null transaction id and the original scheduled date as its stable slot. No
 * expense row and no balance adjustment are created. The action is idempotent;
 * an already-paid slot with a transaction stays untouched and is rejected.
 * Eligibility is rechecked here so a stale row cannot mark a different slot.
 */
export function markPastBillPaidWithoutExpense(
  state: LedgerState,
  paymentId: number | string,
  slotDate: string,
  asOf: string,
): EditResult {
  if (!validIsoDate(slotDate) || !validIsoDate(asOf)) {
    return { ok: false, error: "Use valid calendar dates for the bill and the review date." };
  }
  const payment = state.payments.find((item) => String(item.id) === String(paymentId));
  if (!payment) return { ok: false, error: "That bill no longer exists." };
  if (!isBillScheduleDate(payment, slotDate)) {
    return { ok: false, error: "That date is not on this bill’s schedule." };
  }
  if (!(slotDate < asOf)) {
    return { ok: false, error: "That bill is not past due yet. Resolve it on its scheduled date." };
  }
  const existing = state.bill_occurrences.find(
    (item) => String(item.payment_id) === String(paymentId) && occurrenceSlot(item) === slotDate,
  );
  if (existing) {
    if (existing.paid && !existing.is_user_modified && existing.due_date === slotDate && existing.transaction_id == null) {
      return { ok: true, state };
    }
    return { ok: false, error: "That bill already has a recorded payment. Refresh the bill list." };
  }
  const slot = unresolvedPastBillSlots(state, asOf).find(
    (candidate) => String(candidate.payment.id) === String(paymentId) && candidate.slotDate === slotDate,
  );
  if (!slot) {
    return { ok: false, error: "This is not an unresolved past bill on the schedule. Refresh the bill list." };
  }
  const next = clone(state);
  appendPaidOccurrence(next, paymentId, slotDate, null);
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/** Settle an upcoming slot already reflected in cash without adding another debit. */
export function markUpcomingBillPaidWithoutExpense(
  state: LedgerState,
  paymentId: number | string,
  slotDate: string,
  asOf: string,
): EditResult {
  if (!validIsoDate(slotDate) || !validIsoDate(asOf)) {
    return { ok: false, error: "Use valid calendar dates for the bill and the review date." };
  }
  const payment = state.payments.find((item) => String(item.id) === String(paymentId));
  if (!payment) return { ok: false, error: "That bill no longer exists." };
  const next = clone(state);
  const occurrence = next.bill_occurrences.find(
    (item) => String(item.payment_id) === String(paymentId) && occurrenceSlot(item) === slotDate,
  );
  if (occurrence?.transaction_id != null) {
    return { ok: false, error: "That bill already has a recorded payment. Refresh the bill list." };
  }
  if (occurrence?.paid) return { ok: true, state };
  if (occurrence) {
    occurrence.paid = true;
  } else {
    if (slotDate < asOf || !isBillScheduleDate(payment, slotDate)) {
      return { ok: false, error: "This payment is no longer on the upcoming schedule. Check the bill list." };
    }
    appendPaidOccurrence(next, paymentId, slotDate, null);
  }
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/** Undo a settlement that changed only the bill. Linked expenses are corrected in Money. */
export function reopenBillWithoutExpense(state: LedgerState, paymentId: number | string, slotDate: string): EditResult {
  const next = clone(state);
  const occurrence = next.bill_occurrences.find(
    (item) => String(item.payment_id) === String(paymentId) && occurrenceSlot(item) === slotDate,
  );
  if (!occurrence?.paid || occurrence.transaction_id != null) {
    return { ok: false, error: "Only a paid bill without a linked expense can reopen here." };
  }
  if (occurrence.is_user_modified || occurrence.due_date !== slotDate || occurrence.amount_cents !== undefined) {
    occurrence.paid = false;
  } else {
    next.bill_occurrences = next.bill_occurrences.filter((item) => item !== occurrence);
  }
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/** Move one payment slot while retaining its original schedule identity. */
export function moveBillOccurrence(
  state: LedgerState,
  paymentId: number | string,
  slotDate: string,
  newDate: string,
): EditResult {
  if (!validIsoDate(slotDate) || !validIsoDate(newDate)) {
    return { ok: false, error: "Use valid calendar dates for the original and new bill dates." };
  }
  const payment = state.payments.find((item) => String(item.id) === String(paymentId));
  if (!payment) return { ok: false, error: "That bill no longer exists." };
  const next = clone(state);
  const occurrence = next.bill_occurrences.find(
    (item) => String(item.payment_id) === String(paymentId) && occurrenceSlot(item) === slotDate,
  );
  if (occurrence?.paid) return { ok: false, error: "A paid bill occurrence cannot be moved." };
  if (!occurrence && !isBillScheduleDate(payment, slotDate)) {
    return { ok: false, error: "This date is no longer on the bill’s schedule. Reopen the bill and try again." };
  }
  const collision = next.bill_occurrences.some(
    (item) => item !== occurrence && String(item.payment_id) === String(paymentId) && item.due_date === newDate,
  );
  if (collision || (newDate !== slotDate && isBillScheduleDate(payment, newDate))) {
    return { ok: false, error: "That bill already has an occurrence on the new date." };
  }
  if (occurrence) {
    occurrence.due_date = newDate;
    occurrence.original_due_date = slotDate;
    occurrence.is_user_modified = true;
  } else {
    next.bill_occurrences = [
      ...next.bill_occurrences,
      {
        id: nextId("occ", next.bill_occurrences),
        payment_id: paymentId,
        due_date: newDate,
        paid: false,
        original_due_date: slotDate,
        is_user_modified: true,
      },
    ];
  }
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/** Record a different expected amount for one upcoming slot, preserving its date and ID. */
export function changeBillOccurrenceAmount(
  state: LedgerState,
  paymentId: number | string,
  slotDate: string,
  amountCents: number,
): EditResult {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return { ok: false, error: "Enter a positive payment amount with no more than two decimal places." };
  }
  if (!validIsoDate(slotDate)) return { ok: false, error: "Use a valid payment date." };
  const payment = state.payments.find((row) => String(row.id) === String(paymentId));
  if (!payment) return { ok: false, error: "That bill no longer exists." };
  const next = clone(state);
  const occurrence = next.bill_occurrences.find(
    (row) => String(row.payment_id) === String(paymentId) && occurrenceSlot(row) === slotDate,
  );
  if (occurrence?.paid) return { ok: false, error: "This payment has already been recorded." };
  if (occurrence) {
    occurrence.amount_cents = amountCents;
  } else {
    if (!isBillScheduleDate(payment, slotDate)) return { ok: false, error: "That date is no longer on this bill’s schedule." };
    if (next.bill_occurrences.some((row) => String(row.payment_id) === String(paymentId) && row.due_date === slotDate)) {
      return { ok: false, error: "This bill already has a moved payment on that date." };
    }
    next.bill_occurrences.push({
      id: nextId("occ", next.bill_occurrences),
      payment_id: paymentId,
      original_due_date: slotDate,
      due_date: slotDate,
      paid: false,
      amount_cents: amountCents,
    });
  }
  next.version = "2.3";
  next.updated_at = new Date().toISOString();
  return commit(next);
}

export function dollarsToCents(value: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

/** Parse an entered dollar amount without rounding away a fraction of a cent. */
export function parseDollarsToCents(text: string, options?: { allowNegative: boolean }): number | null {
  const trimmed = text.trim();
  const negative = options?.allowNegative === true && trimmed.startsWith("-");
  const magnitude = negative ? trimmed.slice(1) : trimmed;
  const canonical = magnitude.startsWith(".") ? `0${magnitude}` : magnitude;
  const match = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(canonical);
  if (!match) return null;
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  const value = Number(cents);
  return Number.isSafeInteger(value) ? (negative ? -value : value) : null;
}

/** "21.99" -> 2199 basis points. Rejects float math and more than two decimals. */
export function aprPercentToBasisPoints(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 100_000) return null;
  return bps;
}

export function createStarterLedger(input: {
  asOf: string;
  balanceCents: number;
  income?: {
    name: string;
    amountCents: number;
    frequency: IncomeItem["frequency"];
    nextPayday: string;
  } | null;
  bill?: { name: string; amountCents: number; dueDay: number } | null;
}): EditResult {
  if (!validIsoDate(input.asOf)) return { ok: false, error: "Use a valid opening balance date." };
  if (!Number.isSafeInteger(input.balanceCents)) {
    return { ok: false, error: "Balance must be a whole number of cents." };
  }
  const transactions =
    input.balanceCents === 0
      ? []
      : [
          {
            id: "tx-open",
            amount_cents: input.balanceCents,
            category: "Adjustment",
            type: "Adjustment" as const,
            date: input.asOf,
            description: "Opening balance",
          },
        ];
  const state: LedgerState = {
    version: "2.0",
    updated_at: new Date().toISOString(),
    current_balance_cents: input.balanceCents,
    incomes: [],
    payments: [],
    transactions,
    bill_occurrences: [],
    liabilities: [],
  };
  if (input.income) {
    const name = input.income.name.trim();
    if (!name) return { ok: false, error: "Enter a name for the paycheck." };
    state.incomes.push({
      id: "inc-1",
      name,
      amount_cents: input.income.amountCents,
      frequency: input.income.frequency,
      last_payday: input.income.nextPayday,
      next_payday: input.income.nextPayday,
    });
  }
  if (input.bill) {
    const name = input.bill.name.trim();
    if (!name) return { ok: false, error: "Enter a name for the bill." };
    state.payments.push({
      id: "pmt-1",
      name,
      amount_cents: input.bill.amountCents,
      due_day: input.bill.dueDay,
      due_date: firstMonthlyBillDate(input.asOf, input.bill.dueDay),
      recurrence: "Monthly",
      is_auto_withdraw: false,
    });
  }
  return commit(state);
}

export function recordCashflow(
  state: LedgerState,
  input: {
    date: string;
    kind: "Income" | "Expense";
    amountCents: number;
    category: string;
    description: string;
  }
): EditResult {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    return { ok: false, error: "Enter an amount greater than zero." };
  }
  const category = input.category.trim() || (input.kind === "Income" ? "Income" : "Spending");
  if (category.length > 40) return { ok: false, error: "Use a shorter category name." };
  const signed = input.kind === "Expense" ? -input.amountCents : input.amountCents;
  const nextBalance = state.current_balance_cents + signed;
  if (!Number.isSafeInteger(nextBalance)) {
    return { ok: false, error: "That amount is outside the supported range." };
  }
  const next = clone(state);
  next.current_balance_cents = nextBalance;
  next.updated_at = new Date().toISOString();
  next.transactions = [
    ...next.transactions,
    {
      id: nextId("tx", next.transactions),
      amount_cents: signed,
      category,
      type: input.kind,
      date: input.date,
      description: input.description.trim() || category,
    },
  ];
  return commit(next);
}

export interface PaydayReceiptInput {
  incomeId: number | string;
  /** The selected occurrence and ledger revision when the receipt form opened. */
  scheduledDate: string;
  expectedUpdatedAt: string;
  /** The date and amount actually received, independent of the schedule. */
  date: string;
  amountCents: number;
  description?: string;
}

/** Consume an explicitly selected payday and post one Income in the same ledger edit. */
export function recordPaydayReceipt(state: LedgerState, input: PaydayReceiptInput): EditResult {
  if (!validIsoDate(input.date) || !validIsoDate(input.scheduledDate)) {
    return { ok: false, error: "Use valid calendar dates for the payday and the receipt." };
  }
  // Snapshots have no income occurrence or transaction link. Recheck the form's
  // revision and the source's schedule; the save path compares the durable ledger.
  if (input.expectedUpdatedAt !== state.updated_at) {
    return { ok: false, error: "The ledger changed. Reopen the payday receipt and try again." };
  }
  const incomeKey = stableRowId(input.incomeId);
  const income = incomeKey === null
    ? undefined
    : state.incomes.find((row) => stableRowId(row.id) === incomeKey);
  if (!income) return { ok: false, error: "That income schedule no longer exists." };
  if (nextIncomeDate(income, input.scheduledDate) !== input.scheduledDate) {
    return { ok: false, error: "That payday is no longer on this income schedule. Reopen it and try again." };
  }

  let incomes: IncomeItem[];
  if (income.frequency === "One-time") {
    incomes = state.incomes.filter((row) => row !== income);
  } else {
    const nextPayday = nextIncomeDate(income, addDaysIso(input.scheduledDate, 1));
    if (!validIsoDate(nextPayday) || nextPayday <= input.scheduledDate) {
      return { ok: false, error: "The next payday is outside the supported date range." };
    }
    // Advance from the scheduled slot (never the deposit date). Calculate the
    // next date with the old anchor before updating last_payday: after a clamped
    // month the next full-length date continues the anchor in both adapters.
    incomes = state.incomes.map((row) => {
      if (row !== income) return row;
      const advanced = { ...row, last_payday: input.scheduledDate, next_payday: nextPayday };
      if (advanced.expected_amount != null) advanced.expected_amount = null;
      return advanced;
    });
  }

  return recordCashflow({ ...state, incomes }, {
    kind: "Income",
    date: input.date,
    amountCents: input.amountCents,
    category: "Income",
    description: input.description?.trim() || `Paycheck: ${income.name}`,
  });
}

/** Positive whole-cent fields the Money editor collects for one recorded row. */
export interface CashTransactionEditInput {
  /** Calendar date in YYYY-MM-DD. */
  date: string;
  /**
   * Positive magnitude in whole cents. The stored row keeps its existing
   * Income/Expense kind, so the sign is never entered by the user.
   */
  amountCents: number;
  /** Omit to keep the recorded category. */
  category?: string;
  /** Omit to keep the recorded note; an empty string falls back to the category. */
  description?: string;
}

const ADJUSTMENT_HISTORY_MESSAGE =
  "Adjustment entries are system history and cannot be edited or deleted. Reconcile the balance instead.";

/** Rebuild cash from the rows so an edit can never leave a drifted balance. */
function recomputeCashBalance(next: LedgerState): boolean {
  let sum = 0n;
  for (const transaction of next.transactions) {
    if (!Number.isSafeInteger(transaction.amount_cents)) return false;
    sum += BigInt(transaction.amount_cents);
  }
  const total = Number(sum);
  if (!Number.isSafeInteger(total)) return false;
  next.current_balance_cents = total;
  return true;
}

function linkedOccurrences(state: LedgerState, transactionKey: string) {
  return state.bill_occurrences.filter(
    (occurrence) => stableRowId(occurrence.transaction_id) === transactionKey,
  );
}

/**
 * Edit one recorded Income or Expense in place. The stable row id and kind are
 * preserved; the balance is recomputed from the whole transaction list, so
 * future rows keep their dates and amounts. Adjustment rows are system history
 * and are rejected explicitly. A transaction that settles a bill may change its
 * date, category, and note, but its amount must stay the bill's amount because
 * the occurrence link enforces that pairing.
 */
export function editCashTransaction(
  state: LedgerState,
  transactionId: number | string,
  input: CashTransactionEditInput,
): EditResult {
  const transactionKey = stableRowId(transactionId);
  if (transactionKey === null) return { ok: false, error: "Choose a recorded transaction to edit." };
  const current = state.transactions.find((transaction) => String(transaction.id) === transactionKey);
  if (!current) return { ok: false, error: "That transaction no longer exists." };
  if (current.type === "Adjustment") return { ok: false, error: ADJUSTMENT_HISTORY_MESSAGE };
  if (current.type !== "Income" && current.type !== "Expense") {
    return { ok: false, error: "Only recorded income and expenses can be edited." };
  }
  if (!input || typeof input !== "object") return { ok: false, error: "Enter the transaction details." };
  if (!validIsoDate(input.date)) return { ok: false, error: "Use a valid calendar date." };
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    return { ok: false, error: "Enter an amount greater than zero in dollars and cents." };
  }
  const linked = linkedOccurrences(state, transactionKey);
  if (linked.length > 0 && input.amountCents !== Math.abs(current.amount_cents)) {
    return {
      ok: false,
      error: "This transaction settles a linked bill. Only its date, category, and note can change; edit the bill to change the amount.",
    };
  }
  let category = current.category;
  if (input.category !== undefined) {
    category = input.category.trim() || (current.type === "Income" ? "Income" : "Spending");
    if (category.length > 40) return { ok: false, error: "Use a shorter category name." };
  }
  const next = clone(state);
  const row = next.transactions.find((transaction) => String(transaction.id) === transactionKey)!;
  row.date = input.date;
  row.amount_cents = current.type === "Income" ? input.amountCents : -input.amountCents;
  if (input.category !== undefined) row.category = category;
  if (input.description !== undefined) {
    row.description = input.description.trim() || category || (current.type === "Income" ? "Income" : "Spending");
  }
  if (!recomputeCashBalance(next)) {
    return { ok: false, error: "That amount is outside the supported range." };
  }
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/**
 * Delete one recorded Income or Expense and restore cash by recomputing the
 * whole ledger. When the row settled a bill, the existing occurrence (original
 * or moved) is reopened in place with the same slot, id, dates, and modified
 * flag, but `paid: false` and `transaction_id: null`; unrelated occurrences and
 * debts are untouched. Adjustment rows are rejected explicitly.
 */
export function deleteCashTransaction(
  state: LedgerState,
  transactionId: number | string,
): EditResult {
  const transactionKey = stableRowId(transactionId);
  if (transactionKey === null) return { ok: false, error: "Choose a recorded transaction to delete." };
  const current = state.transactions.find((transaction) => String(transaction.id) === transactionKey);
  if (!current) return { ok: false, error: "That transaction no longer exists." };
  if (current.type === "Adjustment") return { ok: false, error: ADJUSTMENT_HISTORY_MESSAGE };
  if (current.type !== "Income" && current.type !== "Expense") {
    return { ok: false, error: "Only recorded income and expenses can be deleted." };
  }
  const next = clone(state);
  next.transactions = next.transactions.filter(
    (transaction) => String(transaction.id) !== transactionKey,
  );
  for (const occurrence of next.bill_occurrences) {
    if (stableRowId(occurrence.transaction_id) !== transactionKey) continue;
    occurrence.paid = false;
    occurrence.transaction_id = null;
  }
  if (!recomputeCashBalance(next)) {
    return { ok: false, error: "That amount is outside the supported range." };
  }
  next.updated_at = new Date().toISOString();
  return commit(next);
}

export function reconcileBalance(state: LedgerState, balanceCents: number, date: string): EditResult {
  if (!Number.isSafeInteger(balanceCents)) {
    return { ok: false, error: "Enter the balance in dollars and cents." };
  }
  if (!validIsoDate(date)) return { ok: false, error: "Use a valid reconciliation date." };
  const asOfBalance = state.transactions
    .filter((tx) => tx.date <= date)
    .reduce((sum, tx) => sum + BigInt(tx.amount_cents), 0n);
  const difference = BigInt(balanceCents) - asOfBalance;
  const diff = Number(difference);
  const ledgerTotal = Number(BigInt(state.current_balance_cents) + difference);
  if (!Number.isSafeInteger(diff) || !Number.isSafeInteger(ledgerTotal)) {
    return { ok: false, error: "That balance is outside the supported range." };
  }
  if (diff === 0) {
    return { ok: false, error: "That already matches the recorded balance. No adjustment was added." };
  }
  const next = clone(state);
  next.current_balance_cents = ledgerTotal;
  next.updated_at = new Date().toISOString();
  next.transactions = [
    ...next.transactions,
    {
      id: nextId("tx-adj", next.transactions),
      amount_cents: diff,
      category: "Adjustment",
      type: "Adjustment",
      date,
      description: "Balance reconciliation adjustment",
    },
  ];
  return commit(next);
}

export interface BillInput {
  name: string;
  amountCents: number;
  recurrence: PaymentItem["recurrence"];
  dueDay?: number | null;
  dueDate?: string | null;
  asOf?: string;
  autoWithdraw: boolean;
  intervalDays?: number;
}

function billDetails(bill: BillInput): { ok: true; payment: PaymentItem } | { ok: false; error: string } {
  const name = bill.name.trim();
  if (!name) return { ok: false, error: "Enter a name for the bill." };
  if (!Number.isSafeInteger(bill.amountCents) || bill.amountCents <= 0) {
    return { ok: false, error: "Enter a bill amount greater than zero." };
  }
  const row: PaymentItem = {
    name,
    amount_cents: bill.amountCents,
    recurrence: bill.recurrence,
    is_auto_withdraw: bill.autoWithdraw,
  };
  if (bill.recurrence === "Monthly") {
    if (!Number.isInteger(bill.dueDay) || (bill.dueDay ?? 0) < 1 || (bill.dueDay ?? 0) > 31) {
      return { ok: false, error: "A monthly bill needs a due day from 1 to 31." };
    }
    row.due_day = bill.dueDay;
    if (bill.asOf !== undefined) {
      if (!validIsoDate(bill.asOf)) return { ok: false, error: "Use a valid date to start the bill schedule." };
      row.due_date = firstMonthlyBillDate(bill.asOf, bill.dueDay!);
    }
  } else if (!bill.dueDate || !validIsoDate(bill.dueDate)) {
    return { ok: false, error: "Enter a valid next date for this bill." };
  } else {
    row.due_date = bill.dueDate;
    if (bill.recurrence === "Custom") {
      if (!Number.isInteger(bill.intervalDays) || bill.intervalDays! < 1 || bill.intervalDays! > 730) {
        return { ok: false, error: "Enter a whole number of days from 1 to 730." };
      }
      row.interval_days = bill.intervalDays;
    }
    if (bill.recurrence === "Semi-monthly") {
      row.due_day = bill.dueDay === 15 ? 15 : 1;
      row.due_date = billScheduleDates(row, bill.dueDate, addDaysIso(bill.dueDate, 31)).next().value ?? bill.dueDate;
    }
  }
  return { ok: true, payment: row };
}

export function addBill(state: LedgerState, bill: BillInput): EditResult {
  const details = billDetails(bill);
  if (!details.ok) return details;
  const next = clone(state);
  if (billFrequencies.some(({ value, snapshot23 }) => value === bill.recurrence && snapshot23)) next.version = "2.3";
  next.payments = [...next.payments, { ...details.payment, id: nextId("pmt", next.payments) }];
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/** Correct a bill by stable ID without changing its saved payments or cash. */
export function editBill(state: LedgerState, id: number | string, bill: BillInput): EditResult {
  const current = state.payments.find((payment) => String(payment.id) === String(id));
  if (!current) return { ok: false, error: "That bill no longer exists." };
  const details = billDetails(bill);
  if (!details.ok) return details;
  const payment = { ...details.payment, id: current.id };
  const history = state.bill_occurrences.filter((row) => String(row.payment_id) === String(id));
  const amountChanged = payment.amount_cents !== current.amount_cents;
  const scheduleChanged = payment.recurrence !== current.recurrence
    || payment.interval_days !== current.interval_days
    || ((payment.recurrence === "Monthly" || payment.recurrence === "Semi-monthly") && payment.due_day !== current.due_day)
    || (payment.recurrence !== "Monthly" && payment.due_date !== current.due_date);
  if (history.length > 0 && (scheduleChanged || amountChanged) && bill.asOf
    && unresolvedPastBillSlots(state, bill.asOf).some((slot) => slot.payment === current)) {
    return { ok: false, error: "Review the bill’s past-due payment before changing its amount or schedule." };
  }
  const bill_occurrences = amountChanged && history.length > 0
    ? state.bill_occurrences.map((row) => history.includes(row) && row.amount_cents === undefined
      ? { ...row, amount_cents: current.amount_cents }
      : row)
    : state.bill_occurrences;
  const updated = { ...state, bill_occurrences, updated_at: new Date().toISOString() };
  const usesNewSchedule = billFrequencies.some(({ value, snapshot23 }) => value === bill.recurrence && snapshot23);
  if (bill_occurrences !== state.bill_occurrences || usesNewSchedule) updated.version = "2.3";
  if (!scheduleChanged) {
    // Renaming a legacy or anchored monthly bill must not reset its first date.
    return commit({
      ...updated,
      payments: state.payments.map((row) => row === current ? {
        ...current,
        name: payment.name,
        amount_cents: payment.amount_cents,
        is_auto_withdraw: payment.is_auto_withdraw,
      } : row),
    });
  }
  const linkedDebt = state.liabilities.some((row) => row.linked_payment_id != null && String(row.linked_payment_id) === String(id));
  if (linkedDebt && payment.recurrence !== "Monthly" && payment.recurrence !== "One-time") {
    return { ok: false, error: "This bill pays a debt in Plan. Its schedule must stay monthly or one-time while it is linked." };
  }
  if (current.recurrence === "Monthly" && payment.recurrence === "Monthly" && payment.due_date && payment.due_day) {
    const latestPaidSlot = history.filter((row) => row.paid).map(occurrenceSlot).sort().at(-1);
    if (latestPaidSlot && latestPaidSlot.slice(0, 7) >= payment.due_date.slice(0, 7)) {
      payment.due_date = addMonthsClamped(latestPaidSlot, 1, payment.due_day);
    }
  }
  if (history.some((row) => !row.paid || !payment.due_date || occurrenceSlot(row) >= payment.due_date)) {
    return { ok: false, error: "The new schedule must start after saved payment dates. Resolve any moved payments first." };
  }
  return commit({
    ...updated,
    payments: state.payments.map((row) => row === current ? payment : row),
  });
}

export function removePayment(state: LedgerState, id: number | string): EditResult {
  if (state.bill_occurrences.some((row) => String(row.payment_id) === String(id) && row.paid)) {
    return { ok: false, error: "This bill has payment history. Removing it would erase its payment links." };
  }
  const next = clone(state);
  next.payments = next.payments.filter((payment) => String(payment.id) !== String(id));
  for (const debt of next.liabilities ?? []) {
    if (debt.linked_payment_id != null && String(debt.linked_payment_id) === String(id)) {
      delete debt.linked_payment_id;
    }
  }
  next.bill_occurrences = next.bill_occurrences.filter(
    (occurrence) => String(occurrence.payment_id) !== String(id)
  );
  next.updated_at = new Date().toISOString();
  return commit(next);
}

interface IncomeScheduleInput {
  name: string;
  amountCents: number;
  frequency: IncomeItem["frequency"];
  nextPayday: string;
  expectedAmountCents?: number | null;
}

function incomeDetails(income: IncomeScheduleInput): { ok: true; income: IncomeItem } | { ok: false; error: string } {
  const name = income.name.trim();
  if (!name) return { ok: false, error: "Enter a name for this income." };
  if (!Number.isSafeInteger(income.amountCents) || income.amountCents <= 0) {
    return { ok: false, error: "Enter a take-home amount greater than zero." };
  }
  if (income.expectedAmountCents != null && (!Number.isSafeInteger(income.expectedAmountCents) || income.expectedAmountCents <= 0)) {
    return { ok: false, error: "Enter a positive estimate in dollars and cents or leave it blank." };
  }
  return {
    ok: true,
    income: {
      name,
      amount_cents: income.amountCents,
      frequency: income.frequency,
      last_payday: income.nextPayday,
      next_payday: income.nextPayday,
      ...(income.expectedAmountCents === undefined ? {} : { expected_amount: income.expectedAmountCents }),
    },
  };
}

export function addIncomeSchedule(state: LedgerState, input: IncomeScheduleInput): EditResult {
  const details = incomeDetails(input);
  if (!details.ok) return details;
  const next = clone(state);
  next.incomes.push({ ...details.income, id: nextId("inc", next.incomes) });
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/** Update an expectation without adding, deleting, or changing a posted receipt. */
export function editIncomeSchedule(state: LedgerState, id: IncomeItem["id"], input: IncomeScheduleInput): EditResult {
  if (id == null) return { ok: false, error: "Choose a paycheck to edit." };
  const current = state.incomes.find((row) => String(row.id) === String(id));
  if (!current) return { ok: false, error: "That paycheck no longer exists." };
  const details = incomeDetails(input);
  if (!details.ok) return details;
  const scheduleChanged = current.frequency !== input.frequency || current.next_payday !== input.nextPayday;
  const income = { ...current, ...details.income, last_payday: scheduleChanged ? input.nextPayday : current.last_payday };
  return commit({
    ...state,
    incomes: state.incomes.map((row) => row === current ? income : row),
    updated_at: new Date().toISOString(),
  });
}

export function removeIncome(state: LedgerState, id: number | string): EditResult {
  const next = clone(state);
  next.incomes = next.incomes.filter((income) => String(income.id) !== String(id));
  next.updated_at = new Date().toISOString();
  return commit(next);
}

export function addInstallmentDebt(
  state: LedgerState,
  debt: { name: string; balanceCents: number; aprBasisPoints: number; minPaymentCents: number; dueDay?: number; linkedPaymentId?: number | string }
): EditResult {
  const name = debt.name.trim();
  if (!name) return { ok: false, error: "Enter a name for the debt." };
  if (!Number.isSafeInteger(debt.balanceCents) || debt.balanceCents < 0) {
    return { ok: false, error: "Enter the amount you still owe." };
  }
  if (!Number.isSafeInteger(debt.aprBasisPoints) || debt.aprBasisPoints < 0) {
    return { ok: false, error: "Enter the interest rate, such as 21.99." };
  }
  if (!Number.isSafeInteger(debt.minPaymentCents) || debt.minPaymentCents < 0) {
    return { ok: false, error: "Enter the minimum payment." };
  }
  if (debt.dueDay !== undefined && (!Number.isInteger(debt.dueDay) || debt.dueDay < 1 || debt.dueDay > 31)) {
    return { ok: false, error: "Enter the usual payment day from 1 to 31." };
  }
  const next = clone(state);
  next.liabilities = [
    ...(next.liabilities ?? []),
    {
      id: nextId("debt", next.liabilities ?? []),
      name,
      balance_cents: debt.balanceCents,
      apr_basis_points: debt.aprBasisPoints,
      min_payment_cents: debt.minPaymentCents,
      kind: "installment",
      ...(debt.dueDay === undefined ? {} : { due_day_of_month: debt.dueDay }),
      ...(debt.linkedPaymentId === undefined ? {} : { linked_payment_id: debt.linkedPaymentId }),
    },
  ];
  if (debt.linkedPaymentId !== undefined && next.version !== "2.3") next.version = "2.2";
  next.updated_at = new Date().toISOString();
  return commit(next);
}

export function updateLiabilityBalance(state: LedgerState, id: string, balanceCents: number): EditResult {
  if (!Number.isSafeInteger(balanceCents) || balanceCents < 0) {
    return { ok: false, error: "Enter the amount still owed in dollars, or enter 0 for a paid-off debt." };
  }
  const next = clone(state);
  const debt = next.liabilities.find((item) => item.id === id);
  if (!debt) return { ok: false, error: "That debt no longer exists." };
  debt.balance_cents = balanceCents;
  next.updated_at = new Date().toISOString();
  return commit(next);
}

/** Change the required fixed payment or the floor of a percentage-based minimum. */
export function updateLiabilityMinimum(state: LedgerState, id: string, amountCents: number): EditResult {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    return { ok: false, error: "Enter the required amount in dollars and cents. Zero is allowed." };
  }
  const debt = state.liabilities.find((row) => row.id === id);
  if (!debt) return { ok: false, error: "That debt no longer exists." };
  const terms = debt.kind === "revolving"
    ? { min_payment_floor_cents: amountCents }
    : { min_payment_cents: amountCents };
  return commit({
    ...state,
    liabilities: state.liabilities.map((row) => row.id === id ? { ...row, ...terms } : row),
    updated_at: new Date().toISOString(),
  });
}

export function removeLiability(state: LedgerState, id: string): EditResult {
  const next = clone(state);
  next.liabilities = (next.liabilities ?? []).filter((debt) => debt.id !== id);
  next.updated_at = new Date().toISOString();
  return commit(next);
}
