import test from "node:test";
import assert from "node:assert/strict";
import { openBackup, sealBackup } from "../local-backup";
import { DEFAULT_ASSUMPTIONS } from "../assumptions";
import { serializeSettingsProfile } from "../settings-profile";
import { SAMPLE_LEDGER_STATE as ledger } from "../types";

test("Web backup authenticates financial settings and records together", async () => {
  const settings = serializeSettingsProfile({...DEFAULT_ASSUMPTIONS, reserveCents: 26001},
    {monthlyLimitCents: 70000, categories: {}});
  const password = "synthetic local test only";
  const sealed = await sealBackup(ledger, settings, password);
  assert.ok(!JSON.stringify(sealed).includes("reserveCents"));
  const restored = await openBackup(JSON.parse(JSON.stringify(sealed)), password);
  assert.deepEqual(restored.settings, settings);
  assert.deepEqual(restored.ledger.transactions, ledger.transactions);
  await assert.rejects(openBackup(sealed, "wrong"));
  await assert.rejects(openBackup({...sealed, format: "future"}, password));
  await assert.rejects(openBackup({...sealed, ciphertext_b64: sealed.ciphertext_b64.slice(4)}, password));
  await assert.rejects(sealBackup(ledger, settings, "short"));
});
