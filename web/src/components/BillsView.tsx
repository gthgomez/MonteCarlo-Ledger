"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { type Assumptions } from "@/lib/assumptions";
import { billFrequencies, billScheduleDates, firstMonthlyBillDate } from "@/lib/bill-schedule";
import { addDaysIso, formatDateLabel, isIsoDate, relativeDay } from "@/lib/dates";
import {
  addBill,
  changeBillOccurrenceAmount,
  editBill,
  linkPostedExpenseToPastBill,
  markBillOccurrencePaid,
  markPastBillPaidWithoutExpense,
  markUpcomingBillPaidWithoutExpense,
  moveBillOccurrence,
  parseDollarsToCents,
  postedExpenseMatchesForPastBill,
  removePayment,
  reopenBillWithoutExpense,
  type EditResult,
} from "@/lib/ledger-edits";
import { formatDollarsInput, formatMoney } from "@/lib/money-format";
import type { OverdueAssessment } from "@/lib/overdue";
import { type PlanSlice } from "@/lib/present";
import {
  paymentOccurrenceKey,
  projectBillPayments,
  type ProjectedDebtMinimum,
  unresolvedPastBillSlots,
} from "@/lib/scenario-builder";
import type { PersistenceResult } from "@/lib/sync-state";
import { type LedgerState, type PaymentItem } from "@/lib/types";
import type { EvaluatedTimelineRow } from "@/lib/scenarios";
import { Button, fieldClass, Notice, Panel } from "./ui";

function withoutDraft<T>(drafts: Record<string, T>, key: string): Record<string, T> {
  if (!(key in drafts)) return drafts;
  const next = { ...drafts };
  delete next[key];
  return next;
}

interface MoveDraft {
  paymentId: number | string;
  name: string;
  amountCents: number;
  /** Stable schedule slot, even after the row has left the projected window. */
  slotDate: string;
  /** Exact destination date chosen or pinned when Move was submitted. */
  destination: string;
}

/**
 * The exact payment attempt, not a ledger snapshot. It keeps the stable slot,
 * the person-facing amount, and the posting day submitted to the domain edit so
 * midnight or a retry cannot silently move either date.
 */
interface SettlementDraft {
  paymentId: number | string;
  name: string;
  amountCents: number;
  slotDate: string;
  /** An attempted new debit has a posting date; linking or no-debit alone does not. */
  transactionDate: string | null;
  treatment: "paid" | "new" | "link" | "reflected";
}

interface ScheduleFields {
  recurrence: PaymentItem["recurrence"];
  dueDay: string;
  dueDate: string;
  interval: string;
}

interface BillDraft extends ScheduleFields {
  id: number | string;
  copying: boolean;
  name: string;
  amount: string;
  autoWithdraw: boolean;
  asOf: string;
}

function billFrequencyLabel(recurrence: PaymentItem["recurrence"], intervalDays?: number): string {
  return recurrence === "Custom" && intervalDays
    ? `Every ${intervalDays} days`
    : billFrequencies.find(({ value }) => value === recurrence)?.label ?? recurrence;
}

function BillScheduleFields({ value, asOf, amount, onChange }: {
  value: ScheduleFields;
  asOf: string;
  amount: string;
  onChange: (changed: Partial<ScheduleFields>) => void;
}) {
  const day = Number(value.dueDay);
  const interval = Number(value.interval);
  const monthly = value.recurrence === "Monthly";
  const firstDate = monthly && Number.isInteger(day) && day >= 1 && day <= 31
    ? firstMonthlyBillDate(asOf, day)
    : value.dueDate;
  const dates: string[] = [];
  if (isIsoDate(firstDate) && (!monthly || (Number.isInteger(day) && day >= 1 && day <= 31))) {
    for (const date of billScheduleDates({
      recurrence: value.recurrence,
      due_date: firstDate,
      due_day: monthly || value.recurrence === "Semi-monthly" ? day : undefined,
      interval_days: interval,
    }, firstDate, addDaysIso(firstDate, 1461))) {
      dates.push(date);
      if (dates.length === 3) break;
    }
  }
  const cents = parseDollarsToCents(amount);
  return (
    <>
      <label className="text-sm font-medium">
        How often
        <select className={`${fieldClass} mt-1`} value={value.recurrence}
          onChange={(event) => onChange({ recurrence: event.target.value as PaymentItem["recurrence"] })}>
          {billFrequencies.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {monthly ? (
        <label className="text-sm font-medium">
          Due day
          <input className={`${fieldClass} mt-1`} type="number" min="1" max="31" required value={value.dueDay}
            onChange={(event) => onChange({ dueDay: event.target.value })} />
        </label>
      ) : (
        <label className="text-sm font-medium">
          Next date
          <input className={`${fieldClass} mt-1`} type="date" required value={value.dueDate}
            onChange={(event) => onChange({ dueDate: event.target.value })} />
        </label>
      )}
      {value.recurrence === "Semi-monthly" && (
        <label className="text-sm font-medium">
          Which days?
          <select className={`${fieldClass} mt-1`} value={day < 15 ? "1" : "15"}
            onChange={(event) => onChange({ dueDay: event.target.value })}>
            <option value="1">1st and 15th</option>
            <option value="15">15th and last day</option>
          </select>
        </label>
      )}
      {value.recurrence === "Custom" && (
        <label className="text-sm font-medium">
          Days between payments
          <input className={`${fieldClass} mt-1`} type="number" min="1" max="730" required value={value.interval}
            onChange={(event) => onChange({ interval: event.target.value })} />
        </label>
      )}
      {dates.length > 0 && (
        <p className="text-sm text-muted sm:col-span-2">
          {cents !== null && cents > 0 && <>{formatMoney(cents)} · {billFrequencyLabel(value.recurrence, interval)}. </>}
          First due {formatDateLabel(dates[0])}.
          {dates.length > 1 && <> Then {dates.slice(1).map(formatDateLabel).join(" and ")}.</>}
        </p>
      )}
    </>
  );
}

function settlementDescription(draft: SettlementDraft): string {
  if (draft.treatment === "link") return "Linking an expense already in Money; no new debit.";
  if (draft.treatment === "reflected") return "Marking it paid without a new debit.";
  return `New ${formatMoney(draft.amountCents)} expense dated ${draft.transactionDate}.`;
}

export function BillsView({
  state,
  asOf,
  slice,
  horizonDays,
  assumptions,
  overdue,
  debtMinimums,
  onEdit,
  onDiscardDraft,
}: {
  state: LedgerState;
  asOf: string;
  slice: PlanSlice<EvaluatedTimelineRow> | null;
  horizonDays: number;
  assumptions: Assumptions;
  overdue: OverdueAssessment;
  debtMinimums: ProjectedDebtMinimum[];
  onEdit: (result: EditResult, draftKey?: string) => Promise<PersistenceResult>;
  onDiscardDraft: (draftKey: string) => void;
}) {
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [recurrence, setRecurrence] = useState<PaymentItem["recurrence"]>("Monthly");
  const [dueDay, setDueDay] = useState("15");
  const [interval, setInterval] = useState("10");
  const [dueDateInput, setDueDate] = useState<string | null>(null);
  // An implicit date is pinned only when a submitted non-Monthly bill needs a
  // displayed "Next date" that must not roll forward while the save is pending
  // or after a failure. A date the person typed stays in dueDateInput.
  const [implicitDueDate, setImplicitDueDate] = useState<string | null>(null);
  const [monthlyAnchorAsOf, setMonthlyAnchorAsOf] = useState<string | null>(null);
  const dueDate = dueDateInput ?? implicitDueDate ?? asOf;
  const [auto, setAuto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [billDraft, setBillDraft] = useState<BillDraft | null>(null);
  const [billDraftError, setBillDraftError] = useState<string | null>(null);
  const [billDraftSaving, setBillDraftSaving] = useState(false);
  const [billNotice, setBillNotice] = useState("");
  const [amountErrors, setAmountErrors] = useState<Record<string, string>>({});
  const editor = useRef<HTMLDialogElement>(null);
  const billNameField = useRef<HTMLInputElement>(null);
  const addBillField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (billDraft && editor.current && !editor.current.open) {
      editor.current.showModal();
      billNameField.current?.focus();
    }
    if (!billDraft && editor.current?.open) editor.current.close();
  }, [billDraft]);
  const billsWithHistory = useMemo(() => new Set(
    state.bill_occurrences.filter((row) => row.paid).map((row) => String(row.payment_id))
  ), [state.bill_occurrences]);
  // Kept per stable slot, not per visible row: midnight, a horizon change, or a
  // failed move can remove the projected row without discarding the draft.
  const [moveDrafts, setMoveDrafts] = useState<Record<string, MoveDraft>>({});
  // One unsaved settlement attempt per slot, including ordinary Mark paid with
  // no typed values, so a failure still has a guard and a visible exact date.
  const [settlementDrafts, setSettlementDrafts] = useState<Record<string, SettlementDraft>>({});
  const [postingDates, setPostingDates] = useState<Record<string, string>>({});
  const historySummary = useRef<HTMLElement>(null);
  const [settlingKey, setSettlingKey] = useState<string | null>(null);
  const [linkChoices, setLinkChoices] = useState<Record<string, string>>({});
  const [confirmNewExpense, setConfirmNewExpense] = useState<Record<string, boolean>>({});
  // One unlinked treatment per unresolved slot: link, already reflected in cash,
  // or a new expense. This is a person's explicit choice, never inferred.
  const [resolutionChoices, setResolutionChoices] = useState<
    Record<string, "link" | "reflected" | "new">
  >({});
  const billsVary = assumptions.expenseVariationMin !== 0 || assumptions.expenseVariationMax !== 0;
  const billSlots = useMemo(
    () => projectBillPayments(state, asOf, addDaysIso(asOf, horizonDays)).slots
      .sort((left, right) => left.dueDate.localeCompare(right.dueDate)),
    [state, asOf, horizonDays]
  );
  // A past slot without a saved outcome needs explicit review. Ordinary
  // occupied slots keep the standard Mark paid behavior and copy.
  const unresolvedKeys = useMemo(
    () => new Set(
      unresolvedPastBillSlots(state, asOf)
        .filter((slot) => slot.payment.id !== undefined)
        .map((slot) => paymentOccurrenceKey(slot.payment.id as number | string, slot.slotDate))
    ),
    [state, asOf]
  );
  const upcoming = slice?.events.filter((event) => event.amount_cents < 0 && event.source?.kind !== "debt-minimum") ?? null;
  const hasDebtMinimum = debtMinimums.length > 0;
  const paidHistory = useMemo(() => {
    const payments = new Map(state.payments.map((payment) => [String(payment.id), payment]));
    const transactions = new Map(state.transactions.map((entry) => [String(entry.id), entry]));
    return state.bill_occurrences.filter((entry) => entry.paid)
      .sort((a, b) => b.due_date.localeCompare(a.due_date))
      .map((entry) => ({
        entry,
        payment: payments.get(String(entry.payment_id)),
        expense: entry.transaction_id == null ? undefined : transactions.get(String(entry.transaction_id)),
      }));
  }, [state.bill_occurrences, state.payments, state.transactions]);
  // The fallback list is only for drafts whose slot is no longer projected. It
  // deliberately does not add cash events, expose Mark paid, or widen a window.
  const projectedRowKeys = new Set(
    billSlots.flatMap(({ payment, slotDate }) =>
      payment.id === undefined ? [] : [paymentOccurrenceKey(payment.id as number | string, slotDate)]
    )
  );
  const retainedMoves = Object.entries(moveDrafts).filter(([key]) => !projectedRowKeys.has(key));
  const retainedSettlements = Object.entries(settlementDrafts).filter(([key]) => !projectedRowKeys.has(key));
  const paymentIds = new Set(state.payments.map((payment) => String(payment.id)));

  function chooseResolution(key: string, choice: "link" | "reflected" | "new") {
    setResolutionChoices((current) => ({ ...current, [key]: choice }));
    if (choice !== "new") {
      // A new cash debit must be confirmed again after changing treatments.
      setConfirmNewExpense((current) => withoutDraft(current, key));
    }
  }

  function retainMove(draft: MoveDraft) {
    setMoveDrafts((current) => ({
      ...current,
      [paymentOccurrenceKey(draft.paymentId, draft.slotDate)]: draft,
    }));
  }

  function cancelMove(key: string) {
    setMoveDrafts((current) => withoutDraft(current, key));
    onDiscardDraft(`bills:move:${key}`);
  }

  function cancelSettlement(key: string) {
    setSettlementDrafts((current) => withoutDraft(current, key));
    setPostingDates((current) => withoutDraft(current, key));
    // Cancelling an attempt cannot authorize a fresh debit with a different date.
    setConfirmNewExpense((current) => withoutDraft(current, key));
    onDiscardDraft(`bills:settlement:${key}`);
  }

  function settlementDraft(
    payment: PaymentItem,
    slotDate: string,
    key: string,
    treatment: SettlementDraft["treatment"],
    amountCents: number,
    postingDate = asOf,
  ): SettlementDraft {
    return {
      paymentId: payment.id as number | string,
      name: payment.name,
      amountCents,
      slotDate,
      // A retry keeps the first attempt's posting day.
      transactionDate: treatment === "paid" || treatment === "new"
        ? settlementDrafts[key]?.transactionDate ?? postingDate
        : null,
      treatment,
    };
  }

  function clearSlotDrafts(key: string) {
    cancelMove(key);
    cancelSettlement(key);
    setLinkChoices((current) => withoutDraft(current, key));
    setResolutionChoices((current) => withoutDraft(current, key));
    onDiscardDraft(`bills:amount:${key}`);
    setAmountErrors((current) => withoutDraft(current, key));
  }

  async function settleRow(
    key: string,
    draft: SettlementDraft,
    build: (pinned: SettlementDraft) => EditResult
  ) {
    const result = build(draft);
    if (!result.ok) {
      // Rejected validation never became a draft, so it must not pin a date.
      await onEdit(result);
      return;
    }
    const hasMoveDraft = key in moveDrafts;
    if (
      hasMoveDraft &&
      !window.confirm(
        "This bill has an unsaved moved date. Marking it paid discards that move draft. Mark paid and discard the move?"
      )
    ) {
      return;
    }
    retainSettlement(draft);
    setSettlingKey(key);
    try {
      if ((await onEdit(result, `bills:settlement:${key}`)).ok) clearSlotDrafts(key);
    } finally {
      setSettlingKey(null);
    }
  }

  function retainSettlement(draft: SettlementDraft) {
    setSettlementDrafts((current) => ({
      ...current,
      [paymentOccurrenceKey(draft.paymentId, draft.slotDate)]: draft,
    }));
  }

  async function moveRow(draft: MoveDraft) {
    const key = paymentOccurrenceKey(draft.paymentId, draft.slotDate);
    const result = moveBillOccurrence(state, draft.paymentId, draft.slotDate, draft.destination);
    if (!result.ok) {
      // Typed move drafts are already retained; only a valid submission pins an
      // untouched default so midnight cannot change the move while it is pending.
      await onEdit(result);
      return;
    }
    if (
      (key in resolutionChoices || key in settlementDrafts) &&
      !window.confirm("Moving this bill discards its unsaved payment choice. Move it?")
    ) {
      return;
    }
    retainMove(draft);
    if ((await onEdit(result, `bills:move:${key}`)).ok) clearSlotDrafts(key);
  }

  function buildBillExpense(draft: SettlementDraft): EditResult {
    if (draft.transactionDate === null || !isIsoDate(draft.transactionDate) || draft.transactionDate > asOf) {
      return { ok: false, error: "Enter a payment date on or before today." };
    }
    return markBillOccurrencePaid(state, draft.paymentId, draft.slotDate, draft.transactionDate);
  }

  function retrySettlement(draft: SettlementDraft) {
    const key = paymentOccurrenceKey(draft.paymentId, draft.slotDate);
    void settleRow(key, draft, buildBillExpense);
  }

  function postingDateField(key: string) {
    const attemptedDate = settlementDrafts[key]?.transactionDate;
    return (
      <label className="grid min-w-0 grid-cols-1 gap-1 font-medium">
        Date you paid
        <input
          className={fieldClass}
          type="date"
          max={asOf}
          value={attemptedDate ?? postingDates[key] ?? asOf}
          disabled={attemptedDate != null}
          onChange={(event) => setPostingDates((current) => ({ ...current, [key]: event.target.value }))}
        />
      </label>
    );
  }

  async function saveOccurrenceAmount(event: React.FormEvent<HTMLFormElement>, payment: PaymentItem, slotDate: string) {
    event.preventDefault();
    if (payment.id == null) return;
    const form = event.currentTarget;
    const key = paymentOccurrenceKey(payment.id, slotDate);
    const amountCents = parseDollarsToCents(String(new FormData(form).get("amount") ?? ""));
    const result = changeBillOccurrenceAmount(state, payment.id, slotDate, amountCents ?? 0);
    if (!result.ok) {
      setAmountErrors((current) => ({ ...current, [key]: result.error }));
      return;
    }
    const saved = await onEdit(result, `bills:amount:${key}`);
    if (!saved.ok) {
      setAmountErrors((current) => ({ ...current, [key]: saved.error }));
      return;
    }
    setAmountErrors((current) => withoutDraft(current, key));
    const owner = form.closest("details");
    if (owner) {
      owner.open = false;
      owner.querySelector("summary")?.focus();
    }
    setBillNotice(`Updated the amount for ${payment.name} due ${formatDateLabel(slotDate)}.`);
  }

  async function removeBill(paymentId: number | string, billName: string) {
    // The last separator belongs to the slot date; imported payment IDs are opaque.
    const draftKeys = [
      ...new Set([...Object.keys(moveDrafts), ...Object.keys(resolutionChoices), ...Object.keys(settlementDrafts)]),
    ].filter((key) => key.slice(0, key.lastIndexOf("::")) === String(paymentId));
    const draftWarning = draftKeys.length ? " This also discards its unsaved drafts." : "";
    if (!window.confirm(`Remove ${billName} from your plan?${draftWarning}`)) return;
    if (!(await onEdit(removePayment(state, paymentId))).ok) return;
    for (const key of draftKeys) {
      clearSlotDrafts(key);
    }
    setBillNotice(`Removed ${billName} from your plan.`);
  }

  function openBillEditor(payment: PaymentItem, copying: boolean) {
    if (payment.id == null) return;
    setBillDraftError(null);
    setBillNotice("");
    setBillDraft({
      id: payment.id,
      copying,
      name: copying ? `${payment.name} (copy)` : payment.name,
      amount: formatDollarsInput(payment.amount_cents),
      recurrence: payment.recurrence,
      dueDay: String(payment.due_day ?? Number(payment.due_date?.slice(-2) ?? 15)),
      dueDate: copying && (!payment.due_date || payment.due_date < asOf) ? asOf : payment.due_date ?? asOf,
      interval: String(payment.interval_days ?? 10),
      autoWithdraw: payment.is_auto_withdraw ?? false,
      asOf,
    });
  }

  function closeBillEditor() {
    if (billDraftSaving) return;
    onDiscardDraft("bills:edit");
    setBillDraft(null);
  }

  async function saveBillDraft(event: React.FormEvent) {
    event.preventDefault();
    if (!billDraft || billDraftSaving) return;
    const amountCents = parseDollarsToCents(billDraft.amount);
    if (amountCents === null || amountCents <= 0) {
      setBillDraftError("Enter a bill amount greater than zero.");
      return;
    }
    const details = { ...billDraft, dueDay: Number(billDraft.dueDay), intervalDays: Number(billDraft.interval), amountCents };
    const result = billDraft.copying ? addBill(state, details) : editBill(state, billDraft.id, details);
    if (!result.ok) {
      setBillDraftError(result.error);
      return;
    }
    setBillDraftSaving(true);
    try {
      const saved = await onEdit(result, "bills:edit");
      if (!saved.ok) {
        setBillDraftError(saved.error);
        return;
      }
      setBillDraft(null);
      setBillNotice(`${billDraft.copying ? "Added" : "Saved changes to"} ${billDraft.name.trim()}.`);
    } finally {
      setBillDraftSaving(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const cents = parseDollarsToCents(amount);
    if (cents === null) {
      setError("Enter a bill amount greater than zero.");
      return;
    }
    const submittedDueDate = dueDate;
    const result = addBill(state, {
      name,
      amountCents: cents,
      recurrence,
      dueDay: Number(dueDay),
      asOf: monthlyAnchorAsOf ?? asOf,
      dueDate: submittedDueDate,
      autoWithdraw: auto,
      intervalDays: Number(interval),
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (recurrence !== "Monthly" && dueDateInput === null) {
      setImplicitDueDate(submittedDueDate);
    } else if (recurrence === "Monthly") {
      setMonthlyAnchorAsOf((current) => current ?? asOf);
    }
    const saved = await onEdit(result, "bills:add");
    if (!saved.ok) {
      setError(saved.error);
      return;
    }
    setError(null);
    setName("");
    setAmount("");
    setBillNotice(`Added ${name.trim()}.`);
    // A fresh default stays live; an explicitly typed date remains in its input.
    setImplicitDueDate(null);
    setMonthlyAnchorAsOf(null);
  }

  return (
    <div className="space-y-6">
      <Button type="button" variant="quiet" onClick={() => addBillField.current?.focus()}>Add or manage bills</Button>
      {overdue.count > 0 && (
        <Notice tone="warning" title={`${overdue.count} past-due ${overdue.count === 1 ? "bill" : "bills"} to review`}>
          They total {formatMoney(overdue.total_cents)}
          {overdue.earliest_date ? `, earliest ${formatDateLabel(overdue.earliest_date)}` : ""}.{" "}
          {(overdue.unresolved_recurring_count ?? 0) > 0
            ? "A recurring payment needs a decision. Review the first unresolved payment for each affected schedule below. No expense was added automatically."
            : (overdue.unresolved_one_time_count ?? 0) > 0
            ? "A one-time bill with no linked bill record is not in the plan until you resolve it below: link a recorded expense, mark it paid if the payment is already reflected in your current cash, record it if it is not, or move it. A missing link does not prove no payment was made; nothing was added automatically."
            : upcoming
              ? "The forecast counts them today while they are unpaid."
              : "These unpaid occurrences are saved, but no forecast is available."}
        </Notice>
      )}
      {upcoming && <Panel
        title="Payments coming up"
        lede={`These are bills and required debt minimums on the schedule for the next ${horizonDays} days. Nothing here has been marked paid.`}
      >
        {billsVary ? (
          <p className="mb-3 text-sm text-muted">
            Advanced assumptions allow bill amounts to vary, so modeled futures can differ from these figures. The
            exact schedule still uses the amounts below.
          </p>
        ) : (
          <p className="mb-3 text-sm text-muted">The forecast uses the amounts you entered.</p>
        )}
        {upcoming.length === 0 ? (
          <p className="text-sm text-muted">No bills are scheduled in this window.</p>
        ) : (
          <ul className="divide-y divide-line">
            {upcoming.map((event, index) => (
              <li key={`${event.date}-${event.name}-${index}`} className="grid min-w-0 grid-cols-1 gap-1 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,auto)]">
                <div className="min-w-0">
                  <p className="break-words font-medium">{event.name}</p>
                  <p className="text-muted">
                    {event.source?.kind === "bill" && event.source.dueDate < asOf
                      ? `Overdue since ${formatDateLabel(event.source.dueDate)} · counted today`
                      : `${formatDateLabel(event.date)} · ${relativeDay(asOf, event.date)} · ${
                        event.source?.kind === "posted-transaction" ? "Future-dated entry" : "Unpaid"
                      }`}
                  </p>
                </div>
                <div className="min-w-0 break-words text-left sm:text-right">
                  <p className="tabular-nums font-semibold">{formatMoney(-event.amount_cents)}</p>
                  <p className="text-muted">
                    Planned balance after {formatMoney(event.balance_after_cents)}
                    {event.balance_after_cents < 0 ? " · below zero on the exact schedule" : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>}

      {hasDebtMinimum && (
        <Panel
          title="Required debt minimums"
          lede="These amounts come from the balance, minimum payment, and due day recorded in Plan. They are not bills entered in this section, and changing a bill here does not change them."
        >
          <ul className="divide-y divide-line">
            {debtMinimums.map((minimum, index) => (
              <li key={`${minimum.liability_id}-${minimum.date}-${index}`} className="grid min-w-0 grid-cols-1 gap-1 py-3 text-sm sm:grid-cols-[1fr_auto]">
                <div>
                  <p className="font-medium">{minimum.name}</p>
                  <p className="text-muted">
                    {formatDateLabel(minimum.date)} · {relativeDay(asOf, minimum.date)} · required debt minimum
                    {minimum.due_day_of_month === null ? " (no due day set; assumed the 1st)" : ` · due day ${minimum.due_day_of_month}`}
                  </p>
                </div>
                <p className="tabular-nums font-semibold sm:text-right">{formatMoney(-minimum.amount_cents)}</p>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-muted">Update the debt in Plan. A debt with no due day is assumed to be due on the 1st.</p>
        </Panel>
      )}

      <details className="workspace-panel group">
        <summary ref={historySummary} className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 font-semibold [&::-webkit-details-marker]:hidden">
          <span>Payment history</span>
          <span className="flex items-center gap-2 text-sm font-normal text-muted">
            {paidHistory.length} marked paid <ChevronDown size={16} className="group-open:rotate-180" aria-hidden="true" />
          </span>
        </summary>
        {paidHistory.length === 0 ? (
          <p className="text-sm text-muted">No saved bill occurrences have been marked paid.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {paidHistory.map(({ entry, payment, expense }) => (
              <li key={paymentOccurrenceKey(entry.payment_id, entry.original_due_date ?? entry.due_date)}
                className="grid min-w-0 grid-cols-1 gap-1 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="min-w-0">
                  <p className="break-words font-semibold">{payment?.name ?? "Archived bill"}</p>
                  <p className="text-muted">Due {formatDateLabel(entry.due_date)} · Marked paid</p>
                </div>
                <div className="min-w-0 break-words tabular-nums sm:text-right">
                  {expense ? (
                    <p>{formatMoney(expense.amount_cents)} on {formatDateLabel(expense.date)}</p>
                  ) : (
                    <>
                      <p>No linked expense</p>
                      <Button
                        type="button"
                        variant="quiet"
                        aria-label={`Reopen payment for ${payment?.name ?? "archived bill"}`}
                        onClick={async () => {
                          const slotDate = entry.original_due_date ?? entry.due_date;
                          if ((await onEdit(reopenBillWithoutExpense(state, entry.payment_id, slotDate))).ok) {
                            historySummary.current?.focus();
                          }
                        }}
                      >
                        Reopen payment
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </details>

      <Panel title="Manage bills" lede="Add a bill or subscription, or choose Edit to correct a bill in your plan.">
        <form onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium sm:col-span-2">
            Bill name
            <input
              ref={addBillField}
              className={`${fieldClass} mt-1`}
              placeholder="e.g. Electric Bill, Rent, Netflix"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="text-sm font-medium">
            Amount ($)
            <input className={`${fieldClass} mt-1`} type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <BillScheduleFields
            value={{ recurrence, dueDay, dueDate, interval }}
            asOf={monthlyAnchorAsOf ?? asOf}
            amount={amount}
            onChange={(changed) => {
              if (changed.recurrence !== undefined) setRecurrence(changed.recurrence);
              if (changed.dueDay !== undefined) {
                setDueDay(changed.dueDay);
                setMonthlyAnchorAsOf(null);
              }
              if (changed.dueDate !== undefined) setDueDate(changed.dueDate);
              if (changed.interval !== undefined) setInterval(changed.interval);
            }}
          />
          <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            I pay this automatically
          </label>
          {error && (
            <p className="text-sm text-danger sm:col-span-2" role="alert">
              {error}
            </p>
          )}
          <div className="sm:col-span-2">
            <Button type="submit">Add bill</Button>
          </div>
        </form>
        <p className="mt-3 text-sm text-muted empty:hidden" role="status">{billNotice}</p>
        <ul className="mt-4 divide-y divide-line">
          {state.payments.map((payment) => {
            const hasHistory = billsWithHistory.has(String(payment.id));
            return (
            <li key={String(payment.id)} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div className="min-w-0">
                <p className="break-words font-medium">{payment.name}</p>
                <p className="text-muted">
                  {billFrequencyLabel(payment.recurrence, payment.interval_days)}
                  {payment.recurrence === "Monthly" && payment.due_day ? ` · due day ${payment.due_day}` : ""}
                  {payment.due_date ? ` · ${payment.recurrence === "One-time" ? "on" : "starts"} ${formatDateLabel(payment.due_date)}` : ""}
                  {payment.is_auto_withdraw ? " · you marked this as leaving on its own" : " · amount you entered"}
                </p>
                {hasHistory && <p className="text-muted">This bill has payment history.</p>}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <span className="min-w-0 break-words tabular-nums font-semibold">{formatMoney(payment.amount_cents)}</span>
                <Button type="button" variant="quiet" aria-label={`Edit ${payment.name}`}
                  aria-haspopup="dialog" onClick={() => openBillEditor(payment, false)}>
                  Edit
                </Button>
                <Button type="button" variant="quiet" aria-label={`Duplicate ${payment.name}`}
                  aria-haspopup="dialog" onClick={() => openBillEditor(payment, true)}>
                  Duplicate
                </Button>
                {!hasHistory && (
                  <Button type="button" variant="quiet" aria-label={`Remove ${payment.name}`}
                    onClick={() => void removeBill(payment.id ?? "", payment.name)}>
                    Remove
                  </Button>
                )}
              </div>
            </li>
            );
          })}
        </ul>
        <dialog ref={editor} aria-labelledby="bill-editor-title"
          onCancel={(event) => { event.preventDefault(); closeBillEditor(); }}
          className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0 text-ink backdrop:bg-black/50">
          {billDraft && (
            <form
              onSubmit={saveBillDraft}
              style={{ background: "var(--mg-dialog-bg)" }}
              className="absolute inset-x-0 bottom-0 flex max-h-[92dvh] flex-col rounded-t-2xl border border-line shadow-xl backdrop-blur-md sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-full sm:max-w-md sm:rounded-none sm:border-y-0 sm:border-r-0"
            >
              <h2 id="bill-editor-title" className="border-b border-line px-4 py-3 text-lg font-semibold">
                {billDraft.copying ? "Duplicate bill" : "Edit bill"}
              </h2>
              <div className="grid min-h-0 gap-3 overflow-y-auto px-4 py-4">
                <label className="text-sm font-medium">
                  Bill name
                  <input ref={billNameField} className={`${fieldClass} mt-1`} value={billDraft.name}
                    onChange={(event) => setBillDraft({ ...billDraft, name: event.target.value })} />
                </label>
                <label className="text-sm font-medium">
                  Amount ($)
                  <input className={`${fieldClass} mt-1`} inputMode="decimal" value={billDraft.amount}
                    onChange={(event) => setBillDraft({ ...billDraft, amount: event.target.value })} />
                </label>
                {!billDraft.copying && billsWithHistory.has(String(billDraft.id)) && (
                  <p className="text-sm text-muted">Amount changes apply to upcoming payments without a saved amount. Recorded amounts stay the same.</p>
                )}
                <BillScheduleFields value={billDraft} asOf={billDraft.asOf} amount={billDraft.amount}
                  onChange={(changed) => setBillDraft({ ...billDraft, ...changed })} />
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked={billDraft.autoWithdraw}
                    onChange={(event) => setBillDraft({ ...billDraft, autoWithdraw: event.target.checked })} />
                  I pay this automatically
                </label>
                {billDraftError && <p className="text-sm text-danger" role="alert">{billDraftError}</p>}
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
                <Button type="button" variant="quiet" disabled={billDraftSaving} onClick={closeBillEditor}>Cancel</Button>
                <Button type="submit" disabled={billDraftSaving}>{billDraft.copying ? "Add bill copy" : "Save bill"}</Button>
              </div>
            </form>
          )}
        </dialog>
        {(billSlots.length > 0 || retainedMoves.length > 0 || retainedSettlements.length > 0) && (
          <div className="mt-6 border-t border-line pt-4">
            <h3 className="font-semibold">Record or move a payment</h3>
            <p className="mt-1 text-sm text-muted">
              Marking an ordinary bill paid records an expense dated the day you submit Mark paid; a retry keeps
              that same posting date. You can also record an earlier payment date.
               For a past bill with no linked bill record, choose what happened: link the full posted
              expense if it is already in Money, mark it paid without a debit when the payment is already reflected
              in the cash you entered (for example, it is in “Money you have now”), or record a new expense only if
              the payment is not recorded and current cash excludes it. If it pays a debt, use the lender’s balance
              to update the amount still owed in Plan.
            </p>
            <ul className="mt-2 divide-y divide-line">
              {billSlots.map(({ payment, slotDate, dueDate, amountCents }) => {
                if (payment.id === undefined) return null;
                const paymentId = payment.id;
                const key = paymentOccurrenceKey(paymentId, slotDate);
                const moveDraft = moveDrafts[key];
                const settlementAttempt = settlementDrafts[key];
                const selectedDate = moveDraft?.destination ?? (dueDate < asOf ? asOf : dueDate);
                const isUnresolved = unresolvedKeys.has(key);
                const matches = isUnresolved
                  ? postedExpenseMatchesForPastBill(state, paymentId, slotDate, asOf)
                  : [];
                const resolution = resolutionChoices[key];
                const choice = linkChoices[key] ?? "";
                const dueLabel = formatDateLabel(dueDate);
                return (
                  <li key={key} aria-label={`${payment.name} due ${dueLabel}`} className="grid min-w-0 grid-cols-1 gap-2 py-3 text-sm">
                    <span>{payment.name} · due {dueLabel} · {formatMoney(amountCents)}</span>
                    {isUnresolved && (
                      <fieldset className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border border-line p-3">
                        <legend className="px-1 font-medium">What happened to this bill?</legend>
                        <p className="text-muted">
                           No linked bill record exists for this bill. That does not prove no payment was
                          made. Choose one treatment; nothing is inferred from the opening balance.
                        </p>
                        <label className="flex items-start gap-2">
                          <input
                            type="radio"
                            name={`bill-resolution-${key}`}
                            checked={resolution === "link"}
                            disabled={matches.length === 0}
                            onChange={() => chooseResolution(key, "link")}
                          />
                          <span>
                            An expense for the full amount is already recorded in Money. Link it; this does not
                            change your balance or add a transaction.
                          </span>
                        </label>
                        {matches.length === 0 ? (
                          <p className="pl-6 text-muted">
                            Only a single recorded expense for the full amount can be linked. If you paid this in
                            parts or recorded a different amount, review the entries in Money instead of adding it again.
                          </p>
                        ) : resolution === "link" ? (
                          <div className="grid gap-2 pl-6">
                            <div className="flex flex-wrap items-center gap-2">
                              <select
                                className={`${fieldClass} w-auto`}
                                aria-label={`Recorded expense for ${payment.name} due ${dueLabel}`}
                                value={choice}
                                onChange={(event) => setLinkChoices((current) => ({ ...current, [key]: event.target.value }))}
                              >
                                <option value="">Select a recorded expense…</option>
                                {matches.map((match) => (
                                  <option key={String(match.id)} value={String(match.id)}>
                                    {formatDateLabel(match.date)} · {formatMoney(match.amountCents)} · {match.description} · {match.id}
                                  </option>
                                ))}
                              </select>
                              <Button
                                type="button"
                                variant="quiet"
                                disabled={!choice || settlingKey !== null}
                                onClick={() => void settleRow(
                                  key,
                                  settlementDraft(payment, slotDate, key, "link", amountCents),
                                   () => linkPostedExpenseToPastBill(state, paymentId, slotDate, choice, asOf),
                                )}
                              >
                                Link recorded expense
                              </Button>
                            </div>
                          </div>
                        ) : null}
                        <label className="flex items-start gap-2">
                          <input
                            type="radio"
                            name={`bill-resolution-${key}`}
                            checked={resolution === "reflected"}
                            onChange={() => chooseResolution(key, "reflected")}
                          />
                          <span>
                            The payment is already reflected in the cash I have now. Mark it paid without a debit.
                            Use this when, for example, yesterday’s payment is already in “Money you have now”.
                          </span>
                        </label>
                        {resolution === "reflected" && (
                          <div className="grid gap-2 pl-6">
                            <p className="text-muted">
                              This records the bill as paid and adds no transaction or new expense. Your current
                              balance stays unchanged.
                            </p>
                            <div>
                              <Button
                                type="button"
                                variant="quiet"
                                disabled={settlingKey !== null}
                                onClick={() => void settleRow(
                                  key,
                                  settlementDraft(payment, slotDate, key, "reflected", amountCents),
                                   () => markPastBillPaidWithoutExpense(state, paymentId, slotDate, asOf),
                                )}
                              >
                                Mark paid without new expense
                              </Button>
                            </div>
                          </div>
                        )}
                        <label className="flex items-start gap-2">
                          <input
                            type="radio"
                            name={`bill-resolution-${key}`}
                            checked={resolution === "new"}
                            onChange={() => chooseResolution(key, "new")}
                          />
                          <span>
                            I paid it, but the payment is not recorded in Money and my current cash does not include
                            it. This records a new expense and lowers the balance.
                          </span>
                        </label>
                        {resolution === "new" && (
                          <div className="grid gap-2 pl-6">
                            <p className="text-muted">
                              Recording adds a {formatMoney(amountCents)} expense to Money and lowers your cash balance.
                            </p>
                            {postingDateField(key)}
                            <label className="flex items-start gap-2">
                              <input
                                type="checkbox"
                                checked={confirmNewExpense[key] ?? false}
                                onChange={(event) =>
                                  setConfirmNewExpense((current) => ({ ...current, [key]: event.target.checked }))
                                }
                              />
                              <span>I confirm this payment is not already recorded and is not reflected in my current cash.</span>
                            </label>
                            <div>
                              <Button
                                type="button"
                                variant="quiet"
                                disabled={!confirmNewExpense[key] || settlingKey !== null}
                                onClick={() => void settleRow(
                                  key,
                                  settlementDraft(payment, slotDate, key, "new", amountCents, postingDates[key]),
                                  buildBillExpense,
                                )}
                              >
                                Record new expense
                              </Button>
                            </div>
                          </div>
                        )}
                      </fieldset>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {!isUnresolved && (
                        <Button
                          type="button"
                          variant="quiet"
                          disabled={settlingKey !== null}
                          onClick={() => void settleRow(
                            key,
                            settlementDraft(payment, slotDate, key, "paid", amountCents),
                            buildBillExpense,
                          )}
                        >
                          Mark paid
                        </Button>
                      )}
                      <input
                        className={`${fieldClass} w-auto`}
                        type="date"
                        value={selectedDate}
                        onChange={(event) =>
                          retainMove({
                            paymentId,
                            name: payment.name,
                            amountCents,
                            slotDate,
                            destination: event.target.value,
                          })
                        }
                        aria-label={`New date for ${payment.name} due ${dueLabel}`}
                      />
                      <Button
                        type="button"
                        variant="quiet"
                        onClick={() =>
                          void moveRow({
                            paymentId,
                            name: payment.name,
                            amountCents,
                            slotDate,
                            destination: selectedDate,
                          })
                        }
                      >
                        Move
                      </Button>
                      {moveDraft && (
                        <Button type="button" variant="quiet" onClick={() => cancelMove(key)}>
                          Cancel move
                        </Button>
                      )}
                    </div>
                    {!isUnresolved && (
                      <details>
                        <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
                          <ChevronDown size={16} aria-hidden="true" /> Record a payment from another date
                        </summary>
                        <div className="grid min-w-0 max-w-sm grid-cols-1 gap-2 py-2">
                          <p className="text-muted">Record this expense if your current balance still includes the money you paid.</p>
                          {postingDateField(key)}
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="quiet"
                              disabled={settlingKey !== null}
                              onClick={() => void settleRow(
                                key,
                                settlementDraft(payment, slotDate, key, "paid", amountCents, postingDates[key]),
                                buildBillExpense,
                              )}
                            >
                              Record dated payment
                            </Button>
                            <Button
                              type="button"
                              variant="quiet"
                              disabled={settlingKey !== null}
                              onClick={() => void settleRow(
                                key,
                                settlementDraft(payment, slotDate, key, "reflected", amountCents),
                                () => markUpcomingBillPaidWithoutExpense(state, paymentId, slotDate, asOf),
                              )}
                            >
                              Payment is already in my balance
                            </Button>
                          </div>
                        </div>
                      </details>
                    )}
                    {!isUnresolved && (
                      <details>
                        <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
                          <ChevronDown size={16} aria-hidden="true" /> Change this payment amount
                        </summary>
                        <form className="grid max-w-sm gap-2 py-2" onSubmit={(event) => void saveOccurrenceAmount(event, payment, slotDate)}>
                          <label className="text-sm font-medium">
                            New payment amount ($)
                            <input className={`${fieldClass} mt-1`} name="amount" inputMode="decimal"
                              key={amountCents} defaultValue={formatDollarsInput(amountCents)} />
                          </label>
                          {amountErrors[key] && <p className="text-sm text-danger" role="alert">{amountErrors[key]}</p>}
                          <div><Button type="submit" variant="quiet">Save payment amount</Button></div>
                        </form>
                      </details>
                    )}
                    {settlementAttempt && (
                      <div className="rounded-lg border border-warning bg-warning-soft p-2">
                        <p className="text-muted">
                          {settlingKey === key ? "Saving the payment attempt." : "Payment attempt not saved."}{" "}
                          {settlementDescription(settlementAttempt)}
                        </p>
                        {isUnresolved && settlementAttempt.transactionDate !== null && settlingKey !== key && (
                          <p className="text-muted">
                            This bill is now past due. Choose one of the review treatments above; a new
                            expense keeps the attempted posting date shown here.
                          </p>
                        )}
                        <div>
                          <Button
                            type="button"
                            variant="quiet"
                            disabled={settlingKey !== null}
                            onClick={() => cancelSettlement(key)}
                          >
                            Cancel payment attempt
                          </Button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {retainedMoves.length > 0 && (
              <div className="mt-4 rounded-lg border border-warning bg-warning-soft p-3">
                <h4 className="font-semibold">Kept move drafts</h4>
                <p className="mt-1 text-sm text-muted">
                  These bills’ scheduled slots are no longer in the projected list. Your unsaved move is kept
                  here; it is not saved, and it is not part of the forecast, until the move succeeds. Cancel
                  discards only that draft.
                </p>
                <ul className="mt-2 divide-y divide-line">
                  {retainedMoves.map(([key, draft]) => {
                    const slotLabel = `${draft.name}, original slot ${formatDateLabel(draft.slotDate)}`;
                    const missingPayment = !paymentIds.has(String(draft.paymentId));
                    return (
                      <li key={key} aria-label={`Kept move for ${slotLabel}`} className="grid min-w-0 grid-cols-1 gap-2 py-3 text-sm">
                        <span>
                          {draft.name} · original slot {formatDateLabel(draft.slotDate)} ({draft.slotDate}) ·{" "}
                          {formatMoney(draft.amountCents)}
                        </span>
                        <p className="text-muted">
                          New date <span className="font-medium text-ink">{draft.destination}</span> — not saved
                          to the ledger until the move succeeds.
                        </p>
                        {missingPayment && (
                          <p className="text-muted">This bill is no longer in the ledger. Copy the date or cancel the move.</p>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            className={`${fieldClass} w-auto`}
                            type="date"
                            value={draft.destination}
                            onChange={(event) =>
                              retainMove({ ...draft, destination: event.target.value })
                            }
                            aria-label={`New date for kept move of ${slotLabel}`}
                          />
                          <Button type="button" variant="quiet" disabled={missingPayment} onClick={() => void moveRow(draft)}>
                            Move
                          </Button>
                          <Button type="button" variant="quiet" onClick={() => cancelMove(key)}>
                            Cancel move
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {retainedSettlements.length > 0 && (
              <div className="mt-4 rounded-lg border border-warning bg-warning-soft p-3">
                <h4 className="font-semibold">Kept payment attempts</h4>
                <p className="mt-1 text-sm text-muted">
                  These bills’ scheduled slots are no longer in the projected list. Your unsaved attempts are
                  kept here. They do not change the saved ledger or forecast. Cancel discards only that attempt.
                </p>
                <ul className="mt-2 divide-y divide-line">
                  {retainedSettlements.map(([key, draft]) => {
                    const slotLabel = `${draft.name}, original slot ${formatDateLabel(draft.slotDate)}`;
                    const missingPayment = !paymentIds.has(String(draft.paymentId));
                    // A slot that is now past due is resolved only through
                    // its explicit review treatments, never a direct paid retry.
                    const needsReview = unresolvedKeys.has(key);
                    const retryable =
                      !missingPayment &&
                      !needsReview &&
                      draft.treatment === "paid" &&
                      draft.transactionDate !== null;
                    return (
                      <li key={key} aria-label={`Kept payment for ${slotLabel}`} className="grid min-w-0 grid-cols-1 gap-2 py-3 text-sm">
                        <span>
                          {draft.name} · original slot {formatDateLabel(draft.slotDate)} ({draft.slotDate}) ·{" "}
                          {formatMoney(draft.amountCents)}
                        </span>
                        <p className="text-muted">
                          {settlingKey === key
                            ? "Saving this payment attempt; keep this tab open."
                            : "Payment attempt not saved to the ledger yet."}{" "}
                          {settlementDescription(draft)}
                        </p>
                        {needsReview && (
                          <p className="text-muted">
                            This bill is now past due. Use the review treatments in its bill row; a new
                            expense keeps the attempted posting date.
                          </p>
                        )}
                        {missingPayment && (
                          <p className="text-muted">This bill is no longer in the ledger. Copy the date or cancel the attempt.</p>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          {draft.transactionDate !== null && (
                            <label className="flex items-center gap-2 text-muted">
                              Attempted expense date
                              <input
                                className={`${fieldClass} w-auto`}
                                type="date"
                                value={draft.transactionDate}
                                disabled
                                aria-label={`Posting date for kept payment of ${slotLabel}`}
                              />
                            </label>
                          )}
                          {retryable && (
                            <Button
                              type="button"
                              variant="quiet"
                              disabled={settlingKey !== null}
                              onClick={() => retrySettlement(draft)}
                            >
                              Retry Mark paid
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="quiet"
                            disabled={settlingKey !== null}
                            onClick={() => cancelSettlement(key)}
                          >
                            Cancel payment attempt
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
