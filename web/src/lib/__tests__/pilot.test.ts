import assert from "node:assert/strict";
import test from "node:test";
import { demand, economics, evaluatePilot, nextOffer, purgeDue, summarize, type Observation, type Prospect, type StudyRow } from "../pilot";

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

test("later payments cannot replace a fully refunded first renewal", () => {
  const first = {synthetic:true, id:"A", customer:"P01", first:true, renewalDue:true,
    paidCents:499, refundCents:0, feeCents:25, time:1};
  const refunded = {...first, id:"B", first:false, time:2, refundCents:499};
  const later = {...refunded, id:"C", time:3, refundCents:0};
  const result = economics([later,refunded,first,refunded],10,20,"synthetic");
  assert.equal(result.eligible,1);
  assert.equal(result.renewed,0);
  assert.equal(result.churned,1);
  assert.equal(result.net,893); // 499 + 0 + 499 less three fees and 30 fixed costs
  assert.equal(economics([later,first,{...refunded, refundCents:0}],0,0,"synthetic").renewed,1);
});

test("a missing start or ambiguous renewal order requires reconciliation", () => {
  const first = {synthetic:true,id:"A",customer:"P01",first:true,renewalDue:true,
    paidCents:499,refundCents:0,feeCents:0,time:1};
  const next = {...first, id:"B",first:false,time:2};
  assert.throws(() => economics([next],0,0,"synthetic"), /initial/);
  assert.throws(() => economics([first,{...first,id:"X",time:3}],0,0,"synthetic"), /initial/);
  assert.throws(() => economics([first,next,{...next,id:"C"}],0,0,"synthetic"), /order/);
  const recovered = economics([{...first,refundCents:499},next],0,0,"synthetic");
  assert.equal(recovered.eligible,0);
  assert.equal(recovered.payers,1);
  assert.deepEqual(recovered.firstFive,["P01"]);
});


test("separate consent, comprehension, cycle boundaries, price exposure and distinct repeat users",()=>{
  const shown={hourly:0,student:0};
  const rows:StudyRow[]=Array.from({length:20},(_,i)=>{
    const group=i%2===0?"hourly":"student";
    const offer=nextOffer(group,shown);
    if(i<16) shown[group]++;
    return {
      code:"P"+String(i+1).padStart(2,"0"),group,synthetic:true,consent:true,coded:true,
      assisted:i===15,critical:i===16,plan:true,obligations:true,demo:false,
      explained:i!==17,seconds:50,errors:0,abandoned:i>=18,
      boundaries:i<10?[200,500,900]:[],
      visits:[200,500].map(second=>({second,manual:i<5,reconciled:true,decision:true})),
      used:[],offer:i<16?offer:undefined,interest:i===0?true:i===3?false:undefined,
      activity:[{feature:"comparison",day:1,voluntary:true},{feature:"review",day:4,voluntary:true},
        {feature:"comparison",day:1,voluntary:true},{feature:"comparison",day:5,voluntary:i<3}],
    };
  });
  const result=evaluatePilot([...rows,rows[0]],"synthetic");
  assert.deepEqual(result.activation,{numerator:15,denominator:20,fraction:0.75});
  assert.equal(result.eligibleReturn.fraction,0.5);
  assert.equal(result.allReturn.fraction,5/15);
  assert.equal(result.repeat,3);
  assert.equal(result.missing,5);
  assert.equal(result.month.shown,8);
  assert.equal(result.month.interested,1);
  assert.equal(result.year.declined,1);
  assert.equal(result.year.dismissed,7);
  assert.deepEqual(result.meetsTargets,{activation:true,return:true,reuse:true});
  assert.equal(result.stopForComprehension,true);
  assert.equal(evaluatePilot(rows,"consented").activation.fraction,null);
  const removed=evaluatePilot([...rows,{...rows[0],coded:false},{...rows[1],consent:false}],"synthetic");
  assert.equal(removed.activation.denominator,18);
  assert.equal(removed.repeat,1);
  assert.equal(removed.meetsTargets.return,null);
  assert.equal(removed.meetsTargets.activation,null);
  assert.throws(()=>evaluatePilot([rows[2],{...rows[2],group:"student"}],"synthetic"));
});

test("requests are separate from eligible deliveries, reversals, and subsequent purchases",()=>{
  const version="manual-30-v1";
  const r:Prospect={code:"C001",synthetic:true,independent:true,consent:true,study:false,source:"unknown",
    demo:true,result:true,shown:true,requested:true,terms:version};
  const p:Prospect={...r,code:"C002",source:"hourly",order:"test1",accepted:true,payment:"settled",activated:true};
  const rows=[r,r,{...r,code:"C003",study:true},{...r,code:"C004",independent:false}];
  const pending=demand([...rows,p],"synthetic",version);
  assert.equal(pending.total.starts,2);
  assert.equal(pending.twoRequests,true);
  assert.equal(pending.total.delivered,0);
  assert.equal(pending.sources.unknown.requests,1);
  const success={...p,delivered:true,verifiedRepurchase:true};
  assert.equal(demand([...rows,success],"synthetic",version).total.repurchased,1);
  assert.equal(demand([...rows,{...success,payment:"reversed"}],"synthetic",version).total.delivered,0);
  assert.equal(demand([...rows,success],"live",version).requestRate.fraction,null);
  assert.equal(demand([...rows,success,{...success,consent:false}],"synthetic",version).total.delivered,0);
  assert.throws(()=>demand([success,{...success,code:"C005"}],"synthetic",version));
  assert.throws(()=>demand([{...success,payment:"pending"}],"synthetic",version));
  assert.throws(()=>demand([{...success,terms:"year"}],"synthetic",version));
  assert.throws(()=>demand([{...success,result:false}],"synthetic",version));
});

test("withdrawal clears all rehearsal copies and late follow-up cannot postpone erasure",()=>{
  const notes=new Set<string>(),contacts=new Set<string>(),copies=new Set<string>();
  function check(code:string, day:number, second:number|null, consent:boolean, coded:boolean) {
    for (const table of [notes,contacts,copies]) {
      if(purgeDue(day,90,second,consent,coded)) table.delete(code);
      else table.add(code);
    }
  }
  check("P01",0,null,false,true);
  check("P02",0,null,true,false);
  assert.equal(notes.size,0);
  check("P03",0,null,true,true);
  check("P03",0,null,true,true);
  assert.equal(notes.size,1);
  check("P03",1,null,false,true);
  check("P04",59,30,true,true);
  assert.ok(copies.has("P04"));
  check("P04",60,30,true,true);
  check("P05",89,null,true,true);
  check("P05",90,null,true,true);
  check("P06",90,85,true,true);
  for(const table of [notes,contacts,copies]) assert.equal(table.size,0);
  assert.throws(()=>purgeDue(10,90,11,true,true));
});
