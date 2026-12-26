import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Stripe from "stripe";
import { DEFAULT_ASSUMPTIONS, UI_MAX_HORIZON_DAYS, assumptionError } from "../assumptions";
import { evaluateLedger } from "../scenarios";
import { SAMPLE_LEDGER_STATE } from "../types";
import { TestIdentity } from "../billing/identity";
import { AccountSession, maxOfflineMs, matrix, type Access } from "../billing/access";
import { TestSubscriptions, type Receipt } from "../billing/receipts";
import { StripeTest } from "../billing/stripe-test";
import { restorePlayTest } from "../billing/play-test";

const example: Receipt = {
  account: "a", provider: "stripe", purchase: "purchase1",
  interval: "month", status: "active", until: 3 * maxOfflineMs,
};

test("the full Free horizon and calculation survive a downgrade", async () => {
  assert.equal(UI_MAX_HORIZON_DAYS, 730);
  const assumptions = { ...DEFAULT_ASSUMPTIONS, horizonDays: 730 };
  for (let days = 1; days <= 730; days++) {
    assert.equal(assumptionError({ ...assumptions, horizonDays: days }), null);
  }
  assert.ok(assumptionError({ ...assumptions, horizonDays: 731 }));
  const session = new AccountSession(() => 0);
  const current = () => {
    assert.ok(session.can("forecast730"));
    assert.ok(!matrix.plus.includes("forecast730"));
    const result = evaluateLedger(SAMPLE_LEDGER_STATE, "2026-11-01", assumptions);
    assert.ok(result.status === "ok");
    assert.equal(result.outcome.horizonDays, 730);
    return result;
  };
  const guest = current();
  session.signIn("a");
  const active = { ...example, checked: 100, serverTime: 100, revision: 1 };
  await session.restore(async () => active);
  assert.ok(session.can("saveComparison"));
  assert.deepEqual(current(), guest);
  await session.restore(async () => ({ ...active, status: "expired", revision: 2 }));
  assert.ok(!session.can("saveComparison"));
  assert.deepEqual(current(), guest);
});

test("guest, sign-in, offline expiry, switch, sign-out and replay", async () => {
  let clock = 0;
  const session = new AccountSession(() => clock);
  for (const feature of matrix.free) assert.ok(session.can(feature));
  assert.ok(!session.can("payoff"));
  session.signIn("a");
  const response: Access = { ...example, checked: 100, serverTime: 100, revision: 1 };
  await session.restore(async () => response);
  assert.ok(session.can("payoff"));
  assert.ok(!session.can("bank"));
  clock = -1;
  assert.ok(!session.can("payoff"));
  clock = maxOfflineMs - 1;
  await assert.rejects(session.restore(async () => { throw Error("Offline"); }));
  assert.ok(session.can("payoff"));
  clock++;
  await session.restore(async () => response);
  assert.ok(!session.can("payoff"));
  const delayed = session.restore(async () => ({ ...response, revision: 2 }));
  session.signIn(null);
  session.signIn("a");
  await delayed;
  assert.ok(!session.can("payoff"));
  await session.restore(async () => ({ ...response, revision: 2 }));
  assert.ok(session.can("payoff"));
  session.signIn("b");
  await session.restore(async () => response);
  assert.ok(!session.can("payoff"));
  for (const feature of matrix.free) assert.ok(session.can(feature));
});

test("reconciliation survives restart, duplicates, gaps and concurrent responses", async t => {
  const dir = mkdtempSync(join(tmpdir(), "subscriptions-"));
  const file = join(dir, "local.billing-test.db");
  let now = 1000;
  let server = await TestSubscriptions.open(file, () => now);
  t.after(() => { server.close(); rmSync(dir, { recursive: true }); });
  let current = example;
  const sync = () => server.refresh("stripe", "purchase1", async () => current);
  await Promise.all([sync(), sync()]);
  await server.require("a", "payoff");
  await assert.rejects(server.require("b", "payoff"));
  server.close();
  server = await TestSubscriptions.open(file, () => now);
  await server.require("a", "payoff");
  await assert.rejects(server.refresh("stripe", "purchase1", async () => ({ ...example, account: "b" })));
  current = { ...example, status: "canceling", until: now + 1 };
  await sync();
  await server.require("a", "payoff");
  now++;
  await assert.rejects(server.require("a", "payoff"));
  current = { ...example, status: "failed" };
  await sync();
  await assert.rejects(server.require("a", "payoff"));
  current = { ...example, status: "grace" };
  await sync();
  await server.require("a", "payoff");
  current = { ...example, interval: "year" };
  await sync();
  assert.equal((await server.access("a"))?.interval, "year");
  let first = true;
  await server.refresh("stripe", "purchase1", async () => {
    if (!first) return current;
    first = false;
    current = { ...example, status: "refunded" };
    await sync();
    return example;
  });
  assert.equal((await server.access("a"))?.status, "refunded");
  await assert.rejects(server.require("a", "payoff"));
  await server.require("a", "readSaved");
  await server.require("a", "export");
  const play = { ...example, provider: "play" as const };
  await server.refresh("play", "purchase1", async () => play);
  await server.require("a", "payoff");
  now += maxOfflineMs;
  await assert.rejects(server.require("a", "payoff"));
});

test("Stripe SDK checkout request, retries and portal with fake HTTP only", async () => {
  const requests: Array<{ params: URLSearchParams; key: string | null }> = [];
  const client = Stripe.createFetchHttpClient(async (url, options) => {
    const params = new URLSearchParams(String(options?.body));
    requests.push({ params, key: new Headers(options?.headers).get("idempotency-key") });
    if (params.get("customer") === "failed") return Response.json({error: {message:"failed"}}, {status:400});
    const host = String(url).includes("billing_portal") ? "billing" : "checkout";
    return Response.json({livemode:false, url:`https://${host}.stripe.com/example`});
  });
  assert.throws(() => new StripeTest("unsupported", client));
  const provider = new StripeTest("sk_test_fixture", client);
  await assert.rejects(provider.checkout("c", "attempt", "month", false));
  assert.equal(requests.length, 0);
  for (const period of ["month", "month", "year"] as const) {
    await provider.checkout("c", period, period, true);
  }
  assert.ok(requests[0].key);
  assert.equal(requests[0].key, requests[1].key);
  assert.equal(requests[0].params.get("line_items[0][price_data][unit_amount]"), "499");
  assert.equal(requests[2].params.get("line_items[0][price_data][unit_amount]"), "3999");
  assert.equal(requests[2].params.get("line_items[0][price_data][recurring][interval]"), "year");
  await assert.rejects(provider.checkout("failed", "attempt", "year", true));
  assert.equal(await provider.manage("c"), "https://billing.stripe.com/example");
  assert.ok(!new AccountSession().can("weeklyReview"));
});

test("Stripe SDK only accepts signed test notifications as refresh hints", () => {
  const sdk = new Stripe("sk_test_fixture");
  const provider = new StripeTest("sk_test_fixture");
  const secret = "local-fixture";
  function notify(type: string, livemode: boolean, alter = false) {
    const payload = JSON.stringify({type, livemode, data:{object:{customer:"customer"}}});
    const header = sdk.webhooks.generateTestHeaderString({payload,secret});
    return provider.notification(payload + (alter ? " " : ""), header, secret);
  }
  assert.equal(notify("customer.subscription.updated", false), "customer");
  assert.equal(notify("checkout.session.completed", false), null);
  assert.throws(() => notify("invoice.paid", true));
  assert.throws(() => notify("invoice.paid", false, true));
});

test("verified current Stripe invoice and charge override delivery order", async () => {
  const sub = {
    livemode: false, id: "sub_1", customer: "c", status: "active",
    metadata: {plan:"ledger_plus_v1"}, cancel_at_period_end: true,
    items: {data: [{id:"si_1", quantity:1, current_period_end:10, price: {
      currency:"usd", unit_amount:499, recurring:{interval:"month",interval_count:1},
    }}]},
    latest_invoice: { id:"in_1", livemode:false, customer:"c", status:"paid", currency:"usd",
      amount_paid:499, amount_due:499, amount_remaining:0, subtotal:499, total:499,
      starting_balance:0, ending_balance:0, billing_reason:"subscription_cycle",
      total_taxes:[] as number[],total_discount_amounts:[] as number[],
      lines:{has_more:false,data:[{currency:"usd",amount:499,quantity:1,parent:{
        type:"subscription_item_details",subscription_item_details:{
          subscription:"sub_1",subscription_item:"si_1",proration:false,
        },
      }}]},
      payments:{data:[{status:"paid",livemode:false,currency:"usd",invoice:"in_1",
        amount_paid:499,payment:{payment_intent:"pi_1"}}]},
    },
  };
  const intent = {
    id:"pi_1",customer:"c", status:"succeeded", livemode:false, currency:"usd",amount_received:499,
    latest_charge: {amount:499, currency:"usd", paid:true, customer:"c", amount_refunded:0,
      payment_intent:"pi_1",disputed:false,livemode:false},
  };
  const provider = new StripeTest("sk_test_fixture", Stripe.createFetchHttpClient(async url =>
    Response.json(String(url).includes("payment_intents") ? intent : sub)));
  const verify = () => provider.verify("a", "c", "sub_1");
  assert.equal((await verify()).status, "canceling");
  assert.equal((await verify()).until, 10_000);
  await assert.rejects(provider.verify("a", "other", "sub_1"));
  const invoice = sub.latest_invoice;
  invoice.total_discount_amounts=[10]; invoice.total_taxes=[10];
  assert.equal((await verify()).status,"failed");
  invoice.total_discount_amounts=[]; invoice.total_taxes=[];
  const details = invoice.lines.data[0].parent.subscription_item_details;
  details.proration=true;
  assert.equal((await verify()).status,"failed");
  details.proration=false;
  details.subscription="other";
  assert.equal((await verify()).status,"failed");
  details.subscription="sub_1";
  invoice.payments.data[0].invoice="in_other";
  assert.equal((await verify()).status,"failed");
  invoice.payments.data[0].invoice="in_1";
  intent.latest_charge.disputed=true;
  assert.equal((await verify()).status,"failed");
  intent.latest_charge.disputed=false;
  assert.equal((await verify()).status,"canceling");
  intent.latest_charge.amount_refunded = 499;
  assert.equal((await verify()).status, "refunded");
  sub.status = "past_due";
  assert.equal((await verify()).status, "failed");
  sub.status = "canceled";
  assert.equal((await verify()).status, "revoked");
  sub.items.data[0].price.unit_amount = 1;
  await assert.rejects(verify());
});

test("Play test receipt requires account binding and current verified state", async t => {
  const dir = mkdtempSync(join(tmpdir(), "play-"));
  const now = () => 2000;
  const db = await TestSubscriptions.open(join(dir, "test.billing-test.db"), now);
  t.after(() => { db.close(); rmSync(dir, { recursive: true }); });
  const data = {
    testPurchase: {}, externalAccountIdentifiers:{obfuscatedExternalAccountId:"a"},
    subscriptionState:"SUBSCRIPTION_STATE_PENDING",
    lineItems:[{productId:"ledger_plus",offerDetails:{basePlanId:"month"}, expiryTime:"2030-01-01T00:00:00Z"}],
  };
  const restore = (account: string) => restorePlayTest(db, account, "fixture", async params => {
    assert.equal(params.packageName, "com.montecarlo.ledger");
    return {data};
  }, now);
  assert.equal(await restore("a"), false);
  await assert.rejects(db.require("a","weeklyReview"));
  data.subscriptionState = "SUBSCRIPTION_STATE_ACTIVE";
  await assert.rejects(restore("b"));
  assert.equal(await restore("a"), true);
  await db.require("a","weeklyReview");
  data.subscriptionState = "SUBSCRIPTION_STATE_ON_HOLD";
  assert.equal(await restore("a"), false);
  await assert.rejects(db.require("a","weeklyReview"));
  await db.require("a","export");
});

test("fresh authentication, recovery after restart, re-link isolation and identity erasure", async t => {
  const dir = mkdtempSync(join(tmpdir(), "identity-"));
  let now = 100;
  const file = join(dir, "local.identity-test.db");
  const proofs = new Map<string,string>();
  function issue(subject: string) {
    const key = crypto.randomUUID();
    proofs.set(key, subject);
    return key;
  }
  const open = () => TestIdentity.open(file, async proof => {
    const subject = proofs.get(proof);
    if (!subject || !proofs.delete(proof)) throw Error("Fresh proof required");
    return subject;
  }, () => now);
  let auth = await open();
  const db = await TestSubscriptions.open(join(dir, "local.billing-test.db"), () => now);
  t.after(() => {auth.close(); db.close(); rmSync(dir, {recursive:true});});
  const ticket = issue("first");
  await assert.rejects(auth.signIn(ticket));
  await assert.rejects(auth.signIn(ticket, true));
  const a = await auth.signIn(issue("first"), true);
  const b = await auth.signIn(issue("other"), true);
  const account = auth.account(a);
  assert.notEqual(auth.account(b), account);
  await db.refresh("stripe", example.purchase, async () => ({...example, account}));
  await assert.rejects(db.require(auth.account(b), "payoff"));
  await assert.rejects(auth.linkRecovery(a, issue("first"), issue("other")));
  await assert.rejects(auth.linkRecovery(a, issue("other"), issue("new")));
  await auth.linkRecovery(a, issue("first"), issue("backup"));
  auth.signOut(a);
  assert.throws(() => auth.account(a));
  auth.close();
  auth = await open();
  const recovered = await auth.signIn(issue("backup"));
  assert.equal(auth.account(recovered), account);
  await db.require(auth.account(recovered), "payoff");
  now += 30 * 60_000;
  assert.throws(() => auth.account(recovered));
  const reauth = await auth.signIn(issue("first"));
  const secondDevice = await auth.signIn(issue("backup"));
  await assert.rejects(auth.erase(reauth, issue("first"), false));
  await assert.rejects(auth.erase(reauth, issue("other"), true));
  await auth.erase(reauth, issue("first"), true);
  assert.throws(() => auth.account(secondDevice));
  await assert.rejects(auth.signIn(issue("backup")));
  await assert.rejects(auth.signIn(issue("first")));
  await db.require(account, "payoff"); // deleting identity does not cancel provider
  await db.require("", "export");
});

test("a fresh device cannot restart an old lease by restoring stale data", async () => {
  const client = new AccountSession(() => 0);
  client.signIn("a");
  const stale = { ...example, revision: 1, checked: 10, serverTime: maxOfflineMs + 10 };
  await client.restore(async () => stale);
  assert.ok(!client.can("payoff"));
  const renewed = { ...stale, revision: 2, checked: stale.serverTime };
  await client.restore(async () => renewed);
  assert.ok(client.can("payoff"));
  const old = client.restore(async () => ({ ...renewed, revision: 3 }));
  await client.restore(async () => ({ ...renewed, status: "refunded", revision: 4 }));
  await old;
  assert.ok(!client.can("payoff"));
  assert.ok(client.can("readSaved"));
});
