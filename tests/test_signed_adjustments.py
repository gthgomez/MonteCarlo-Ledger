"""MCD-0028. Cash corrections are fixed in 3.0, including on the ledger decision path."""

from __future__ import annotations

import pytest

from monte_carlo_ledger import db_manager, decisions
from monte_carlo_ledger.contract import run_scenario

AS_OF = "2027-02-01"
PARAMS = {
    "runs": 200, "seed": 7, "expense_variation_min": -10,
    "expense_variation_max": 10, "surprise_probability_ppm": 0,
}


def test_recorded_correction_survives_risk_and_purchase_comparisons(tmp_path, monkeypatch):
    monkeypatch.setattr(db_manager, "DB_PATH", str(tmp_path / "ledger.db"))
    db_manager.init_db()
    db_manager.add_transaction(10_000, "Cash", "Opening", t_type="Adjustment", date_str=AS_OF)
    db_manager.add_transaction(50_000, "Cash", "Correction", t_type="Adjustment", date_str="2027-02-02")
    db_manager.add_transaction(-20_000, "Bills", "Bill", t_type="Expense", date_str="2027-02-03")
    risk = decisions.risk(AS_OF, 7, PARAMS)
    assert risk["forecast"]["ending_balance_cents"] == 40_000
    assert risk["risk"]["negative_balance_probability_ppm"] == 0
    assert risk["risk"]["ending_balance_p50_cents"] == 40_000
    purchase = decisions.simulate_purchase(2_500, "2027-02-04", AS_OF, 7, PARAMS)
    assert purchase["baseline"]["risk"] == risk["risk"]
    assert purchase["with_purchase"]["risk"]["ending_balance_p50_cents"] == 37_500
    assert decisions.risk(AS_OF, 7, PARAMS) == risk


@pytest.mark.parametrize("amount", [50_000, -4_500])
@pytest.mark.parametrize("category", [False, True])
def test_fixed_adjustment_keeps_random_stream_for_later_bills_and_surprises(amount, category):
    event = {"date": "2027-02-02", "type": "adjustment", "amount_cents": amount}
    # A fixed, nonzero category range consumes a draw on an ordinary expense.
    sim = dict(PARAMS, surprise_probability_ppm=500_000, surprise_check_interval_days=4)
    if category:
        event["category"] = "Correction"
        sim["expense_category_variation"] = [{"category": "Correction", "min": 50, "max": 50}]
    bill = {"date": "2027-02-04", "type": "expense", "amount_cents": -20_000}
    scenario = {
        "scenario_id": "replay", "as_of": AS_OF, "horizon_days": 20,
        "starting_balance_cents": 10_000, "events": [event, bill], "simulation": sim,
    }
    actual = run_scenario(scenario)
    assert actual["contract_version"] == "3.0"
    assert run_scenario(dict(scenario, contract_version="3.0")) == actual
    reference = run_scenario(dict(scenario, events=[bill], starting_balance_cents=10_000 + amount))
    # A new opening changes early troughs but must give exactly the same distribution of endings.
    for q in (10, 50, 90):
        key = f"ending_balance_p{q}_cents"
        assert actual["risk"][key] == reference["risk"][key]


@pytest.mark.parametrize("version", ["1.0", "1.1", "1.2", "2.0"])
def test_declared_legacy_adjustments_still_use_the_historical_clamp(version):
    result = run_scenario({
        "contract_version": version, "scenario_id": "historical", "as_of": AS_OF,
        "horizon_days": 7, "starting_balance_cents": 10_000, "simulation": PARAMS,
        "events": [{"date": "2027-02-02", "type": "adjustment", "amount_cents": 50_000}],
    })
    assert result["contract_version"] == version
    assert result["forecast"]["ending_balance_cents"] == 60_000
    assert result["risk"]["ending_balance_p50_cents"] == 10_000


@pytest.mark.parametrize("excluded", [0, 2, 3])
@pytest.mark.parametrize("sequence, expected_low", [(1, 50), (2, -50)])
def test_excluded_events_cannot_reorder_a_surprise(excluded, sequence, expected_low):
    past = {"date": "2027-01-31", "type": "expense", "amount_cents": -10}
    correction = {
        "date": "2027-02-02", "type": "adjustment", "amount_cents": 200, "sequence": sequence,
    }
    scenario = {
        "contract_version": "3.0", "scenario_id": "window", "as_of": AS_OF,
        "starting_balance_cents": 50, "horizon_days": 2, "events": [past] * excluded + [correction],
        "simulation": {
            "seed": 0, "runs": 1, "surprise_probability_ppm": 500_000,
            "surprise_check_interval_days": 1, "surprise_amount_min": 100, "surprise_amount_max": 100,
        },
    }
    risk = run_scenario(scenario)["risk"]
    assert risk["ending_balance_p50_cents"] == 150
    assert risk["minimum_balance_p50_cents"] == expected_low
    assert risk["negative_balance_probability_ppm"] == (0 if expected_low > 0 else 1_000_000)
    if excluded == 3 and sequence == 1:
        legacy = run_scenario(dict(scenario, contract_version="2.0"))
        assert legacy["risk"]["minimum_balance_p50_cents"] == -50
