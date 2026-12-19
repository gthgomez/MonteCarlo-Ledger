# Move an encrypted Web file to Python and back

This is an offline transfer of the Web encrypted file format
`MonteCarlo.Web.1`. It includes a supported ledger snapshot (2.0–2.3) and
Web financial settings (1 or 2). Use the encrypted file option in Web.
The plain JSON ledger export, cloud vault objects and Android native backup
have different formats. This command never contacts a vault or changes a
subscription.

## Recover safely

Install the Python package first. Close other ledger programs. Start in a
private directory outside the source tree with no vault configuration.
Keep the source backup and password in separate secure locations. Passwords
are read through a hidden terminal prompt and cannot be recovered here.

```sh
export MC_LEDGER_DB="$PWD/recovered.db"
python -m monte_carlo_ledger.local_backup verify plan.json
python -m monte_carlo_ledger.local_backup restore plan.json
python -m monte_carlo_ledger.local_backup export another-copy.json
```

- Verify authenticates and validates the file without opening a database.
- Confirm the destination in the prompt. Type `CREATE` for a fresh ledger.
  Existing databases must be at the current schema. Type `REPLACE` only
  after checking the target. Restore stages data in a private directory,
  backs up the existing SQLite database beside it, and replaces records and
  the Web settings profile in one SQLite transaction. It clears the previous
  bank balance reference. Validation failure or an interrupted transaction
  leaves the original records intact. A concurrent edit during confirmation
  stops replacement. A working directory containing `.ledger-sync.json`
  blocks restore. Keep the recovered database separate from all linked
  profiles to avoid sending unrelated records to a vault.
- SQLite files, including temporary staging files and `*.prior-*.bak`,
  are **unencrypted**. Use protected local storage. A hard interruption can
  leave temporary files in the destination directory. To inspect the prior
  copy, point `MC_LEDGER_DB` at a separate copy of the printed backup path.
  Check transactions, reserve and next due slots before using any plan.
- Python retains the Web settings for re-export. Its CLI and forecasts use
  their own assumptions. Review those separately. If the local records
  change, export requires an explicit reviewed settings profile again.
- Export requires a new filename and matching passwords of at least 14
  characters. The file is decrypted and checked before exclusive publication.
  The destination must support hard links. The file limit is 32 MiB. A
  browser's own storage capacity may be lower.

## Export a Python-originated or edited plan

Create a private `settings.json` using the shape below. These example amounts
are synthetic. Replace them with your reviewed values, including the reserve
in cents, window, budget and risk assumptions. Keep this plaintext file
private. Run the following command from the same isolated directory.

```sh
python -m monte_carlo_ledger.local_backup export reviewed-plan.json --settings settings.json
```

```json
{
  "schemaVersion": 1,
  "savedAt": "2026-12-19T00:00:00Z",
  "assumptions": {
    "horizonDays": 90, "runs": 500, "seed": 42,
    "quantileNum": 1, "quantileDen": 10,
    "incomeVariationMin": -8, "incomeVariationMax": 8,
    "expenseVariationMin": 0, "expenseVariationMax": 0,
    "surpriseProbabilityPpm": 150000, "surpriseAmountMin": 2000,
    "surpriseAmountMax": 15000, "surpriseIntervalDays": 14,
    "reserveCents": 25000
  },
  "budgetTargets": {"monthlyLimitCents": null, "categories": {}}
}
```

Use Web's encrypted restore to open the new file and review its replacement
prompt. SQLite may normalize optional fields, snapshot version and timestamps.
The exchange rejects unsupported schema fields and integer amounts beyond
Web's safe-integer range. It excludes unsaved drafts, demo planning snapshots,
browser-only preferences, local import rules, Android-specific data and
billing records. Keep native backups for those surfaces.

## Regression evidence

Run `python -m pytest tests/test_local_backup.py -v` with Web dependencies
installed and Node 22 or newer. Synthetic tests call the actual TypeScript
WebCrypto writer and reader via Node, exercise SQLite restart and rollback,
check the normalized fingerprint, moved rent slot, posted cents and profile,
and reject wrong passwords, corrupted envelopes, invalid settings, stale
exports, linked vault directories and edits during confirmation. A Node
interoperability test does not exercise the browser file picker.
