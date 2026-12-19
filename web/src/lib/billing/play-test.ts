// Test-only server adapter for Android Publisher purchases.subscriptionsv2.get.
// Inject a trusted server transport. Never accept a client-supplied response.
import { createHash } from "node:crypto";
import type { Receipt, TestSubscriptions } from "./receipts";

interface PlayResponse {
  testPurchase?: object;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  subscriptionState?: string;
  lineItems?: Array<{
    productId?: string;
    offerDetails?: {basePlanId?: string};
    expiryTime?: string;
  }>;
}

type Lookup = (params: { packageName: string; token: string }) => Promise<{ data: PlayResponse }>;

export async function restorePlayTest(
  db: TestSubscriptions, account: string, token: string, lookup: Lookup, now = Date.now,
) {
  if (!account || !token) throw Error("Missing purchase identity");
  const purchase = createHash("sha256").update(token).digest("hex");
  let acknowledge = false;
  await db.refresh("play", purchase, async () => {
    const { data } = await lookup({ packageName: "com.montecarlo.ledger", token });
    const item = data.lineItems?.[0];
    const interval = item?.offerDetails?.basePlanId;
    if (!data.testPurchase || data.externalAccountIdentifiers?.obfuscatedExternalAccountId !== account
      || data.lineItems?.length !== 1 || item?.productId !== "ledger_plus"
      || (interval !== "month" && interval !== "year")) throw Error("Unknown test purchase");
    const status: Receipt["status"] = (() => {
      switch (data.subscriptionState) {
        case "SUBSCRIPTION_STATE_ACTIVE": return "active";
        case "SUBSCRIPTION_STATE_IN_GRACE_PERIOD": return "grace";
        case "SUBSCRIPTION_STATE_CANCELED": return "canceling";
        case "SUBSCRIPTION_STATE_PENDING": return "pending";
        case "SUBSCRIPTION_STATE_EXPIRED": return "expired";
        default: return "failed";
      }
    })();
    const until = item.expiryTime ? Date.parse(item.expiryTime) : 0;
    acknowledge = ["active","grace","canceling"].includes(status) && until > now();
    return { provider:"play", purchase, account, interval, status, until };
  });
  return acknowledge;
}
