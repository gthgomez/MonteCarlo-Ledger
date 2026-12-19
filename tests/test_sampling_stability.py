"""Independent integer convolution and product adapter checks for MC-F10."""

from collections import Counter

import pytest

from monte_carlo_ledger.contract import run_scenario
from monte_carlo_ledger.guidance import run_decision
from monte_carlo_ledger.scenario import canonical_event_order
from scripts.check_sampling import probe


def test_exact_f10_model_and_seeded_estimate():
    # Enumerate the 21 x 21 expense pairs. Each fortnight has 501 equally
    # weighted zeroes plus one outcome per cent from 900 through 1400.
    costs = Counter(55 * x + 30 * y for x in range(90, 111) for y in range(90, 111))
    for _ in range(6):
        # Rolling sum of previous costs in [total-1400, total-900].
        updated = Counter()
        window = 0
        for total in range(min(costs), max(costs) + 1401):
            window += costs[total - 900] - costs[total - 1401]
            updated[total] = window + 501 * costs[total]
        costs = updated
    paths = 21**2 * 1002**6
    assert sum(costs.values()) == paths
    dips = sum(count for amount, count in costs.items() if amount > 13850)
    assert (dips * 1_000_000 + paths // 2) // paths == 102474
    cumulative = 0
    for amount in sorted(costs, reverse=True):
        cumulative += costs[amount]
        if 10 * cumulative >= paths:
            break
    assert 13850 - amount == -22
    a = run_decision(probe("Alpha", 42))
    b = run_decision(probe("Zulu Z", 42))
    assert a == b
    assert a["risk"]["safe_to_spend_cents"] == -29
    assert "guidance" not in run_scenario(probe("Alpha", 42))


def test_all_f10_positive_estimates_are_borderline():
    results = [run_decision(probe("Alpha", seed)) for seed in range(100)]
    estimates = [result["risk"]["safe_to_spend_cents"] for result in results]
    assert (min(estimates), max(estimates)) == (-282, 212)
    assert sum(x > 0 for x in estimates) == 45
    for seed, result in enumerate(results):
        renamed = probe("Zulu Z", seed)
        assert [e["amount_cents"] for e in renamed["events"]] == [-3000, -5500]
        if estimates[seed] > 0:
            assert result["guidance"]["sampling_lower_low_cents"] <= 0
            assert "Borderline" in result["guidance"]["message"]


@pytest.mark.parametrize("reserve, message", [
    (19999, "Above reserve"), (20000, "reaches"), (20001, "below"),
])
def test_reserve_guard_is_distinct_from_overdraft(reserve, message):
    doc = {
        "as_of": "2028-02-28", "starting_balance_cents": 50_000, "horizon_days": 2,
        "simulation": {"reserve_cents": reserve},
        "events": [{"date": "2028-02-29", "amount_cents": -30_000, "type": "expense"}],
    }
    result = run_decision(doc)
    assert result["forecast"]["minimum_balance_cents"] == 20_000
    assert result["risk"]["negative_balance_probability_ppm"] == 0
    assert result["guidance"]["reserve_breach_probability_ppm"] == (1_000_000 if reserve > 20000 else 0)
    assert message in result["guidance"]["message"]
    doc["simulation"]["runs"] = 1
    assert run_decision(doc)["guidance"]["sampling_lower_low_cents"] == 20_000
    doc["simulation"]["expense_variation_max"] = 10
    assert run_decision(doc)["guidance"]["sampling_lower_low_cents"] is None


def test_duplicate_rows_consume_independent_draws_even_after_rename():
    doc = probe("Alpha", 42)
    del doc["liabilities"]
    first = dict(doc["events"][0], amount_cents=-100, category="A")
    last = dict(first, name="Zulu Z", category="B")
    doc["events"] = [first, first.copy(), last]
    doc["simulation"].update(surprise_probability_ppm=0, runs=1, seed=0, expense_category_variation=[
        {"category": "B", "min": 50, "max": 50},
    ])
    before = run_decision(doc)
    # Duplicate draws from cents at whole percentages would sum to an even
    # number if they shared one draw. Seed 0 draws +6%, +5% then +50%.
    assert before["forecast"]["ending_balance_cents"] == 13550
    assert before["risk"]["ending_balance_p50_cents"] == 13850 - 106 - 105 - 150
    doc["events"].reverse()
    last["name"] = "A"
    canonical_event_order(doc["events"])
    assert run_decision(doc) == before


def test_purchase_alone_does_not_imply_a_complete_budget():
    doc = {
        "as_of": "2028-02-28", "starting_balance_cents": 50_000, "horizon_days": 2,
        "simulation": {}, "events": [
            {"date": "2028-02-28", "amount_cents": 500, "type": "income"},
            {"date": "2028-02-29", "amount_cents": -30_000, "type": "expense"},
        ],
    }
    assert "missing bills" in run_decision(doc, {1})["guidance"]["message"]


@pytest.mark.parametrize("delay", [4, 10])
def test_late_check_retains_draws_across_a_bill_and_past_window(tmp_path, monkeypatch, delay):
    from monte_carlo_ledger import db_manager as db
    from monte_carlo_ledger import decisions

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "delay.db"))
    db.init_db()
    db.add_transaction(50_000, "Cash", "Opening", "Adjustment", "2027-01-01")
    db.add_income_source("Check", 10_000, "One-time", "2027-02-02")
    db.add_payment("Bill", 30_000, "One-time", "2027-02-03")
    result = decisions.simulate_paycheck_delay(delay, "2027-02-01", 7, {
        "seed": 0, "runs": 1, "income_variation_min": -10, "income_variation_max": 10,
        "expense_variation_min": -10, "expense_variation_max": 10,
    })
    # Seed 0 assigns +6% to the check and +5% to the bill in either plan.
    assert result["baseline"]["risk"]["ending_balance_p50_cents"] == 50_000 + 10_600 - 31_500
    assert result["delayed"]["risk"]["minimum_balance_p50_cents"] == 50_000 - 31_500
    assert result["delayed"]["risk"]["ending_balance_p50_cents"] == (
        50_000 - 31_500 + (10_600 if delay == 4 else 0)
    )


def test_extra_variable_event_does_not_redraw_baseline(tmp_path, monkeypatch):
    from monte_carlo_ledger import db_manager as db
    from monte_carlo_ledger import decisions

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "comparison.db"))
    db.init_db()
    db.add_transaction(50_000, "Cash", "Opening", "Adjustment", "2027-01-01")
    db.add_payment("Bill", 30_000, "One-time", "2027-02-03")
    # A one-cent expense consumes a random draw but rounds to one cent for
    # any +/-10% variation. Every ending percentile must shift by one cent.
    tiny = {"date": "2027-02-02", "amount_cents": -1, "type": "expense"}
    result = decisions.compare_scenarios([], [tiny], "2027-02-01", 60, {
        "seed": 0, "runs": 500, "expense_variation_min": -10, "expense_variation_max": 10,
    })
    for rank in (10, 50, 90):
        key = f"ending_balance_p{rank}_cents"
        assert result["first"]["risk"][key] - result["second"]["risk"][key] == 1


@pytest.mark.parametrize("name", ["Alpha", "Zulu Z"])
def test_delaying_equal_paycheck_does_not_swap_draw_with_deposit(tmp_path, monkeypatch, name):
    from monte_carlo_ledger import db_manager as db
    from monte_carlo_ledger import decisions

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "delay.db"))
    db.init_db()
    db.add_transaction(10_000, "Deposit", "Zulu", "Income", "2027-02-02")
    db.add_income_source(name, 10_000, "One-time", "2027-02-02")
    result = decisions.simulate_paycheck_delay(10, "2027-02-01", 7, {
        "seed": 0, "runs": 1, "income_variation_min": -10, "income_variation_max": 10,
    })
    # Scheduled pay consumes +6% but is out of window, deposit retains +5%.
    assert result["delayed"]["risk"]["ending_balance_p50_cents"] == 10_500
