# Planning lab

An offline Web experiment for the sample household. Use fictional inputs only.
The lab is hidden by default. It requires a build with
`NEXT_PUBLIC_PLANNING_LAB=demo`, the demo marker and a usable plan.
It has no checkout, subscription check, real account support or bank connection.
Existing free comparisons and horizons remain available independently.

## Exercise it locally

From `web/`, use `NEXT_PUBLIC_PLANNING_LAB=demo pnpm dev` on an isolated
browser profile with no vault configured. Open Plan and scroll to Planning lab.
Try the $650 purchase and increase the window to 730 days. Add a 25% pay
cut, a seven-day delay and $150 surprise expense. Compare the low point,
first reserve breach, first day at or below zero and ending cash for each start.
For moving or a rent increase enter the *additional* monthly cost. Existing
rent remains scheduled. An early cancellation stops repeats after the entered
term, with any final charge due one month after the last repeat. For a lost job
enter 100% for the affected job. With no recovery date the cut lasts through
the window. Delayed pay outside the window contributes nothing within it.

Launch the browser test with a matching build and test process using
`NEXT_PUBLIC_PLANNING_LAB=demo pnpm test:e2e e2e/planning.spec.ts`.
On a standard build the same test checks that the lab is absent.
The unit tests run through `pnpm test`.

## Assumptions and limits

- All alternatives use one ledger schedule. The original and shocks-only
  rows separate the commitment from pay, savings and surprise effects.
  Estimates use zero random variation and fixed nominal prices. They cannot
  determine affordability or the likelihood of a particular shock.
- Up to 730 days, 100 schedules, 25,000 posted and occurrence records
  combined, 5,000 baseline events and 24 monthly commitment payments.
  Cancel terminates the worker. Unsupported inputs produce no replacement estimate.
- Payoff estimates use the existing monthly amortization engine, select active
  balances, pay minimums after interest and compare extras against minimums.
  These projections do not change the cash schedule. Failure to converge
  within 360 cycles yields no payoff date.
- A saved comparison contains the inputs, job label, low-point causes,
  key results, date, reserve and ledger revision. An optional review saves
  the last rolling 30-day projection including dated labels and amounts.
  A new review replaces it. Starting on day 7, one catch-up covers the
  latest week and reports earlier missed weeks without fabricating observations.
  On day 30 the prior window has ended. The comparison is historical and
  no due alert appears. Opting out erases the saved review. Other open
  tabs refresh on storage changes. No background reminders.
- Each review covers today through day 29 inclusive. A hypothetical monthly
  savings transfer retains its original day through short months. Entering
  zero and saving stops that goal. Past transfers must be recorded separately.
  The review checks the sum of opening cash and dated changes against the
  contract timeline and checks each saved total before comparing the two.
- Browser storage key `montecarlo_demo_planning_v1` holds up to 20 snapshots
  plus a review, limited to 500,000 JSON characters. Storage and export are
  plaintext. Neither the vault nor ledger backup includes them. Concurrent
  changes detected before writing require a reload. Saves and opt-out use an exclusive Web Lock. Browsers without
  Web Locks can inspect existing results but cannot save changes. Do not promote this prototype to real plans
  before profile isolation, atomic conflict handling, free read and export
  after downgrade, and device qualification.
- The unmounted `householdResearch` prototype isolates a single household
  and supports at most 20 jobs and ten years. Monthly earnings end after
  each job's work period. Costs change by the entered inflation rate every
  year. Positive assets earn the entered nominal annual rate divided by 12.
  Negative assets represent cumulative shortfalls. Taxes, benefits,
  borrowing, market volatility and longevity risk are omitted. Never use
  this example for retirement decisions.
