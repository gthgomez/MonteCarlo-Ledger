import type { PersistenceResult } from "./sync-state";

const DATABASE = "montecarlo-ledger-writes";
const STORE = "receipts";
const HEAD = "latest";
const RECEIPT_UNAVAILABLE = "The browser could not verify the latest ledger write. Nothing was changed.";

function openReceipts(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function fingerprint(raw: string | null): Promise<string> {
  if (raw === null) return "no-ledger";
  const bytes = new TextEncoder().encode(raw);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Web Locks serialize cooperating tabs, but a renderer's localStorage read can
 * still return the old bytes. Keep cross-renderer receipts for replaced
 * revisions in IndexedDB, which reads these records from its shared store.
 * An unknown revision can still be an imported or legacy local ledger. The
 * ordinary byte comparison remains necessary for those revisions.
 */
export async function verifyLedgerWrite(
  expected: string | null,
  next: string,
  conflict: string,
  save: () => PersistenceResult,
): Promise<PersistenceResult> {
  let database: IDBDatabase;
  let before: string;
  let after: string;
  try {
    [before, after] = await Promise.all([fingerprint(expected), fingerprint(next)]);
    database = await openReceipts();
  } catch {
    return { ok: false, error: RECEIPT_UNAVAILABLE };
  }

  try {
    return await new Promise<PersistenceResult>((resolve) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const head = store.get(HEAD);
      const replaced = store.get(`replaced:${before}`);
      let outcome: PersistenceResult | undefined;
      replaced.onsuccess = () => {
        if (replaced.result === true && head.result !== before) {
          outcome = { ok: false, error: conflict };
          return;
        }
        outcome = save();
        if (outcome.ok && before !== after) {
          store.put(true, `replaced:${before}`);
          store.put(after, HEAD);
        }
      };
      transaction.oncomplete = () => resolve(outcome ?? { ok: false, error: RECEIPT_UNAVAILABLE });
      transaction.onabort = () => {
        if (outcome?.ok) {
          resolve({
            ok: false,
            error: "The ledger was written, but the browser could not confirm the write receipt. Reload to check what was saved.",
            indeterminate: true,
          });
        } else {
          resolve(outcome ?? { ok: false, error: RECEIPT_UNAVAILABLE });
        }
      };
    });
  } catch {
    return { ok: false, error: RECEIPT_UNAVAILABLE };
  } finally {
    database.close();
  }
}
