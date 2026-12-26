/** Offline observer worksheet. All times are elapsed seconds from enrollment.
 * No names, pay dates, ledger fields, contact data or automatic transmission. */
export type Option = "comparison" | "review" | "payoff";
export interface Observation {
  code: string;
  consent: boolean;
  synthetic: boolean;
  plan: boolean;
  demo: boolean;
  obligations: boolean;
  explained: boolean;
  seconds: number;
  errors: number;
  abandoned: boolean;
  // Boundaries of two complete pay cycles after setup. Leave missing until observed.
  boundaries: number[];
  visits: {second:number; manual:boolean; reconciled:boolean; decision:boolean}[];
  used: Option[];
  offer?: "month" | "year";
  interest?: boolean;
}

function count(n:number) {
  if (!Number.isSafeInteger(n) || n < 0) throw Error("Invalid counter");
  return n;
}

export function summarize(rows: Observation[], mode:"synthetic"|"consented") {
  const result = {mode, enrolled:0, activated:0, abandoned:0, errors:0, eligible:0, retained:0,
    underMinute:0, completedSeconds:0, completed:0, missingCycles:0,
    comparison:0, review:0, payoff:0, month:{shown:0, interested:0}, year:{shown:0, interested:0}};
  // Withdrawal supersedes any retained copy. Conflicting duplicates require review.
  const withdrawn = new Set(rows.filter(r=>!r.consent && r.synthetic === (mode==="synthetic")).map(r=>r.code));
  const seen = new Map<string,string>();
  for (const r of rows) {
    if (r.synthetic !== (mode==="synthetic") || withdrawn.has(r.code) || r.demo) continue;
    if (!/^P[0-9]{2}$/.test(r.code)) throw Error("Use study codes only");
    if (seen.has(r.code)) {
      if (seen.get(r.code) !== JSON.stringify(r)) throw Error("Resolve conflicting observations");
      continue;
    }
    seen.set(r.code, JSON.stringify(r));
    result.enrolled++;
    result.errors += count(r.errors);
    if (r.abandoned) { result.abandoned++; continue; }
    result.completed++;
    result.completedSeconds += count(r.seconds);
    if (r.seconds < 60) result.underMinute++;
    if (!(r.plan && r.obligations && r.explained)) continue;
    result.activated++;
    for (const key of ["comparison","review","payoff"] as const) if (r.used.includes(key)) result[key]++;
    if (r.offer === "month" || r.offer === "year") {
      result[r.offer].shown++;
      if (r.interest) result[r.offer].interested++;
    }
    const [a,b,c] = r.boundaries.map(count);
    if (r.boundaries.length !== 3 || !(r.seconds <= a && a < b && b < c)) { result.missingCycles++; continue; }
    result.eligible++;
    const returned = (start:number,end:number) => r.visits.some(v=>v.manual && v.reconciled && v.decision &&
      count(v.second) >= start && v.second < end && v.second > r.seconds);
    if (returned(a,b) && returned(b,c)) result.retained++;
  }
  return result;
}

export interface Sale {
  synthetic:boolean;
  id:string;
  customer:string;
  first:boolean;
  renewalDue:boolean;
  paidCents:number;
  refundCents:number;
  feeCents:number;
  time:number;
}

/** Settled invoices ordered by settlement time. Only the first renewal counts. */
export function economics(rows:Sale[], hosting:number, acquisition:number, mode:"synthetic"|"live") {
  const people = new Map<string,boolean>();
  const latest = new Map<string, number>();
  const observedRenewal = new Set<string>();
  let renewed = 0;
  const receipts = new Map<string,string>();
  let gross=0, refunds=0, fees=0;
  for (const row of rows.filter(r=>r.synthetic === (mode==="synthetic")).sort((x,y)=>x.time-y.time || x.id.localeCompare(y.id))) {
    count(row.time);
    if (!row.id || !row.customer || row.refundCents > row.paidCents) throw Error("Invalid settlement");
    if (receipts.has(row.id)) {
      if (receipts.get(row.id) !== JSON.stringify(row)) throw Error("Conflicting invoice");
      continue;
    }
    receipts.set(row.id,JSON.stringify(row));
    gross=count(gross+count(row.paidCents));
    refunds=count(refunds+count(row.refundCents));
    fees=count(fees+count(row.feeCents));
    const previous = latest.get(row.customer);
    if (previous === row.time) throw Error("Resolve settlement order");
    if (row.first !== (previous === undefined)) throw Error("Expected one initial settlement per customer");
    latest.set(row.customer, row.time);
    const paid = row.paidCents > row.refundCents;
    if (paid && !people.has(row.customer)) people.set(row.customer, row.first && row.renewalDue);
    if (!row.first && people.get(row.customer) && !observedRenewal.has(row.customer)) {
      // Even a fully refunded renewal closes the first renewal observation.
      observedRenewal.add(row.customer);
      if (paid) renewed++;
    }
  }
  const eligible = [...people.values()].filter(Boolean).length;
  const net = gross-refunds-fees-count(hosting)-count(acquisition);
  if (!Number.isSafeInteger(net)) throw Error("Totals exceed reporting limits");
  return {mode, gross, refunds, fees, hosting, acquisition, net, payers:people.size,
    firstFive:[...people.keys()].slice(0,5), eligible, renewed, churned:eligible-renewed};
}

/** Campaign worksheet. Run offline on ONE build and observation window at a
 * time. Relative day is the local calendar-day offset, not a payday or clock.
 * The observer must purge withdrawn source notes, including separate contacts. */
type Group = "student" | "hourly";
export type StudyRow = Observation & {
  group: Group;
  coded: boolean;
  assisted: boolean;
  critical: boolean;
  activity: { feature: "review" | "comparison"; day: number; voluntary: boolean }[];
};

export function nextOffer(group: Group, shown: Record<Group,number>) {
  return count(shown[group]) % 2 ? "year" : "month";
}
function rate(n: number, base: number) {
  return {numerator:n, denominator:base, fraction:base ? n/base : null};
}

export function evaluatePilot(rows: StudyRow[], mode:"synthetic"|"consented") {
  if(mode!=="synthetic" && mode!=="consented") throw Error("Specify observation source");
  const incoming = rows.filter(r=>r.synthetic === (mode==="synthetic"));
  const removed = new Set(incoming.filter(r=>r.consent!==true || r.coded!==true).map(r=>r.code));
  const byCode = new Map<string,StudyRow>();
  for (const r of incoming) {
    if (removed.has(r.code) || r.demo!==false) continue;
    if (!/^P[0-9]{2}$/.test(r.code) || !["student","hourly"].includes(r.group) ||
        [r.assisted,r.critical,r.abandoned,r.plan,r.obligations,r.explained].some(f=>typeof f!=="boolean"))
      throw Error("Incomplete observation");
    const prior=byCode.get(r.code);
    if (prior && JSON.stringify(prior)!==JSON.stringify(r)) throw Error("Resolve conflicting observations");
    byCode.set(r.code,r);
  }
  const group = {student:0,hourly:0};
  const features = {review:0,comparison:0};
  const terms = () => ({shown:0,interested:0,declined:0,dismissed:0});
  const prices = {month:terms(),year:terms()};
  let repeat=0,critical=0,assisted=0;
  const ready = [...byCode.values()].map(r=>{
    group[r.group]++;
    if(r.critical) critical++;
    if(r.assisted) assisted++;
    const unassisted = !r.assisted && !r.critical && r.plan;
    // Price denominator includes every actual exposure, even if the
    // participant failed comprehension. A response never counts as a sale.
    if(r.offer){
      if(!r.plan || r.abandoned || !["month","year"].includes(r.offer)) throw Error("Check offer exposure");
      const bucket=prices[r.offer];
      bucket.shown++;
      if(r.interest===true) bucket.interested++;
      else if(r.interest===false) bucket.declined++;
      else bucket.dismissed++;
    } else if(r.interest!==undefined) throw Error("No price shown");
    if (unassisted && r.obligations && r.explained && !r.abandoned) {
      const dates = {review:new Set<number>(),comparison:new Set<number>()};
      for(const a of r.activity) if(a.voluntary===true) dates[a.feature].add(count(a.day));
      if(dates.review.size) features.review++;
      if(dates.comparison.size) features.comparison++;
      if(dates.review.size>1 || dates.comparison.size>1) repeat++;
    }
    return {...r, plan:unassisted};
  });
  const s=summarize(ready,mode);
  const price=(p:ReturnType<typeof terms>)=>({...p,interest:rate(p.interested,p.shown)});
  return {mode,group,critical,assisted,abandoned:s.abandoned,missing:s.missingCycles,
    activation:rate(s.activated,s.enrolled), eligibleReturn:rate(s.retained,s.eligible),
    allReturn:rate(s.retained,s.activated),features,repeat,
    month:price(prices.month),year:price(prices.year),
    meetsTargets: {activation:group.hourly>=10 && group.student>=10 ? 4*s.activated>=3*s.enrolled : null,
      return:s.eligible>=10 ? 2*s.retained>=s.eligible : null,
      reuse:s.activated>=3 ? repeat>=3 : null},
    stopForComprehension:critical>0};
}

/** Separate, optional, coded demand worksheet. One final observation per
 * independent adult. A private operator reconciles orders outside this file.
 * Record the first qualifying delivery and a later repurchase separately. */
export type Prospect = {
  code: string; synthetic: boolean; consent: boolean; independent: boolean; study: boolean;
  source: "student" | "hourly" | "unknown";
  demo: boolean; result: boolean; shown: boolean; requested: boolean;
  terms?: string; accepted?: boolean; order?: string;
  payment?: "pending" | "declined" | "settled" | "reversed" | "disputed";
  activated?: boolean; delivered?: boolean; verifiedRepurchase?: boolean;
};

export function demand(rows: Prospect[], mode:"synthetic"|"live", termsVersion:string) {
  if(mode!=="synthetic" && mode!=="live") throw Error("Specify demand source");
  if(!termsVersion.trim()) throw Error("Missing offer version");
  const same=rows.filter(r=>r.synthetic===(mode==="synthetic"));
  const withdrawn=new Set(same.filter(r=>r.consent!==true).map(r=>r.code));
  const seen=new Map<string,string>(),orders=new Set<string>();
  const bucket=()=>({starts:0,demos:0,results:0,shown:0,requests:0,settled:0,delivered:0,repurchased:0});
  const total=bucket(), sources={student:bucket(),hourly:bucket(),unknown:bucket()};
  for (const r of same) {
    if (withdrawn.has(r.code) || r.independent!==true || r.study!==false) continue;
    if(!/^C[0-9]{3}$/.test(r.code) || !Object.hasOwn(sources,r.source)) throw Error("Check source code");
    if(seen.has(r.code)){
      if(seen.get(r.code)!==JSON.stringify(r)) throw Error("Resolve duplicate prospect");
      continue;
    }
    seen.set(r.code,JSON.stringify(r));
    if([r.demo,r.result,r.shown,r.requested].some(f=>typeof f!=="boolean") ||
       (r.shown && (!r.result || r.terms!==termsVersion)) || (r.requested && !r.shown) ||
       (r.accepted && !r.requested) || (r.order && r.accepted!==true) ||
       (r.payment && !r.order) || (r.delivered && !r.activated) || (r.verifiedRepurchase && !r.delivered) ||
       (r.activated && !["settled","reversed","disputed"].includes(r.payment??"")))
      throw Error("Reconcile offer and settlement");
    if(r.order) {
      if(!/^[A-Za-z0-9_-]{1,128}$/.test(r.order) || orders.has(r.order)) throw Error("Check unique order");
      orders.add(r.order);
    }
    for(const b of [total,sources[r.source]]) {
      b.starts++;
      if(r.demo) b.demos++;
      if(r.result) b.results++;
      if(r.shown) b.shown++;
      if(r.requested) b.requests++;
      if(r.payment==="settled") {
        b.settled++;
        if(r.activated===true && r.delivered===true) {
          b.delivered++;
          if(r.verifiedRepurchase===true) b.repurchased++;
        }
      }
    }
  }
  return {mode,total,sources,requestRate:rate(total.requests,total.shown),
    deliveryRate:rate(total.delivered,total.requests), twoRequests:total.shown ? total.requests>=2 : null};
}

/** Offline deadline check only. Use elapsed calendar days from enrollment.
 * It never stores identifiers and cannot certify erasure by a real operator. */
export function purgeDue(day:number, stopDay:number, secondCheck:number|null,
  consent:boolean, coded:boolean) {
  if(consent!==true || coded!==true) return true;
  const stop=count(stopDay), today=count(day);
  if(secondCheck===null) return today>=stop;
  if(count(secondCheck)>today) throw Error("Future check-in");
  return today>=Math.min(stop,count(secondCheck+30));
}
