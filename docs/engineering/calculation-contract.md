# Calculation Contract

This document states, in one place, what each number produced by Monte Carlo Ledger means.

Since MC-07 every user-visible financial conclusion is produced by the canonical contract engine
(`monte_carlo_ledger/contract/`), reached through the structured scenario API
(`monte_carlo_ledger/scenario.py`) and the decision layer (`monte_carlo_ledger/decisions.py`). The
normative semantics live in `/contracts`; this document describes the surfaces. The former
`forecasting.py`, `risk.py`, `monte_carlo_config.py` and `timeline_service.py` duplicate engines were
deleted.

## Deterministic forecast (baseline)

Sources: `monte_carlo_ledger/contract/engine.py` (`expand`, `forecast`), reached from
`decisions.forecast`, the CLI `forecast` command, `GET /v1/forecast`, and the interactive terminal.

- Input: an explicit `as_of` date (no clock — MCD-0001), a starting balance, and the in-window
  events of the scenario.
- Window: half-open `[as_of, as_of + horizon_days)` (MCD-0002); events before `as_of` are not
  projected (MCD-0014).
- Ordering: by date, then income before expense, then input order (MCD-0003, MCD-0021).
- Output: `minimum_balance_cents` / `minimum_balance_date` (the projected low point, never null —
  MCD-0018), `ending_balance_cents`, and `first_negative_date` (which is `as_of` when the opening
  balance is already negative — MCD-0010).

## Safe-to-spend (quantile)

Source: the `risk` block of the contract result (MCD-0008).

- `safe_to_spend_cents` is the **quantile** of the simulated trough (`minimum_balance_p{q}`) minus
  any reserve — *not* the deterministic low point. The two are distinct fields:
  `projected_low_point_cents` (deterministic) and `safe_to_spend_cents` (simulated quantile).
- Default quantile is 1/10.

## Monte Carlo risk layer (modeled uncertainty)

Source: `monte_carlo_ledger/contract/engine.py` + `prng.py`, reached from `decisions.risk` and the
CLI/API `risk` / `safe-to-spend` / `overdraft` commands.

- PRNG: SplitMix64 with a fully specified draw order (MCD-0006); results are a pure function of the
  scenario and seed.
- Percentiles: a single nearest-rank convention for every percentile including the median
  (MCD-0005); P10 ≤ P50 ≤ P90.
- Probability of a negative balance is an integer in **parts per million**
  (`negative_balance_probability_ppm`, MCD-0004).
- Trough percentiles (`minimum_balance_p10/p50/p90_cents`) and ending-balance percentiles
  (`ending_balance_p10/p50/p90_cents`) are named separately (MCD-0009).
- Simulation is defined for **any** scenario; surprise generation depends only on the horizon and
  the surprise parameters, never on whether scheduled events exist (MCD-0023).
- These are simulated estimates from a bounded variance model, **not guarantees and not worst
  cases**.

## Same-day adapter order

Ledger adapters on Web, Python and Android sort by date and type (income, expense,
adjustment). Expenses use descending signed cents. Income and adjustments use
ascending signed cents, so debits precede credits. Compare category and then
name by Unicode code point. Only financially interchangeable ties reach name.
Each varying duplicate consumes its own draw. The raw input-order contract and
explicit sequence overrides remain intact. Fixing a proposed purchase skips
only its draw. Delay comparisons consume draws in original order even when
a check moves past the horizon. The Python comparison adapter uses a
separate SplitMix64 stream (seed XOR 2^63) for new variable events. An
actual ledger edit may still shift the stream.

## Sampling uncertainty

For independent paths, the two-sided Dvoretzky–Kiefer–Wolfowitz bound gives
a 95% CDF band of width ±sqrt(log(40)/(2n)). At 500 paths and q=0.1 the
lower quantile bound uses order statistic 20 instead of 50. Withhold positive
language for variable models if fewer than 30 paths ran, the lower rank does not exist, or the
lower bound or the scheduled minimum is at or below the reserve. This bound
addresses sampling alone. Structurally fixed models have no sampling error. It cannot validate the assumptions or missing data.

Python decision responses add a guidance block with the reserve, lower low
in cents (null for a missing rank), probability of falling strictly below the
reserve in ppm, and a plain-language warning. Comparison guidance is keyed by side outside contract results. The raw contract is unchanged.
Run `python scripts/check_sampling.py` to replay 100 seeds. The exact
independent convolution lives in `tests/test_sampling_stability.py`.

## Hypothetical outflows

A purchase, monthly set-aside, or extra debt payment is identified to the adapter as a fixed event
for the what-if run. It is included in the cash path at the user's exact amount and date, consumes
no random draw, and leaves other bills, income, and surprise draws unchanged. The Python decision
layer uses the same fixed-event entry point. `fixed` is not a scenario field: public scenarios that
contain it are rejected as schema-invalid. This is a comparison, not a ledger write.

## Linked bills and debt minimums

Sources: `scenario.py` (`_linked_payment_slot`, `_liability_min_payment_events`) and the Web
adapter `web/src/lib/scenario-builder.ts`.

- A liability's `linked_payment_id` means that bill is the debt payment. The bill's own recurrence
  date owns the monthly cash slot, even when the liability's stored `due_day_of_month` differs or
  was edited later. The debt's due day is only a fallback for a month a one-time link does not
  occupy.
- The bill is charged once at its scheduled or moved date. If the bill is smaller than the
  minimum, only the shortfall is added, on the bill's date. If the bill is larger, no minimum is
  added.
- A paid occurrence covers only the amount recorded for that slot; cash already reflected in the
  starting balance is not debited again. An archived debt (`is_active: false`) contributes no
  minimum.
- A one-time link covers one month. The recurring minimum still applies in other months.
- Two debts that share a name or amount remain independent obligations identified by `id`.

## Horizon semantics

Every projection is for the half-open window `[as_of, as_of + horizon_days)`. The result is a
whole-window low point, not a "until next payday" figure. Surfaces must name the actual horizon
(for example, "90-day plan") and must not present a 30-, 60-, or 90-day result as the amount
available before the next paycheck.

## Non-normative product heuristics

Contract 1.x defines no daily-pacing concept. The terminal's "daily pacing" guidance
(`dashboard_view.daily_pacing_cents`) and the Android daily-budget value are product heuristics:
they are derived from the canonical projected low point so they cannot contradict it, and they are
labelled as guidance, never as canonical financial truth.

## Branch and version conventions

- `master` is the intentional current default branch of this repository.
- Package version (`pyproject.toml`, currently `0.1.0`) and API contract version
  (`monte_carlo_ledger/api.py`, currently `2.1.0`) are independent domains. See the
  [Versioning section of the README](../../README.md#versioning).

## Maintenance rule

Any change that alters the meaning of these outputs (percentile convention, horizon semantics,
event ordering, probability units) must update the contract under `/contracts` and this document in
the same change.

## Historical scoring protocol

Run `python scripts/calibrate.py` for synthetic punctual and delayed pay.
The exercise uses the first seven days of January, February and March
2027. One forecast spans each week. Daily forecasts refresh at each open.
There is no fitting step. The independent comparator adds scheduled cents
income first and includes opening cash. The variable model uses 500 paths,
seed 42, ±10% variation on checks and payments, no surprises and a $50 reserve.

Run `python scripts/calibrate.py --study <local-file>` on a separately
consented, minimized archive only after verifying its provenance. Keep the
file outside source control. An example with a single synthetic issue follows.

```json
{
  "evidence": "synthetic",
  "horizon_days": 1,
  "origins": ["2027-01-01"],
  "snapshots": {
    "2027-01-01": {
      "known_on": "2026-12-31",
      "opening_cents": 10000,
      "schedule": [{"day": "2027-01-01", "cents": -1000}]
    }
  },
  "daily_lows": {"2027-01-01": 3000}
}
```

Freeze dates and forecasts before observing results. Use each issue's prior
closing cash and only pay and expenses known by that close. Keep one
evidence type per file (`synthetic` or `consented`). The program cannot
verify consent or detect falsely backdated data. Use complete, nonoverlapping
one-day or seven-day windows. Include each opening in the realized daily low.
Score the minimum of those lows over the window. Mean absolute error compares
the forecast median with that minimum in cents. Coverage counts observations
inside inclusive P10–P90. False reassurance counts realized reserve breaches
when P10 strictly exceeded reserve. Brier is mean squared error on the
probability of falling strictly below reserve. Ratios remain exact fractions.
These controls test the scoring procedure. They do not establish accuracy
for customers.
