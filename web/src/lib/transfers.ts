import { isIsoDate } from "./dates";
import { parseDollarsToCents } from "./ledger-edits";
import { verifyLedgerWrite } from "./ledger-write-receipt";
import { defaultLedgerLockManager, LEDGER_LOCK_NAME, LEDGER_STORAGE_KEY, TRANSFER_STORAGE_KEY } from "./persistence";
import type { PersistenceResult, SyncStorage } from "./sync-state";

// Both accounts already contribute to recorded cash. Never create paired
// ledger adjustments: one could be edited or deleted without its counterpart.
export type Transfer = { from: string; to: string; date: string; cents: number };

function valid(item: Transfer) {
  return item && typeof item.date === "string" && isIsoDate(item.date) &&
    Number.isSafeInteger(item.cents) && item.cents > 0 &&
    [item.from, item.to].every(s => typeof s === "string" && s.trim() && s.length <= 40) &&
    item.from.trim().toLowerCase() !== item.to.trim().toLowerCase();
}

export function transfer(from: string, to: string, date: string, amount: string, today: string): Transfer {
  const item = { from: from.trim(), to: to.trim(), date, cents: parseDollarsToCents(amount) ?? 0 };
  if (!valid(item) || /[\u0000-\u001f\u007f]/.test(item.from + item.to) || date > today) {
    throw Error("Use two different account labels, a date through today and a positive amount with at most two decimals.");
  }
  return item;
}

export function readTransfers(raw: string | null): Transfer[] {
  if (raw === null) return [];
  const data = JSON.parse(raw);
  if (data?.version !== 1 || !Array.isArray(data.entries) || !data.entries.every(valid))
    throw Error("Unknown transfer history. The saved data was left untouched.");
  return data.entries;
}

export function encodeTransfers(entries: Transfer[]) {
  if (!entries.every(valid)) throw Error("Invalid transfer.");
  return entries.length ? JSON.stringify({ version: 1, entries }) : null;
}

const changed = "The ledger or transfers changed in another tab. Reload before editing transfers.";

// One atomic localStorage key, with the same lock as ledger replacement.
export function commitTransfers(
  storage: SyncStorage, ledger: string, previous: string | null, entries: Transfer[],
): PersistenceResult {
  if (storage.getItem(LEDGER_STORAGE_KEY) !== ledger || storage.getItem(TRANSFER_STORAGE_KEY) !== previous)
    return { ok: false, error: changed };
  readTransfers(previous);
  const raw = encodeTransfers(entries);
  if (raw === null) storage.removeItem(TRANSFER_STORAGE_KEY);
  else storage.setItem(TRANSFER_STORAGE_KEY, raw);
  return storage.getItem(TRANSFER_STORAGE_KEY) === raw ? { ok: true } :
    { ok: false, indeterminate: true, error: "Transfer save could not be confirmed. Reload and check before retrying." };
}

export async function saveTransfers(ledger: string, previous: string | null, entries: Transfer[], signal: AbortSignal) {
  const locks = defaultLedgerLockManager();
  if (!locks) throw Error("This browser cannot lock transfer history for editing.");
  const result = await locks.request(LEDGER_LOCK_NAME, { mode: "exclusive", signal }, () =>
    verifyLedgerWrite(ledger, ledger, changed, () => {
      if (signal.aborted) return { ok: false, error: "Transfer cancelled." };
      try { return commitTransfers(localStorage, ledger, previous, entries); }
      catch { return { ok: false, error: "Check local storage and reload before retrying this transfer." }; }
    }));
  if (!result.ok) throw Error(result.error);
}

// A file is untrusted. Accept only the exact journal format our export writes.
export function previewTransfers(raw: string, today: string): Transfer[] {
  const entries = readTransfers(raw);
  if (Object.keys(JSON.parse(raw)).length !== 2 || !entries.length || entries.some(row => row.date > today || Object.keys(row).length !== 4 ||
    /[\u0000-\u001f\u007f]/.test(row.from + row.to))) {
    throw Error("Invalid transfer backup");
  }
  return entries;
}
