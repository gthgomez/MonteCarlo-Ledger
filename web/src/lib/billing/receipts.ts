// Server-side test service only. No routes, browser persistence, vault or
// production database. A verified account and provider adapter are required.
import { createClient, type Client } from "@libsql/client";
import { allows, type Access } from "./access";

export type Receipt = Omit<Access, "revision" | "checked" | "serverTime"> & {
  provider: "stripe" | "play";
  purchase: string; // opaque reference, never a Play token
};
export type Verify = () => Promise<Receipt>;

export class TestSubscriptions {
  private constructor(private db: Client, private now: () => number) {}

  static async open(file: string, now = Date.now) {
    if (!file.endsWith(".billing-test.db")) throw Error("Use isolated test storage");
    const db = createClient({url: "file:" + file});
    await db.execute(`CREATE TABLE IF NOT EXISTS subscriptions(
      provider TEXT NOT NULL, purchase TEXT NOT NULL, account TEXT NOT NULL,
      revision INTEGER NOT NULL, status TEXT NOT NULL, interval TEXT NOT NULL,
      until INTEGER NOT NULL, checked INTEGER NOT NULL, PRIMARY KEY(provider, purchase))`);
    return new TestSubscriptions(db, now);
  }

  close() { this.db.close(); }

  // Notifications are invalidations only. Fetch CURRENT provider truth on
  // delivery, on restore, and periodically to repair missed notifications.
  // Compare-and-swap prevents an old in-flight response undoing a refund.
  async refresh(provider: Receipt["provider"], purchase: string, verify: Verify) {
    for (let retry = 0; retry < 5; retry++) {
      const {rows} = await this.db.execute({
        sql: "SELECT revision FROM subscriptions WHERE provider=? AND purchase=?",
        args: [provider, purchase],
      });
      const revision = Number(rows[0]?.revision ?? 0);
      const checked = this.now();
      const r = await verify();
      if (r.purchase !== purchase || !purchase || r.provider !== provider || !r.account ||
        !Number.isSafeInteger(r.until) || r.until < 0 || !["month","year"].includes(r.interval) ||
        !["pending","active","canceling","grace","failed","expired","refunded","revoked"].includes(r.status)) {
        throw Error("Unsupported receipt");
      }
      const result = await this.db.execute({
        sql: `INSERT INTO subscriptions VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(provider,purchase) DO UPDATE SET
          revision=excluded.revision, status=excluded.status, interval=excluded.interval,
          until=excluded.until, checked=excluded.checked
          WHERE subscriptions.revision=? AND subscriptions.account=excluded.account`,
        args: [provider, purchase, r.account, revision + 1, r.status, r.interval, r.until, checked, revision],
      });
      if (result.rowsAffected === 1) return;
    }
    throw Error("Subscription conflict");
  }

  async access(account: string): Promise<Access | null> {
    const { rows } = await this.db.execute({
      sql: `SELECT status, interval, until, checked, revision FROM subscriptions WHERE account=?
        ORDER BY until DESC, checked DESC`, args: [account],
    });
    const now = this.now();
    const revision = rows.reduce((sum, item) => sum + Number(item.revision), 0);
    const records = rows.map(row => ({
      account, revision, serverTime: now, until: Number(row.until), checked: Number(row.checked),
      status: row.status as Access["status"], interval: row.interval as Access["interval"],
    }));
    return records.find(r => allows("saveComparison", account, r, now)) ?? records[0] ?? null;
  }

  async require(account: string, feature: string) {
    if (allows(feature, null, null, 0)) return;
    if (!allows(feature, account, await this.access(account), this.now())) throw Error("Access denied");
  }
}
