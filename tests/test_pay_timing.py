import json
from hashlib import sha256

import pytest

from scripts.calibrate import historical_report
from scripts.timing_report import CASES, issue_week, realized_low, report


@pytest.fixture()
def study():
    return json.loads(CASES.read_text(encoding="utf-8"))


def test_frozen_contrasts_and_coverage(study):
    # Pin independent inputs before comparing policies. Keep this cohort intact
    # and use a different fixture for future policy changes.
    assert sha256(CASES.read_bytes().replace(b"\r\n", b"\n")).hexdigest() == (
        "d2847b92885847629188471b01090569a21d3f14e1615e7d084d60777179f51a"
    )
    result = report(study)
    assert len(result["families"]) == 10
    for method, expected in {
        "scheduled": (6, 0, 0), "simulated": (6, 1, 0),
        "delay_only": (1, 7, 11), "conditional": (0, 8, 13),
    }.items():
        totals = result["overall"][method]
        assert (totals["n"], totals["breaches"], totals["nonbreaches"]) == (19, 8, 11)
        assert (totals["missed_breaches"], totals["unnecessary_alerts"],
                totals["withheld_amounts"]) == expected
        assert totals["amounts_issued"] + totals["withheld_amounts"] == totals["n"]
        for key in totals.keys() - {"brier", "mean_absolute_error_cents"}:
            assert sum(row[method][key] for row in result["families"].values()) == totals[key]
    assert result["overall"]["scheduled"]["brier"] == "6/19"
    assert result["overall"]["simulated"]["covered_count"] == 9
    assert result["overall"]["simulated"]["mean_absolute_error_cents"] == "147955/19"
    assert "brier" not in result["overall"]["conditional"]
    families = result["families"]
    assert families["same-day"]["observed_lows_cents"] == {
        "income-first": 13000, "debit-first": -7000,
    }
    assert families["split-pay"]["observed_lows_cents"]["just-enough"] == 5000
    assert families["joint-delay"]["delay_only"]["missed_breaches"] == 1
    for name in ("funded", "funded-no-pay"):
        assert families[name]["conditional"]["unnecessary_alerts"] == 0
    action = report(study, 8000)
    assert action["overall"]["conditional"]["breaches"] == 15
    assert action["overall"]["conditional"]["missed_breaches"] == 0
    assert action["overall"]["delay_only"]["missed_breaches"] == 3
    assert action["families"]["funded"]["observed_lows_cents"]["absent"] == 4200


def test_issue_does_not_use_outcomes_and_rejects_future_rows(study):
    snapshot = study["snapshots"]["weekend"]
    prediction = issue_week(snapshot)
    study["outcomes"]["weekend"] = {"absent": [[2, -17500]]}
    assert issue_week(snapshot) == prediction
    snapshot["known_on"] = snapshot["issue"]
    with pytest.raises(ValueError, match="Late snapshot"):
        issue_week(snapshot)
    archive = {"evidence": "synthetic", "origins": ["2027-04-01"], "horizon_days": 1,
               "snapshots": {"2027-04-01": {"opening_cents": 10000, "known_on": "2027-03-30",
                             "schedule": [{"day": "2027-04-01", "cents": 20000,
                                           "known_on": "2027-04-01"}]}},
               "daily_lows": {"2027-04-01": 10000}}
    with pytest.raises(ValueError, match="after snapshot"):
        historical_report(archive)


def test_incomplete_or_invalid_contrasts_fail_closed(study):
    with pytest.raises(ValueError):
        realized_low(10000, [[3, -10000], [2, 5000]])
    with pytest.raises(ValueError):
        realized_low(10000, [[3, 3.25]])
    with pytest.raises(ValueError):
        report(study, True)
    del study["outcomes"]["weekend"]
    with pytest.raises(ValueError, match="outcome families"):
        report(study)
