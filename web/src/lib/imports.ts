import { daysBetween, isIsoDate } from "./dates";
import { recordPaydayReceipt, type EditResult } from "./ledger-edits";
import type { Line } from "./statement";
import type { LedgerState, TransactionItem } from "./types";
import { parseLedgerState } from "./validate";

export interface ReviewRow extends Line {
  possibleDuplicate: boolean;
  selected: boolean;
  category: string;
  categoryConflict: boolean;
  reason: string;
  kind?: "Expense" | "Income";
  schedule?: number;
  payday?: string;
}

export const merchant = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const special = /\b(?:refunds?|returns?|transfers?|xfer|reversals?|reimbursements?|adjustments?)\b/i;

export const CATEGORY_PREFERENCE = "montecarlo_suggest_categories_v1";
type Preferences = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// Only the switch persists. Names and corrections come from the currently
// displayed ledger, never a separate merchant cache or another household.
export function categoryPreference(enabled?: boolean, storage?: Preferences) {
  try {
    const store = storage ?? window.localStorage;
    if (enabled === true) store.setItem(CATEGORY_PREFERENCE, "on");
    if (enabled === false) store.removeItem(CATEGORY_PREFERENCE);
    const active = store.getItem(CATEGORY_PREFERENCE) === "on";
    return { active: enabled ?? active, verified: enabled === undefined || active === enabled };
  } catch {
    return { active: enabled ?? false, verified: false };
  }
}

export function expenseRules(state: LedgerState, today: string) {
  const result = new Map<string, string | null>();
  const linked = new Set(state.bill_occurrences.flatMap(row =>
    row.transaction_id == null ? [] : [String(row.transaction_id)]));
  for (const tx of state.transactions) {
    if (tx.type !== "Expense" || tx.date > today || linked.has(String(tx.id))) continue;
    const key = merchant(tx.description ?? "");
    const category = tx.category?.trim();
    if (!key || special.test(key) || !category || category.length > 40 ||
        /^(?:spending|income|adjustment)$/i.test(category)) continue;
    const prior = result.get(key);
    // Two incompatible prior choices require review regardless of row order.
    result.set(key, prior === undefined || prior === category ? category : null);
  }
  return result;
}

export function needsClassification(line: Line) {
  return special.test(line.description) || special.test(line.sourceKind ?? "");
}

export function selectUnmatched(rows: ReviewRow[]): ReviewRow[] {
  return rows.map(row => row.possibleDuplicate || row.categoryConflict || needsClassification(row) ? row : { ...row, selected: true });
}

export function review(lines: Line[], state: LedgerState, rules: ReadonlyMap<string, string> = new Map(),
  history: ReadonlyMap<string, string | null> = new Map()): ReviewRow[] {
  const byValue = new Map<string, number>();
  const byMerchant = new Map<string, number>();
  const key = (line: Omit<Line, "description">) => JSON.stringify([line.date, line.amount_cents]);
  const named = (line: Omit<Line, "description"> & {description?: string}) =>
    JSON.stringify([key(line), merchant(line.description ?? "")]);
  for (const row of state.transactions) {
    byValue.set(key(row), (byValue.get(key(row)) ?? 0) + 1);
    byMerchant.set(named(row), (byMerchant.get(named(row)) ?? 0) + 1);
  }
  // Reserve exact matches before considering descriptions that differ.
  // One existing coffee covers just one of two identical purchases.
  const exactMatches = lines.map(line => {
    const count = byMerchant.get(named(line)) ?? 0;
    if (!count) return false;
    byMerchant.set(named(line), count - 1);
    byValue.set(key(line), byValue.get(key(line))! - 1);
    return true;
  });
  return lines.map((line, index) => {
    const matches = byValue.get(key(line)) ?? 0;
    if (!exactMatches[index] && matches) byValue.set(key(line), matches - 1);
    const name = merchant(line.description);
    const ambiguous = needsClassification(line);
    const eligible = !ambiguous && line.amount_cents < 0;
    const rule = eligible ? rules.get(name) : undefined;
    const prior = eligible ? history.get(name) : undefined;
    const categoryConflict = !rule && prior === null;
    const food = /\b(?:grocery|groceries|supermarket)\b/.test(name);
    const category = line.amount_cents > 0 ? "Income" : categoryConflict ? "" : rule || prior || (food ? "Groceries" : "Spending");
    const reason = ambiguous ? "Possible transfer, refund or correction. Only include actual income or spending." : line.amount_cents > 0 ? "Deposit" :
      rule ? "Your merchant rule for this session" :
      categoryConflict ? "Past expenses use different categories. Enter one before including this entry." :
      prior ? "Matching description in your recorded expenses" : food ? "Grocery keyword" : "Unknown merchant";
    const kind = ambiguous ? undefined : line.amount_cents > 0 ? "Income" : "Expense";
    return { ...line, category, categoryConflict, reason, kind, selected: false, possibleDuplicate: exactMatches[index] || matches > 0 };
  });
}

function exact(value: bigint) {
  if (!Number.isSafeInteger(Number(value))) throw Error("Total outside the supported range.");
  return Number(value);
}

// Compose one candidate, then use the same guarded save as other Money edits.
// Each matched group consumes a single payday even for split deposits.
export function prepareImport(state: LedgerState, rows: ReviewRow[], today: string) {
  const chosen = rows.filter(row => row.selected);
  const paydays = new Map<number, { date: string; total: number; next?: string }>();
  const ids = new Set(state.transactions.map(tx => String(tx.id)));
  const transactions: TransactionItem[] = [];
  let nextId = ids.size, total = 0n, incomes = state.incomes;
  for (const row of chosen) {
    const { date, amount_cents, description, schedule, payday } = row;
    if (!isIsoDate(date) || date > today || !description.trim() || !Number.isSafeInteger(amount_cents) || !amount_cents)
      throw Error("Use only posted transactions dated through today with a description and nonzero amount.");
    // Imported activity must stay editable. Adjustment is reserved for system history.
    if (row.kind !== (amount_cents > 0 ? "Income" : "Expense"))
      throw Error("Classify this entry as income or spending, or exclude it.");
    if (!row.category.trim() || row.category.trim().length > 40) throw Error("Use a category of 1 to 40 characters.");
    if (schedule !== undefined) {
      const income = state.incomes[schedule];
      if (income?.id == null || amount_cents < 0 || !payday) throw Error("Choose a valid deposit and payday.");
      const group = paydays.get(schedule);
      if (group) {
        if (group.date !== payday) throw Error("Import one payday per job at a time. Select only its deposits.");
        group.total = exact(BigInt(group.total) + BigInt(amount_cents));
      } else {
        const result = recordPaydayReceipt({ ...state, incomes }, {
          incomeId: income.id, scheduledDate: payday, date, amountCents: amount_cents, expectedUpdatedAt: state.updated_at,
        });
        if (!result.ok) throw Error(result.error);
        // Use only the validated schedule change. Preserve every original
        // deposit below, with its statement description, date and category.
        incomes = result.state.incomes;
        paydays.set(schedule, { date: payday, total: amount_cents, next: incomes.find(i => i.id === income.id)?.next_payday });
      }
    }
    while (ids.has("tx-" + ++nextId)) { /* skip existing identifiers */ }
    transactions.push({ id: "tx-" + nextId, date, description, amount_cents, category: row.category.trim(),
      type: row.kind });
    total += BigInt(amount_cents);
  }
  if (!chosen.length) throw Error("Select the entries you want to add.");
  const parsed = parseLedgerState({
    ...state, incomes, transactions: [...state.transactions, ...transactions],
    current_balance_cents: exact(BigInt(state.current_balance_cents) + total), updated_at: new Date().toISOString(),
  });
  if (!parsed.ok) throw Error(parsed.error);
  return { before: state, after: parsed.state, count: chosen.length, total: exact(total), paydays };
}

export type Batch = ReturnType<typeof prepareImport>;

export function importEdit(state: LedgerState, batch: Batch, undo = false): EditResult {
  if (state !== (undo ? batch.after : batch.before))
    return { ok: false, error: "The ledger changed. Review again before saving." };
  return { ok: true, state: undo ? { ...batch.before, updated_at: new Date().toISOString() } : batch.after };
}

export function recurring(rows: TransactionItem[]) {
  const groups = new Map<string, TransactionItem[]>();
  for (const row of rows) {
    if (!row.description || row.type === "Adjustment" || special.test(row.description)) continue;
    const key = row.type + ":" + merchant(row.description);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(group => {
    if (group.length < 3) return [];
    const last = group.sort((a,b) => a.date.localeCompare(b.date)).slice(-3);
    const gaps = [daysBetween(last[0].date, last[1].date), daysBetween(last[1].date, last[2].date)];
    const cadence = [7, 14, 30].find(n => gaps.every(d => Math.abs(d - n) <= (n === 30 ? 4 : 2)));
    if (!cadence || last.some(row => Math.abs(row.amount_cents / last[1].amount_cents - 1) > 0.25)) return [];
    return [{ cadence, latest: last[2] }];
  });
}

export function reminderDue(enabled: boolean, hour: number, today: string, last?: string) {
  return enabled && hour >= 8 && hour < 20 && last !== today;
}

type BankEntry = Line & { id: string; status: "pending" | "posted" };
export interface BankFeed { read(): Promise<{ fresh: boolean; entries: BankEntry[] }> }
export const bank: BankFeed | null = null;

export async function bankPreview(feed: BankFeed | null = bank) {
  if (!feed) throw Error("Banking is disconnected.");
  const { fresh, entries } = await feed.read();
  if (!fresh) throw Error("Statement is stale.");
  const posted = new Map<string, BankEntry>();
  for (const entry of entries) {
    if (entry.status !== "posted") continue;
    const prior = posted.get(entry.id);
    if (!entry.id || prior && (prior.date !== entry.date || prior.amount_cents !== entry.amount_cents || prior.description !== entry.description))
      throw Error("Conflicting posted entries.");
    posted.set(entry.id, entry);
  }
  return [...posted.values()];
}
