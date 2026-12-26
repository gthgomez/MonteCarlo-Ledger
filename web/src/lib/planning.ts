/** Offline, deterministic planning. Keep the ledger adapter and contract in charge
 * of opening cash, settlement, ordering, rounding, running balances and payoff. */
import { amortize } from "../contract/debt";
import { timelineRows } from "../contract/engine";
import { roundHalfAway, scaleCentsByPercent, toSafeNumber } from "../contract/money";
import { UI_MAX_HORIZON_DAYS } from "./assumptions";
import { addDaysIso, addMonthsClamped, daysBetween, isIsoDate } from "./dates";
import {
  buildScenarioFromLedger,
  ledgerEventSource,
  sortScenarioEvents,
  type LedgerScenarioEvent,
} from "./scenario-builder";
import type { LedgerState, LiabilityItem } from "./types";

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function bounded(n: number, min = 0, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(n) && n >= min && n <= max, `Enter a whole number from ${min} to ${max}.`);
}

export type Context = { state: LedgerState; asOf: string; reserve: number };
export type Stress = {
  days: number;
  upfront: number;
  monthly: number;
  months: number;
  final: number;
  unexpected: number;
  goalMonthly: number;
  job: string | number | null;
  cutPercent: number;
  delayDays: number;
  recovery: string | null;
};

function schedule({ state, asOf, reserve }: Context, days: number) {
  bounded(days, 1, UI_MAX_HORIZON_DAYS);
  bounded(reserve);
  check(isIsoDate(asOf) && isIsoDate(addDaysIso(asOf, days)), "Check the plan dates.");
  check(
    state.payments.length + state.liabilities.length + state.incomes.length <= 100 &&
      state.transactions.length + state.bill_occurrences.length <= 25_000,
    "This plan exceeds the preview size limit.",
  );
  const base = buildScenarioFromLedger(state, asOf, days);
  check(base.events.length <= 5_000, "Too many events. Shorten the window.");
  return base as { events: LedgerScenarioEvent[]; starting_balance_cents: number };
}

function project(context: Context, base: ReturnType<typeof schedule>, events: LedgerScenarioEvent[]) {
  sortScenarioEvents(events);
  const rows = timelineRows({ ...base, events });
  const opening = base.starting_balance_cents;
  const { asOf, reserve } = context;
  const low = rows.reduce((a, b) => (b.balance_after_cents < a.balance_after_cents ? b : a), {
    balance_after_cents: opening,
    date: asOf,
    name: "Opening cash",
  });
  const summary = {
    low: low.balance_after_cents,
    date: low.date,
    cause: low.name,
    belowReserve:
      opening < reserve ? asOf : (rows.find((row) => row.balance_after_cents < reserve)?.date ?? null),
    exhausted: opening <= 0 ? asOf : (rows.find((row) => row.balance_after_cents <= 0)?.date ?? null),
    end: rows.at(-1)?.balance_after_cents ?? opening,
  };
  return { summary, rows };
}

function summarize(context: Context, base: ReturnType<typeof schedule>, events: LedgerScenarioEvent[]) {
  return project(context, base, events).summary;
}

/** Vary only commitment timing. Income changes apply to scheduled checks due
 * before recovery. Recorded transactions stay intact, even on the same date. */
export function compareTiming(context: Context, s: Stress, signal?: AbortSignal) {
  const { asOf } = context;
  bounded(s.days, 32, UI_MAX_HORIZON_DAYS);
  bounded(s.cutPercent, 0, 100);
  bounded(s.delayDays, 0, 365);
  bounded(s.months, 1, 24);
  [s.upfront, s.monthly, s.final, s.unexpected, s.goalMonthly].forEach((n) => bounded(n));
  const end = addDaysIso(asOf, s.days);
  const recovery = s.recovery ?? end;
  check(
    isIsoDate(recovery) && recovery > asOf && recovery <= end,
    "Recovery must follow today and fall within the plan.",
  );
  signal?.throwIfAborted();
  const base = schedule(context, s.days);
  let matches = 0;
  const shocked: LedgerScenarioEvent[] = [];
  for (const event of base.events) {
    const source = ledgerEventSource(event);
    if (
      source?.kind !== "scheduled-income" ||
      event.date >= recovery ||
      (s.job !== null && source.incomeId !== s.job)
    ) {
      shocked.push(event);
      continue;
    }
    matches++;
    const date = addDaysIso(event.date, s.delayDays);
    const amount_cents = toSafeNumber(scaleCentsByPercent(BigInt(event.amount_cents), -BigInt(s.cutPercent)));
    if (amount_cents > 0 && date < end) shocked.push({ ...event, date, amount_cents });
  }
  check(matches > 0 || (!s.cutPercent && !s.delayDays), "No matching payday before recovery.");
  function charge(events: LedgerScenarioEvent[], date: string, cents: number, name: string) {
    if (cents && date < end) events.push({ date, name, amount_cents: -cents, type: "expense" });
  }
  charge(shocked, asOf, s.unexpected, "Unexpected expense");
  for (let i = 0; i < 24; i++) charge(shocked, addMonthsClamped(asOf, i), s.goalMonthly, "Savings goal");
  const choices = [asOf, addDaysIso(asOf, 14), addMonthsClamped(asOf, 1)].map((start) => {
    signal?.throwIfAborted();
    const events = [...shocked];
    charge(events, start, s.upfront, "Upfront cost");
    for (let i = 0; i < s.months; i++) charge(events, addMonthsClamped(start, i), s.monthly, "Monthly cost");
    const finish = addMonthsClamped(start, s.months);
    charge(events, finish, s.final, "Final cost");
    const last = s.final ? finish : s.monthly ? addMonthsClamped(start, s.months - 1) : start;
    return { start, truncated: last >= end, ...summarize(context, base, events) };
  });
  return {
    asOf,
    revision: context.state.updated_at,
    reserve: context.reserve,
    until: addDaysIso(end, -1),
    stress: { ...s },
    opening: base.starting_balance_cents,
    choices,
    baseline: summarize(context, base, [...base.events]),
    shocksOnly: summarize(context, base, shocked),
  };
}
export type Comparison = ReturnType<typeof compareTiming>;

export function compareDebts(asOf: string, debts: LiabilityItem[], extra: number) {
  bounded(extra);
  check(isIsoDate(asOf), "Check the date.");
  const active = debts.filter((d) => d.is_active !== false && d.balance_cents > 0);
  check(active.length <= 50, "Too many debts for this preview.");
  // The contract keys balances in an object. Use internal IDs and stable tie order.
  const ordered = active
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((d, i) => ({ ...d, id: String(i) }));
  return (["minimums", "avalanche", "snowball"] as const).map((strategy) => {
    const result = amortize(
      asOf,
      ordered,
      strategy === "minimums" ? "avalanche" : strategy,
      strategy === "minimums" ? 0 : extra,
    );
    const first = result.schedule.filter((r: { month: number }) => r.month === 1);
    return {
      strategy,
      payoff: result.did_not_converge ? null : (result.payoff_date as string),
      firstPayment: toSafeNumber(
        first.reduce((sum: bigint, r: { payment_cents: number }) => sum + BigInt(r.payment_cents), 0n),
      ),
      interest: result.total_interest_cents as number,
      total: result.total_paid_cents as number,
    };
  });
}

export type Review = {
  date: string;
  lines: { label: string; amount: number }[];
  end: number;
  // Legacy reviews used a savings goal starting on the review date.
  goalAnchor?: string;
  goalMonthly?: number;
};

export function reviewGoal(previous: Review | null) {
  return (
    previous?.goalMonthly ??
    -(previous?.lines.find((line) => line.label === "Savings goal today")?.amount ?? 0)
  );
}

const REVIEW_DAYS = 30;

export function reviewUntil(date: string) {
  return addDaysIso(date, REVIEW_DAYS - 1);
}

export function reviewCadence(previous: Review | null, today: string) {
  if (!previous) return { status: "off", missed: 0 } as const;
  check(isIsoDate(today) && isIsoDate(previous.date), "Check the review dates.");
  const elapsed = daysBetween(previous.date, today);
  check(elapsed >= 0, "The previous review is dated in the future. Check this device’s date.");
  // A single catch-up covers the latest due week. Do not invent past reviews
  // or issue overdue alerts for schedules that no longer overlap.
  const missed = Math.max(0, Math.floor(elapsed / 7) - 1);
  const status = elapsed >= REVIEW_DAYS ? "expired" : elapsed >= 7 ? "due" : "current";
  return { status, missed } as const;
}

export function review(context: Context, goalMonthly: number, previous: Review | null = null): Review {
  bounded(goalMonthly);
  const base = schedule(context, REVIEW_DAYS);
  const lines = new Map<string, bigint>([["Opening cash", BigInt(base.starting_balance_cents)]]);
  const events = [...base.events];
  for (const event of events) {
    const key = `${event.date} · ${ledgerEventSource(event)?.kind} · ${event.name}`;
    lines.set(key, (lines.get(key) ?? 0n) + BigInt(event.amount_cents));
  }
  // Keep the original monthly anchor through short months and missed weeks.
  // Already transferred money belongs in opening cash, never a repeated debit.
  const goalAnchor =
    previous && reviewGoal(previous) > 0 ? (previous.goalAnchor ?? previous.date) : context.asOf;
  check(isIsoDate(goalAnchor) && goalAnchor <= context.asOf, "Check the savings start date.");
  const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  const firstMonth = monthIndex(context.asOf) - monthIndex(goalAnchor);
  for (let i = firstMonth; goalMonthly && i <= firstMonth + 2; i++) {
    const date = addMonthsClamped(goalAnchor, i);
    if (date < context.asOf || date > reviewUntil(context.asOf)) continue;
    lines.set(`${date} · Savings goal`, -BigInt(goalMonthly));
    events.push({ date, amount_cents: -goalMonthly, type: "expense", name: "Savings goal" });
  }
  const result = {
    date: context.asOf,
    goalAnchor,
    goalMonthly,
    lines: Array.from(lines, ([label, amount]) => ({ label, amount: toSafeNumber(amount) })),
    end: summarize(context, base, events).end,
  };
  validateReview(result);
  return result;
}

export function validateReview(value: Review) {
  check(isIsoDate(value.date) && Number.isSafeInteger(value.end), "Check the review date and total.");
  if (value.goalMonthly !== undefined || value.goalAnchor !== undefined) {
    check(
      !!value.goalAnchor &&
        isIsoDate(value.goalAnchor) &&
        value.goalAnchor <= value.date &&
        value.goalMonthly !== undefined,
      "Check the saved savings goal.",
    );
    bounded(value.goalMonthly);
  }
  const seen = new Set<string>();
  let sum = 0n;
  for (const { label, amount } of value.lines) {
    check(!!label && !seen.has(label) && Number.isSafeInteger(amount), "Check the review lines.");
    seen.add(label);
    sum += BigInt(amount);
  }
  check(sum === BigInt(value.end), "Review does not reconcile.");
}

export function changes(previous: Review, next: Review) {
  validateReview(previous);
  validateReview(next);
  const elapsed = daysBetween(previous.date, next.date);
  check(elapsed >= 0, "The previous review is dated in the future. Check this device’s date.");
  const delta = new Map<string, bigint>();
  for (const { label, amount } of previous.lines) {
    // The first file version named goal dates relative to the saved review.
    const key =
      label === "Savings goal today"
        ? `${previous.date} · Savings goal`
        : label === "Savings goal next month"
          ? `${addMonthsClamped(previous.date, 1)} · Savings goal`
          : label;
    delta.set(key, (delta.get(key) ?? 0n) - BigInt(amount));
  }
  for (const { label, amount } of next.lines) delta.set(label, (delta.get(label) ?? 0n) + BigInt(amount));
  const total = BigInt(next.end) - BigInt(previous.end);
  check([...delta.values()].reduce((a, b) => a + b, 0n) === total, "Review does not reconcile.");
  return {
    weeks: Math.floor(elapsed / 7),
    total: toSafeNumber(total),
    lines: Array.from(delta, ([label, amount]) => ({ label, amount: toSafeNumber(amount) })).filter(
      (line) => line.amount,
    ),
  };
}

/** Pro offline research only. Flat nominal incomes cease at retirement, with
 * expenses indexed each anniversary and returns on positive opening assets.
 * Negative values denote unmet needs. No taxes, borrowing costs or benefits. */
export function householdResearch(plan: {
  household: string;
  opening: number;
  years: number;
  inflationBps: number;
  returnBps: number;
  monthlyCosts: number;
  jobs: { household: string; monthly: number; workMonths: number }[];
}) {
  check(!!plan.household && plan.jobs.length <= 20, "Check household and job count.");
  bounded(plan.opening);
  bounded(plan.monthlyCosts);
  bounded(plan.years, 1, 10);
  bounded(plan.inflationBps, -10000, 10000);
  bounded(plan.returnBps, -10000, 10000);
  for (const job of plan.jobs) {
    check(job.household === plan.household, "Different household.");
    bounded(job.monthly);
    bounded(job.workMonths, 0, 120);
  }
  let assets = BigInt(plan.opening);
  let expenses = BigInt(plan.monthlyCosts);
  const annual = [];
  for (let month = 0; month < plan.years * 12; month++) {
    if (month && month % 12 === 0) expenses += roundHalfAway(expenses * BigInt(plan.inflationBps), 10000n);
    if (assets > 0) assets += roundHalfAway(assets * BigInt(plan.returnBps), 120000n);
    for (const job of plan.jobs) if (month < job.workMonths) assets += BigInt(job.monthly);
    assets -= expenses;
    if (month % 12 === 11) annual.push(toSafeNumber(assets));
  }
  return annual;
}

/** Shared by Home's live comparison and the saved decision summaries. Only
 * the first scheduled payday group moves. Posted transactions never do. */
export function purchaseSchedule(context: Context, cents: number, horizon = 90) {
  bounded(cents, 1);
  const base = schedule(context, horizon);
  const until = addDaysIso(context.asOf, horizon - 1);
  const scheduled = (e: LedgerScenarioEvent) =>
    ledgerEventSource(e)?.kind === "scheduled-income" && e.amount_cents > 0;
  // The ledger adapter already emits events in chronological order.
  const payday = base.events.find(scheduled)?.date ?? null;
  const delayed = payday && addDaysIso(payday, 3);
  const delayedPayday = delayed && isIsoDate(delayed) ? delayed : null;
  function option(date: string | null, late: boolean) {
    if (date === null || !isIsoDate(date) || date < context.asOf || date > until) return null;
    const events: LedgerScenarioEvent[] = [];
    for (const e of base.events) {
      if (late && e.date === payday && scheduled(e)) {
        if (delayedPayday && delayedPayday <= until) events.push({ ...e, date: delayedPayday });
      } else events.push(e);
    }
    const purchase: LedgerScenarioEvent = { name: "Purchase", date, type: "expense", amount_cents: -cents };
    events.push(purchase);
    const { summary, rows } = project(context, base, events);
    // All events are materialized and sorted in place in contract order.
    // Identify the injected expense by object identity, even with duplicate names.
    return { summary: { start: date, ...summary }, rows, purchaseIndex: events.indexOf(purchase) };
  }
  function pendingWeek() {
    const weekEnd = addDaysIso(context.asOf, 6);
    if (!payday || payday > weekEnd) return null;
    return {
      start: context.asOf,
      ...summarize(context, base, [
        ...base.events.filter(e => e.date <= weekEnd && !scheduled(e)),
        { name: "Purchase", date: context.asOf, type: "expense", amount_cents: -cents },
      ]),
    };
  }
  return { opening: base.starting_balance_cents, until, payday, delayedPayday, option, pendingWeek };
}

/** Persist only decision summaries, never individual ledger rows. */
export function purchaseChoices(context: Context, cents: number) {
  const { until, payday, delayedPayday, option, pendingWeek } = purchaseSchedule(context, cents);
  return {
    pendingWeek: pendingWeek(),
    asOf: context.asOf, until, cents, reserve: context.reserve, revision: context.state.updated_at,
    now: option(context.asOf, false)!.summary,
    after: option(payday, false)?.summary ?? null,
    nextMonth: option(addMonthsClamped(context.asOf, 1), false)!.summary,
    beforeLatePay: option(payday, true)?.summary ?? null,
    waitForLatePay: option(delayedPayday, true)?.summary ?? null,
  };
}

export function reviewDifferences(previous: Review, current: Review) {
  const delta = changes(previous, current);
  const until = reviewUntil(previous.date);
  return { ...delta, lines: delta.lines.map(line => {
    const day = line.label.slice(0, 10);
    const group = !isIsoDate(day) ? "Opening balance" :
      day < current.date ? "Left window" : day > until ? "Entered window" : "Schedule change";
    return { ...line, group };
  }) };
}
