"use client";

import { useState } from "react";
import { Button, GlassSurface } from "@/components/ui";
import { formatMoney } from "@/lib/money-format";
import { purchaseChoices, type Context } from "@/lib/planning";

// A self-contained, invented example. Nothing is copied to or read from a user's plan.
function example(extra: boolean) {
  const context: Context = {
    asOf:"2028-01-03", reserve:10000,
    state:{ version:"2.3", updated_at:"2028-01-03T12:00:00Z", current_balance_cents:45000,
      transactions:[], bill_occurrences:[], liabilities:[],
      payments:[{id:1,name:"Utilities",amount_cents:32000,recurrence:"One-time",due_date:"2028-01-05"}],
      incomes:[{id:1,name:"Pay",amount_cents:25000,frequency:"One-time",
        last_payday:"2027-12-31",next_payday:"2028-01-07"}] },
  };
  if (extra) context.state.payments.push({
    id:2,name:"Books",amount_cents:4500,recurrence:"One-time",due_date:"2028-01-06",
  });
  return purchaseChoices(context,8000);
}

export default function Payday() {
  const [started,setStarted] = useState(false);
  const [extra,setExtra] = useState(false);
  const plan = example(extra);
  const options = [
    ["Buy today",plan.now],
    ["Buy Friday if pay arrives late",plan.beforeLatePay!],
    ["Wait for the deposit",plan.waitForLatePay!],
  ] as const;
  return <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 text-ink [overflow-wrap:anywhere]">
    <p className="text-sm font-semibold">MonteCarlo Ledger &nbsp; / &nbsp; Free example</p>
    <GlassSurface tier="signature" className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Can this wait until payday?</h1>
      <p>You want to spend $80. You have $450, a $320 bill due Wednesday and a $100 cushion to protect.
        Your $250 paycheck is expected Friday. What if it lands on Monday?</p>
      {!started ? <Button onClick={()=>setStarted(true)}>Try the example</Button> : <>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
          <input type="checkbox" checked={extra} onChange={e=>setExtra(e.target.checked)} />
          Add $45 for books on Thursday
        </label>
        <section aria-live="polite" aria-label="Example results" className="space-y-4">
          <h2 className="font-semibold">Lowest balance over 90 days</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {options.map(([label,row])=><GlassSurface key={label} tier="inset" className="space-y-1">
              <h3 className="font-medium">{label}</h3>
              <p className="text-2xl font-semibold tabular-nums">{formatMoney(row.low)}</p>
              <p className={row.low<plan.reserve?"text-danger":"text-muted"}>
                {formatMoney(Math.abs(row.low-plan.reserve))} {row.low<plan.reserve?"below":"above"} cushion</p>
            </GlassSurface>)}
          </div>
          <p>{extra ? "Books bring the balance below the cushion on Thursday, even if you wait. Check that bill first." :
            "Friday alone changes nothing. Waiting until the money arrives keeps the balance above the cushion in this example."}</p>
        </section>
        <Button variant="quiet" onClick={()=>{setExtra(false);setStarted(false);}}>Reset example</Button>
      </>}
    </GlassSurface>
    <GlassSurface tier="standard" className="space-y-3">
      <h2 className="text-lg font-semibold">Try your own numbers</h2>
      <p>These fictional amounts never enter your ledger. The schedule assumes no other activity. Actual dates and balances can change.</p>
      <p>No account needed. Your plan stays in this browser unless you export or use the optional vault.
        On a shared device, others can see it. Keep an encrypted Web backup before clearing site data or switching devices.</p>
      <a className="inline-block py-3 font-semibold underline" href="/">Start privately</a>
      <p className="text-sm text-muted">In the sample, select “Enter my own numbers.” If you already have a plan it opens unchanged.</p>
    </GlassSurface>
  </main>;
}
