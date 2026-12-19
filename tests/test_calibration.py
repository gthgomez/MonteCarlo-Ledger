from datetime import timedelta

import pytest

from scripts.calibrate import HOLDOUTS, Entry, Prediction, predict, score, synthetic_report


def test_shifted_income_misses_all_weekly_troughs_despite_matching_endings():
    # $100 + $300 - $250 ends at $150 either way. The late case reaches
    # -$150 before pay arrives and the on-time case never goes below $100.
    delayed, punctual = synthetic_report(), synthetic_report(0)
    for method in ("scheduled", "simulated"):
        assert delayed["week"][method] == {
            "n": 3, "mean_absolute_error_cents": "25000", "false_reassurance_count": 3,
            "covered_count": 0, "brier": "1",
        }
        assert punctual["week"][method]["covered_count"] == 3
        assert punctual["week"][method]["brier"] == "0"
        assert delayed["day"][method]["n"] == 21


def test_future_knowledge_rejected_and_nontrivial_brier_arithmetic():
    issue = HOLDOUTS[0]
    with pytest.raises(ValueError, match="not known"):
        predict(issue, 10_000, (Entry(issue + timedelta(days=1), 10_000, issue),), 7)
    with pytest.raises(ValueError, match="Missing"):
        score([])
    assert score([(Prediction(4000, 5000, 6000, 250000), 4000)]) == {
        "n": 1, "mean_absolute_error_cents": "1000", "false_reassurance_count": 0,
        "covered_count": 1, "brier": "9/16",
    }
