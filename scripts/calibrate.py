"""Score frozen, synthetic rolling-origin forecasts without fitting a model.

Each issue uses only the opening cash and schedule frozen before that day.
Daily forecasts are refreshed at each day's open. A separate seven-day forecast
is frozen before each week, so it cannot benefit from an intervening posting.
The scorer only needs integer outcomes and forecasts, never a live ledger.
"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from datetime import date, timedelta
from fractions import Fraction
from pathlib import Path

from monte_carlo_ledger.contract import ContractError
from monte_carlo_ledger.guidance import run_decision

HOLDOUTS = (date(2027, 1, 1), date(2027, 2, 1), date(2027, 3, 1))
RESERVE = 5_000
SIMULATION = {
    "runs": 500, "seed": 42, "reserve_cents": RESERVE,
    "income_variation_min": -10, "income_variation_max": 10,
    "expense_variation_min": -10, "expense_variation_max": 10,
    "surprise_probability_ppm": 0,
}


@dataclass(frozen=True)
class Prediction:
    p10: int
    median: int
    p90: int
    breach_ppm: int
    sampling_floor: int | None = None


@dataclass(frozen=True)
class Entry:
    day: date
    cents: int
    known_on: date


def predict(issue: date, opening: int, schedule: tuple[Entry, ...], horizon: int):
    if any(row.known_on >= issue for row in schedule):
        raise ValueError("Schedule was not known before forecast issue")
    events = [
        {"date": row.day.isoformat(), "amount_cents": row.cents,
         "type": "income" if row.cents > 0 else "expense"}
        for row in schedule if issue <= row.day < issue + timedelta(days=horizon)
    ]
    # Independent baseline follows the published income-first convention.
    balance = low = opening
    for event in sorted(events, key=lambda e: (e["date"], e["type"] == "expense")):
        balance += event["amount_cents"]
        low = min(low, balance)
    model = run_decision({
        "as_of": issue.isoformat(), "starting_balance_cents": opening,
        "horizon_days": horizon, "events": events, "simulation": SIMULATION,
    })
    risk = model["risk"]
    return {
        "scheduled": Prediction(low, low, low, 1_000_000 if low < RESERVE else 0),
        "simulated": Prediction(
            risk["minimum_balance_p10_cents"], risk["minimum_balance_p50_cents"],
            risk["minimum_balance_p90_cents"], model["guidance"]["reserve_breach_probability_ppm"],
            model["guidance"]["sampling_lower_low_cents"],
        ),
    }


def score(pairs: list[tuple[Prediction, int]]):
    """Score strict reserve breaches and inclusive P10–P90 intervals."""
    n = len(pairs)
    if n == 0:
        raise ValueError("Missing holdout observations")
    absolute = missed = covered = brier = 0
    for prediction, actual in pairs:
        breach = actual < RESERVE
        absolute += abs(prediction.median - actual)
        missed += int(breach and prediction.p10 > RESERVE)
        covered += int(prediction.p10 <= actual <= prediction.p90)
        brier += (prediction.breach_ppm - 1_000_000 * int(breach)) ** 2
    return {
        "n": n, "mean_absolute_error_cents": str(Fraction(absolute, n)),
        "false_reassurance_count": missed, "covered_count": covered,
        "brier": str(Fraction(brier, n * 10**12)),
    }


def synthetic_report(shift_days: int = 3):
    if not 0 <= shift_days <= 5:
        raise ValueError("Paycheck must fall inside each evaluation week")
    samples = {"day": {"scheduled": [], "simulated": []},
               "week": {"scheduled": [], "simulated": []}}
    for start in HOLDOUTS:
        prior = start - timedelta(days=1)
        plan = (Entry(start + timedelta(days=1), 30_000, prior),
                Entry(start + timedelta(days=2), -25_000, prior))
        opening = week_low = 10_000
        weekly = predict(start, opening, plan, 7)
        for index in range(7):
            day = start + timedelta(days=index)
            daily = predict(day, opening, plan, 1)
            # Reveal actual postings only after issuing today's forecasts.
            low = opening
            if index == 1 + shift_days:
                opening += 30_000
            if index == 2:
                opening -= 25_000
            low = min(low, opening)
            week_low = min(week_low, low)
            for key, prediction in daily.items():
                samples["day"][key].append((prediction, low))
        for key, prediction in weekly.items():
            samples["week"][key].append((prediction, week_low))
    return {
        "evidence": "synthetic", "shift_days": shift_days,
        "origins": [d.isoformat() for d in HOLDOUTS],
        **{period: {key: score(pairs) for key, pairs in methods.items()}
           for period, methods in samples.items()},
    }


def historical_report(study: dict):
    """Score independently archived snapshots against complete observed daily lows.

    Sources must have been frozen before each forecast date. Never reconstruct
    the schedule from a current database containing future edits. Self-reported
    provenance and consent must be verified separately before research use.
    """
    evidence = study["evidence"]
    if evidence not in ("synthetic", "consented"):
        raise ValueError("Unknown evidence type")
    horizon = study["horizon_days"]
    if type(horizon) is not int or horizon not in (1, 7):
        raise ValueError("Choose daily or weekly holdouts")
    origins = [date.fromisoformat(day) for day in study["origins"]]
    if not origins or len(origins) > 366:
        raise ValueError("Require 1 to 366 frozen origins")
    if any((b - a).days < horizon for a, b in zip(origins, origins[1:])):
        raise ValueError("Overlapping or unordered holdouts")
    expected = {d.isoformat() for d in origins}
    if set(study["snapshots"]) != expected:
        raise ValueError("Incomplete snapshots")

    def cents(value):
        if type(value) is not int or abs(value) > 10**12:
            raise ValueError("Invalid cents")
        return value

    issued = {}
    for origin in origins:
        snapshot = study["snapshots"][origin.isoformat()]
        cutoff = date.fromisoformat(snapshot["known_on"])
        if cutoff >= origin or len(snapshot["schedule"]) > 500:
            raise ValueError("Invalid snapshot date or size")
        schedule = tuple(
            Entry(date.fromisoformat(row["day"]), cents(row["cents"]),
                  date.fromisoformat(row.get("known_on", snapshot["known_on"])))
            for row in snapshot["schedule"]
        )
        if any(row.known_on > cutoff for row in schedule):
            raise ValueError("Schedule learned after snapshot cutoff")
        if any(not origin <= row.day < origin + timedelta(days=horizon) for row in schedule):
            raise ValueError("Scheduled date outside holdout window")
        issued[origin] = predict(origin, cents(snapshot["opening_cents"]), schedule, horizon)

    # Keep holdouts inaccessible to forecasting. Require a complete match so
    # difficult days can never disappear from the denominator.
    actual = study["daily_lows"]
    dates = {origin + timedelta(days=i) for origin in origins for i in range(horizon)}
    if set(actual) != {d.isoformat() for d in dates}:
        raise ValueError("Missing or extra observed days")
    pairs = {"scheduled": [], "simulated": []}
    for origin, forecasts in issued.items():
        realized = min(
            cents(actual[(origin + timedelta(days=i)).isoformat()]) for i in range(horizon)
        )
        if realized > study["snapshots"][origin.isoformat()]["opening_cents"]:
            raise ValueError("Observed low must include opening cash")
        for method, prediction in forecasts.items():
            pairs[method].append((prediction, realized))
    return {"evidence": evidence, "horizon_days": horizon,
            **{key: score(rows) for key, rows in pairs.items()}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--study", type=Path, help="Local frozen holdouts, one evidence type only")
    args = parser.parse_args()
    if args.study:
        try:
            report = historical_report(json.loads(args.study.read_text(encoding="utf-8")))
        except (ContractError, OSError, TypeError, ValueError, KeyError, OverflowError,
                AttributeError, RecursionError):
            parser.error("Cannot score these holdouts. Check snapshots, dates and integer cents.")
    else:
        report = [synthetic_report(0), synthetic_report()]
    print(json.dumps(report, indent=2))
