# Review a Web statement before posting

Open **Money → Statements and receipts** in a private plan. Save a backup first.
Choose the date order, decimal style and encoding for posted USD transactions.
Check the preview against the statement, including the sign of each amount.
Leave out payments already in your starting balance. Use the transfers journal
for movements between accounts included in your cash total.

**Select unmatched entries without warnings** skips likely overlaps and rows
whose wording may describe transfers, refunds or corrections. It preserves
decisions you already made on those rows. Suggestions depend on the description
and any Kind, Type or Transaction Type column. They can miss unfamiliar wording.
Check every page of the preview before confirming.

- For an actual $25 airport shuttle charge labeled “Airport transfer,” select
  **Add as expense**. A transfer to your own savings should stay excluded.
- For a deposit, choose **Add as income** only if it represents income. Exclude
  refunds and corrections if counting them as income would be misleading. This
  importer does not apply refunds against earlier expenses.
- Match a scheduled payday only to its actual deposit or split deposits.
  Check the resulting next date. Deleting a posted deposit later does not
  automatically move a paycheck schedule back.

Confirm the selected count, net change and ledger total. Only ordinary income
and expenses are posted. An earlier development build could interpret the word
“transfer” as a system adjustment, hiding real spending from budgets and
preventing normal edits. The importer cannot create these system entries now.
Existing system history is unchanged.

Use **Undo last import** before another ledger edit or leaving Money to restore
the batch and pay schedules together. After reopening, edit or remove individual
imported entries in activity. Normal restrictions apply once linked to bills.
For an earlier erroneous system adjustment, compare against a known-good backup
before replacing anything. Never add another debit for the same outflow.

Regression coverage lives in `web/src/lib/__tests__/imports.test.ts` and
`web/e2e/imports.spec.ts`. A synthetic plan with $100 cash, a $25 shuttle,
a $60 internal transfer and a $3 café purchase ends with $72 after the shuttle
is explicitly included. The transfer stays excluded.

## Optional category suggestions

In Money, turn on **Suggest categories from this plan’s past expenses** to
reuse your recorded choices. The browser remembers only the on/off setting,
which applies to any plan opened there. At each preview, the app checks the
current plan for expense descriptions matching after whitespace and case
normalization. It skips future entries, linked bills, generic spending labels
and possible transfers or refunds. A change to an expense category in activity
affects the next preview. Normal ledger sync and export rules still apply to
your posted entries.

When previous categories disagree, bulk selection skips that merchant.
Choose the category and select the entry yourself. A rule saved with
**Remember category while Money stays open** takes priority for subsequent
previews until leaving Money. Replacing a session rule requires confirmation.
Use **Reset merchant rules** to clear those choices and switch off suggestions
from past expenses. Your transaction history stays intact. If the browser
cannot verify the preference, check it again after reopening Money.
