"use client";

import { useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { timelineRows } from "@/contract/engine";
import {
  CashSnapshot, ComingUp, PurchaseCheck, PurchaseTimeline, usePurchaseCheck,
} from "@/components/PurchaseCheck";
import { Button, GlassSurface } from "@/components/ui";
import type { Context } from "@/lib/planning";
import { buildScenarioFromLedger } from "@/lib/scenario-builder";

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
  return context;
}

function Example({ reset }: { reset: () => void }) {
  const [extra, setExtra] = useState(false);
  const context = useMemo(() => example(extra), [extra]);
  const check = usePurchaseCheck(context, 90, true);
  const rows = useMemo(() => timelineRows(buildScenarioFromLedger(context.state, context.asOf, 90)), [context]);
  return <>
    <div className="workspace-page-heading">
      <h1>Can I afford this<span className="hidden sm:inline"> purchase</span>?</h1>
      <p>Sample plan · No purchase is recorded.</p>
    </div>
    <div className="home-dashboard">
      <section aria-label="Example results" className="grid min-w-0 self-stretch">
        <PurchaseCheck check={check} payday="2028-01-07" planningMargin={undefined}>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px] font-medium">
            <input type="checkbox" className="size-4 accent-accent" checked={extra}
              onChange={e => setExtra(e.target.checked)} aria-label="Add $45 for books on Thursday" />
            <span>Add $45 for books<span className="hidden sm:inline"> on Thursday</span></span>
          </label>
        </PurchaseCheck>
      </section>
      <div className="home-side-stack">
        <CashSnapshot startingBalanceCents={context.state.current_balance_cents} reserveCents={context.reserve} />
        <ComingUp rows={rows} plan={check.plan} />
      </div>
      <PurchaseTimeline plan={check.plan} asOf={context.asOf} opening={context.state.current_balance_cents}
        rows={rows} horizonDays={90} />
      <GlassSurface tier="violet" className="space-y-3 text-sm">
        <div className="mg-art-clip" aria-hidden="true">
          <img src="/assets/hero-wave.svg" alt="" className="mg-how-wave" />
        </div>
        <h2 className="home-card-heading">
          <Sparkles size={18} className="shrink-0 text-mg-violet" aria-hidden="true" />
          What these numbers mean
        </h2>
        <p>Each option shows the lowest balance along the way. The goal is to keep your $100 reserve intact,
          even if the $250 paycheck expected Friday arrives on Monday.</p>
        <p className="text-muted">The example starts Monday, Jan 3, 2028. Both options include the same bills
          and assume no other activity for 90 days.</p>
        <Button variant="quiet" onClick={reset}>Reset example</Button>
      </GlassSurface>
    </div>
  </>;
}

export default function Payday() {
  const [started, setStarted] = useState(false);
  return <main className={`mx-auto space-y-5 px-4 py-6 text-ink [overflow-wrap:anywhere] ${started ? "max-w-6xl" : "max-w-3xl"}`}>
    <p className="text-sm font-semibold">MonteCarlo Ledger &nbsp; / &nbsp; Free example</p>
    {started ? <Example reset={() => setStarted(false)} /> : (
      <GlassSurface tier="signature" className="space-y-4">
        <h1 className="text-3xl font-semibold tracking-tight">Can this wait until payday?</h1>
        <p>You want to spend $80. You have $450, a $320 bill due Wednesday and a $100 cushion to protect.
          Your $250 paycheck is expected Friday. What if it lands on Monday?</p>
        <Button onClick={() => setStarted(true)}>Try the example</Button>
      </GlassSurface>
    )}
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
