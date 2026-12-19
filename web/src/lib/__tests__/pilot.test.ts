import assert from "node:assert/strict";
import test from "node:test";
import { economics, summarize, type Observation } from "../pilot";

test("20 synthetic sessions, irregular pay, no reminders or demo activation", () => {
  const rows: Observation[] = Array.from({length:20},(_,i)=>({
    code:"P"+String(i+1).padStart(2,"0"), synthetic:true, consent:true, demo:i===0,
    plan:true, obligations:true, explained:i!==1, seconds:40+i, errors:1, abandoned:i===2,
    boundaries:i===3 ? [500,1200] : [500,1200,3200],
    visits:[500,1200].map(second=>({second,manual:i!==4,reconciled:true,decision:true})),
    used:["payoff","payoff"],offer:i%2 ? "year":"month",interest:i===5
  }));
  const report=summarize([...rows,rows[5]],"synthetic");
  assert.equal(report.enrolled,19);
  assert.equal(report.activated,17);
  assert.equal(report.eligible,16);
  assert.equal(report.retained,15);
  assert.equal(report.payoff,17);
  assert.equal(report.year.interested,1);
  assert.equal(summarize(rows,"consented").enrolled,0);
  assert.equal(summarize([...rows,{...rows[5],consent:false}],"synthetic").retained,14);
  assert.throws(()=>summarize([...rows,{...rows[5],errors:8}],"synthetic"));
});

test("deduplicate invoices, subtract costs and exclude dry runs from real totals",()=>{
  const one={synthetic:true,id:"A",customer:"P01",first:true,renewalDue:true,paidCents:499,refundCents:0,feeCents:25,time:1};
  const rows=[one,one,{...one,id:"B",customer:"P02"},{...one,time:2,id:"C",first:false,refundCents:99}];
  const result=economics(rows,10,20,"synthetic");
  assert.equal(result.net,1293);
  assert.equal(result.payers,2);
  assert.equal(result.churned,1);
  assert.equal(result.renewed,1);
  assert.equal(economics(rows,0,0,"live").gross,0);
  assert.throws(()=>economics([one,{...one,paidCents:1}],0,0,"synthetic"));
});
