import { allows, type Access, type Interval } from "./access";

// One fictional account. Provider actions below are local fixtures only.
// Exercise dates always start on the first of a month, UTC.
export interface Exercise {
  now: number;
  signedIn: boolean;
  choice: Interval;
  consent: boolean;
  checkout: "idle" | "pending" | "returned";
  receipt: Access | null;
  change: Interval | null;
  notice: string;
}

export const initial: Exercise = {
  now: Date.UTC(2030, 0, 1), signedIn: false, choice: "month", consent: false,
  checkout: "idle", receipt: null, change: null, notice: "Try the free plan without signing in.",
};

export type Action = "signIn" | "signOut" | "month" | "year" | "consent" | "withdraw" |
  "submit" | "abandon" | "return" | "decline" | "verify" | "cancel" | "refund" |
  "renew" | "failRenewal" | "expire" | "reset";

export function permitted(state: Exercise, feature: string) {
  return allows(feature, state.signedIn ? "sample" : null, state.receipt, state.now);
}

export function endDate(now: number, interval: Interval) {
  const end = new Date(now);
  return end.setUTCMonth(end.getUTCMonth() + (interval === "year" ? 12 : 1));
}

export function exercise(state: Exercise, action: Action): Exercise {
  const { signedIn, checkout, choice, receipt, change, now } = state;
  if (action === "reset") return initial;
  if (!signedIn) return action === "signIn"
    ? { ...state, signedIn: true, notice: "Sample account restored." } : state;
  const idle = { ...state, consent: false, checkout: "idle" as const };
  if (action === "signOut") {
    return { ...idle, signedIn: false, notice: "Signed out. This does not cancel renewal." };
  }
  function paid(start: number, interval: Interval): Exercise {
    return { ...idle, now: start, change: null, choice: interval,
      receipt: { account: "sample", revision: (receipt?.revision ?? 0) + 1, status: "active",
        checked: start, serverTime: start, interval, until: endDate(start, interval) },
      notice: "The sample provider confirmed this period." };
  }
  if (checkout !== "idle") {
    if (action === "abandon") return { ...idle, notice: "Checkout abandoned. Nothing changed." };
    if (action === "decline") return { ...idle, notice: "Sample payment declined. Stay on Free." };
    if (action === "return") return { ...state, checkout: "returned", notice: "Returned from checkout. Waiting for verification." };
    if (action === "verify" && checkout === "returned") return paid(now, choice);
    return state;
  }
  const active = permitted(state, "weeklyReview");
  if (receipt && active) {
    const revision = receipt.revision + 1;
    if (action === "refund") return { ...idle, change: null,
      receipt: { ...receipt, revision, status: "refunded", until: now },
      notice: "Full refund confirmed. Plus ended immediately." };
    if (receipt.status === "canceling") {
      return action === "expire" ? { ...idle, now: receipt.until,
        receipt: { ...receipt, revision, status: "expired" }, notice: "Prepaid access ended." } : state;
    }
    if (action === "cancel") return { ...idle, change: null,
      receipt: { ...receipt, revision, status: "canceling" }, notice: "Renewal canceled. Keep Plus until the end date." };
    if (action === "renew") return paid(receipt.until, change ?? receipt.interval);
    if (action === "failRenewal") return { ...idle, change: null, now: receipt.until,
      receipt: { ...receipt, revision, status: "failed" }, notice: "Renewal failed. Free access continues." };
  }
  if (action === "month" || action === "year") return { ...idle, choice: action };
  if (action === "consent" || action === "withdraw") return { ...state, consent: action === "consent" };
  if (action !== "submit" || !state.consent) return state;
  if (active) {
    if (choice === (change ?? receipt?.interval)) return state;
    return { ...idle, change: choice, notice: "Plan change confirmed for next renewal." };
  }
  return { ...idle, checkout: "pending", notice: "Sample checkout open. No payment details needed." };
}
