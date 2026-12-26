import assert from "node:assert/strict";
import test from "node:test";

import { SAMPLE_LEDGER_STATE } from "../types";
import { ASSUMPTIONS_STORAGE_KEY, DEFAULT_ASSUMPTIONS } from "../assumptions";
import { BUDGET_TARGETS_KEY } from "../budget-targets";
import { SETTINGS_REVIEW_STORAGE_KEY } from "../settings-review";
import {
  SYNC_STORAGE_KEY,
  VAULT_ID_STORAGE_KEY,
  commitSynchronizedState,
  fingerprintState,
  readSyncRecord,
  PersistenceResult,
  SyncStorage,
} from "../sync-state";
import {
  applyLedgerBundle,
  DEMO_MODE_KEY,
  isDemoLedger,
  LEDGER_LOCK_NAME,
  LEDGER_STORAGE_KEY,
  LedgerLockManager,
  saveLedgerChange,
} from "../persistence";

class FakeStorage implements SyncStorage {
  data = new Map<string, string>();
  failOnKey: string | null = null;
  failReadOnKey: string | null = null;

  getItem(key: string): string | null {
    if (this.failReadOnKey === key) throw new Error(`read blocked on ${key}`);
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    if (this.failOnKey === key) throw new Error(`quota on ${key}`);
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

const STATE = { ...SAMPLE_LEDGER_STATE, updated_at: "2026-11-07T00:00:00Z" };

/** Narrow a result that must have failed, without weakening the union. */
function expectFailure(result: PersistenceResult): {
  error: string;
  indeterminate?: true;
} {
  if (result.ok) assert.fail("expected a failed persistence result");
  return result;
}

test("a successful bundle writes ledger, vault and ancestry", () => {
  const storage = new FakeStorage();
  const result = applyLedgerBundle(STATE, "vault-1", 3, storage);
  assert.deepEqual(result, { ok: true });
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), JSON.stringify(STATE));
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), "vault-1");
  const record = readSyncRecord("vault-1", storage);
  assert.equal(record?.baseRevision, 3);
  assert.equal(record?.fingerprint, fingerprintState(STATE));
});

test("a ledger write failure changes nothing", () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "previous");
  storage.data.set(VAULT_ID_STORAGE_KEY, "old-vault");
  storage.failOnKey = LEDGER_STORAGE_KEY;
  const failure = expectFailure(applyLedgerBundle(STATE, "vault-1", 3, storage));
  assert.equal(failure.indeterminate, undefined);
  assert.match(failure.error, /previous saved data is intact/i);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), "previous");
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), "old-vault");
  assert.equal(storage.getItem(SYNC_STORAGE_KEY), null);
});

test("a vault-id write failure rolls the ledger back", () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "previous");
  storage.failOnKey = VAULT_ID_STORAGE_KEY;
  const failure = expectFailure(applyLedgerBundle(STATE, "vault-1", 3, storage));
  assert.equal(failure.indeterminate, undefined);
  assert.match(failure.error, /previous saved data is intact/i);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), "previous");
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), null);
  assert.equal(storage.getItem(SYNC_STORAGE_KEY), null);
});

test("an ancestry write failure rolls back ledger and vault id", () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "previous");
  storage.data.set(VAULT_ID_STORAGE_KEY, "old-vault");
  storage.data.set(SYNC_STORAGE_KEY, "old-sync");
  storage.failOnKey = SYNC_STORAGE_KEY;
  const failure = expectFailure(applyLedgerBundle(STATE, "vault-1", 3, storage));
  assert.equal(failure.indeterminate, undefined);
  assert.match(failure.error, /previous saved data is intact/i);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), "previous");
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), "old-vault");
  assert.equal(storage.getItem(SYNC_STORAGE_KEY), "old-sync");
  assert.equal(readSyncRecord("vault-1", storage), null);
});

test("an unverified rollback is flagged indeterminate and the incoming ledger may stay durable", () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "previous");
  const write = storage.setItem.bind(storage);
  storage.setItem = (key, value) => {
    if (key === SYNC_STORAGE_KEY || (key === LEDGER_STORAGE_KEY && value === "previous")) {
      throw new Error("storage blocked");
    }
    write(key, value);
  };
  const failure = expectFailure(applyLedgerBundle(STATE, "vault-1", 3, storage));

  assert.equal(failure.indeterminate, true);
  assert.match(failure.error, /some or all of the change may have persisted/i);
  assert.match(failure.error, /previous saved data could not be verified/i);
  assert.doesNotMatch(failure.error, /previous saved data is intact/i);
  // The page owns recovery instructions; never send the user to reload here.
  assert.doesNotMatch(failure.error, /reload/i);

  // The incoming snapshot really did persist; only the rollback is unknown.
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), JSON.stringify(STATE));
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), null);
});

test("unavailable storage fails closed", () => {
  const result = applyLedgerBundle(STATE, "vault-1", 3, null);
  assert.equal(result.ok, false);
});

test("a plain import without a vault writes only the ledger", () => {
  const storage = new FakeStorage();
  const result = applyLedgerBundle(STATE, undefined, undefined, storage);
  assert.deepEqual(result, { ok: true });
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), JSON.stringify(STATE));
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), null);
  assert.equal(storage.getItem(SYNC_STORAGE_KEY), null);
});

const immediateLocks: LedgerLockManager = {
  request: (_name, _options, callback) => Promise.resolve(callback(undefined)),
};

interface PendingLockRequest {
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

/** Holds callbacks so a test can abort while the writer is queued for the lock. */
class DeferredLocks implements LedgerLockManager {
  pending: PendingLockRequest[] = [];
  names: string[] = [];

  request<T>(
    name: string,
    _options: { mode?: "exclusive" | "shared"; signal?: AbortSignal },
    callback: (lock: unknown) => T | Promise<T>
  ): Promise<T> {
    this.names.push(name);
    return new Promise<T>((resolve, reject) => {
      this.pending.push({
        run: () => Promise.resolve(callback(undefined)),
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  }

  async release(): Promise<void> {
    const next = this.pending.shift();
    if (!next) throw new Error("no queued lock request");
    try {
      next.resolve(await next.run());
    } catch (err) {
      next.reject(err);
    }
  }
}

test("saveLedgerChange replaces the exact durable snapshot under the shared lock", async () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, JSON.stringify(STATE));
  const locks = new DeferredLocks();

  const saving = saveLedgerChange(
    { ...STATE, updated_at: "2026-11-08T00:00:00Z" },
    { expectedRaw: JSON.stringify(STATE), vaultId: "vault-1", syncRevision: 4 },
    storage,
    LEDGER_STORAGE_KEY,
    locks
  );
  await locks.release();
  const result = await saving;

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(locks.names, [LEDGER_LOCK_NAME]);
  assert.equal(
    storage.getItem(LEDGER_STORAGE_KEY),
    JSON.stringify({ ...STATE, updated_at: "2026-11-08T00:00:00Z" })
  );
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), "vault-1");
  assert.equal(readSyncRecord("vault-1", storage)?.baseRevision, 4);
});

test("saveLedgerChange refuses a snapshot changed after authorization", async () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, JSON.stringify(STATE));

  const result = await saveLedgerChange(
    { ...STATE, updated_at: "2026-11-09T00:00:00Z" },
    { expectedRaw: "an-older-snapshot", requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    immediateLocks
  );

  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /changed in another tab/);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), JSON.stringify(STATE));
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), null);
});

test("an older pull cannot undo newer sync ancestry even if the saved ledger has not changed", async () => {
  const storage = new FakeStorage();
  const raw = JSON.stringify(STATE);
  storage.setItem(LEDGER_STORAGE_KEY, raw);
  commitSynchronizedState("vault-1", 4, STATE, storage);
  const result = await saveLedgerChange(
    { ...STATE, updated_at: "2026-11-09T00:00:00Z" },
    { expectedRaw: raw, vaultId: "vault-1", syncRevision: 3, requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    immediateLocks
  );
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /newer vault revision/);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), raw);
  assert.equal(readSyncRecord("vault-1", storage)?.baseRevision, 4);
});

test("null expected raw means the store must still be empty", async () => {
  const storage = new FakeStorage();
  const result = await saveLedgerChange(
    STATE,
    { expectedRaw: null, requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    immediateLocks
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), JSON.stringify(STATE));
});

test("a signal aborted while queued prevents the replacement", async () => {
  const storage = new FakeStorage();
  const locks = new DeferredLocks();
  const controller = new AbortController();

  const saving = saveLedgerChange(
    STATE,
    { expectedRaw: null, signal: controller.signal, requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    locks
  );
  assert.equal(locks.pending.length, 1);
  controller.abort();
  await locks.release();
  const failure = expectFailure(await saving);

  assert.equal(failure.indeterminate, undefined);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), null);
});

test("a signal aborted before starting never calls the lock", async () => {
  const storage = new FakeStorage();
  const locks = new DeferredLocks();
  const controller = new AbortController();
  controller.abort();

  const result = await saveLedgerChange(
    STATE,
    { expectedRaw: null, signal: controller.signal, requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    locks
  );

  assert.equal(result.ok, false);
  assert.equal(locks.names.length, 0);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), null);
});

test("a destructive replacement fails closed without Web Locks", async () => {
  const storage = new FakeStorage();
  const result = await saveLedgerChange(
    STATE,
    { expectedRaw: null, requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    null
  );

  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /cannot lock the ledger/);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), null);
});

test("ordinary edits keep the checked fallback when Web Locks are unavailable", async () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, JSON.stringify(STATE));
  const result = await saveLedgerChange(
    { ...STATE, updated_at: "2026-11-10T00:00:00Z" },
    { expectedRaw: JSON.stringify(STATE) },
    storage,
    LEDGER_STORAGE_KEY,
    null
  );

  assert.deepEqual(result, { ok: true });
  assert.equal(
    storage.getItem(LEDGER_STORAGE_KEY),
    JSON.stringify({ ...STATE, updated_at: "2026-11-10T00:00:00Z" })
  );
});

test("the fallback still refuses a stale snapshot", async () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "changed-elsewhere");
  const result = await saveLedgerChange(
    STATE,
    { expectedRaw: "what-the-user-saw" },
    storage,
    LEDGER_STORAGE_KEY,
    null
  );

  assert.equal(result.ok, false);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), "changed-elsewhere");
});

test("a failed bundle inside the lock rolls back every key", async () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "previous");
  storage.data.set(VAULT_ID_STORAGE_KEY, "old-vault");
  storage.data.set(SYNC_STORAGE_KEY, "old-sync");
  storage.failOnKey = SYNC_STORAGE_KEY;

  const result = await saveLedgerChange(
    STATE,
    { expectedRaw: "previous", vaultId: "vault-1", syncRevision: 3, requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    immediateLocks
  );

  const failure = expectFailure(result);
  assert.equal(failure.indeterminate, undefined);
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), "previous");
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), "old-vault");
  assert.equal(storage.getItem(SYNC_STORAGE_KEY), "old-sync");
});

test("the lock path preserves an indeterminate rollback instead of collapsing it to an ordinary failure", async () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, JSON.stringify(STATE));
  const write = storage.setItem.bind(storage);
  storage.setItem = (key, value) => {
    if (
      key === VAULT_ID_STORAGE_KEY ||
      (key === LEDGER_STORAGE_KEY && value === JSON.stringify(STATE))
    ) {
      throw new Error("storage blocked");
    }
    write(key, value);
  };

  const result = await saveLedgerChange(
    { ...STATE, updated_at: "2026-11-12T00:00:00Z" },
    { expectedRaw: JSON.stringify(STATE), vaultId: "vault-1", syncRevision: 4, requireLock: true },
    storage,
    LEDGER_STORAGE_KEY,
    immediateLocks
  );
  const failure = expectFailure(result);

  assert.equal(failure.indeterminate, true);
  assert.match(failure.error, /some or all of the change may have persisted/i);
  // The authorized raw comparison passed before the partial bundle; the incoming
  // ledger is now durable and only the rollback is unknown.
  assert.equal(
    storage.getItem(LEDGER_STORAGE_KEY),
    JSON.stringify({ ...STATE, updated_at: "2026-11-12T00:00:00Z" })
  );
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), null);
  assert.equal(storage.getItem(SYNC_STORAGE_KEY), null);
});

test("a lock failure prevents both replacement and ordinary saves from writing without it", async () => {
  const storage = new FakeStorage();
  const failingLocks: LedgerLockManager = {
    request: () => Promise.reject(new Error("lock unavailable")),
  };
  for (const requireLock of [true, false]) {
    const result = await saveLedgerChange(
      STATE,
      { expectedRaw: null, requireLock },
      storage,
      LEDGER_STORAGE_KEY,
      failingLocks
    );
    assert.equal(result.ok, false);
    assert.equal(storage.getItem(LEDGER_STORAGE_KEY), null);
  }
});

test("a blocked durable read fails closed without touching stored data", async () => {
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "previous");
  storage.failReadOnKey = LEDGER_STORAGE_KEY;

  const result = await saveLedgerChange(
    STATE,
    { expectedRaw: "previous" },
    storage,
    LEDGER_STORAGE_KEY,
    null
  );

  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /could not be read/);
  assert.equal(storage.data.get(LEDGER_STORAGE_KEY), "previous");
  assert.equal(storage.data.get(VAULT_ID_STORAGE_KEY), undefined);
  assert.equal(storage.data.get(SYNC_STORAGE_KEY), undefined);
});

test("encrypted replacement checks transfer journal and rolls back disconnection on failure", async () => {
  const storage = new FakeStorage();
  const journal = "montecarlo_transfers_v1";
  storage.data.set(journal, "old");
  storage.data.set(VAULT_ID_STORAGE_KEY, "previous");
  const settingsReview = {action:"require", localFile:true, token:"file-restore-01", reason:"settings-pending"} as const;
  const result = await saveLedgerChange(STATE, { expectedRaw:null, settingsReview, expectedTransfers:"different" }, storage);
  assert.equal(result.ok,false);
  assert.equal(storage.getItem(journal),"old");
  storage.failOnKey = LEDGER_STORAGE_KEY;
  expectFailure(applyLedgerBundle(STATE,undefined,undefined,storage,LEDGER_STORAGE_KEY,settingsReview));
  assert.equal(storage.getItem(journal),"old");
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY),"previous");
  storage.failOnKey = null;
  assert.equal(applyLedgerBundle(STATE,undefined,undefined,storage,LEDGER_STORAGE_KEY,settingsReview).ok,true);
  assert.equal(storage.getItem(journal),null);
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY),null);
});

test("quota rollback makes room for the transfer journal before restoring it", () => {
  const journal = "montecarlo_transfers_v1";
  const storage = new FakeStorage();
  storage.data.set(LEDGER_STORAGE_KEY, "prior");
  storage.data.set(journal, "private transfers");
  storage.data.set(VAULT_ID_STORAGE_KEY, "previous");
  const set = storage.setItem.bind(storage);
  storage.setItem = (key, value) => {
    if (key === VAULT_ID_STORAGE_KEY && value === "incoming") throw Error("quota on vault");
    if (key === journal && storage.getItem(LEDGER_STORAGE_KEY) !== "prior") throw Error("journal does not fit");
    set(key, value);
  };
  const result = applyLedgerBundle(STATE,"incoming",1,storage,LEDGER_STORAGE_KEY,
    {action:"require",token:"transfer-test",reason:"missing"});
  const failure = expectFailure(result);
  assert.equal(failure.indeterminate,undefined);
  assert.equal(storage.getItem(journal),"private transfers");
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY),"prior");
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY),"previous");
});

test("a blocked or interrupted sample marker never turns demo entries into private cash", async () => {
  const storage = new FakeStorage();
  storage.failOnKey = DEMO_MODE_KEY;
  const options = { expectedRaw: null, demo: true };
  const save = () => saveLedgerChange(STATE, options, storage, LEDGER_STORAGE_KEY, immediateLocks);
  expectFailure(await save());
  assert.equal(storage.getItem(LEDGER_STORAGE_KEY), null);
  storage.failOnKey = null;
  assert.ok((await save()).ok);
  assert.ok(isDemoLedger(storage));
  storage.setItem(DEMO_MODE_KEY, "switching");
  assert.throws(() => isDemoLedger(storage), /uncertain/);
});

test("local restore saves all settings with the ledger or preserves each original key", async () => {
  const storage = new FakeStorage();
  storage.data = new Map([
    [DEMO_MODE_KEY, "1"],
    [LEDGER_STORAGE_KEY, "old cash"],
    [ASSUMPTIONS_STORAGE_KEY, "old settings"],
    [BUDGET_TARGETS_KEY, "old targets"],
    [VAULT_ID_STORAGE_KEY, "old vault"],
  ]);
  const original = new Map(storage.data);
  const replacementSettings = {
    expectedRaw: "old settings", values: { ...DEFAULT_ASSUMPTIONS, reserveCents: 10001 },
    budget: { expectedRaw: "old targets", values: { monthlyLimitCents: 15000, categories: {} } },
  };
  const save = (locks: LedgerLockManager | null = immediateLocks) => saveLedgerChange(STATE, {
    expectedRaw: "old cash", demo: false, replacementSettings,
    settingsReview: { action: "require", localFile: true, token: "local-test-import", reason: "settings-pending" },
  }, storage, LEDGER_STORAGE_KEY, locks);
  expectFailure(await save(null));
  assert.deepEqual(storage.data, original);
  for (const key of [DEMO_MODE_KEY, SETTINGS_REVIEW_STORAGE_KEY, ASSUMPTIONS_STORAGE_KEY,
    BUDGET_TARGETS_KEY, LEDGER_STORAGE_KEY]) {
    storage.failOnKey = key;
    assert.equal(expectFailure(await save()).indeterminate, undefined, key);
    assert.deepEqual(storage.data, original, key);
  }
  storage.failOnKey = null;
  storage.setItem(ASSUMPTIONS_STORAGE_KEY, "newer settings");
  expectFailure(await save());
  assert.equal(storage.getItem(ASSUMPTIONS_STORAGE_KEY), "newer settings");
  storage.setItem(ASSUMPTIONS_STORAGE_KEY, "old settings");
  assert.ok((await save()).ok);
  assert.equal(storage.getItem(SETTINGS_REVIEW_STORAGE_KEY), null);
  assert.equal(storage.getItem(VAULT_ID_STORAGE_KEY), null);
  assert.equal(isDemoLedger(storage), false);
  assert.deepEqual(JSON.parse(storage.getItem(LEDGER_STORAGE_KEY)!), STATE);
  assert.deepEqual(JSON.parse(storage.getItem(ASSUMPTIONS_STORAGE_KEY)!).values, replacementSettings.values);
  assert.deepEqual(JSON.parse(storage.getItem(BUDGET_TARGETS_KEY)!), replacementSettings.budget.values);
});
