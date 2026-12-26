/**
 * Server-side manual fulfillment. No provider API or public mutation route.
 * The operator supplies independently reconciled settlements, never browser
 * assertions. Identity and staff authorization are injected at the boundary.
 */
import { randomUUID } from "node:crypto";
import type { Client } from "@libsql/client";

export const passOffer = {
  version: "manual-30-v1", cents: 499, currency: "USD", days: 30,
  label: "US$4.99 for 30 days from activation. No automatic renewal.",
} as const;
const term = passOffer.days * 86_400_000;
const supported = new Set(["weeklyReview", "saveComparison"]);
type VerifiedAccount = (session: string) => Promise<string>;
type Settlement = {
  order: string; account: string; ref: string; currency: string; amount: number;
  fee: number; settledAt: number; status: "settled" | "pending" | "failed";
};
type Action = "refund" | "dispute" | "reverse" | "delivery";
function check(cond: unknown): asserts cond {
  if (!cond) throw Error("Invalid or conflicting pass record.");
}
const opaque = (s: string) => typeof s === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);

export class ManualPasses {
  private constructor(private db: Client, private account: VerifiedAccount, private now: () => number,
    private takingOrders: () => boolean) {}

  static async open(db: Client, verifySession: VerifiedAccount, now = Date.now, takingOrders = () => false) {
    await db.executeMultiple(`
      CREATE TABLE IF NOT EXISTS pass_orders (
        id TEXT PRIMARY KEY, account TEXT NOT NULL, terms TEXT NOT NULL, accepted INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pass_grants (
        id TEXT PRIMARY KEY REFERENCES pass_orders(id), ref TEXT UNIQUE NOT NULL,
        settled INTEGER NOT NULL, activated INTEGER NOT NULL, expires INTEGER NOT NULL,
        operator TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pass_events (
        id TEXT NOT NULL REFERENCES pass_grants(id), kind TEXT NOT NULL, occurred INTEGER NOT NULL,
        operator TEXT NOT NULL, PRIMARY KEY(id,kind));
      CREATE INDEX IF NOT EXISTS pass_owner ON pass_orders(account);
    `);
    return new ManualPasses(db, verifySession, now, takingOrders);
  }

  private async owner(session: string) {
    const subject = await this.account(session);
    check(opaque(subject));
    return subject;
  }

  async request(session: string, acceptedVersion: string) {
    const account = await this.owner(session);
    check(this.takingOrders() === true && acceptedVersion === passOffer.version);
    const id = randomUUID(), now = this.now();
    const result = await this.db.execute({
      sql: `INSERT INTO pass_orders SELECT ?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM pass_orders o JOIN pass_grants g USING(id) WHERE o.account=? AND g.expires>?
        AND NOT EXISTS (SELECT 1 FROM pass_events e WHERE e.id=o.id AND e.kind!='delivery'))`,
      args: [id, account, acceptedVersion, now, account, now],
    });
    check(result.rowsAffected === 1);
    return id;
  }

  // A single statement serializes overlapping orders. Retries reuse the
  // original activation time. An independently reversed receipt stays reversed.
  async fulfill(input: Settlement, operator: string) {
    const { order, ref, account, settledAt } = input;
    const now = this.now();
    check([order, ref, account, operator].every(opaque) && input.status === "settled" &&
      input.currency === passOffer.currency && input.amount === passOffer.cents && input.fee === 0 &&
      Number.isSafeInteger(settledAt) && settledAt >= 0 && settledAt <= now && Number.isSafeInteger(now + term));
    await this.db.execute({
      sql: `INSERT INTO pass_grants
        SELECT id, ?, ?, ?, ?, ? FROM pass_orders o
        WHERE o.id=? AND o.account=? AND o.terms=? AND o.accepted<=?
        AND NOT EXISTS (SELECT 1 FROM pass_orders other JOIN pass_grants g ON other.id=g.id
          WHERE other.account=o.account AND g.expires>o.accepted
          AND NOT EXISTS (SELECT 1 FROM pass_events e WHERE e.id=g.id AND e.kind!='delivery' AND e.occurred<=o.accepted))
        ON CONFLICT DO NOTHING`,
      args: [ref, settledAt, now, now + term, operator, order, account, passOffer.version, settledAt],
    });
    const {rows} = await this.db.execute({
      sql: `SELECT activated,expires FROM pass_grants JOIN pass_orders USING(id)
        WHERE id=? AND ref=? AND account=? AND settled=?`, args:[order,ref,account,settledAt],
    });
    check(rows.length);
    return { activated: Number(rows[0].activated), expires: Number(rows[0].expires) };
  }

  // Corrections reverse the old grant and require a fresh, reconciled order.
  async record(id: string, kind: Action, operator: string) {
    check(opaque(operator) && opaque(id) && ["delivery","refund","reverse","dispute"].includes(kind));
    const now = this.now();
    const result = await this.db.execute({
      sql: `INSERT INTO pass_events SELECT id,?,?,? FROM pass_grants g WHERE g.id=? AND g.activated<=?
        AND (?!='delivery' OR (g.expires>? AND NOT EXISTS
          (SELECT 1 FROM pass_events e WHERE e.id=g.id AND e.kind!='delivery')))
        ON CONFLICT DO NOTHING`, args: [kind, now, operator, id, now, kind, now],
    });
    if (!result.rowsAffected) {
      const prior = await this.db.execute({sql:"SELECT 1 FROM pass_events WHERE id=? AND kind=?", args:[id,kind]});
      check(prior.rows.length);
    }
  }

  async require(session: string, action: string) {
    const account = await this.owner(session);
    const now = this.now();
    check(supported.has(action));
    const {rows} = await this.db.execute({
      sql: `SELECT g.id,g.expires FROM pass_grants g JOIN pass_orders o USING(id)
        WHERE o.account=? AND g.activated<=? AND g.expires>?
        AND NOT EXISTS (SELECT 1 FROM pass_events e WHERE e.id=g.id AND e.kind!='delivery')`,
      args: [account, now, now],
    });
    if (rows.length !== 1) throw Error("No active pass");
    return { order:String(rows[0].id), expires:Number(rows[0].expires) };
  }

  // Also available after expiry or reversal. Shows the original term and any
  // correction, without disclosing the settlement reference or operator.
  async receipt(session: string, order: string) {
    const account = await this.owner(session);
    check(opaque(order));
    const {rows} = await this.db.execute({
      sql: `SELECT o.terms, o.accepted, g.settled, g.activated, g.expires,
        EXISTS (SELECT 1 FROM pass_events e WHERE e.id=g.id AND e.kind='delivery') AS delivered,
        EXISTS (SELECT 1 FROM pass_events e WHERE e.id=g.id AND e.kind!='delivery') AS reversed
        FROM pass_orders o JOIN pass_grants g USING(id) WHERE o.account=? AND o.id=?`,
      args:[account,order],
    });
    check(rows.length===1 && rows[0].terms===passOffer.version);
    const row=rows[0];
    return {order, offer:passOffer, accepted:Number(row.accepted), settled:Number(row.settled),
      start:new Date(Number(row.activated)).toISOString(), endExclusive:new Date(Number(row.expires)).toISOString(),
      delivered:!!row.delivered, revoked:!!row.reversed};
  }

  // Fulfillment evidence only. The caller still establishes independence,
  // actual settlement, proceeds and production provenance outside this service.
  async deliveredCount() {
    const {rows} = await this.db.execute(`SELECT COUNT(DISTINCT o.account) n FROM pass_orders o
      JOIN pass_grants g USING(id) JOIN pass_events e USING(id) WHERE e.kind='delivery'
      AND NOT EXISTS (SELECT 1 FROM pass_events r WHERE r.id=g.id AND r.kind!='delivery')`);
    return Number(rows[0].n);
  }
}
