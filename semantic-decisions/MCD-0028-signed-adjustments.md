# MCD-0028 — Keep signed balance corrections fixed

- Status: accepted
- Contract: 3.0 (simulation 2.0)
- Audit ref: MC-F14
- Introduced in: 3.0

## Decision

A signed balance correction records a specified amount. Preserve it on every simulated
path and skip all variation draws for it. Only expense events receive expense category
overrides. Keep income variation, bill variation and surprise generation
unchanged. The optional fixed purchase remains independent of this rule.

For generated surprises, preserve the timeline's date and sequence priority. Break ties
by appending after scheduled events. Using the retained event count as a new index could
put an expense before a same-day correction when excluded inputs left gaps. This changes
the lowest balance even though the closing amount is unchanged.

## Why

For $100 opening cash, a +$500 correction and a $200 bill, the schedule ends at $400.
With ±10% expense variation and no surprises the bill cannot exceed $220. Contract 2.0
nevertheless reported a dip in all 200 paths at seed 7 because it treated the positive
correction as an expense and clamped it to zero. A negative correction was varied like
a bill. Signed scaling would preserve direction but introduce an unsupported range around
known cash. Using the income branch would couple corrections to payroll assumptions.
Skipping the draw leaves the random stream for other events independent of corrections.

## Compatibility and checks

Explicit versions 1.0 through 2.0 retain the old result and draw order. Omitted versions
in permissive engine calls follow MCD-0027. Public validation still requires an explicit
supported version. This change does not rewrite a stored ledger or change the snapshot format.

The stochastic fixtures `legacy-adjustment-clamp` and `fixed-positive-adjustment` use the
same inputs with different version labels. `fixed-negative-adjustment` checks a −$45
correction with a +50% category override followed by a variable $60 bill. With a $100
opening, the bill must receive the first random draw and the correction must remain −$45.
In `surprise-after-filtered-events` the first trial misses and the second hits. After
three excluded rows, 50 cents becomes 250 then 150. The low stays at 50 cents.
