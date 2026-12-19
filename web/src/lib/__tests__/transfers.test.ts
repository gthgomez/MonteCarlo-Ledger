import test from "node:test";
import assert from "node:assert/strict";
import { LEDGER_STORAGE_KEY, TRANSFER_STORAGE_KEY, saveLedgerChange } from "../persistence";
import { commitTransfers, encodeTransfers, readTransfers, transfer } from "../transfers";
import { SAMPLE_LEDGER_STATE } from "../types";

const today = "2026-12-01";
const move = transfer("Cash", "Savings", today, "12.34", today);
const ledger = JSON.stringify(SAMPLE_LEDGER_STATE);

function memory() {
  const store = new Map([[LEDGER_STORAGE_KEY, ledger]]);
  return {
    getItem(key: string) { return store.get(key) ?? null; },
    setItem(key: string, value: string) { store.set(key, value); },
    removeItem(key: string) { store.delete(key); },
  };
}

test("transfers preserve cents, reject self-transfers, future activity and invalid data", () => {
  assert.equal(move.cents, 1234);
  for (const amount of ["0", "-0.01", "1.234", "1e3"]) {
    assert.throws(() => transfer("A", "B", today, amount, today));
  }
  assert.throws(() => transfer("A", " a ", today, "1", today));
  assert.throws(() => transfer("A", "B", "2026-12-02", "1", today));
  assert.throws(() => readTransfers('{"version":2,"entries":[]}'));
  assert.throws(() => readTransfers('{"version":1,"entries":[{}]}'));
});

test("isolated transfer commits, edits and undo preserve every ledger byte and reject stale saves", () => {
  const storage = memory();
  assert.equal(commitTransfers(storage, ledger, null, [move]).ok, true);
  const original = storage.getItem(TRANSFER_STORAGE_KEY);
  assert.deepEqual(readTransfers(original), [move]);
  assert.equal(commitTransfers(storage, ledger, null, []).ok, false);
  assert.equal(commitTransfers(storage, "wrong-ledger", original, []).ok, false);
  assert.equal(commitTransfers(storage, ledger, original, [{ ...move, cents: 500 }]).ok, true);
  const edited = storage.getItem(TRANSFER_STORAGE_KEY);
  assert.equal(readTransfers(edited)[0].cents, 500);
  assert.equal(commitTransfers(storage, ledger, edited, readTransfers(original)).ok, true);
  assert.equal(storage.getItem(TRANSFER_STORAGE_KEY), original);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), ledger);
});

test("replacement requires the reviewed transfer revision, retains history on failure, clears it on success", async () => {
  const storage = memory();
  const raw = encodeTransfers([move]);
  commitTransfers(storage, ledger, null, [move]);
  const replacement = { ...SAMPLE_LEDGER_STATE, updated_at: "2026-01-01T00:00:00Z" };
  const request = { expectedRaw: ledger, settingsReview: { action: "clear" as const } };
  assert.equal((await saveLedgerChange(replacement, request, storage)).ok, false);
  const reviewed = { ...request, expectedTransfers: raw };
  const blocked = {
    ...storage,
    setItem(key: string, value: string) {
      if (key === LEDGER_STORAGE_KEY && value !== ledger) throw Error("quota");
      storage.setItem(key, value);
    },
  };
  const failure = await saveLedgerChange(replacement, reviewed, blocked);
  assert.ok(!failure.ok && !failure.indeterminate);
  assert.equal(storage.getItem(TRANSFER_STORAGE_KEY), raw);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), ledger);
  assert.equal((await saveLedgerChange(replacement, reviewed, storage)).ok, true);
  assert.equal(storage.getItem(TRANSFER_STORAGE_KEY), null);
});
