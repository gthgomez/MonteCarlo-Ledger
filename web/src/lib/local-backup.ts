import { deriveVaultKeys, encryptVault, decryptVault } from "./crypto";
import { parseSettingsProfile, type SettingsProfile } from "./settings-profile";
import type { LedgerState } from "./types";
import { parseLedgerState } from "./validate";

const format = "MonteCarlo.Web.1";

export async function sealBackup(ledger: LedgerState, settings: SettingsProfile, password: string) {
  if (password.trim().length < 14) throw new Error("Use at least 14 characters for this backup.");
  if (!parseLedgerState(ledger).ok || !parseSettingsProfile(settings).ok) {
    throw new Error("Review the ledger and settings before exporting.");
  }
  const { saltB64, encKey } = await deriveVaultKeys(password);
  const sealed = await encryptVault(JSON.stringify({ format, ledger, settings }), encKey);
  return { format, saltB64, ...sealed };
}

export async function openBackup(raw: unknown, password: string) {
  const data = raw as Partial<Awaited<ReturnType<typeof sealBackup>>>;
  if (data?.format !== format || typeof data.saltB64 !== "string" ||
      typeof data.nonce_b64 !== "string" || typeof data.ciphertext_b64 !== "string" ||
      data.saltB64.length !== 24 || data.nonce_b64.length !== 16) {
    throw new Error("Unsupported or incomplete Web backup.");
  }
  try {
    const { encKey } = await deriveVaultKeys(password, data.saltB64);
    const decoded = JSON.parse(await decryptVault(data.ciphertext_b64, data.nonce_b64, encKey));
    const ledger = parseLedgerState(decoded.ledger);
    const settings = parseSettingsProfile(decoded.settings);
    if (decoded.format !== format || !ledger.ok || !settings.ok) throw new Error();
    return { ledger: ledger.state, settings: settings.profile };
  } catch {
    throw new Error("Cannot open this backup. Check the file and password.");
  }
}
