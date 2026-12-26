import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { ManualPasses, passOffer } from "../billing/pass";
import { AccountSession, type Access } from "../billing/access";
import { TestIdentity } from "../billing/identity";
import { exportDecisions, importDecisions } from "../decision-file";
import { purchaseChoices, review, type Context } from "../planning";
import { demand, economics, type Prospect } from "../pilot";

test("manual term starts at fulfillment, survives restart, and requires verified ownership", async t => {
  const dir = mkdtempSync(join(tmpdir(), "mc2-pass-"));
  let now = 10;
  const dbPath = "file:" + join(dir, "orders.db");
  const local = () => createClient({url:dbPath});
  let db = local();
  const idFile = join(dir,"test.identity-test.db");
  const codes = new Map<string,string>();
  const issue = (person:string) => {
    const key = crypto.randomUUID(); codes.set(key,person); return key;
  };
  const login = () => TestIdentity.open(idFile,async proof => {
    const person = codes.get(proof);
    if (!person) throw Error("Invalid proof");
    codes.delete(proof);
    return person;
  },()=>now);
  const alice=await login(), device=await login();
  t.after(()=>{db.close();alice.close();device.close();rmSync(dir,{recursive:true,force:true});});
  const open = (client = alice) => ManualPasses.open(db,session=>client.verifiedAccount(session),()=>now,()=>true);
  let service = await open();
  const session = await alice.signIn(issue("alice"),true);
  const second = await device.signIn(issue("alice"));
  const account = await alice.verifiedAccount(session);
  const other = await alice.signIn(issue("other"),true);
  await assert.rejects(service.request(session,"automatic"));
  const order = await service.request(session,passOffer.version);
  const competitor = await service.request(session,passOffer.version);
  const payment = {order, account, ref:"receipt1",currency:"USD",amount:499,fee:0,settledAt:11,status:"settled" as const};
  await assert.rejects(service.require(session,"weeklyReview"));
  now=15;
  for(const invalid of [{fee:1},{amount:1},{status:"pending" as const},{account:alice.account(other)},{settledAt:9},{settledAt:18},{currency:"EUR"}])
    await assert.rejects(service.fulfill({...payment,...invalid},"staff"));
  const term = await service.fulfill(payment,"staff");
  assert.deepEqual(term,{activated:15,expires:15+30*86400_000});
  now=20;
  assert.deepEqual(await service.fulfill(payment,"staff"),term);
  await assert.rejects(service.fulfill({...payment,order:competitor,ref:"receipt2"},"staff"));
  await assert.rejects(service.request(session,passOffer.version));
  await assert.rejects(service.require(other,"saveComparison"));
  await assert.rejects(service.require(session,"bank"));
  assert.equal(await service.deliveredCount(),0);
  db.close(); db=local(); service=await open(device);
  assert.equal((await service.require(second,"saveComparison")).expires,term.expires);
  await service.record(order,"delivery","staff");
  await service.record(order,"delivery","staff");
  const receipt=await service.receipt(second,order);
  assert.equal(receipt.offer.cents,499);
  assert.equal(Date.parse(receipt.endExclusive)-Date.parse(receipt.start),30*86400_000);
  assert.equal(receipt.delivered,true);
  assert.equal(receipt.revoked,false);
  assert.doesNotMatch(JSON.stringify(receipt),/staff|receipt1/);
  await assert.rejects(service.receipt(await device.signIn(issue("other")),order));
  assert.equal(await service.deliveredCount(),1);
  now=term.expires;
  const fresh=await device.signIn(issue("alice"));
  await assert.rejects(service.require(fresh,"weeklyReview"));
  // No automatic renewal, including an outstanding second order from before the first term.
  await assert.rejects(service.fulfill({...payment,order:competitor,ref:"receipt2"},"staff"));
  const renewed = await service.request(fresh,passOffer.version);
  await assert.rejects(service.fulfill({...payment,order:renewed,settledAt:now},"staff"));
  const renewal = {...payment,order:renewed,ref:"receipt2",settledAt:now};
  await service.fulfill(renewal,"staff");
  await service.record(renewed,"delivery","staff");
  assert.equal(await service.deliveredCount(),1);
  await service.record(renewed,"dispute","staff");
  await service.fulfill(renewal,"staff");
  await assert.rejects(service.require(fresh,"weeklyReview"));
  await service.record(order,"refund","staff");
  assert.equal((await service.receipt(fresh,order)).revoked,true);
  assert.equal(await service.deliveredCount(),0);
  const main = await alice.signIn(issue("alice"));
  await alice.erase(main,issue("alice"),true);
  await assert.rejects(device.verifiedAccount(fresh));
  await assert.rejects(service.request(fresh,passOffer.version));
});

test("a failed refresh cannot discard an overlapping revocation or revive an older grant",async()=>{
  const client = new AccountSession(()=>0);
  client.signIn("owner");
  const grant:Access = {account:"owner",status:"active",interval:"month",until:2000,
    revision:1,serverTime:1,checked:1};
  await client.restore(async()=>grant);
  function defer() {
    let resolve!: (v:Access)=>void;
    const promise = new Promise<Access>(send=>{resolve=send;});
    return {resolve,promise};
  }
  const deferred = defer();
  const pending = client.restore(()=>deferred.promise);
  await assert.rejects(client.restore(async()=>{throw Error("offline");}));
  deferred.resolve({...grant,status:"revoked",revision:2});
  await pending;
  assert.equal(client.can("saveComparison"),false);
  const slow = defer();
  const late = client.restore(()=>slow.promise);
  await client.restore(async()=>null);
  slow.resolve({...grant,revision:3});
  await late;
  assert.equal(client.can("saveComparison"),false);
  assert.ok(client.can("readSaved"));
});

test("overlapping orders activate once and stopping sales preserves a paid term",async t=>{
  const dir = mkdtempSync(join(tmpdir(), "mc2-order-"));
  const path = "file:" + join(dir,"parallel.db");
  const first = createClient({url:path}),second=createClient({url:path});
  t.after(()=>{first.close();second.close();rmSync(dir,{recursive:true,force:true});});
  const account=async () => "demo-account";
  const now=()=>10;
  const closed = await ManualPasses.open(first,account,now);
  await assert.rejects(closed.request("demo",passOffer.version));
  let active = true;
  const server = await ManualPasses.open(first,account,now,()=>active);
  const other = await ManualPasses.open(second,account,now,()=>active);
  const orders = await Promise.all([server,other].map(s=>s.request("demo",passOffer.version)));
  active=false;
  const both=await Promise.allSettled([server,other].map((s,i)=>s.fulfill({
    order:orders[i],account:"demo-account",ref:"ref"+i,status:"settled",amount:499,fee:0,
    currency:"USD",settledAt:10},"operator")));
  assert.equal(both.filter(r=>r.status==="fulfilled").length,1);
  const index=both.findIndex(r=>r.status==="fulfilled");
  assert.match(String((both[1-index] as PromiseRejectedResult).reason),/conflicting/);
  const access=await closed.require("demo","weeklyReview");
  assert.equal(access.order,orders[index]);
  await closed.record(access.order,"delivery","operator");
  await closed.record(access.order,"reverse","operator");
  await assert.rejects(other.require("demo","saveComparison"));
  await assert.rejects(other.request("demo",passOffer.version));
  assert.equal(await closed.deliveredCount(),0);
  assert.equal((await closed.receipt("demo",orders[index])).revoked,true);
});

test("synthetic delivery reconciles across devices without counting a live payer",async t=>{
  const db=createClient({url:"file::memory:"});
  t.after(()=>db.close());
  const verify=async (session:string)=>{
    if(!["first","restored"].includes(session)) throw Error("Sign in again");
    return "synthetic";
  };
  const server=await ManualPasses.open(db,verify,()=>120,()=>true);
  const context:Context={asOf:"2028-01-03",reserve:10000,state:{
    current_balance_cents:45000,version:"2.3",updated_at:"2028-01-03T12:00:00Z",
    transactions:[],bill_occurrences:[],liabilities:[],
    payments:[{id:1,name:"Bill",amount_cents:32000,recurrence:"One-time",due_date:"2028-01-05"}],
    incomes:[{id:1,name:"Pay",amount_cents:25000,frequency:"One-time",next_payday:"2028-01-07",last_payday:"2027-12-31"}],
  }};
  const original=purchaseChoices(context,8000);
  const order=await server.request("first",passOffer.version);
  await assert.rejects(server.require("first","saveComparison"));
  await server.fulfill({order,account:"synthetic",ref:"synthetic-rehearsal",status:"settled",
    currency:"USD",amount:499,fee:0,settledAt:120},"operator");
  await server.require("first","saveComparison");
  const phrase="synthetic-transfer";
  const file=await exportDecisions({saved:[{name:"Books",result:original}],review:review(context,0)},phrase);
  await assert.rejects(server.receipt("guest",order));
  assert.equal((await server.require("restored","weeklyReview")).order,order);
  const receipt=await server.receipt("restored",order);
  assert.equal(receipt.delivered,false);
  const restored=await importDecisions(file,phrase);
  assert.deepEqual(restored.saved[0].result,original);
  await server.record(order,"delivery","operator");
  const row:Prospect={synthetic:true,code:"C091",independent:true,study:false,source:"unknown",consent:true,
    demo:true,result:true,shown:true,requested:true,accepted:true,terms:receipt.offer.version,order,
    payment:"settled",activated:true,delivered:(await server.receipt("restored",order)).delivered};
  const sale={synthetic:true,id:order,customer:row.code,first:true,renewalDue:false,paidCents:receipt.offer.cents,
    refundCents:0,time:receipt.settled,feeCents:0};
  assert.equal(demand([row],"synthetic",passOffer.version).total.delivered,1);
  assert.equal(demand([row],"live",passOffer.version).total.delivered,0);
  assert.equal(economics([sale],0,0,"synthetic").net,499);
  assert.equal(economics([sale],0,0,"live").payers,0);
  await server.record(order,"refund","operator");
  await assert.rejects(server.require("restored","weeklyReview"));
  assert.deepEqual(await importDecisions(file,phrase),restored);
  assert.deepEqual(purchaseChoices(context,8000),original);
  assert.equal(await server.deliveredCount(),0);
  assert.equal(economics([{...sale,refundCents:499}],0,0,"synthetic").net,0);
  assert.equal(demand([{...row,payment:"reversed"}],"synthetic",passOffer.version).total.delivered,0);
});
