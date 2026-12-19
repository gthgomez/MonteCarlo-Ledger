"use client";

import { useState } from "react";
import { Button, fieldClass, GlassSurface } from "./ui";
import { parseDollarsToCents } from "@/lib/ledger-edits";
import type { Assumptions } from "@/lib/assumptions";
import { formatMoney, formatDollarsInput } from "@/lib/money-format";

export function SafetySetup({current, save, busy}: {
  current: Assumptions;
  save: (next: Assumptions) => Promise<string | null>;
  busy: boolean;
}) {
  const [reserve, setReserve] = useState(formatDollarsInput(current.reserveCents));
  const [variation, setVariation] = useState("");
  const [initial, setInitial] = useState(JSON.stringify(current));
  const [message, setMessage] = useState("");
  return <GlassSurface tier="standard">
    <details>
      <summary className="cursor-pointer py-3 font-semibold">Set a cash cushion and allow for variable pay</summary>
      <form className="space-y-3" onSubmit={async event => {
        event.preventDefault();
        const cents = parseDollarsToCents(reserve);
        if (cents === null || cents < 0) return setMessage("Enter zero or a positive amount in dollars and cents.");
        if (initial !== JSON.stringify(current)) {
          setMessage("Settings changed. Reopen Home to review the new values before saving.");
          return;
        }
        const next = {...current, reserveCents:cents, ...(variation ? {
          incomeVariationMin:-Number(variation), incomeVariationMax:Number(variation)
        } : {})};
        const error = await save(next);
        if (!error) {
          setInitial(JSON.stringify(next));
          setVariation("");
        }
        setMessage(error ?? "Saved. Check the updated estimate on Home.");
      }}>
        <p>Protect money for essentials. This amount stays in your balance and comes out of your spending estimate once.</p>
        <label className="block">Cash to protect ($)
          <input className={fieldClass} value={reserve} inputMode="decimal" onChange={e=>setReserve(e.target.value)}/>
        </label>
        <label className="block">How much might each paycheck vary?
          <select className={fieldClass} value={variation} onChange={e=>setVariation(e.target.value)}>
            <option value="">Keep current range ({current.incomeVariationMin}% to {current.incomeVariationMax}%)</option>
            <option value="0">Fixed</option>
            {[10,20,40].map(n=><option key={n} value={n}>Up to {n}% higher or lower</option>)}
          </select>
        </label>
        <p className="text-sm text-muted">For seasonal work, add only confirmed checks as one-time income in Money. Leave unknown pay out.</p>
        <Button disabled={busy} type="submit">Update cushion and pay range</Button>
        <p role="status">{message}</p>
      </form>
    </details>
  </GlassSurface>;
}

export function GoalCheck({room}: {room:number | null}) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const a = parseDollarsToCents(first);
  const b = parseDollarsToCents(second || "0");
  const total = a === null || b === null || a < 0 || b < 0 ? null : a+b;
  const remaining = room !== null && total !== null && Number.isSafeInteger(total) &&
    Number.isSafeInteger(room-total) ? room-total : null;
  return <GlassSurface tier="standard">
    <details>
      <summary className="py-3 cursor-pointer font-semibold">Can I set money aside for two goals?</summary>
      <p>Try amounts for this plan only. Exclude money already in your reserve or bills. This check does not move or save money.</p>
      <div className="my-3 grid gap-3 sm:grid-cols-2">
        <label>First goal ($)<input className={fieldClass} inputMode="decimal" value={first} onChange={e=>setFirst(e.target.value)}/></label>
        <label>Second goal ($, optional)<input className={fieldClass} inputMode="decimal" value={second} onChange={e=>setSecond(e.target.value)}/></label>
      </div>
      <p role="status">{room === null ? "Review the forecast on Home before setting amounts aside." :
        remaining === null ? "Enter amounts in dollars and cents." :
        remaining === 0 ? "These goals leave no margin above the reserve. Consider a smaller goal." :
        remaining < 0 ? `Estimated gap after both goals and reserve: ${formatMoney(-remaining)}. Try a smaller or later goal.` :
        `Estimated room after both goals and reserve: ${formatMoney(remaining)}. Actual costs and pay may differ.`}</p>
    </details>
  </GlassSurface>;
}
