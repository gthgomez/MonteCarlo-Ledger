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
