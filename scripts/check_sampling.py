"""Synthetic MC-F10 sensitivity probe. Run with the package installed locally."""

from monte_carlo_ledger.contract import run_scenario
from monte_carlo_ledger.scenario import build_scenario


def probe(name: str, seed: int):
    ledger = {
        "starting_balance_cents": 13850,
        "incomes": [],
        "payments": [],
        "occurrences": [],
        "future_transactions": [
            {"description": "Zulu", "amount_cents": -5500, "date": "2027-02-02", "type": "Expense"}
        ],
        "liabilities": [{
            "id": "debt", "name": name, "balance_cents": 3000, "min_payment_cents": 3000,
            "apr_basis_points": 0, "kind": "installment", "due_day_of_month": 2,
        }],
    }
    return build_scenario("2027-02-01", 90, {
        "runs": 500, "seed": seed, "expense_variation_min": -10, "expense_variation_max": 10,
        "surprise_probability_ppm": 500000, "surprise_check_interval_days": 14,
        "surprise_amount_min": 900, "surprise_amount_max": 1400,
    }, ledger=ledger)


if __name__ == "__main__":
    results = [
        [run_scenario(probe(name, seed))["risk"]["safe_to_spend_cents"] for seed in range(100)]
        for name in ("Alpha", "Zulu Z")
    ]
    a, b = results
    print("Alpha range in cents:", min(a), max(a), "positive:", sum(x > 0 for x in a))
    print("Different estimates:", sum(x != y for x, y in zip(a, b)))
    print("Decision changes:", sum((x > 0) != (y > 0) for x, y in zip(a, b)))
    print("Seed 42 in cents:", a[42], b[42])
