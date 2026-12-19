"""Product guidance alongside the unchanged raw contract result."""

from bisect import bisect_left
from math import ceil, log, sqrt
from typing import Any

from .contract.engine import SIMULATION_DEFAULTS, _run_scenario
from .contract.money import round_half_away


def _deterministic(scenario: dict, params: dict, fixed_orders: set[int] | None) -> bool:
    """Check input variation, never infer certainty from coincident samples."""
    if scenario.get("recurrences"):
        return False
    if (params["surprise_probability_ppm"] and params["surprise_amount_max"]
            and scenario["horizon_days"] >= params["surprise_check_interval_days"]):
        return False
    categories = {item["category"]: item for item in params.get("expense_category_variation") or []}
    for index, event in enumerate(scenario.get("events", [])):
        kind = event["type"]
        if kind == "adjustment" or index in (fixed_orders or ()):
            continue
        override = categories.get(event.get("category")) if kind == "expense" else None
        if override:
            if override["min"] != override["max"]:
                return False
        elif params[f"{kind}_variation_min"] != params[f"{kind}_variation_max"]:
            return False
    return True


def run_decision(
    scenario: dict[str, Any], fixed_orders: set[int] | None = None,
    *, preserve_payday_draws: bool = False, additional_orders: set[int] | None = None,
) -> dict[str, Any]:
    """Bound sampling noise for a model quantile, independently of model validity.

    The two-sided DKW 95% uniform CDF band assumes independent paths. Invert
    its upper edge to obtain a conservative lower order statistic. Never
    extrapolate a rank beyond the observed sample or endorse sparse inputs.
    """
    lows: list[int] = []
    result = _run_scenario(
        scenario, fixed_orders, sampled_lows=lows, preserve_payday_draws=preserve_payday_draws,
        additional_orders=additional_orders,
    )
    if not lows:
        return result
    params = {**SIMULATION_DEFAULTS, **scenario["simulation"]}
    n = len(lows)
    q = params["quantile_num"] / params["quantile_den"]
    rank = ceil(n * (q - sqrt(log(40) / (2 * n))))
    reserve = params["reserve_cents"]
    lower = lows[rank - 1] if rank > 0 and n >= 30 else None
    if _deterministic(scenario, params, fixed_orders):
        lower = lows[0]
    scheduled = result["forecast"]["minimum_balance_cents"]
    if scheduled <= reserve:
        message = "The schedule reaches or falls below your reserve."
    elif result["risk"]["safe_to_spend_cents"] <= 0:
        message = "The simulated estimate leaves no room above your reserve."
    elif lower is None:
        message = "Too few simulations to distinguish the estimate from sampling noise."
    elif lower <= reserve:
        message = "Borderline estimate. Sampling uncertainty reaches your reserve."
    elif scenario["horizon_days"] == 0 or not any(
        event["type"] == "expense" and index not in (fixed_orders or ())
        for index, event in enumerate(scenario.get("events", []))
    ):
        message = "Check missing bills and income before relying on this estimate."
    else:
        message = "Above reserve under these assumptions. Missing bills or late pay can change this."
    result["guidance"] = {
        "reserve_cents": reserve,
        "sampling_lower_low_cents": lower,
        "reserve_breach_probability_ppm": round_half_away(bisect_left(lows, reserve) * 1_000_000, n),
        "message": message,
    }
    return result
