"""Score the frozen synthetic timing cases: python -m scripts.timing_report.

Only run on this fixture. Each positive schedule entry is unposted pay. A
seven-day no-pay path bounds any delay/partial receipt of those deposits with
the same obligations. This is a conditional test, not a probability forecast.
Repeated outcomes of the same snapshot are contrasts, not independent people.
"""

import json
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

from scripts.calibrate import RESERVE, SIMULATION, Entry, Prediction, predict, score

CASES = Path(__file__).resolve().parents[1] / "testdata" / "timing" / "weekly.json"


@dataclass(frozen=True)
class Decision:
    alert: bool
    withheld: bool
    prediction: Prediction | None = None


def _integer(value: int) -> int:
    if type(value) is not int or abs(value) > 10**12:
        raise ValueError("Require bounded integer offsets and cents")
    return value


def issue_week(snapshot: dict, purchase_cents: int = 0) -> dict[str, Decision]:
    """Issue all methods together without access to any realizations."""
    issue = date.fromisoformat(snapshot["issue"])
    cutoff = date.fromisoformat(snapshot["known_on"])
    opening = _integer(snapshot["opening_cents"]) - purchase_cents
    if cutoff >= issue:
        raise ValueError("Late snapshot")
    schedule = []
    for offset, cents, name, *frequency in snapshot["schedule"]:
        if not 0 <= _integer(offset) < 7 or not _integer(cents) or not name:
            raise ValueError("Invalid scheduled event")
        if cents > 0 and frequency not in (["Weekly"], ["Bi-weekly"], ["Monthly"], ["One-time"]):
            raise ValueError("Unidentified income")
        if cents < 0 and frequency:
            raise ValueError("Unexpected bill fields")
        schedule.append(Entry(issue + timedelta(days=offset), cents, cutoff))
    forecasts = predict(issue, opening, tuple(schedule), 7)
    scheduled, simulated = forecasts["scheduled"], forecasts["simulated"]
    delayed = tuple(
        Entry(row.day + timedelta(days=3), row.cents, cutoff) if row.cents > 0 else row
        for row in schedule
    )
    late_low = predict(issue, opening, delayed, 7)["scheduled"].median
    # Independent oracle for this fixture only: exact debits, no deposits,
    # no posted credits or adjustments. Minimum occurs after the last debit.
    without_pay = opening + sum(row.cents for row in schedule if row.cents < 0)
    floor = simulated.sampling_floor

    def stress(low: int) -> Decision:
        dependency = low < RESERVE <= scheduled.median
        return Decision(
            low < RESERVE or (floor is not None and floor < RESERVE),
            dependency or floor is None,
        )

    return {
        "scheduled": Decision(scheduled.median < RESERVE, False, scheduled),
        "simulated": Decision(simulated.p10 < RESERVE, False, simulated),
        "delay_only": stress(late_low),
        "conditional": stress(without_pay),
    }


def realized_low(opening: int, postings: list) -> int:
    """Keep bank order, even if a debit precedes pay on the same date."""
    low = balance = _integer(opening)
    previous = 0
    for offset, cents in postings:
        if not previous <= _integer(offset) < 7 or not _integer(cents):
            raise ValueError("Invalid observed posting")
        previous = offset
        balance += cents
        low = min(low, balance)
    return low


def summarize(rows: list[tuple[Decision, int]]) -> dict:
    n = len(rows)
    breaches = sum(low < RESERVE for _, low in rows)
    withheld = sum(decision.withheld for decision, _ in rows)
    result = {
        "n": n, "breaches": breaches, "nonbreaches": n - breaches,
        "missed_breaches": sum(low < RESERVE and not d.alert for d, low in rows),
        "unnecessary_alerts": sum(low >= RESERVE and d.alert for d, low in rows),
        "conditional_only_on_nonbreach": sum(
            low >= RESERVE and d.alert and d.withheld for d, low in rows
        ),
        "withheld_amounts": withheld, "amounts_issued": n - withheld,
    }
    pairs = [(d.prediction, low) for d, low in rows if d.prediction is not None]
    if pairs:
        metrics = score(pairs)
        for key in ("brier", "mean_absolute_error_cents", "covered_count"):
            result[key] = metrics[key]
    return result


def report(study: dict, purchase_cents: int = 0) -> dict:
    if study["evidence"] != "synthetic" or not study["snapshots"]:
        raise ValueError("Require frozen synthetic schedules")
    snapshots = study["snapshots"]
    if _integer(purchase_cents) < 0:
        raise ValueError("Negative purchase")
    issued = {name: issue_week(snapshot, purchase_cents) for name, snapshot in snapshots.items()}
    outcomes = study["outcomes"]
    if set(outcomes) != set(issued):
        raise ValueError("Missing or extra outcome families")
    families = {}
    pooled = {}
    for name, methods in issued.items():
        if not outcomes[name]:
            raise ValueError("Missing family outcomes")
        lows = {
            key: realized_low(snapshots[name]["opening_cents"] - purchase_cents, postings)
            for key, postings in outcomes[name].items()
        }
        families[name] = {"observed_lows_cents": lows}
        for method, decision in methods.items():
            rows = [(decision, low) for low in lows.values()]
            families[name][method] = summarize(rows)
            pooled.setdefault(method, []).extend(rows)
    return {
        "evidence": "synthetic", "horizon_days": 7, "simulation": SIMULATION,
        "purchase_before_any_posting_cents": purchase_cents,
        "definitions": {
            "alerts": "Strictly below reserve for the scheduled low or simulated P10. Both stress tests also keep the simulation sampling floor.",
            "delay_only": "Move every unposted paycheck three days later.",
            "conditional": "No scheduled deposit clears in the week.",
            "unnecessary_alerts": "Warnings on observed nonbreaches, including pay arriving on time.",
            "amounts_issued": "Numerical forecast coverage out of n. Timing dependencies withhold the amount but still warn.",
            "covered_count": "Observed low inside inclusive forecast P10 to P90, out of n.",
            "limits": "Stress contrasts only. Repeated observations are dependent. Conditional warnings have no probability or point estimate.",
        },
        "overall": {key: summarize(rows) for key, rows in pooled.items()},
        "families": families,
    }


if __name__ == "__main__":
    fixture = json.loads(CASES.read_text(encoding="utf-8"))
    print(json.dumps({
        "weekly": report(fixture),
        "exploratory_purchase": report(fixture, 8_000),
    }, indent=2))
