import { vaultJson } from "@/lib/vault-response";
import { createVaultRecord, hashAuthToken, storageAvailable } from "@/lib/turso";
import {
  isAuthToken,
  isCiphertext,
  isNonce,
  isSalt,
  isValidVaultId,
} from "@/lib/vault-protocol";

function unavailable() {
  return vaultJson({ error: "STORAGE_UNAVAILABLE" }, { status: 503 });
}

export async function POST(req: Request) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return vaultJson({ error: "MALFORMED_JSON" }, { status: 400 });
  }

  const { vault_id, auth_token, ciphertext_b64, nonce_b64, kdf_salt_b64 } = body ?? {};
  if (!isValidVaultId(vault_id)) {
    return vaultJson({ error: "INVALID_VAULT_ID" }, { status: 400 });
  }
  if (
    !isAuthToken(auth_token) ||
    !isCiphertext(ciphertext_b64) ||
    !isNonce(nonce_b64) ||
    !isSalt(kdf_salt_b64)
  ) {
    return vaultJson({ error: "INVALID_VAULT_PAYLOAD" }, { status: 400 });
  }

  if (!storageAvailable()) {
    return unavailable();
  }

  try {
    const created = await createVaultRecord({
      vault_id,
      auth_key_hash: hashAuthToken(auth_token),
      revision: 1,
      ciphertext_b64,
      nonce_b64,
      kdf_salt_b64,
    });
    if (!created) {
      return vaultJson({ error: "VAULT_ALREADY_EXISTS" }, { status: 409 });
    }
    return vaultJson({ success: true, vault_id, revision: 1 }, { status: 201 });
  } catch {
    console.error("[vault] create failed");
    return vaultJson({ error: "INTERNAL_ERROR" }, { status: 500 });
  }
}
