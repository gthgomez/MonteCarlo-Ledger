import { NextResponse } from "next/server";

// Keep ciphertext, public revision/salt metadata and failures out of shared
// and browser caches. A cached failure could also mask recovery after an outage.
export function vaultJson(body: unknown, { status = 200 }: { status?: number } = {}) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}
