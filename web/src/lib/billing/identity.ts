// Server-only test identity boundary. An injected provider must verify a fresh,
// single-use proof before returning its stable opaque subject. No ledger input.
import { randomUUID } from "node:crypto";
import { createClient, type Client } from "@libsql/client";

type Authenticate = (proof: string) => Promise<string>;
export class TestIdentity {
  private sessions = new Map<string, { account: string; expires: number }>();
  private constructor(private db: Client, private authenticate: Authenticate, private now: () => number) {}

  static async open(file: string, verify: Authenticate, now = Date.now) {
    if (!file.endsWith(".identity-test.db")) throw Error("Use isolated identity storage");
    const db = createClient({url: "file:" + file});
    await db.execute("CREATE TABLE IF NOT EXISTS identity(subject TEXT PRIMARY KEY, account TEXT NOT NULL)");
    return new TestIdentity(db, verify, now);
  }

  close() { this.sessions.clear(); this.db.close(); }
  signOut(session: string) { this.sessions.delete(session); }

  account(session: string) {
    const active = this.sessions.get(session);
    if (!active || this.now() >= active.expires) {
      this.signOut(session);
      throw Error("Sign in again");
    }
    return active.account;
  }

  // Re-check durable identity before a protected action, even when a different
  // process removed the account after this worker issued its in-memory session.
  async verifiedAccount(session: string) {
    const account = this.account(session);
    const { rows } = await this.db.execute({
      sql: "SELECT 1 FROM identity WHERE account=? LIMIT 1", args: [account],
    });
    if (!rows.length || this.account(session) !== account) {
      this.signOut(session);
      throw Error("Sign in again");
    }
    return account;
  }

  private async verified(proof: string) {
    const subject = await this.authenticate(proof);
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(subject)) throw Error("Invalid provider identity");
    return subject;
  }

  async signIn(proof: string, create = false) {
    const subject = await this.verified(proof);
    if (create) {
      await this.db.execute({
        sql: "INSERT INTO identity VALUES (?, ?) ON CONFLICT(subject) DO NOTHING",
        args: [subject, randomUUID()],
      });
    }
    const { rows } = await this.db.execute({sql: "SELECT account FROM identity WHERE subject=?", args:[subject]});
    if (!rows.length) throw Error("Account unavailable");
    const session = randomUUID();
    this.sessions.set(session, { account: String(rows[0].account), expires: this.now() + 30 * 60_000 });
    return session;
  }

  // Authenticate both identities. Never transfer or merge an existing account.
  async linkRecovery(session: string, proof: string, recoveryProof: string) {
    const owner = await this.verified(proof);
    const recovery = await this.verified(recoveryProof);
    const result = await this.db.execute({
      sql: `INSERT OR IGNORE INTO identity SELECT ?, account FROM identity WHERE subject=? AND account=?`,
      args: [recovery, owner, this.account(session)],
    });
    if (!result.rowsAffected) throw Error("Cannot link identity");
  }

  // Intentionally independent of subscriptions, provider obligations and local
  // files. No remote account deletion is exposed to the application.
  async erase(session: string, proof: string, confirmed: boolean) {
    if (!confirmed) throw Error("Confirm account deletion");
    const subject = await this.verified(proof);
    const account = this.account(session);
    const result = await this.db.execute({
      sql: "DELETE FROM identity WHERE account=? AND account=(SELECT account FROM identity WHERE subject=?)",
      args: [account, subject],
    });
    if (!result.rowsAffected) throw Error("Could not delete account");
    for (const [key, value] of this.sessions) if (value.account === account) this.signOut(key);
  }
}
