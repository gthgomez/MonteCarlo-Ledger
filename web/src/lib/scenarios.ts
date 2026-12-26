import {
  expand, runScenarioWithFixedEvents, sortEvents, timelineRows, type TimelineRow, type DrawSlot,
} from "../contract/engine";
import { ContractError, toSafeNumber } from "../contract/money";
import { Assumptions, assumptionError, toSimulationConfig } from "./assumptions";
import { addDaysIso, isIsoDate } from "./dates";
import {
  buildScenarioFromLedger,
  debtMinimumsFromEvents,
  fixedEventOrders,
  ledgerEventSource,
  sortScenarioEvents,
  type LedgerEventSource,
  type LedgerScenarioEvent,
  type ProjectedDebtMinimum,
} from "./scenario-builder";
import { LedgerState } from "./types";

export interface IncomeDependency {
  deposits: { name: string; date: string }[];
  obligationName: string;
  obligationDate: string;
  balanceCents: number;
  gapCents: number;
}

export interface ModelOutcome {
  safeSpendCents: number;
  samplingFloorCents: number | null;
  caution: "schedule" | "sampling" | "sparse" | "income" | null;
  incomeDependency?: IncomeDependency;
  timingLimitCents?: number;
  overdraftPpm: number;
  belowReservePpm: number;
  minimumBalanceP10Cents: number;
  minimumBalanceP50Cents: number;
  minimumBalanceP90Cents: number;
  endingBalanceP10Cents: number;
  endingBalanceP50Cents: number;
  endingBalanceP90Cents: number;
  projectedLowCents: number;
  projectedLowDate: string;
  endingBalanceCents: number;
  firstNegativeDate: string | null;
  reserveCents: number;
  quantileNum: number;
  quantileDen: number;
  runs: number;
  seed: number;
  horizonDays: number;
  startingBalanceCents: number;
  scenarioId: string;
  contractVersion: string;
}

/** The raw contract point estimate is retained for diagnostics, not always actionable. */
export function spendEstimateCents(outcome: ModelOutcome): number | null {
  if (outcome.incomeDependency || outcome.samplingFloorCents === null) return null;
  return outcome.caution && outcome.safeSpendCents >= 0 ? null : outcome.safeSpendCents;
}

/** Use the least headroom supported by the schedule, pay timing stress, point
 * estimate and sampling bound. The contract point estimate already deducts the
 * reserve. Avoid unsafe integer differences at the edge of the money domain. */
export function planningMarginCents(outcome: ModelOutcome): number | null {
  if (outcome.incomeDependency || outcome.samplingFloorCents === null) return null;
  const margin = Math.min(
    outcome.safeSpendCents,
    outcome.timingLimitCents ?? outcome.safeSpendCents,
    outcome.projectedLowCents - outcome.reserveCents,
    outcome.samplingFloorCents - outcome.reserveCents,
  );
  return Number.isSafeInteger(margin) ? margin : null;
}

export interface EvaluatedTimelineRow extends TimelineRow {
  source?: LedgerEventSource;
}

export type EvalResult =
  | { status: "ok"; outcome: ModelOutcome; rows: EvaluatedTimelineRow[]; debtMinimums: ProjectedDebtMinimum[] }
  | { status: "error"; code: string; message: string };

function fail(code: string, message: string): EvalResult {
  return { status: "error", code, message };
}

function fromThrown(err: unknown): EvalResult {
  const code = err instanceof ContractError ? err.code : "UNKNOWN_ERROR";
  const message = err instanceof Error ? err.message : String(err);
  return fail(code, message);
}

// The two-sided 95% DKW band bounds sampling error in the simulated CDF,
// assuming independent paths. It cannot bound errors in the financial model.
// Keep the raw contract estimate, including negative amounts, for comparison.
export function samplingFloor(sortedLows: readonly number[], quantile: number): number | null {
  const n = sortedLows.length;
  if (n < 30) return null;
  const rank = Math.ceil(n * (quantile - Math.sqrt(Math.log(40) / (2 * n))));
  return rank > 0 ? sortedLows[rank - 1] : null;
}

function outcomeFrom(
  raw: any, assumptions: Assumptions, scenario: any, samplingFloorCents: number | null, belowReservePpm: number
): ModelOutcome {
  return {
    safeSpendCents: raw.risk.safe_to_spend_cents,
    samplingFloorCents,
    caution: raw.forecast.minimum_balance_cents <= assumptions.reserveCents ? "schedule"
      : samplingFloorCents === null ? "sparse"
      : samplingFloorCents <= assumptions.reserveCents ? "sampling"
      : null,
    overdraftPpm: raw.risk.negative_balance_probability_ppm,
    belowReservePpm,
    minimumBalanceP10Cents: raw.risk.minimum_balance_p10_cents,
    minimumBalanceP50Cents: raw.risk.minimum_balance_p50_cents,
    minimumBalanceP90Cents: raw.risk.minimum_balance_p90_cents,
    endingBalanceP10Cents: raw.risk.ending_balance_p10_cents,
    endingBalanceP50Cents: raw.risk.ending_balance_p50_cents,
    endingBalanceP90Cents: raw.risk.ending_balance_p90_cents,
    projectedLowCents: raw.forecast.minimum_balance_cents,
    projectedLowDate: raw.forecast.minimum_balance_date,
    endingBalanceCents: raw.forecast.ending_balance_cents,
    firstNegativeDate: raw.forecast.first_negative_date,
    reserveCents: assumptions.reserveCents,
    quantileNum: assumptions.quantileNum,
    quantileDen: assumptions.quantileDen,
    runs: assumptions.runs,
    seed: assumptions.seed,
    horizonDays: assumptions.horizonDays,
    startingBalanceCents: scenario.starting_balance_cents,
    scenarioId: String(scenario.scenario_id ?? ""),
    contractVersion: raw.contract_version,
  };
}

function isScheduledPay(event: LedgerScenarioEvent): boolean {
  return ledgerEventSource(event)?.kind === "scheduled-income";
}

// Two deterministic stress tests, never a prediction about actual posting.
// Use canonical order and checked balances, including fixed purchases, linked
// bills, adjustments and recorded deposits. No extra simulation or draw changes.
function checkPayTiming(
  scenario: { events: LedgerScenarioEvent[]; as_of: string; horizon_days: number },
  outcome: ModelOutcome,
  scheduledRows: readonly TimelineRow[],
): void {
  if (outcome.startingBalanceCents < outcome.reserveCents || !scenario.events.some(isScheduledPay)) return;
  const week = Math.min(7, scenario.horizon_days);
  // No scheduled income received by each obligation in the first week.
  const missingRows = timelineRows({
    ...scenario, horizon_days: week, events: scenario.events.filter(event => !isScheduledPay(event)),
  });

  // Across the full plan, move each unposted deposit three calendar days.
  // If both stresses affect the same debit prefer the narrower delay case.
  const delayed = scenario.events.map(event => isScheduledPay(event)
    ? { ...event, date: addDaysIso(event.date, 3) } : event);
  const lateRows = timelineRows({ ...scenario, events: delayed });
  // Moving only income preserves the debit sequence, even for tied dates
  // and labels. A later scheduled breach must not mask a nearer dependency.
  function firstBreach(rows: readonly TimelineRow[]) {
    let debit = 0;
    for (const row of rows) {
      if (row.amount_cents >= 0) continue;
      debit++;
      if (row.balance_after_cents < outcome.reserveCents) return { debit, row };
    }
  }
  const missing = firstBreach(missingRows);
  const late = firstBreach(lateRows);
  const stress = missing && (!late || missing.debit < late.debit) ? missing : late;
  const scheduled = firstBreach(scheduledRows);
  if (scheduled && (!stress || stress.debit >= scheduled.debit)) return;
  const row = stress?.row;
  if (!row) {
    // A funded plan need not imply that the full model estimate is available
    // before pay. Keep its raw P10 and limit only the actionable planning room.
    const margin = planningMarginCents(outcome);
    if (margin === null || margin <= 0) return;
    let low = outcome.projectedLowCents;
    for (const rows of [missingRows, lateRows]) {
      for (const event of rows) low = Math.min(low, event.balance_after_cents);
    }
    if (low - outcome.reserveCents < margin) outcome.timingLimitCents = low - outcome.reserveCents;
    return;
  }
  const deposits = scenario.events
    .filter((event, i) => isScheduledPay(event) && event.date <= row.date &&
      (stress === missing || delayed[i].date > row.date))
    .map(({ name, date }) => ({ name, date }));
  outcome.caution ??= "income";
  outcome.incomeDependency = {
    deposits,
    obligationName: row.name,
    obligationDate: row.date,
    balanceCents: row.balance_after_cents,
    gapCents: toSafeNumber(BigInt(outcome.reserveCents) - BigInt(row.balance_after_cents)),
  };
}

function runBuilt(
  scenario: any,
  assumptions: Assumptions,
  fixedOrders?: ReadonlySet<number>,
  slots?: readonly DrawSlot[]
): EvalResult {
  try {
    // A schedule with no possible random variation has an exact model low,
    // even for one path. Never infer this from a small sample of equal lows.
    const canVary = (assumptions.surpriseProbabilityPpm > 0 && assumptions.surpriseAmountMax > 0 &&
      assumptions.surpriseIntervalDays <= assumptions.horizonDays) ||
      scenario.events.some((event: LedgerScenarioEvent, index: number) =>
        !fixedOrders?.has(index) && (
          (event.type === "income" && assumptions.incomeVariationMin !== assumptions.incomeVariationMax) ||
          (event.type === "expense" && assumptions.expenseVariationMin !== assumptions.expenseVariationMax)
        ));
    let floor: number | null = null;
    let belowReservePpm = 0;
    const raw = runScenarioWithFixedEvents(scenario, fixedOrders ?? new Set(), (minimums) => {
      const breaches = minimums.findIndex(low => low >= assumptions.reserveCents);
      belowReservePpm = breaches < 0 ? 1_000_000 : Math.round(breaches * 1_000_000 / minimums.length);
      floor = canVary ? samplingFloor(minimums, assumptions.quantileNum / assumptions.quantileDen) : minimums[0];
    }, slots);
    if (!raw.risk || !raw.forecast) {
      return fail("UNKNOWN_ERROR", "The engine returned a result without a forecast.");
    }
    // Engine order identifies each explicit event even when its displayed values
    // are identical to those of another source, or a what-if changes its date.
    const orderedEvents: LedgerScenarioEvent[] = sortEvents(expand(scenario).events)
      .map(({ order }) => scenario.events[order]);
    const rows = timelineRows(scenario).map((row, index): EvaluatedTimelineRow => {
      const source = ledgerEventSource(orderedEvents[index]);
      return source ? { ...row, source } : row;
    });
    const outcome = outcomeFrom(raw, assumptions, scenario, floor, belowReservePpm);
    checkPayTiming(scenario, outcome, rows);
    return {
      status: "ok",
      outcome,
      rows,
      debtMinimums: debtMinimumsFromEvents(orderedEvents),
    };
  } catch (err) {
    return fromThrown(err);
  }
}

export function evaluateLedger(state: LedgerState, asOf: string, assumptions: Assumptions): EvalResult {
  const problem = assumptionError(assumptions);
  if (problem) return fail("INVALID_ASSUMPTIONS", problem);
  if (!isIsoDate(asOf)) return fail("INVALID_DATE", asOf);
  try {
    const scenario = buildScenarioFromLedger(
      state,
      asOf,
      assumptions.horizonDays,
      toSimulationConfig(assumptions)
    );
    return runBuilt(scenario, assumptions);
  } catch (err) {
    return fromThrown(err);
  }
}

export function evaluatePurchase(
  state: LedgerState,
  asOf: string,
  assumptions: Assumptions,
  amountCents: number,
  date: string
): EvalResult {
  return evaluateDatedOutflow(state, asOf, assumptions, amountCents, date, "Simulated Purchase");
}

/** Adds just the proposed cash outflow. It does not rewrite a liability or its future minimums. */
export function evaluateExtraDebtPayment(
  state: LedgerState,
  asOf: string,
  assumptions: Assumptions,
  amountCents: number,
  date: string
): EvalResult {
  return evaluateDatedOutflow(state, asOf, assumptions, amountCents, date, "Extra debt payment");
}

function evaluateDatedOutflow(
  state: LedgerState,
  asOf: string,
  assumptions: Assumptions,
  amountCents: number,
  date: string,
  name: string
): EvalResult {
  const problem = assumptionError(assumptions);
  if (problem) return fail("INVALID_ASSUMPTIONS", problem);
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return fail("INVALID_AMOUNT", "The amount must be positive integer cents.");
  }
  if (!isIsoDate(asOf)) return fail("INVALID_DATE", asOf);
  if (!isIsoDate(date)) return fail("INVALID_DATE", date);
  const windowEnd = addDaysIso(asOf, assumptions.horizonDays);
  if (date < asOf || date >= windowEnd) {
    return fail("EVENT_OUT_OF_HORIZON", "The date is outside the plan window.");
  }
  try {
    const scenario = buildScenarioFromLedger(
      state,
      asOf,
      assumptions.horizonDays,
      toSimulationConfig(assumptions)
    );
    const fixedEvent = {
      date,
      amount_cents: -amountCents,
      type: "expense",
      name,
    };
    scenario.events.push(fixedEvent);
    sortScenarioEvents(scenario.events);
    // A hypothetical amount is the decision variable. Varying it (or letting
    // it consume a bill draw) would change the question being asked.
    return runBuilt(scenario, assumptions, new Set([scenario.events.indexOf(fixedEvent)]));
  } catch (err) {
    return fromThrown(err);
  }
}

export function evaluateIncomeDelay(
  state: LedgerState,
  asOf: string,
  assumptions: Assumptions,
  delayDays: number
): EvalResult {
  const problem = assumptionError(assumptions);
  if (problem) return fail("INVALID_ASSUMPTIONS", problem);
  if (!Number.isInteger(delayDays) || delayDays <= 0) {
    return fail("INVALID_HORIZON", "Delay must be a positive number of days.");
  }
  try {
    const scenario = buildScenarioFromLedger(
      state,
      asOf,
      assumptions.horizonDays,
      toSimulationConfig(assumptions)
    );
    const events: LedgerScenarioEvent[] = scenario.events;
    // Even when a posted deposit has the same date and amount, assign
    // the first tied draw to scheduled pay, regardless of either label.
    sortScenarioEvents(events, (event) => {
      const source = ledgerEventSource(event);
      if (source?.kind === "scheduled-income") return `0:${source.incomeId}`;
      return "1";
    });
    const target = events.find(isScheduledPay);
    if (!target) {
      return fail("NO_INCOME", "No paycheck is scheduled in this window.");
    }
    // The freshly built scenario is already in chronological order. Preserve
    // input order as the engine's same-day tiebreaker after changing its date.
    target.date = addDaysIso(target.date, delayDays);
    const end = addDaysIso(asOf, assumptions.horizonDays);
    const slots = events.map((event, index) => event.date >= end ? "income" as const : index);
    return runBuilt(scenario, assumptions, undefined, slots);
  } catch (err) {
    return fromThrown(err);
  }
}

export function evaluateBillAmount(
  state: LedgerState,
  asOf: string,
  assumptions: Assumptions,
  paymentId: string,
  amountCents: number
): EvalResult {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return fail("INVALID_AMOUNT", "Bill amount must be positive integer cents.");
  }
  const next = JSON.parse(JSON.stringify(state)) as LedgerState;
  const payment = next.payments.find((item) => String(item.id) === paymentId);
  if (!payment) return fail("PAYMENT_NOT_FOUND", paymentId);
  const problem = assumptionError(assumptions);
  if (problem) return fail("INVALID_ASSUMPTIONS", problem);
  if (!isIsoDate(asOf)) return fail("INVALID_DATE", asOf);
  payment.amount_cents = amountCents;
  try {
    const baseline = buildScenarioFromLedger(state, asOf, assumptions.horizonDays);
    const scenario = buildScenarioFromLedger(next, asOf, assumptions.horizonDays, toSimulationConfig(assumptions));
    // A changed amount can reorder bills, remove a linked minimum, or add
    // one. Match by source and original slot instead of post-edit position.
    const key = (event: LedgerScenarioEvent) => {
      const source = ledgerEventSource(event);
      return JSON.stringify([event.date, source?.kind === "debt-minimum"
        ? ["debt", source.minimum.liability_id] : source]);
    };
    sortScenarioEvents(baseline.events, key);
    const indices = new Map<string, number[]>();
    const events: LedgerScenarioEvent[] = scenario.events;
    for (let i = events.length - 1; i >= 0; i--) {
      const id = key(events[i]);
      const queue = indices.get(id) ?? [];
      queue.push(i);
      indices.set(id, queue);
    }
    const slots = baseline.events.map((event: LedgerScenarioEvent) => indices.get(key(event))?.pop() ?? event.type);
    return runBuilt(scenario, assumptions, undefined, slots);
  } catch (err) {
    return fromThrown(err);
  }
}

/**
 * Models money leaving the account on a monthly due day.
 * It does not create a separate savings balance.
 */
export function evaluateMonthlySetAside(
  state: LedgerState,
  asOf: string,
  assumptions: Assumptions,
  amountCents: number
): EvalResult {
  const problem = assumptionError(assumptions);
  if (problem) return fail("INVALID_ASSUMPTIONS", problem);
  if (!isIsoDate(asOf)) return fail("INVALID_DATE", asOf);
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return fail("INVALID_AMOUNT", "The amount set aside must be positive integer cents.");
  }
  const next = JSON.parse(JSON.stringify(state)) as LedgerState;
  const dueDay = Number(asOf.split("-")[2]);
  const existingIds = new Set(next.payments.map(payment => String(payment.id)));
  let hypotheticalId = "hypothetical-set-aside";
  for (let i = 1; existingIds.has(hypotheticalId); i++) hypotheticalId = `hypothetical-set-aside-${i}`;
  next.payments = [
    ...next.payments,
    {
      id: hypotheticalId,
      name: "Amount set aside",
      amount_cents: amountCents,
      due_day: dueDay,
      recurrence: "Monthly",
      is_auto_withdraw: false,
    },
  ];
  try {
    const scenario = buildScenarioFromLedger(
      next,
      asOf,
      assumptions.horizonDays,
      toSimulationConfig(assumptions),
      { fixedPaymentIds: new Set([hypotheticalId]) }
    );
    return runBuilt(scenario, assumptions, fixedEventOrders(scenario));
  } catch (err) {
    return fromThrown(err);
  }
}
