"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownLeft, ArrowRight, CalendarCheck, CalendarDays, Clock3, Database, Shield, ShoppingBag, TrendingUp, X, Zap } from "lucide-react";
import type { TimelineRow } from "@/contract/engine";
import { addDaysIso, formatDateLabel, isIsoDate } from "@/lib/dates";
import { parseDollarsToCents } from "@/lib/ledger-edits";
import { formatMoney } from "@/lib/money-format";
import type { Context } from "@/lib/planning";
import {
  comparisonRows, purchasePreview, purchaseVerdict, type PurchaseOption, type PurchasePreview,
} from "@/lib/purchase-preview";
import { TimelineChart } from "./TimelineChart";
import { fieldClass } from "./ui";

const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
function shortDate(iso: string) {
  return isIsoDate(iso) ? day.format(new Date(iso + "T00:00:00Z")) : "Outside plan";
}

export function usePurchaseCheck(context: Context | null, horizonDays: number, sample: boolean) {
  const [amount, setAmount] = useState(sample ? "80.00" : "");
  const [late, setLate] = useState(sample);
  const result = useMemo(() => {
    if (!context || !amount.trim()) return { plan: null, error: null };
    const cents = parseDollarsToCents(amount);
    if (!cents) return { plan: null, error: "Enter a positive dollar amount with up to two decimal places." };
    try {
      return { plan: purchasePreview(context, cents, late, horizonDays), error: null };
    } catch {
      return { plan: null, error: "Couldn’t compare this amount. Check the amount or shorten the plan window." };
    }
  }, [context, amount, late, horizonDays]);
  return { ...result, amount, setAmount, late, setLate, horizonDays };
}

function outcome(plan: PurchasePreview, margin: number | null | undefined) {
  const { now, wait, reserve } = plan;
  const reason = (path: PurchaseOption) => path.low === plan.opening
    ? "at the start of the plan"
    : `after ${path.cause} on ${formatDateLabel(path.date)}`;
  switch (purchaseVerdict(plan, margin)) {
    case "wait":
      return ["Wait for pay", `Buying today leaves ${formatMoney(now.low)} ${reason(now)}. Waiting until ${shortDate(wait!.start)} protects your ${formatMoney(reserve)} reserve on this schedule.`];
    case "both-short":
      return [wait!.low < 0 ? "Both options fall short" : "Waiting leaves a gap",
        `Even if you wait, the balance falls to ${formatMoney(wait!.low)} ${reason(wait!)}. Try a smaller amount or review your bills.`];
    case "short":
      return ["Below your reserve", `Buying today leaves ${formatMoney(now.low)} ${reason(now)}. There’s no payday to compare in this window.`];
    case "confirm":
      return ["Check your deposit", "Both options assume today’s pay has cleared. Try the later date if the money hasn’t arrived."];
    case "review":
      return ["Check the forecast", margin && margin > 0
        ? `The bills fit on this schedule, but the forecast allows only ${formatMoney(margin)} today. Try a smaller amount or wait for pay to clear.`
        : "This schedule covers the bills, but the forecast can’t confirm room for extra spending. Review the risks below."];
    case "fits":
      return ["Fits today", `Your lowest scheduled balance would be ${formatMoney(now.low)} ${reason(now)}. ${reserve
        ? `That keeps your ${formatMoney(reserve)} reserve intact.`
        : "All scheduled bills are covered."}`];
  }
}

function Low({ label, path, term, children }: {
  label: string; path: PurchaseOption | null; term: string; children: ReactNode;
}) {
  return <div>
    <p className="home-metric-top">{children}{label}</p>
    <p className="home-metric-value">{path ? formatMoney(path.low) : "—"}</p>
    {path ? <p className={`text-[13px] font-medium ${path.margin < 0 ? "text-danger" : "text-positive"}`}>
      {path.margin === 0 ? `At your ${term}` :
        `${formatMoney(Math.abs(path.margin))} ${path.margin < 0 ? "below" : "above"} ${term}`}
    </p> : <p className="text-xs text-muted">No payday in range</p>}
  </div>;
}

function Dates({ plan }: { plan: PurchasePreview }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [showRows, setShowRows] = useState(false);
  return <>
    <button type="button" className="mg-pill min-h-11" aria-haspopup="dialog" onClick={() => {
      setShowRows(true);
      dialog.current?.showModal();
    }}>
      See the dates <ArrowRight size={15} aria-hidden="true" />
    </button>
    <dialog className="workspace-sheet-backdrop purchase-dates" aria-labelledby="purchase-events"
      ref={dialog} onClose={() => setShowRows(false)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="home-card-heading" id="purchase-events">Balance after each event</h2>
        <button type="button" className="workspace-tool workspace-icon-tool" aria-label="Close"
          onClick={() => dialog.current?.close()}><X size={19} aria-hidden="true" /></button>
      </div>
      <p className="my-2 text-sm text-muted">Through {formatDateLabel(plan.until)} · Reserve {formatMoney(plan.reserve)}</p>
      {showRows && <table className="w-full table-fixed text-right text-[13px] tabular-nums">
        <thead><tr><th scope="col">Event</th><th scope="col">Buy today</th>{plan.wait && <th scope="col">Wait for pay</th>}</tr></thead>
        <tbody>{comparisonRows(plan).map(({ name, date, today, later }, index) =>
          <tr key={index}>
            <th scope="row" className="font-medium">{name}<span className="block text-xs text-muted">{formatDateLabel(date)}</span></th>
            <td className={today < plan.reserve ? "text-danger" : ""}>{formatMoney(today)}</td>
            {later !== null && <td className={later < plan.reserve ? "text-danger" : ""}>{formatMoney(later)}</td>}
          </tr>
        )}</tbody>
      </table>}
    </dialog>
  </>;
}

export function PurchaseCheck({ check, payday, planningMargin, children }: {
  check: ReturnType<typeof usePurchaseCheck>;
  payday: string | null;
  planningMargin: number | null | undefined;
  children?: ReactNode;
}) {
  const { amount, setAmount, late, setLate, plan, error, horizonDays } = check;
  const [verdict, detail] = plan ? outcome(plan, planningMargin) : [];
  const term = planningMargin === undefined ? "cushion" : "reserve";
  return <section className="mg-glass-signature home-hero purchase-check" aria-label="Check a purchase">
    <div className="mg-art-clip" aria-hidden="true">
      <img src="/assets/hero-wave.svg" alt="" className="mg-hero-wave" />
    </div>
    <div className="purchase-inputs">
      <label>Purchase ($)
        <input className={fieldClass} inputMode="decimal" autoComplete="off" placeholder="0.00"
          value={amount} onChange={e => setAmount(e.target.value)}
          aria-invalid={!!error} aria-describedby={error ? "purchase-error" : undefined} />
      </label>
      <label>Pay arrives
        <select className={fieldClass} disabled={!payday} value={payday && late ? "late" : "ontime"}
          onChange={e => setLate(e.target.value === "late")}>
          <option value="ontime">{payday ? shortDate(payday) : "No payday"}</option>
          {payday && <option value="late">{shortDate(addDaysIso(payday, 3))}</option>}
        </select>
      </label>
    </div>
    <div aria-live="polite" aria-atomic="true">
      {error ? <p id="purchase-error" className="mt-4 text-sm text-danger">{error}</p> :
        !plan ? <p className="home-hero-detail mt-4">
          {payday ? "Enter a price to compare buying today with waiting for your next deposit. The second date tests a three-day delay."
            : "Enter a price to check today’s purchase against your bills. Add income in Money to compare paydays."}
        </p> : <>
          <p className="home-hero-value">{verdict}</p>
          <p className="home-hero-detail">{detail}</p>
          <h3 className="mt-4 border-t border-line pt-3 text-sm font-semibold">
            Lowest balance over {horizonDays} {horizonDays === 1 ? "day" : "days"}
          </h3>
          <div className="purchase-lows">
            <Low label="Buy today" path={plan.now} term={term}><ShoppingBag size={17} aria-hidden="true" /></Low>
            <Low label="After pay clears" path={plan.wait} term={term}><CalendarCheck size={17} aria-hidden="true" /></Low>
          </div>
          <p className="mt-4 flex items-start gap-2 text-sm text-muted">
            <Clock3 size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{plan.payday && plan.beforeLatePay ? <>
              {late ? "Pay is modeled three days late. Buying" : "If pay arrives three days late, buying"} on {shortDate(plan.payday)} before it clears
              gives a low of <strong>{formatMoney(plan.beforeLatePay.low)}</strong>.
              {!plan.wait && " The delayed deposit falls outside this window."}
            </> : "Only scheduled activity and this purchase are included. Add a payday in Money to compare dates."}</span>
          </p>
        </>}
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      {plan && <Dates plan={plan} />}
      {children}
    </div>
  </section>;
}

export function PurchaseTimeline({ plan, asOf, opening, rows, horizonDays, payday }: {
  plan: PurchasePreview | null; asOf: string; opening: number; rows: TimelineRow[];
  horizonDays: number; payday?: { date: string; amount_cents: number } | null;
}) {
  const [path, setPath] = useState<"current" | "now" | "wait">("current");
  const active = !plan || (path === "wait" && !plan.wait) ? "current" : path;
  const options = [["current", "Current plan"], ["now", "Buy today"], ["wait", "Wait for pay"]] as const;
  return <section className="mg-glass min-w-0 p-4 sm:px-6 sm:py-3.5">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h2 className="home-card-heading">
        <TrendingUp size={19} className="text-mg-cyan-bright shrink-0" aria-hidden="true" />
        Projected cash flow (next {horizonDays} {horizonDays === 1 ? "day" : "days"})
      </h2>
      {plan && <div className="flex flex-wrap gap-1" role="group" aria-label="Show a purchase schedule">
        {options.map(([value, label]) => value === "wait" && !plan.wait ? null :
          <button key={value} type="button" aria-pressed={active === value} onClick={() => setPath(value)}
            className="min-h-10 rounded-control border border-line bg-inset px-2.5 text-xs font-semibold aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent">
            {label}
          </button>)}
      </div>}
    </div>
    {active === "current" && payday && <p className="text-xs text-muted">
      Next payday: {formatDateLabel(payday.date)} · {formatMoney(payday.amount_cents)}
    </p>}
    {active !== "current" && plan && <p className="text-xs text-muted">
      Preview · {formatMoney(plan.cents)} on {formatDateLabel(plan[active]!.start)}
    </p>}
    <TimelineChart key={active} asOf={asOf} startingBalanceCents={opening} horizonDays={horizonDays}
      events={active === "current" ? rows : plan![active]!.rows} compact />
  </section>;
}


export function CashSnapshot({ startingBalanceCents, reserveCents }: {
  startingBalanceCents: number; reserveCents: number;
}) {
  return (
    <div className="home-metrics-grid purchase-snapshot">
      <section className="mg-glass home-metric-card">
        <h2 className="home-metric-top text-sm font-semibold text-ink">
          <Database size={19} aria-hidden="true" />
          <span>Money available now</span>
        </h2>
        <p className="home-metric-value">{formatMoney(startingBalanceCents)}</p>
        <p className="home-metric-detail">Recorded through today.</p>
      </section>

      <section className="mg-glass home-metric-card">
        <h2 className="home-metric-top text-sm font-semibold text-ink">
          <Shield size={19} aria-hidden="true" />
          <span>Reserve</span>
        </h2>
        <p className="home-metric-value">{formatMoney(reserveCents)}</p>
        <p className="home-metric-detail">Kept aside in your plan.</p>
      </section>
    </div>
  );
}

export function ComingUp({ rows, plan }: { rows: TimelineRow[]; plan: PurchasePreview | null }) {
  if (!rows.length) return null;
  return <section className="mg-glass min-w-0 p-4 sm:px-5">
    <h2 className="home-card-heading mb-3">
      <CalendarDays size={19} className="shrink-0 text-mg-cyan-bright" aria-hidden="true" /> Coming up
    </h2>
    <ul className="home-attention-list">
      {rows.slice(0, 3).map(({ date, name, amount_cents }, index) => {
        const credit = amount_cents > 0;
        const Icon = credit ? ArrowDownLeft : Zap;
        return <li key={index} className={`home-attention-item flex-wrap items-center text-sm ${index ? "" : "is-first"}`}>
          <Icon size={18} className="shrink-0 text-mg-cyan-bright" aria-hidden="true" />
          <div className="min-w-0 flex-[1_1_7rem]">
            <strong className="break-words font-semibold">{name}</strong>
            <span className="block text-xs text-muted">{formatDateLabel(date)}</span>
          </div>
          <span className={`ml-auto font-semibold tabular-nums ${credit ? "text-positive" : ""}`}>
            {credit && "+"}{formatMoney(amount_cents)}
          </span>
        </li>;
      })}
    </ul>
    {plan?.payday && plan.wait?.start !== plan.payday && plan.delayedPayday && (
      <p className="mt-3 text-xs text-muted">Preview only · Pay expected {shortDate(plan.payday)} moves to {shortDate(plan.delayedPayday)}.</p>
    )}
  </section>;
}
