# Monte Carlo Ledger

Monte Carlo Ledger is a local-first finance project focused on a more useful question than
"what is my current balance?":

> How much can I spend while keeping my reserve through the plan window, and how fragile is that plan under my assumptions?

The project combines a ledger-first SQLite core, a deterministic cash-flow timeline, and a bounded
Monte Carlo risk model. Use the browser workspace for daily financial decisions or the local
Python CLI and API for terminal workflows and integrations.

> **Companion app:** [MonteCarloLedger-Android](https://github.com/gthgomez/MonteCarloLedger-Android) — deterministic bill pacing and AES-GCM encrypted backups on Android.

## See it in action

Follow a synthetic household from its 90-day cash-flow forecast into a $650 purchase scenario, a late-paycheck comparison, and a new recurring bill.

<a href="docs/showcase/media/workflow.mp4"><img src="docs/showcase/media/preview.gif" alt="Recorded local workflow: Follow a synthetic household from its 90-day cash-flow forecast into a $650 purchase scenario, a late-paycheck comparison, and a new recurring bill." width="900"></a>

[Watch or download the MP4](docs/showcase/media/workflow.mp4) · [Capture notes and reproduction](docs/showcase/README.md)

**What you are seeing:** All amounts and obligations shown are synthetic sample data. Forecasts and what-if results are computed by the real client-side Contract 2.0 engine; no bank account, private ledger, or cloud vault was accessed.

**Demo status:** [Open web companion](https://montecarlo-ledger.vercel.app/). The public URL returned HTTP 200 on 2026-10-30; cloud synchronization was not exercised. The local Python CLI/API and browser companion are distinct surfaces.

<table>
<tr>
<td width="50%"><img src="docs/showcase/media/01-forecast.jpg" alt="Synthetic household dashboard: computed safe-to-spend and cash-flow timeline." width="100%"><br><strong>1. Synthetic forecast</strong><br>Synthetic household dashboard: computed safe-to-spend and cash-flow timeline.</td>
<td width="50%"><img src="docs/showcase/media/02-decisions.jpg" alt="Decision Studio: local hypothetical-purchase scenario and comparison." width="100%"><br><strong>2. Hypothetical purchase</strong><br>Decision Studio: local hypothetical-purchase scenario and comparison.</td>
</tr>
<tr>
<td width="50%"><img src="docs/showcase/media/03-income-delay.jpg" alt="Delayed-income scenario; client-side Contract 2.0 calculations on sample data." width="100%"><br><strong>3. Late paycheck</strong><br>Delayed-income scenario; client-side Contract 2.0 calculations on sample data.</td>
<td width="50%"><img src="docs/showcase/media/04-sample-ledger.jpg" alt="Added Demo Bike Maintenance to the synthetic household recurring bills." width="100%"><br><strong>4. Sample recurring bill</strong><br>Added Demo Bike Maintenance to the synthetic household recurring bills.</td>
</tr>
</table>

Captured from [`41b190b58730`](https://github.com/gthgomez/MonteCarlo-Ledger/tree/41b190b5873041f75651055f925a5bf38219ea8a) on 2026-10-30. Those frames show the previous single-screen companion. The current companion is organized around Home, Money, Budget, Bills, Plan, Future, and Advanced. The GIF is a compact preview; the MP4 preserves the recorded workflow timing.

![Monte Carlo Ledger architecture overview](./docs/assets/architecture-overview.svg)

## At a Glance

- **Problem**: most budget tools show balances, but not cash-flow fragility.
- **Approach**: model future income and bills on a real timeline, then stress-test that forecast.
- **Surfaces**: local CLI for day-to-day use and a local-only FastAPI surface for integrations.
- **Engineering focus**: integrity-first persistence, explicit migrations, package boundaries,
  typed/linted quality gates, and regression coverage.

## Why It Stands Out

- **Ledger-first accounting**: balance is derived from transactions, not treated as an editable
  source of truth.
- **Deterministic forecast first**: recurring bills and income are merged into a real future
  timeline before simulation happens.
- **Probabilistic stress test second**: the Monte Carlo layer measures how robust that forecast is
  under bounded variance.
- **Local-first by design**: SQLite, no hosted dependencies, and a deliberately local-only API
  surface.
- **Engineering discipline**: package layout, schema migrations, foreign-key enforcement,
  regression tests, Ruff, Pyright, and CI.

## What You Can Do With It

- Record income, bills, and reconciliation adjustments in a ledger-backed system.
- Forecast the next 90 days of balance changes from scheduled obligations and income.
- Calculate a "safe to spend" number from the simulated trough distribution (a configurable
  quantile of the Monte Carlo minimum-balance outcomes).
- Run Monte Carlo scenarios to see how income variance and surprise expenses affect that answer.
- Inspect the same logic through a local API without exposing financial data to a hosted service.

## Why This Project Is Interesting To Review

- It is not just a budgeting wrapper around a database. The repo has an actual forecasting model,
  risk layer, and persistence integrity story.
- It shows the difference between product logic and toy math: deterministic baseline first,
  stochastic overlay second.
- It treats trust as a feature. Integer cents, ledger reconciliation, and foreign-key enforcement
  are all explicit design decisions, not accidental implementation details.

## Quick Start

### Requirements

- Python 3.10+
- SQLite 3.25.0+

### Install

```bash
git clone https://github.com/gthgomez/MonteCarlo-Ledger.git
cd MonteCarlo-Ledger
pip install -e .
```

For development:

```bash
pip install -e .[dev]
```

### Run the CLI

```bash
python -m monte_carlo_ledger
```

On first run, the app walks through onboarding and stores data in `ledger.db` at the repo root.
That file is gitignored and should remain local-only because it contains personal financial data.

### Run the API

This API is intentionally local-only. It has no authentication and should not be exposed publicly.

```bash
python -m uvicorn monte_carlo_ledger.api:app --reload --host 127.0.0.1 --port 8000
```

### Web Dashboard & Cloud Sync

The Web companion is available at:
👉 **[https://montecarlo-ledger.vercel.app](https://montecarlo-ledger.vercel.app)**

The Web app runs Contract 3.0 simulations in the browser. Balance corrections keep their signed amounts on every simulated path. Your ledger stays there unless you
choose to export or sync it. The optional vault receives an encrypted snapshot and sync
metadata. A Web push also stores validated budget targets and forecast settings (reserve, plan
window, and risk assumptions) in a separate encrypted settings object under a derived vault ID,
bound to the ledger revision that was just pushed. A vault pull replaces the ledger rather than
merging records. If matching settings cannot be recovered, the Web app withholds spending guidance
across reloads until you review the settings. See [what syncs and how to
recover](docs/VAULT_COMPATIBILITY.md#what-follows-the-ledger) and the
[Web/Python qualification plan](docs/campaign/WEB_PYTHON_QUALIFICATION.md).

An already loaded tab can record edits without a connection. Opening the site in a new tab
still requires the app to load from its host; do not rely on it for an offline restart.

In the web workspace, **Home** distinguishes recorded cash, modeled Safe-to-Spend, and the
lowest balance on the exact schedule. **Money** tracks one manual cash pool with posted
activity and expected income. Use **Record receipt** on a paycheck schedule to post actual
income and advance that specific payday together. **Bills** shows due obligations and payment
history. **Future** shows dated cash flow and modeled outcome ranks, and **Plan** compares
what-if decisions without changing the ledger.

Press **Ctrl+K** or **⌘K** to find a section, an action, or matching recorded activity. The eye
button hides financial details in the current tab; it does not encrypt local browser storage.
The web workspace follows the system theme unless you select a light or dark override. Browsers
that support web app installation can launch MonteCarlo in a standalone window. The app does
not install a service worker or cache ledger/API responses for offline navigation.

The [modern workspace campaign receipt](docs/campaign/MODERN_WEB_QUALIFICATION.md) describes the
baseline, financial behavior changes, and qualification scope.

You can synchronize your local CLI ledger with the vault (backed by Turso libSQL):

```bash
# 1. Initialize a private vault (derives local PBKDF2 keys, never sent to server).
#    The passphrase is never a command-line argument (that would leak it into shell
#    history) and is never stored on disk: use MC_LEDGER_SYNC_PASSPHRASE or the
#    hidden prompt.
export MC_LEDGER_SYNC_PASSPHRASE   # optional; otherwise you'll be prompted (hidden)
python -m monte_carlo_ledger sync init <vault_id>

# 2. Push encrypted ledger snapshot to the cloud vault
python -m monte_carlo_ledger sync push

# 3. Pull and decrypt vault state on another machine
python -m monte_carlo_ledger sync pull

# Legacy configs that stored a plaintext passphrase still work with a warning;
# remove the credential from disk with:
python -m monte_carlo_ledger sync lock
```

### Example Endpoint

`GET /safe-to-spend?days_ahead=30`

Example response:

```json
{
  "safe_spend_cents": 45200,
  "projected_low_point_cents": 51800,
  "days_ahead": 30,
  "as_of": "2026-10-11"
}
```

If the cached balance and ledger diverge, the API returns `409 Conflict` instead of serving a
potentially misleading number.

`/safe-to-spend` is quantile-based (MCD-0008): it runs the seeded Monte Carlo simulation and
returns the configured quantile of the simulated trough distribution minus any reserve — not the
deterministic low point. The deterministic low point is returned separately as
`projected_low_point_cents`. The default quantile is 1/10. Simulated quantiles are estimates, not
guarantees. See the [calculation contract](./docs/engineering/calculation-contract.md) for the
exact semantics.

## Example Scenario

Imagine this setup:

- paycheck every two weeks
- rent due on the 1st
- utilities and phone due mid-month
- a few expected but irregular expenses

Monte Carlo Ledger builds the upcoming timeline, projects the balance path, finds the lowest point
across the selected plan window, and then asks a second question: "what if reality is a little
worse than the plan?" That is the point of the Monte Carlo layer. The result is a whole-window
estimate, not an amount that is guaranteed until the next paycheck.

## Quality Gates

```bash
python -m pytest -q
python -m ruff check .
python -m pyright
```

These checks also run in GitHub Actions.

## Project Layout

```text
.
├── README.md
├── pyproject.toml
├── LICENSE
├── monte_carlo_ledger/
│   ├── cli.py
│   ├── api.py
│   ├── ui.py
│   ├── dashboards.py
│   ├── workflows.py
│   ├── workflow_onboarding.py
│   ├── workflow_payments.py
│   ├── workflow_income.py
│   ├── workflow_account.py
│   ├── workflow_reporting.py
│   ├── db_manager.py
│   ├── budget_engine.py
│   ├── domain_rules.py
│   ├── scenario.py
│   ├── decisions.py
│   ├── contract/
│   │   ├── engine.py
│   │   ├── prng.py
│   │   ├── money.py
│   │   └── debt.py
│   └── schema.sql
├── docs/
│   ├── ARCHITECTURE.md
│   ├── engineering-walkthrough.md
│   ├── engineering/
│   │   └── calculation-contract.md
│   ├── archive/
│   │   └── upgrade-plan-2026-04-09.md
│   └── assets/
├── tests/
└── scripts/
```

`workflows.py` acts as a stable facade over smaller domain-specific workflow modules.

## Engineering Decisions

- **Integer cents only**: no floats in persisted or core monetary logic.
- **Ledger is authoritative**: stored balance is cached, reconciled, and never trusted blindly.
- **Foreign keys are enforced**: payment deletion no longer leaves orphaned bill occurrences behind.
- **Deterministic before probabilistic**: the Monte Carlo engine sits on top of a real event timeline.
- **Property-based invariants**: Hypothesis tests probe money parsing and recurrence logic across
  broad input ranges.

## Documentation

- [Architecture](./docs/ARCHITECTURE.md)
- [Engineering Walkthrough](./docs/engineering-walkthrough.md)
- [Calculation Contract](./docs/engineering/calculation-contract.md)
- [Archived Upgrade Plan](./docs/archive/upgrade-plan-2026-04-09.md)

## Versioning

Two version domains exist in this repository and are intentionally independent:

- **Package version** (`0.1.0` in `pyproject.toml`): the version of the installable
  `monte-carlo-ledger` distribution. It stays at `0.1.0` until a real release is cut; it is not
  bumped for documentation or metadata changes.
- **API contract version** (`2.0.0` in `monte_carlo_ledger/api.py`): the version advertised by the
  local FastAPI surface for its endpoint shapes. It changes only when the API's request/response
  contract changes, and may therefore differ from the package version.

The default (and currently only maintained) branch is `master`. That is an intentional choice, not
a leftover; there are no plans to rename it.

## Status

This is a working local tool with a public codebase. The API layer is intentionally local-only and
should be treated as a development convenience, not a production web service.

## License

MIT. See [LICENSE](./LICENSE).
