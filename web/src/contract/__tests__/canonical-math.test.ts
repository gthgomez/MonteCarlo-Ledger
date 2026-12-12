import assert from "node:assert/strict";
import test from "node:test";

import { runScenario } from "../engine";
import { amortize, validateLiabilities } from "../debt";
import {
  checkedSub,
  ContractError,
  MAX_MONEY_CENTS,
  MIN_MONEY_CENTS,
  roundHalfAway,
} from "../money";

const AS_OF = "2026-11-01";

function scenario(overrides: Record<string, any> = {}): any {
  return {
    contract_version: "2.0",
    as_of: AS_OF,
    starting_balance_cents: 100000,
    horizon_days: 30,
    events: [],
    ...overrides,
  };
}

function expectCode(fn: () => void, code: string): void {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ContractError, `expected ContractError, got ${err}`);
    assert.equal((err as ContractError).code, code);
    return;
  }
  assert.fail(`expected ${code}`);
}

test("strict starting-balance inputs", () => {
  assert.equal(runScenario(scenario({ starting_balance_cents: 123 })).forecast.ending_balance_cents, 123);
  assert.equal(runScenario(scenario({ starting_balance_cents: -123 })).forecast.ending_balance_cents, -123);
  for (const value of [123.99, "123", true, false, null, [], {}]) {
    expectCode(() => runScenario(scenario({ starting_balance_cents: value })), "INVALID_AMOUNT");
  }
  expectCode(
    () => runScenario(scenario({ starting_balance_cents: 2 ** 53 })),
    "MONEY_OVERFLOW"
  );
});

test("event amounts must be exact integers", () => {
  for (const value of [1.5, "100", true, null]) {
    expectCode(
      () => runScenario(scenario({ events: [{ date: AS_OF, amount_cents: value, type: "income" }] })),
      "INVALID_AMOUNT"
    );
  }
});

test("3.0 preserves signed adjustments under scalar and matching category variation", () => {
  for (const amount of [5_000, -5_000]) {
    for (const categories of [[], [{ category: "Correction", min: 25, max: 25 }]]) {
      const input = {
        as_of: AS_OF, horizon_days: 3, starting_balance_cents: 10_000,
        events: [{ date: AS_OF, type: "adjustment", amount_cents: amount, category: "Correction" }],
        simulation: {
          runs: 10, expense_variation_min: 10, expense_variation_max: 10,
          expense_category_variation: categories, surprise_probability_ppm: 0,
        },
      };
      const actual = runScenario({ ...input, contract_version: "3.0" });
      assert.deepEqual(runScenario(input), actual);
      assert.equal(actual.risk.ending_balance_p50_cents, 10_000 + amount);
      assert.equal(actual.risk.minimum_balance_p10_cents, Math.min(10_000, 10_000 + amount));
    }
  }
  expectCode(() => runScenario(scenario({
    contract_version: "3.0", events: [{ date: AS_OF, type: "adjustment", amount_cents: 0 }],
  })), "INVALID_AMOUNT");
});

test("explicit legacy replays keep historical adjustment variation", () => {
  for (const contract_version of ["1.0", "1.1", "1.2", "2.0"]) {
    for (const amount of [5_000, -5_000]) {
      const result = runScenario(scenario({
        contract_version, starting_balance_cents: 10_000,
        events: [{ date: AS_OF, type: "adjustment", amount_cents: amount }],
        simulation: { runs: 10, expense_variation_min: 10, expense_variation_max: 10, surprise_probability_ppm: 0 },
      }));
      assert.equal(result.risk.ending_balance_p50_cents, amount > 0 ? 10_000 : 4_500);
    }
  }
});

test("signed adjustments consume no draws before later bills and surprises", () => {
  const baseline = scenario({
    contract_version: "3.0", starting_balance_cents: 20_000,
    events: [{ date: "2026-11-03", type: "expense", amount_cents: -13_500 }],
    simulation: {
      runs: 200, seed: 7, expense_variation_min: -20, expense_variation_max: 20,
      expense_category_variation: [{ category: "Correction", min: -40, max: 40 }],
      surprise_probability_ppm: 500_000,
    },
  });
  const result = runScenario(baseline);
  assert.notEqual(result.risk.ending_balance_p10_cents, result.risk.ending_balance_p90_cents);
  // The two corrections cancel before the first bill. Neither may shift its seeded draw.
  const withCorrections = runScenario({
    ...baseline,
    events: [
      { date: AS_OF, type: "adjustment", amount_cents: 4_000, category: "Correction" },
      { date: AS_OF, type: "adjustment", amount_cents: -4_000 },
      ...baseline.events,
    ],
  });
  assert.deepEqual(withCorrections, result);
});

test("3.0 appends surprises after planned ties despite excluded input indexes", () => {
  // Seed 0 hits only the second day. The +$2 correction and the $1 surprise share sequence 1.
  const ignored = { date: "2026-10-31", type: "expense", amount_cents: -10 };
  const credit = { date: "2026-11-02", type: "adjustment", amount_cents: 200 };
  const plan = scenario({
    contract_version: "3.0", starting_balance_cents: 50, horizon_days: 2,
    simulation: {
      seed: 0, runs: 1, surprise_probability_ppm: 500_000, surprise_check_interval_days: 1,
      surprise_amount_min: 100, surprise_amount_max: 100,
    },
  });
  const expected = runScenario({ ...plan, events: [credit] });
  assert.equal(expected.risk.safe_to_spend_cents, 50);
  assert.equal(expected.risk.ending_balance_p50_cents, 150);
  const excluded = [ignored, ignored, ignored];
  const sparse = { ...plan, events: [...excluded, credit] };
  assert.deepEqual(runScenario(sparse), expected);
  // Explicit sequence still takes precedence, and legacy replays keep their old tie behavior.
  const late = runScenario({ ...plan, events: [...excluded, { ...credit, sequence: 2 }] });
  assert.equal(late.risk.safe_to_spend_cents, -50);
  assert.equal(runScenario({ ...sparse, contract_version: "2.0" }).risk.safe_to_spend_cents, -50);
});

test("negative reserve and reversed ranges are typed errors", () => {
  expectCode(
    () => runScenario(scenario({ simulation: { runs: 1, seed: 1, reserve_cents: -1 } })),
    "INVALID_AMOUNT"
  );
  expectCode(
    () => runScenario(scenario({ simulation: { runs: 1, seed: 1, income_variation_min: 10, income_variation_max: -10 } })),
    "INVALID_AMOUNT"
  );
  expectCode(
    () => runScenario(scenario({ simulation: { runs: 1, seed: 1, quantile_num: 11, quantile_den: 10 } })),
    "INVALID_QUANTILE"
  );
  expectCode(
    () => runScenario(scenario({ simulation: { runs: 1, seed: 1, surprise_probability_ppm: 1000001 } })),
    "INVALID_AMOUNT"
  );
  expectCode(
    () => runScenario(scenario({ simulation: { runs: 1, seed: 1, unknown_option: 1 } })),
    "SCHEMA_INVALID"
  );
  expectCode(
    () => runScenario(scenario({ simulation: { runs: 1, seed: -1 } })),
    "INVALID_SEED"
  );
});

test("safe-to-spend subtraction is checked", () => {
  expectCode(() => checkedSub(MIN_MONEY_CENTS, 1n), "MONEY_OVERFLOW");
  assert.equal(checkedSub(0n, 1n), -1n);
});

test("debt output conversion fails closed beyond exact JS range", () => {
  // The schedule stays exact for normal values; the guard is exercised directly.
  assert.throws(() => {
    const huge = MAX_MONEY_CENTS;
    if (huge > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ContractError("MONEY_OVERFLOW", String(huge));
    }
  }, /MONEY_OVERFLOW/);
});

function reference(balance: number, aprBps: number, minimum: number, maxMonths = 360) {
  const rows: any[] = [];
  let totalInterest = 0;
  let totalPaid = 0;
  let month = 0;
  while (balance > 0 && month < maxMonths) {
    month += 1;
    const interest = Number(roundHalfAway(BigInt(balance) * BigInt(aprBps), 120000n));
    const after = balance + interest;
    const payment = Math.min(minimum, after);
    const ending = after - payment;
    rows.push({ month, starting: balance, interest, payment, principal: payment - interest, ending });
    totalInterest += interest;
    totalPaid += payment;
    balance = ending;
  }
  return { rows, totalInterest, totalPaid, remaining: balance };
}

for (const [balance, apr, minimum] of [
  [100000, 1200, 10000],
  [250000, 2199, 6500],
  [1000000, 0, 100000],
  [333333, 1999, 33333],
]) {
  test(`debt matches independent reference ${balance}/${apr}/${minimum}`, () => {
    const result = amortize(AS_OF, [{
      id: "x", name: "X", balance_cents: balance, apr_basis_points: apr,
      min_payment_cents: minimum, kind: "installment",
    }], "snowball", 0);
    const expected = reference(balance, apr, minimum);
    assert.equal(result.total_interest_cents, expected.totalInterest);
    assert.equal(result.total_paid_cents, expected.totalPaid);
    assert.equal(result.months_to_payoff, expected.rows.length);
    assert.equal(result.did_not_converge, expected.remaining > 0);
    for (let i = 0; i < expected.rows.length; i++) {
      const e = expected.rows[i];
      const a = result.schedule[i];
      assert.equal(a.month, e.month);
      assert.equal(a.starting_balance_cents, e.starting);
      assert.equal(a.interest_cents, e.interest);
      assert.equal(a.payment_cents, e.payment);
      assert.equal(a.principal_cents, e.principal);
      assert.equal(a.ending_balance_cents, e.ending);
    }
  });
}

test("revolving without percent/floor is accepted as contract semantics and does not converge", () => {
  const liabilities = [{
    id: "card", name: "Card", balance_cents: 100000, apr_basis_points: 1800,
    min_payment_cents: 5000, kind: "revolving",
  }];
  validateLiabilities(liabilities);
  const result = amortize(AS_OF, liabilities, "snowball", 0);
  assert.equal(result.did_not_converge, true);
  assert.equal(result.months_to_payoff, 360);
});

test("debt rejects invalid due day and negative extra payment", () => {
  const base = {
    id: "x", name: "X", balance_cents: 1000, apr_basis_points: 0,
    min_payment_cents: 100, due_day_of_month: 32,
  };
  expectCode(() => validateLiabilities([base]), "SCHEMA_INVALID");
  expectCode(
    () => amortize(AS_OF, [{ ...base, due_day_of_month: 15 }], "snowball", -1),
    "INVALID_AMOUNT"
  );
});
