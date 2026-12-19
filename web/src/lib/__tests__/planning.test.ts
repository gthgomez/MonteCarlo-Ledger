import assert from "node:assert/strict";
import test from "node:test";
import {
  changes,
  compareDebts,
  compareTiming,
  householdResearch,
  review,
  reviewCadence,
  reviewUntil,
  reviewGoal,
  type Context,
  type Stress,
} from "../planning";
import { loadArchive, readArchive, stale, writeArchive } from "../planning-archive";
import { DEFAULT_ASSUMPTIONS } from "../assumptions";
import { evaluateLedger } from "../scenarios";
import { SAMPLE_LEDGER_STATE } from "../types";

const asOf = "2028-01-31";
const context: Context = {
  asOf,
  reserve: 25000,
  state: {
    ...SAMPLE_LEDGER_STATE,
    transactions: [],
    current_balance_cents: 50000,
    payments: [
      { id: "rent", name: "Rent", recurrence: "One-time", amount_cents: 30000, due_date: "2028-02-01" },
    ],
    bill_occurrences: [],
    incomes: [],
    liabilities: [],
  },
};
const purchase: Stress = {
  days: 90,
  upfront: 65000,
  monthly: 0,
  months: 1,
  final: 0,
  unexpected: 0,
  goalMonthly: 0,
  job: null,
  cutPercent: 0,
  delayDays: 0,
  recovery: null,
};

test("compare now, in two weeks and on leap day against a single immutable plan", () => {
  const before = structuredClone(context);
  const result = compareTiming(context, purchase);
  assert.deepEqual(context, before);
  assert.deepEqual(result.baseline, result.shocksOnly);
  assert.equal(result.baseline.low, 20000);
  assert.equal(result.baseline.belowReserve, "2028-02-01");
  assert.equal(result.baseline.exhausted, null);
  assert.deepEqual(
    result.choices.map((c) => c.exhausted),
    [asOf, "2028-02-14", "2028-02-29"],
  );
  assert.deepEqual(
    result.choices.map((c) => c.low),
    [-45000, -45000, -45000],
  );
});

test("rent increase stops at cancellation and final cost counted once, including month end", () => {
  const result = compareTiming(context, { ...purchase, upfront: 0, monthly: 10000, months: 2, final: 1000 });
  assert.equal(result.choices[0].date, "2028-03-31");
  assert.equal(result.choices[0].end, -1000);
  assert.equal(result.choices[0].exhausted, "2028-02-29");
  assert.equal(result.choices[0].truncated, false);
  const short = compareTiming(context, { ...purchase, days: 32, months: 2, final: 1000 });
  assert.ok(short.choices.every((c) => c.truncated && c.end === -45000));
});

test("one job cut and delayed, other unaffected, recovery excludes its day", () => {
  const jobs = ["A", "B"].map((id) => ({
    id,
    name: "Pay",
    amount_cents: 10001,
    frequency: "Weekly" as const,
    last_payday: "2028-01-24",
    next_payday: asOf,
  }));
  const household = { ...context, state: { ...context.state, incomes: jobs } };
  const impact = compareTiming(household, {
    ...purchase,
    days: 35,
    job: "A",
    cutPercent: 50,
    recovery: "2028-02-07",
    delayDays: 1,
    unexpected: 5000,
    goalMonthly: 1000,
  });
  assert.equal(impact.shocksOnly.end, 20000 + 9 * 10001 + 5001 - 5000 - 2000);
  assert.equal(impact.choices[0].end, impact.shocksOnly.end - 65000);
  const lost = compareTiming(household, { ...purchase, days: 35, job: "A", cutPercent: 100 });
  assert.equal(lost.shocksOnly.end, 20000 + 5 * 10001);
  const late = compareTiming(household, { ...purchase, days: 35, delayDays: 35 });
  assert.equal(late.shocksOnly.end, 20000);
  assert.throws(() => compareTiming(context, { ...purchase, cutPercent: 5 }), /payday/);
});

test("reject malformed inputs, enforce run limits and abort", () => {
  for (const changed of [
    { days: 731 },
    { days: 31 },
    { cutPercent: 101 },
    { monthly: -1 },
    { recovery: "2028-02-30" },
    { upfront: Number.MAX_SAFE_INTEGER + 1 },
    { delayDays: 1.5 },
  ]) {
    assert.throws(() => compareTiming(context, { ...purchase, ...changed }));
  }
  assert.throws(() => compareTiming(context, purchase, AbortSignal.abort()), /abort/i);
  assert.throws(
    () =>
      compareTiming(
        { ...context, state: { ...context.state, payments: Array(101).fill(context.state.payments[0]) } },
        purchase,
      ),
    /size/,
  );
  const long = compareTiming(context, { ...purchase, days: 730 });
  assert.equal(long.until, "2030-01-29");
});

test("monthly interest, payment liquidity, zero APR and unresolved balances", () => {
  const card = {
    id: "A",
    name: "Card",
    balance_cents: 10000,
    apr_basis_points: 1200,
    min_payment_cents: 5100,
  };
  const loan = { ...card, id: "B", balance_cents: 5000, apr_basis_points: 0, min_payment_cents: 2500 };
  const [minimums, avalanche, snowball] = compareDebts(asOf, [card, loan], 2500);
  // Month 1 card interest $1.00 leaves $50, or $25 with the extra payment.
  assert.deepEqual(minimums, {
    strategy: "minimums",
    firstPayment: 7600,
    payoff: "2028-03-31",
    interest: 150,
    total: 15150,
  });
  assert.equal(avalanche.interest, 125);
  assert.equal(snowball.interest, 150);
  assert.equal(snowball.firstPayment, 10100);
  assert.equal(compareDebts(asOf, [loan], 0)[0].interest, 0);
  assert.equal(compareDebts(asOf, [{ ...card, min_payment_cents: 100 }], 0)[0].payoff, null);
});

test("archive restarts, stale revisions, corrupted data and failed writes", () => {
  let raw: string | null = null;
  const store = {
    getItem: () => raw,
    setItem: (_key: string, value: string) => {
      raw = value;
    },
  };
  const snapshot = { name: "Laptop", jobLabel: "All jobs", comparison: compareTiming(context, purchase) };
  const value = { saved: [snapshot], review: review(context, 1000) };
  writeArchive(store, null, value);
  assert.deepEqual(loadArchive(store).value, value);
  assert.throws(() => writeArchive(store, null, { saved: [], review: null }), /changed/);
  assert.throws(() => readArchive('{"saved":[{}]}'));
  assert.throws(
    () =>
      writeArchive(
        {
          ...store,
          setItem: () => {
            throw Error("quota");
          },
        },
        raw,
        value,
      ),
    /quota/,
  );
  assert.equal(stale(context, snapshot), false);
  assert.equal(stale({ ...context, reserve: 20000 }, snapshot), true);
  assert.equal(stale({ ...context, state: { ...context.state, updated_at: "changed" } }, snapshot), true);
});

test("weekly differences reconcile through missed reviews, including rolling window", () => {
  const prior = review(context, 1000);
  assert.deepEqual(changes(prior, prior), { weeks: 0, total: 0, lines: [] });
  // Jan 31 and Feb 29 both in first window, Feb 14 and Mar 14 both in next.
  const next = review({ ...context, asOf: "2028-02-14" }, 3000);
  const delta = changes(prior, next);
  assert.equal(delta.weeks, 2);
  assert.equal(delta.total, 26000);
  assert.equal(
    delta.lines.reduce((a, b) => a + b.amount, 0),
    26000,
  );
  assert.throws(() => changes(next, prior));
  assert.throws(() => changes(prior, { ...next, end: 1 }));
});

test("research isolates households and stops wages at retirement", () => {
  const plan = {
    household: "A",
    opening: 10000,
    years: 10,
    inflationBps: 0,
    returnBps: 0,
    monthlyCosts: 100,
    jobs: [
      { household: "A", monthly: 200, workMonths: 12 },
      { household: "A", monthly: 50, workMonths: 120 },
    ],
  };
  const annual = householdResearch(plan);
  assert.equal(annual.length, 10);
  assert.equal(annual[0], 11800);
  assert.equal(annual[9], 6400);
  assert.equal(householdResearch({ ...plan, inflationBps: 1000 })[1], 11080);
  assert.throws(() => householdResearch({ ...plan, household: "B" }));
  assert.throws(() => householdResearch({ ...plan, years: 11 }));
});

test("730-day deterministic schedule agrees with zero-variance simulation across run counts", () => {
  const household = { ...context, state: SAMPLE_LEDGER_STATE };
  const empty = compareTiming(household, { ...purchase, days: 730, upfront: 0 });
  for (const runs of [1, 100]) {
    const base = evaluateLedger(household.state, asOf, {
      ...DEFAULT_ASSUMPTIONS,
      runs,
      horizonDays: 730,
      reserveCents: context.reserve,
      surpriseProbabilityPpm: 0,
      incomeVariationMin: 0,
      incomeVariationMax: 0,
    });
    assert.ok(base.status === "ok");
    for (const row of empty.choices) {
      assert.equal(row.low, base.outcome.minimumBalanceP10Cents);
      assert.equal(row.low, base.outcome.projectedLowCents);
      assert.equal(row.date, base.outcome.projectedLowDate);
    }
  }
});

test("weekly reminder catches up once and suppresses expired or opted-out reminders", () => {
  const prior = review(context, 0);
  assert.deepEqual(reviewCadence(null, asOf), { status: "off", missed: 0 });
  assert.deepEqual(reviewCadence(prior, "2028-02-06"), { status: "current", missed: 0 });
  assert.deepEqual(reviewCadence(prior, "2028-02-07"), { status: "due", missed: 0 });
  assert.deepEqual(reviewCadence(prior, "2028-02-14"), { status: "due", missed: 1 });
  assert.deepEqual(reviewCadence(prior, "2028-02-29"), { status: "due", missed: 3 });
  assert.deepEqual(reviewCadence(prior, "2028-03-01"), { status: "expired", missed: 3 });
  assert.throws(() => reviewCadence(prior, "2028-01-30"), /future/);
  assert.throws(() => reviewCadence(prior, "2028-02-31"), /dates/);
});

test("review goals retain Jan 31 through leap day and skip elapsed transfers", () => {
  const prior = review(context, 1000);
  assert.equal(prior.end, 18000);
  assert.equal(reviewUntil(asOf), "2028-02-29");
  const mid = review({ ...context, asOf: "2028-02-14" }, 1000, prior);
  assert.equal(mid.end, 49000);
  assert.deepEqual(
    mid.lines.filter((row) => row.label.includes("Savings")),
    [{ label: "2028-02-29 · Savings goal", amount: -1000 }],
  );
  const march = review({ ...context, asOf: "2028-03-01" }, 1000, mid);
  assert.equal(march.end, 50000); // March 31 is the first excluded day.
  assert.equal(reviewGoal(march), 1000);
  const after = review({ ...context, asOf: "2028-03-02" }, 1000, march);
  assert.equal(after.end, 49000);
  assert.ok(after.lines.some((row) => row.label.startsWith("2028-03-31")));
});

test("unchanged overlapping forecast reconciles, independent errors and duplicate labels fail", () => {
  const household = {
    ...context,
    state: {
      ...context.state,
      payments: [{ ...context.state.payments[0], due_date: "2028-02-20" }],
      incomes: [
        {
          name: "Pay",
          id: "pay",
          frequency: "One-time" as const,
          next_payday: "2028-02-15",
          last_payday: "2028-01-15",
          amount_cents: 10000,
        },
      ],
    },
  };
  const prior = review(household, 1000);
  const next = review({ ...household, asOf: "2028-02-07" }, 1000, prior);
  assert.equal(next.end, 29000); // $500 + $100 - $300 - $10
  assert.deepEqual(changes(next, review({ ...household, asOf: "2028-02-14" }, 1000, next)), {
    weeks: 1,
    total: 0,
    lines: [],
  });
  const changed = review(
    {
      ...household,
      asOf: "2028-02-07",
      state: {
        ...household.state,
        payments: [{ ...household.state.payments[0], amount_cents: 32000 }],
        incomes: [{ ...household.state.incomes[0], amount_cents: 8000 }],
      },
    },
    2000,
    next,
  );
  assert.equal(changed.end, 24000);
  assert.equal(changes(next, changed).total, -5000);
  assert.deepEqual(
    changes(next, changed)
      .lines.map((row) => row.amount)
      .sort(),
    [-1000, -2000, -2000],
  );
  assert.throws(() => changes({ ...next, end: 1 }, { ...next, end: 1 }), /reconcile/);
  assert.throws(
    () =>
      readArchive(
        JSON.stringify({
          saved: [],
          review: { ...next, lines: [...next.lines, { label: "Opening cash", amount: 0 }] },
        }),
      ),
    /lines/,
  );
});

test("legacy review goal dates upgrade without a false change", () => {
  const legacy = {
    date: asOf,
    end: 18000,
    lines: [
      { label: "Opening cash", amount: 50000 },
      { label: "2028-02-01 · bill · Rent", amount: -30000 },
      { label: "Savings goal today", amount: -1000 },
      { label: "Savings goal next month", amount: -1000 },
    ],
  };
  const recovered = readArchive(JSON.stringify({ saved: [], review: legacy })).review;
  assert.ok(recovered);
  const updated = review(context, reviewGoal(recovered), recovered);
  assert.deepEqual(changes(recovered, updated), { weeks: 0, total: 0, lines: [] });
});
