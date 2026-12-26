import { quantilePlainName } from "./assumptions";
import { addDaysIso, calendarMonthWindow, formatDateLabel, previousMonthWindow, relativeDay } from "./dates";
import { formatMoney } from "./money-format";
import { firstBillOutsideWindow, unresolvedPastOneTimeSlots, unresolvedPastRecurringSlots } from "./scenario-builder";
import type { LedgerState, LiabilityItem, TransactionItem } from "./types";
import { planningMarginCents, type ModelOutcome } from "./scenarios";
import type { Section } from "./sections";

export interface TimelineLike {
  date: string;
  name: string;
  type: string;
  amount_cents: number;
  balance_after_cents: number;
}

/** When to withhold modeled spending advice while still showing the known schedule. */
export function spendingGuidanceIssue(
  state: Pick<LedgerState, "payments" | "bill_occurrences">,
  rows: TimelineLike[],
  asOf: string
): string | null {
  const datedPayments = new Set(state.bill_occurrences.map((item) => String(item.payment_id)));
  const missingDate = state.payments.some((payment) =>
    !payment.due_date
    && !(payment.recurrence === "Monthly" && payment.due_day)
    && !(payment.recurrence === "One-time" && datedPayments.has(String(payment.id)))
  );
  if (missingDate) {
    return "A saved bill is missing a date. Review your bills so the plan does not leave out a required payment.";
  }
  const unresolved = unresolvedPastOneTimeSlots(state, asOf);
  if (unresolved.length > 0) {
    const first = unresolved[0];
    const amount = formatMoney(first.payment.amount_cents);
    const due = `${formatDateLabel(first.dueDate)} (${first.dueDate})`;
    const subject = unresolved.length === 1
      ? `The one-time bill “${first.payment.name}” for ${amount} was due ${due} and has no linked bill record`
      : `${unresolved.length} one-time bills due before today have no linked bill record, starting with “${first.payment.name}” for ${amount} on ${due}`;
    return `${subject}. That means no payment is linked to the bill, not that no payment was made. The plan leaves ${unresolved.length === 1 ? "it" : "them"} out. In Bills, link a recorded expense, mark it paid if your current cash already reflects the payment, or record a new expense only if neither Money nor your current cash reflects it. Move the bill if it is still unpaid.`;
  }
  const nextRecurringReview = unresolvedPastRecurringSlots(state, asOf)[0];
  if (nextRecurringReview) {
    return `The recurring bill “${nextRecurringReview.payment.name}” was due ${formatDateLabel(nextRecurringReview.dueDate)} with no recorded outcome. Confirm whether you paid it or move it in Bills; nothing was debited automatically.`;
  }
  if (!rows.some((row) => row.type === "expense")) {
    return "No payments are included in this plan window. Check your bill dates or try a longer window under Advanced.";
  }
  return null;
}

/**
 * A known unpaid bill whose first upcoming payment is outside the plan window.
 * Informational only: it does not change the horizon or withhold in-window guidance.
 */
export function beyondWindowBillNotice(
  state: Pick<LedgerState, "payments" | "bill_occurrences">,
  asOf: string,
  horizonDays: number
): string | null {
  if (!Number.isInteger(horizonDays) || horizonDays < 1) return null;
  const next = firstBillOutsideWindow(state, asOf, addDaysIso(asOf, horizonDays));
  if (!next) return null;
  const bill = next.payment.recurrence === "One-time" ? "one-time bill" : "next scheduled bill";
  return `The ${bill} “${next.payment.name}” for ${formatMoney(next.amountCents)} is due ${formatDateLabel(next.dueDate)} (${next.dueDate}), after this ${horizonDays}-day plan window, so this plan does not include it. Extend the plan window under Advanced if you want it counted.`;
}

export interface PlanSlice<Row extends TimelineLike = TimelineLike> {
  /** Half-open window [asOf, asOf + days). Rows must already be in contract order. */
  events: Row[];
  scheduledIncomeCents: number;
  scheduledOutflowCents: number;
  netAdjustmentCents: number;
  plannedEndingCents: number;
  plannedLowCents: number;
}

/**
 * Summarize a prefix of contract timeline rows. This does not forecast.
 * The ending balance is the engine's running balance after the last event in
 * the window, or the starting balance when the window has no events.
 */
export function slicePlan<Row extends TimelineLike>(
  rows: Row[],
  asOf: string,
  days: number,
  startingBalanceCents: number
): PlanSlice<Row> {
  const end = addDaysIso(asOf, days);
  const events = rows.filter((row) => row.date >= asOf && row.date < end);
  let scheduledIncomeCents = 0;
  let scheduledOutflowCents = 0;
  let netAdjustmentCents = 0n;
  for (const event of events) {
    if (event.type === "income") scheduledIncomeCents += event.amount_cents;
    else if (event.type === "adjustment") netAdjustmentCents += BigInt(event.amount_cents);
    else if (event.amount_cents < 0) scheduledOutflowCents += -event.amount_cents;
  }
  const plannedEndingCents = events.length
    ? events[events.length - 1].balance_after_cents
    : startingBalanceCents;
  const plannedLowCents = events.reduce(
    (low, event) => Math.min(low, event.balance_after_cents),
    startingBalanceCents
  );
  return {
    events,
    scheduledIncomeCents,
    scheduledOutflowCents,
    netAdjustmentCents: Number(netAdjustmentCents),
    plannedEndingCents,
    plannedLowCents,
  };
}

export interface CategorySpend {
  category: string;
  cents: number;
}

export interface SpendingSummary {
  totalCents: number;
  byCategory: CategorySpend[];
}

/** Posted expenses only. Future-dated rows are scheduled, not spent. */
export function recordedSpending(
  transactions: TransactionItem[],
  startInclusive: string,
  endExclusive: string,
  asOf: string
): SpendingSummary {
  const totals = new Map<string, number>();
  let totalCents = 0;
  for (const tx of transactions) {
    if (tx.type !== "Expense") continue;
    if (tx.date > asOf) continue;
    if (tx.date < startInclusive || tx.date >= endExclusive) continue;
    const spent = -tx.amount_cents;
    if (spent <= 0) continue;
    const category = (tx.category || "Uncategorized").trim() || "Uncategorized";
    totals.set(category, (totals.get(category) ?? 0) + spent);
    totalCents += spent;
  }
  const byCategory = [...totals.entries()]
    .map(([category, cents]) => ({ category, cents }))
    .sort((a, b) => b.cents - a.cents || a.category.localeCompare(b.category));
  return { totalCents, byCategory };
}

export function spendingThisMonth(transactions: TransactionItem[], asOf: string): SpendingSummary {
  const { start, end } = calendarMonthWindow(asOf);
  return recordedSpending(transactions, start, end, asOf);
}

export function spendingLastMonth(transactions: TransactionItem[], asOf: string): SpendingSummary {
  const { start, end } = previousMonthWindow(asOf);
  return recordedSpending(transactions, start, end, asOf);
}

export function spendingDeltaNote(currentCents: number, previousCents: number): string | null {
  if (currentCents === 0 && previousCents === 0) return null;
  if (currentCents === 0) {
    return `No spending is recorded this month. Last month you recorded ${formatMoney(previousCents)}.`;
  }
  if (previousCents === 0) {
    return `You recorded ${formatMoney(currentCents)} of spending this month. Nothing was recorded last month, so this is not a comparison.`;
  }
  const delta = currentCents - previousCents;
  if (delta === 0) {
    return `Recorded spending this month matches last month at ${formatMoney(currentCents)}.`;
  }
  if (delta > 0) {
    return `Recorded spending this month is ${formatMoney(currentCents)}, which is ${formatMoney(delta)} more than last month.`;
  }
  return `Recorded spending this month is ${formatMoney(currentCents)}, which is ${formatMoney(-delta)} less than last month.`;
}

export interface CategoryOverage {
  category: string;
  actualCents: number;
  targetCents: number;
  overCents: number;
}

export function categoryOverages(
  spending: CategorySpend[],
  targets: Record<string, number>
): CategoryOverage[] {
  const actual = new Map(spending.map((row) => [row.category, row.cents]));
  const rows: CategoryOverage[] = [];
  for (const [category, targetCents] of Object.entries(targets)) {
    if (!Number.isSafeInteger(targetCents) || targetCents < 0) continue;
    const actualCents = actual.get(category) ?? 0;
    if (actualCents > targetCents) {
      rows.push({
        category,
        actualCents,
        targetCents,
        overCents: actualCents - targetCents,
      });
    }
  }
  rows.sort((a, b) => b.overCents - a.overCents || a.category.localeCompare(b.category));
  return rows;
}

export function transactionSumCents(transactions: TransactionItem[]): number | null {
  let sum = 0;
  for (const tx of transactions) {
    if (!Number.isSafeInteger(tx.amount_cents)) return null;
    if (sum > 0 && tx.amount_cents > Number.MAX_SAFE_INTEGER - sum) return null;
    if (sum < 0 && tx.amount_cents < Number.MIN_SAFE_INTEGER - sum) return null;
    sum += tx.amount_cents;
  }
  return sum;
}

export function enteredDebtCents(liabilities: LiabilityItem[] | undefined): number | null {
  let sum = 0;
  for (const debt of liabilities ?? []) {
    if (debt.is_active === false) continue;
    if (!Number.isSafeInteger(debt.balance_cents) || debt.balance_cents < 0) return null;
    if (sum > Number.MAX_SAFE_INTEGER - debt.balance_cents) return null;
    sum += debt.balance_cents;
  }
  return sum;
}

export function cashMinusEnteredDebt(
  balanceCents: number,
  liabilities: LiabilityItem[] | undefined
): number | null {
  const debt = enteredDebtCents(liabilities);
  if (debt === null || !Number.isSafeInteger(balanceCents)) return null;
  const net = balanceCents - debt;
  if (!Number.isSafeInteger(net)) return null;
  return net;
}

export interface PositionCopy {
  lead: string;
  caution: string;
  technicalName: string;
}

/** Format the signed estimate without presenting a gap or a shortfall as spendable cash. */
export function formatCautiousSpend(cents: number, reserveCents: number): string {
  if (cents >= 0) return formatMoney(cents);
  const gap = formatMoney(-cents);
  return reserveCents > 0 ? `None (${gap} below reserve)` : `None (${gap} modeled cash shortfall)`;
}

export function describePosition(input: {
  recordedBalanceCents: number;
  scheduledIncomeCents: number;
  scheduledBillCents: number;
  netAdjustmentCents?: number;
  plannedEndingCents: number;
  windowDays: number;
  safeSpendCents: number | null;
  reserveCents: number;
  quantileNum: number;
  quantileDen: number;
  runs: number;
  isDemo: boolean;
  hasSchedule: boolean;
  hasDebtMinimums?: boolean;
}): PositionCopy {
  const rank = quantilePlainName(input.quantileNum, input.quantileDen);
  const who = input.isDemo
    ? `This sample household has ${formatMoney(input.recordedBalanceCents)} recorded.`
    : `You have ${formatMoney(input.recordedBalanceCents)} recorded.`;
  const bills =
    input.scheduledBillCents > 0
      ? `Known bills${input.hasDebtMinimums ? " and required debt payments" : ""} in the next ${input.windowDays} days total ${formatMoney(input.scheduledBillCents)}.`
      : `No bills are scheduled in the next ${input.windowDays} days.`;
  const income =
    input.scheduledIncomeCents > 0
      ? `Scheduled income in that window is ${formatMoney(input.scheduledIncomeCents)}.`
      : `No paycheck is scheduled in that window.`;
  const adjustments = input.netAdjustmentCents
    ? ` Net balance adjustments total ${formatMoney(input.netAdjustmentCents)}.`
    : "";
  const plan = input.hasSchedule
    ? `If that schedule happens exactly as entered, the balance would be ${formatMoney(input.plannedEndingCents)}.`
    : `With nothing scheduled, this plan leaves the recorded balance unchanged.`;
  const spend =
    input.safeSpendCents === null
      ? ""
      : input.safeSpendCents >= 0
        ? ` The ${input.quantileNum === 1 && input.quantileDen === 10 ? "cautious amount" : `rank ${input.quantileNum}/${input.quantileDen} amount`} you could spend over the ${input.windowDays}-day plan is ${formatMoney(input.safeSpendCents)}.`
        : input.reserveCents > 0
          ? ` In the ${rank} of modeled outcomes, you are short of your reserve by ${formatMoney(-input.safeSpendCents)}, so there is no amount left to spend above the reserve.`
          : ` In the ${rank} of modeled outcomes, the low point is ${formatMoney(input.safeSpendCents)} (below zero), so there is no amount left to spend above the reserve.`;
  let caution = `The amount is the ${rank} of the lowest balances in ${input.runs} modeled futures, minus a reserve of ${formatMoney(input.reserveCents)}. About ${Math.round((input.quantileNum / input.quantileDen) * 100)}% of modeled low points are at or below it; spending it would leave those futures at or below your reserve. It is an estimate from the assumptions in Advanced, not a guarantee and not your bank balance.`;
  if (input.reserveCents === 0 && input.safeSpendCents !== null) {
    caution += ` With no reserve set, it matches that modeled low point.`;
  }
  const technicalName =
    input.quantileNum === 1 && input.quantileDen === 10
      ? "Safe to Spend (P10)"
      : `Safe to spend (nearest-rank ${input.quantileNum}/${input.quantileDen})`;
  return {
    lead: `${who} ${bills} ${income}${adjustments} ${plan}${spend}`,
    caution,
    technicalName,
  };
}

export interface Insight {
  id: string;
  tone: "info" | "attention" | "ok";
  title: string;
  detail: string;
  action?: { label: string; section: Section };
}

export function buildInsights(input: {
  asOf: string;
  isDemo: boolean;
  incomeCount: number;
  paymentCount: number;
  overdueCount: number;
  overdueCents: number;
  overdueEarliest: string | null;
  firstNegativeDate: string | null;
  nextBill: TimelineLike | null;
  nextDebtMinimum?: TimelineLike | null;
  spendingNote: string | null;
  overage: CategoryOverage | null;
  safeSpendCents: number | null;
  reserveCents: number;
  overdraftPpm: number;
  runs: number;
  ledgerMatches: boolean;
}): Insight[] {
  const insights: Insight[] = [];
  if (!input.ledgerMatches) {
    insights.push({
      id: "ledger-mismatch",
      tone: "attention",
      title: "The recorded balance does not match the transactions",
      detail: "No spending advice is based on that balance until the ledger adds up.",
      action: { label: "Review money", section: "money" },
    });
  }
  if (input.overdueCount > 0 && input.overdueEarliest) {
    insights.push({
      id: "overdue",
      tone: "attention",
      title: `${input.overdueCount} past-due ${input.overdueCount === 1 ? "bill" : "bills"} to review`,
      detail: `They total ${formatMoney(input.overdueCents)}, earliest ${relativeDay(input.asOf, input.overdueEarliest)}. Recorded unpaid occurrences are counted today. A one-time bill with no linked bill record stays out until you review its payment status in Bills.`,
      action: { label: "Review bills", section: "bills" },
    });
  }
  if (input.firstNegativeDate) {
    insights.push({
      id: "planned-shortfall",
      tone: "attention",
      title: "The exact schedule goes below zero",
      detail: `If every entered paycheck and bill happens on its date, the balance would be negative on ${relativeDay(input.asOf, input.firstNegativeDate)} (${input.firstNegativeDate}). That is the plan, not a prediction.`,
      action: { label: "See the plan", section: "future" },
    });
  }
  if (input.safeSpendCents !== null && input.safeSpendCents < 0) {
    insights.push({
      id: "no-cautious-spend",
      tone: "attention",
      title: "There is no amount left to spend above the reserve",
      detail: input.reserveCents > 0
        ? `The modeled gap to your reserve is ${formatMoney(-input.safeSpendCents)}. Falling below a reserve does not necessarily mean going below zero.`
        : `The selected modeled low point is ${formatMoney(input.safeSpendCents)}, below zero even without extra spending.`,
      action: { label: "Look at decisions", section: "plan" },
    });
  }
  if (input.nextBill && input.nextBill.amount_cents < 0) {
    insights.push({
      id: "next-bill",
      tone: "info",
      title: `${input.nextBill.name} is due ${relativeDay(input.asOf, input.nextBill.date)}`,
      detail: `${formatMoney(-input.nextBill.amount_cents)} on ${input.nextBill.date}. This bill is already included in the plan. Recording it as paid is a separate step.`,
      action: { label: "See bills", section: "bills" },
    });
  }
  if (input.nextDebtMinimum && input.nextDebtMinimum.amount_cents < 0) {
    insights.push({
      id: "next-debt-minimum",
      tone: "info",
      title: `${input.nextDebtMinimum.name} minimum payment is due ${relativeDay(input.asOf, input.nextDebtMinimum.date)}`,
      detail: `${formatMoney(-input.nextDebtMinimum.amount_cents)} on ${input.nextDebtMinimum.date}, based on the balance and minimum in Plan. It is already included in the plan. Change the debt there, not in Bills.`,
      action: { label: "Review debt", section: "plan" },
    });
  }
  if (input.spendingNote) {
    insights.push({
      id: "spending",
      tone: "info",
      title: "Recorded spending",
      detail: input.spendingNote,
      action: { label: "Open budget", section: "budget" },
    });
  }
  if (input.overage) {
    insights.push({
      id: "over-target",
      tone: "attention",
      title: `${input.overage.category} is over the target you set`,
      detail: `Recorded ${input.overage.category} spending this month is ${formatMoney(input.overage.actualCents)}, which is ${formatMoney(input.overage.overCents)} over your ${formatMoney(input.overage.targetCents)} target.`,
      action: { label: "Adjust the target", section: "budget" },
    });
  }
  if (input.incomeCount === 0) {
    insights.push({
      id: "no-income",
      tone: "info",
      title: "No paycheck is on the schedule",
      detail: "The plan can only use the balance and bills you entered until you add income.",
      action: { label: "Add income", section: "money" },
    });
  }
  if (input.paymentCount === 0) {
    insights.push({
      id: "no-bills",
      tone: "info",
      title: "No bills are on the schedule",
      detail: "Add rent, utilities, or other payments you make regularly so upcoming obligations show up.",
      action: { label: "Add a bill", section: "bills" },
    });
  }
  if (input.safeSpendCents !== null && input.overdraftPpm > 0) {
    insights.push({
      id: "model-shortfall",
      tone: "attention",
      title: "Some modeled futures go negative",
      detail: "Some simulations ran out of cash under these assumptions. That is not a measured real-world probability.",
      action: { label: "See possible futures", section: "future" },
    });
  } else if (input.safeSpendCents !== null && input.runs > 0 && input.safeSpendCents >= 0 && !input.firstNegativeDate) {
    insights.push({
      id: "model-clear",
      tone: "ok",
      title: "None of these modeled futures went negative",
      detail: `That is ${input.runs} modeled ${input.runs === 1 ? "future" : "futures"} under the current assumptions. It is not a guarantee. Income, bills, and surprise expenses only move inside the ranges in Advanced.`,
      action: { label: "Check assumptions", section: "advanced" },
    });
  }
  return insights;
}

/** Straight division of a savings target. Not a forecast and not interest. */
export function evenSetAside(
  targetCents: number,
  months: number
): { perMonthCents: number; remainderCents: number } | null {
  if (!Number.isSafeInteger(targetCents) || targetCents <= 0) return null;
  if (!Number.isInteger(months) || months < 1 || months > 120) return null;
  const perMonthCents = Math.floor(targetCents / months);
  return { perMonthCents, remainderCents: targetCents - perMonthCents * months };
}

/** Keep the estimate visible without turning an uncertain sign into permission. */
export function spendingCaution(outcome: ModelOutcome): string | null {
  const warning = modelCaution(outcome);
  const dependency = outcome.incomeDependency;
  if (!dependency) return warning;
  const pay = dependency.deposits.map(({ name, date }) => `${name} (${formatDateLabel(date)})`).join(", ");
  const bill = `${dependency.obligationName} on ${formatDateLabel(dependency.obligationDate)}`;
  const pending = dependency.deposits.length > 1 ? "are all still pending" : "is still pending";
  const timing = `Wait for pay to clear. If ${pay} ${pending} when you pay ${bill}, cash would fall to ` +
    `${formatMoney(dependency.balanceCents)}, ${formatMoney(dependency.gapCents)} below your ` +
    `${formatMoney(outcome.reserveCents)} reserve. The simulation assumes the entered pay dates.`;
  return warning ? `${timing} ${warning}` : timing;
}

function modelCaution(outcome: ModelOutcome): string | null {
  const reserve = formatMoney(outcome.reserveCents);
  switch (outcome.caution) {
    case "income":
      return null;
    case "schedule": {
      const gap = outcome.reserveCents - outcome.projectedLowCents;
      const position = gap === 0 ? "exactly at" : `${formatMoney(gap)} below`;
      return `The schedule reaches ${formatMoney(outcome.projectedLowCents)} on ${formatDateLabel(outcome.projectedLowDate)}, ${position} your ${reserve} reserve. Hold off on extra spending.`;
    }
    case "sparse":
      return "Too few modeled futures to check this rank. Increase the number under Advanced before relying on this estimate.";
    case "sampling":
      return `Allowing for sampling error, the modeled low could be ${formatMoney(outcome.samplingFloorCents!)} or less against a ${reserve} reserve. Hold off on extra spending. A different sample can change the estimate.`;
    case null: {
      const limit = planningMarginCents(outcome);
      if (limit === null || limit >= outcome.safeSpendCents) return null;
      if (outcome.timingLimitCents === limit) {
        const window = outcome.horizonDays === 1 ? "today" : `in the first ${Math.min(7, outcome.horizonDays)} days`;
        return `Use ${formatMoney(limit)} as your limit before pay clears. This leaves room for your bills if ` +
          `deposits are three days late or no scheduled pay arrives ${window}. The higher model estimate assumes on-time pay.`;
      }
      const schedule = outcome.projectedLowCents - outcome.reserveCents;
      const reason = schedule === limit
        ? `The scheduled low on ${formatDateLabel(outcome.projectedLowDate)} leaves only ${formatMoney(limit)} above your ${reserve} reserve.`
        : `Allowing for sampling error leaves ${formatMoney(limit)} above your ${reserve} reserve.`;
      return `${reason} Use that lower figure for planning. Actual pay and costs may differ.`;
    }
  }
}
