// Feature identifiers are also consumed by Android. Update the generated Kotlin
// copy with scripts/android-tiers.mjs when this contract changes.
export const matrix = {
  version: 2,
  free: ["history", "entry", "income", "bills", "debt", "budget", "estimate",
    "warnings", "forecast90", "forecast730", "simulation", "purchase", "vault", "backup",
    "recovery", "export", "readSaved"],
  plus: ["saveComparison", "stress", "payoff", "goals", "weeklyReview", "automation"],
  research: ["household", "retirement", "bank", "forecast3650"],
};

export type Interval = "month" | "year";
export type Status = "pending" | "active" | "canceling" | "grace" | "failed" | "expired" | "refunded" | "revoked";
export interface Access {
  account: string;
  revision: number;
  status: Status;
  interval: Interval;
  until: number; // exclusive, epoch milliseconds
  checked: number;
  serverTime: number; // issue time on the latest authenticated read
}

export const maxOfflineMs = 24 * 60 * 60 * 1000;
export function allows(feature: string, session: string | null, access: Access | null, now: number): boolean {
  if (matrix.free.includes(feature)) return true;
  return !!session && access?.account === session && matrix.plus.includes(feature)
    && ["active", "canceling", "grace"].includes(access.status)
    && [now, access.checked, access.until].every(Number.isSafeInteger)
    && now >= access.checked && now < Math.min(access.until, access.checked + maxOfflineMs);
}

// Memory only. A cold start requires a new server response for paid actions.
// Session epoch also protects sign-out followed by sign-in as the same account.
export class AccountSession {
  private account: string | null = null;
  private epoch = 0;
  private cache: Access | null = null;
  // An authoritative empty response clears rights, not replay protection.
  private highestRevision = 0;
  private received = 0;
  private requested = 0;
  private clearedThrough = 0;
  private lastResult = 0;
  private readonly elapsed: () => number;
  constructor(elapsed = () => performance.now()) { this.elapsed = elapsed; }

  signIn(authenticatedSubject: string | null) {
    this.account = authenticatedSubject;
    this.highestRevision = 0;
    this.cache = null;
    this.epoch++;
  }

  async restore(fetchVerified: () => Promise<Access | null>) {
    if (!this.account) return;
    const epoch = this.epoch;
    const request = ++this.requested;
    const started = this.elapsed();
    const access = await fetchVerified();
    if (epoch !== this.epoch || request <= this.clearedThrough) return;
    if (!access) {
      // Empty results have no revision. They may invalidate older requests,
      // but must not erase a newer grant. Network failures never advance this fence.
      if (request < this.lastResult) return;
      this.clearedThrough = request;
      this.lastResult = request;
      this.cache = null;
      return;
    }
    if (access.account !== this.account || !Number.isSafeInteger(access.revision) ||
        access.revision <= this.highestRevision) return;
    this.lastResult = Math.max(this.lastResult, request);
    this.highestRevision = access.revision;
    this.cache = { ...access };
    this.received = started;
  }

  can(feature: string) {
    const elapsed = Math.floor(this.elapsed() - this.received);
    return allows(feature, elapsed < 0 ? null : this.account, this.cache, (this.cache?.serverTime ?? 0) + elapsed);
  }
}
