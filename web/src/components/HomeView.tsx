"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  CalendarDays,
  Car,
  ChartNoAxesCombined,
  CheckCircle2,
  ChevronRight,
  Database,
  Home as HomeIcon,
  Layers,
  Plus,
  Shield,
  Sparkles,
  TrendingUp,
  Zap,
} from "lucide-react";
import type { TimelineRow } from "@/contract/engine";
import { cautiousAmountHeading } from "@/lib/assumptions";
import { formatDateLabel } from "@/lib/dates";
import { createStarterLedger, parseDollarsToCents } from "@/lib/ledger-edits";
import { formatDollarsInput, formatMoney } from "@/lib/money-format";
import { type Insight, type PlanSlice, type PositionCopy } from "@/lib/present";
import { type Section } from "@/lib/sections";
import { type PersistenceResult } from "@/lib/sync-state";
import type { IncomeItem, LedgerState, TransactionItem } from "@/lib/types";
import { TimelineChart } from "./TimelineChart";
import { Button, Explain, fieldClass, Notice, StatusChip } from "./ui";

/** Everything Home needs to draw a forecast. Absence of this object means no
 * forecast is shown; it never stands in for a cached or invented one. */
export interface HomeForecast {
  copy: PositionCopy;
  warning: string | null;
  payDependent: boolean;
  timingLimitCents?: number;
  diagnosticCents: number | null;
  planningMargin: number | null;
  nextPayday: { date: string; name: string; amount_cents: number } | null;
  startingBalanceCents: number;
  safeSpendCents: number | null;
  guidanceIssue: string | null;
  plannedLowCents: number;
  plannedLowDate: string;
  overdraftPpm?: number;
  slice: PlanSlice;
  rows?: TimelineRow[];
  insights: Insight[];
  assumptionsChanged: boolean;
  horizonDays: number;
  reserveCents: number;
  quantileNum: number;
  quantileDen: number;
  runs: number;
}

interface HomeViewProps {
  asOf: string;
  usingDemo: boolean;
  needsSchedule: boolean;
  recentActivity: TransactionItem[];
  openStarter?: boolean;
  forecast: HomeForecast | null;
  onNavigate: (section: Section) => void;
  onRecordPurchase?: () => void;
  /** Another ledger edit is pending; onboarding and navigation wait for it. */
  saving?: boolean;
  initialReserveCents: number;
  createOwn: (validated: LedgerState, reserveCents: number) => Promise<PersistenceResult>;
}

function insightIcon(insight: Insight) {
  const lower = `${insight.id} ${insight.title}`.toLowerCase();
  if (lower.includes("auto") || lower.includes("car") || lower.includes("debt")) {
    return Car;
  }
  if (lower.includes("rent") || lower.includes("bill") || lower.includes("overdue")) {
    return HomeIcon;
  }
  if (insight.tone === "attention") return AlertTriangle;
  if (insight.tone === "ok") return CheckCircle2;
  return Bell;
}

/** The forecast body is presentation only. It is omitted entirely when the
 * engine could not produce a valid forecast. */
function ForecastBody({
  asOf,
  forecast,
  usingDemo,
  onNavigate,
  onRecordPurchase,
  saving,
}: {
  asOf: string;
  forecast: HomeForecast;
  usingDemo: boolean;
  onNavigate: (section: Section) => void;
  onRecordPurchase?: () => void;
  saving: boolean;
}) {
  const {
    copy,
    warning,
    payDependent,
    timingLimitCents,
    diagnosticCents,
    planningMargin,
    nextPayday,
    startingBalanceCents,
    safeSpendCents,
    guidanceIssue,
    plannedLowCents,
    plannedLowDate,
    overdraftPpm = 0,
    slice,
    rows = [],
    insights,
    assumptionsChanged,
    horizonDays,
    reserveCents,
    quantileNum,
    quantileDen,
    runs,
  } = forecast;
  const previewDays = Math.min(30, horizonDays);
  // The forecast records the first strict minimum, including opening cash.
  // Use the full timeline, even when the triggering payment is outside the preview.
  const lowEvent = plannedLowCents < startingBalanceCents
    ? rows.find(row => row.date === plannedLowDate && row.balance_after_cents === plannedLowCents)
    : undefined;
  const hasGap = safeSpendCents !== null && safeSpendCents < 0;
  const exactShortfall = plannedLowCents < 0;
  const hasReserve = reserveCents > 0;
  const isDefaultRank = quantileNum * 10 === quantileDen;
  const spendLabel = hasGap
    ? hasReserve
      ? "Modeled gap to your safety reserve"
      : "Modeled cash shortfall"
    : warning && (planningMargin === null || planningMargin <= 0)
      ? "Hold off on extra spending"
      : safeSpendCents !== null && safeSpendCents > plannedLowCents - reserveCents
        ? "Model estimate exceeds the schedule"
        : cautiousAmountHeading(quantileNum, quantileDen);
  const spendDetail = warning ?? (hasGap
    ? hasReserve
      ? `There’s no room for extra spending in this estimate. Going below your ${formatMoney(reserveCents)} reserve does not necessarily mean going below zero.`
      : "The selected modeled low point goes below zero without extra spending. This is an estimate, not a guarantee."
    : `Estimated room over your ${horizonDays}-day plan after keeping ${formatMoney(reserveCents)} in reserve (estimate, not a guarantee).`);

  const uniqueInsights = insights.filter(
    (item, idx, arr) => arr.findIndex((other) => other.id === item.id) === idx,
  );
  const priorityInsights = uniqueInsights.slice(0, 2);
  const overflowInsights = uniqueInsights.slice(2);

  return (
    <>
      {assumptionsChanged && (
        <Notice tone="warning">These estimates use your saved forecast settings.</Notice>
      )}
      {!isDefaultRank && safeSpendCents !== null && (
        <Notice tone="warning" title="This is not the cautious P10 amount">
          You selected rank {quantileNum}/{quantileDen}. It is not the conservative 1/10 amount: about{" "}
          {Math.round((quantileNum / quantileDen) * 100)}% of modeled low points are at or below it. Spending it
          would leave those futures at or below your reserve.
        </Notice>
      )}
      <div className="home-dashboard">
      {/* Cash and reserve stay visible ahead of the full chart. */}
      <div className="home-main-stack">
        {safeSpendCents !== null ? (
          <section className={`mg-glass-signature home-hero ${hasGap ? "home-hero-risk" : ""}`}>
            {!hasGap && (
              <div className="mg-art-clip" aria-hidden="true">
                <img src="/assets/hero-wave.svg" alt="" className="mg-hero-wave" />
              </div>
            )}
            {timingLimitCents !== undefined && (
              <div className="mb-3 border-b border-line pb-2">
                <h2 className="home-card-heading">Before pay clears</h2>
                <div className="home-hero-value">{formatMoney(timingLimitCents)}</div>
                <div className="text-sm text-muted">The estimate below assumes pay arrives on time.</div>
              </div>
            )}
            <h2 className="home-card-heading">
              <Layers size={24} className={hasGap ? "text-warning shrink-0" : "text-mg-cyan-bright shrink-0"} aria-hidden="true" />
              <span>{spendLabel}</span>
            </h2>
            <p className={timingLimitCents === undefined ? "home-hero-value" : "text-lg font-semibold tabular-nums"}>{formatMoney(Math.abs(safeSpendCents))}</p>
            <p className="home-hero-detail">{spendDetail}</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {hasGap ? (
                <StatusChip tone="danger">Below target reserve</StatusChip>
              ) : exactShortfall ? (
                <StatusChip tone="danger">Exact schedule shortfall</StatusChip>
              ) : warning ? (
                <StatusChip tone="warning">Estimate only</StatusChip>
              ) : overdraftPpm > 0 ? (
                <StatusChip tone="warning">Some modeled shortfalls</StatusChip>
              ) : !isDefaultRank ? (
                <StatusChip tone="warning">Rank {quantileNum}/{quantileDen} model</StatusChip>
              ) : (
                <span className="mg-pill">
                  <Zap size={14} aria-hidden="true" /> Within your plan
                </span>
              )}
              <StatusChip tone={hasGap || exactShortfall ? "danger" : !isDefaultRank || overdraftPpm > 0 ? "warning" : "accent"}>
                {horizonDays} days
              </StatusChip>
              <button
                type="button"
                className="mg-pill"
                disabled={saving}
                onClick={() => onNavigate("plan")}
              >
                Explore a what-if <ArrowRight size={14} aria-hidden="true" />
              </button>
              {!usingDemo && (
                <>
                  <Button type="button" variant="quiet" className="min-h-9 px-3 text-xs" disabled={saving} onClick={() => onNavigate("plan")}>
                    Check a purchase
                  </Button>
                  {onRecordPurchase && (
                    <Button type="button" className="min-h-9 px-3 text-xs" disabled={saving} onClick={onRecordPurchase}>
                      <Plus size={14} aria-hidden="true" /> Record a purchase
                    </Button>
                  )}
                </>
              )}
            </div>
          </section>
        ) : (
          <section className="mg-glass home-hero home-hero-unavailable">
            <h2 className="home-card-heading">
              <AlertTriangle size={22} className="text-warning shrink-0" aria-hidden="true" />
              <span>{guidanceIssue ? "Not enough information to suggest spending"
                : payDependent ? "Wait for pay"
                : "Hold off on extra spending"}</span>
            </h2>
            <p className="home-hero-detail mt-2 break-words" role="status">{guidanceIssue ?? warning}</p>
            {exactShortfall && <StatusChip tone="danger">Exact schedule shortfall</StatusChip>}
            {diagnosticCents !== null && (
              <p className="mt-2 text-xs text-muted">
                The model alone gives {formatMoney(diagnosticCents)}. This amount is unreliable for spending.
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="quiet" disabled={saving} onClick={() => onNavigate("bills")}>
                Review bills
              </Button>
              {warning && (
                <Button type="button" variant="quiet" disabled={saving} onClick={() => onNavigate("plan")}>
                  {usingDemo ? "Explore a what-if" : "Check a purchase"}
                </Button>
              )}
              {!usingDemo && onRecordPurchase && (
                <Button type="button" disabled={saving} onClick={onRecordPurchase}>
                  <Plus size={15} aria-hidden="true" /> Record a purchase
                </Button>
              )}
            </div>
          </section>
        )}

        <div className="home-metrics-grid">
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

          <section className="mg-glass home-metric-card">
            <h2 className="home-metric-top text-sm font-semibold text-ink">
              <ChartNoAxesCombined size={19} aria-hidden="true" />
              <span>Lowest point if the schedule is exact</span>
            </h2>
            <p className="home-metric-value">{formatMoney(plannedLowCents)}</p>
            <p className="home-metric-detail">
              On {formatDateLabel(plannedLowDate)}, inside the {horizonDays}-day plan.{" "}
              {lowEvent
                ? <>After <strong className="break-words">{lowEvent.name}</strong> ({formatMoney(lowEvent.amount_cents)}).</>
                : "Opening cash is the low point."}
            </p>
          </section>
        </div>

        <section className="mg-glass p-4 sm:px-6 sm:py-3.5">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="home-card-heading">
              <TrendingUp size={19} className="text-mg-cyan-bright shrink-0" aria-hidden="true" />
              Projected cash flow (next {horizonDays} days)
            </h2>
            {nextPayday && (
              <span className="text-xs text-muted">
                Next payday: {formatDateLabel(nextPayday.date)} · {formatMoney(nextPayday.amount_cents)}
              </span>
            )}
          </div>
          <TimelineChart
            asOf={asOf}
            startingBalanceCents={startingBalanceCents}
            events={rows}
            horizonDays={horizonDays}
            compact
          />
        </section>
      </div>

      {/* Right Column: Attention -> How This Works -> Next 30 Days */}
      <div className="home-side-stack">
        <section className="mg-glass p-4 sm:px-5 sm:py-3.5">
          <h2 className="home-card-heading mb-2.5">
            <Bell size={18} className="text-mg-cyan-bright shrink-0" aria-hidden="true" />
            What needs attention
          </h2>
          {uniqueInsights.length === 0 ? (
            <p className="text-sm text-muted">Nothing unusual is showing from the numbers currently entered.</p>
          ) : (
            <div className="home-attention-list">
              {priorityInsights.map((insight, idx) => {
                const Icon = insightIcon(insight);
                return (
                  <div
                    key={insight.id}
                    className={`home-attention-item ${idx === 0 ? "is-first" : ""}`}
                  >
                    <Icon
                      size={22}
                      className={`shrink-0 ${
                        insight.tone === "attention"
                          ? "text-warning"
                          : insight.tone === "ok"
                            ? "text-positive"
                            : "text-mg-cyan-bright"
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-semibold leading-snug text-ink break-words">{insight.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted break-words">{insight.detail}</p>
                    </div>
                    {insight.action ? (
                      <button
                        type="button"
                        className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-control border border-line bg-inset px-2 py-1 text-xs font-semibold text-ink hover:border-accent"
                        disabled={saving}
                        onClick={() => onNavigate(insight.action!.section)}
                      >
                        <span className="sr-only sm:not-sr-only">{insight.action.label}</span>
                        <ChevronRight size={15} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                );
              })}
              {overflowInsights.length > 0 && (
                <details className="rounded-control border border-line bg-inset px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-medium text-ink">
                    {overflowInsights.length} more {overflowInsights.length === 1 ? "item" : "items"}
                  </summary>
                  <ul className="mt-2 space-y-2">
                    {overflowInsights.map((insight) => (
                      <li key={insight.id} className="space-y-1 border-t border-line pt-2">
                        <p className="font-semibold text-ink">{insight.title}</p>
                        <p className="text-muted">{insight.detail}</p>
                        {insight.action && (
                          <Button
                            type="button"
                            variant="quiet"
                            className="min-h-9 px-2.5 text-xs"
                            disabled={saving}
                            onClick={() => onNavigate(insight.action!.section)}
                          >
                            {insight.action.label}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </section>

        <section className="mg-glass-violet p-4 sm:px-5 sm:py-3" aria-label="How these numbers were calculated">
          <div className="mg-art-clip" aria-hidden="true">
            <img src="/assets/hero-wave.svg" alt="" className="mg-how-wave" />
          </div>
          <h2 className="home-card-heading">
            <Sparkles size={18} className="text-mg-violet shrink-0" aria-hidden="true" />
            What these numbers mean
          </h2>
          {safeSpendCents !== null ? (
            <div className="mt-1 space-y-1 text-[11.5px] leading-snug text-ink">
              <p>{copy.lead}</p>
              <p className="text-muted">
                {warning && (planningMargin === null || planningMargin <= 0)
                  ? "This estimate may leave too little for your reserve."
                  : `This ${horizonDays}-day estimate keeps ${formatMoney(reserveCents)} as your reserve.`} Technical name:{" "}
                {copy.technicalName}.
              </p>
              <p className="text-muted">{copy.caution}</p>
              <details className="pt-0.5">
                <summary className="inline-flex cursor-pointer items-center gap-1 font-semibold text-mg-violet hover:underline">
                  Learn more <ArrowRight size={13} aria-hidden="true" />
                </summary>
                <div className="mt-2 space-y-2">
                  <p className="text-xs text-muted">
                    Calculated from {runs} modeled futures. The middle outcome is a median rank, not an average.
                  </p>
                  <Explain term={cautiousAmountHeading(quantileNum, quantileDen).toLowerCase()}>
                    The lowest balance in the rank you selected, minus any reserve you set. With the default rank, about the
                    more difficult tenth of modeled low points. Spending that amount in the model would bring that low point
                    to the reserve. It is not cash sitting in a separate pile.
                  </Explain>
                  <Explain term="exact schedule">
                    What the balance would do if every paycheck and bill you entered happens on its date, for the amount you
                    entered. No surprises are included in that line.
                  </Explain>
                  <Explain term="modeled futures">
                    The same schedule, with income, bills, and occasional surprise expenses moved inside the ranges under
                    Advanced. They show how fragile the plan is. They are not promises.
                  </Explain>
                </div>
              </details>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">{copy.lead}</p>
          )}
        </section>

        <section className="mg-glass p-4 sm:px-5 sm:py-3">
          <h2 className="home-card-heading">
            <CalendarDays size={18} className="text-mg-cyan-bright shrink-0" aria-hidden="true" />
            The next {previewDays} {previewDays === 1 ? "day" : "days"}, if the schedule is exact
          </h2>
          <dl className="home-schedule-grid">
            <div>
              <dt>Scheduled income</dt>
              <dd>{formatMoney(slice.scheduledIncomeCents)}</dd>
            </div>
            <div>
              <dt>Scheduled payments and spending</dt>
              <dd>{formatMoney(slice.scheduledOutflowCents)}</dd>
            </div>
            {slice.events.some((event) => event.type === "adjustment") && (
              <div>
                <dt>Net balance adjustments</dt>
                <dd>{formatMoney(slice.netAdjustmentCents)}</dd>
              </div>
            )}
            <div>
              <dt>Planned balance afterward</dt>
              <dd>{formatMoney(slice.plannedEndingCents)}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="mg-pill"
              disabled={saving}
              onClick={() => onNavigate("future")}
            >
              Open forecast <ArrowRight size={14} aria-hidden="true" />
            </button>
            <span className="text-[11px] text-muted">
              {slice.events.length === 0
                ? "No payments or income are scheduled in this period."
                : "Follows dated ledger schedule."}
            </span>
          </div>
          {slice.events.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer rounded-md py-1 text-xs font-medium text-muted hover:text-ink">
                See what is included
              </summary>
              <ul className="mt-1 divide-y divide-line">
                {slice.events.map((event, index) => (
                  <li key={index} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-1.5 text-xs">
                    <span>
                      {formatDateLabel(event.date)} · {event.name}
                    </span>
                    <span className="tabular-nums font-medium">{formatMoney(event.amount_cents)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </div>
      </div>
    </>
  );
}

export function HomeView({
  asOf,
  usingDemo,
  needsSchedule,
  recentActivity,
  openStarter = false,
  forecast,
  onNavigate,
  onRecordPurchase,
  saving = false,
  createOwn,
  initialReserveCents,
}: HomeViewProps) {
  const [open, setOpen] = useState(openStarter);
  const startButton = useRef<HTMLButtonElement>(null);
  const startingBalance = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [balanceInvalid, setBalanceInvalid] = useState(false);
  const [reserveInput, setReserveInput] = useState<string | null>(null);
  const [balance, setBalance] = useState("");
  const [incomeName, setIncomeName] = useState("");
  const [incomeAmount, setIncomeAmount] = useState("");
  const [frequency, setFrequency] = useState<IncomeItem["frequency"]>("Bi-weekly");
  const [paydayInput, setPayday] = useState<string | null>(null);
  const [pinnedPayday, setPinnedPayday] = useState<string | null>(null);
  const payday = paydayInput ?? pinnedPayday ?? asOf;
  const [pinnedOpeningAsOf, setPinnedOpeningAsOf] = useState<string | null>(null);
  const openingAsOf = pinnedOpeningAsOf ?? asOf;
  const [billName, setBillName] = useState("");
  const [billAmount, setBillAmount] = useState("");
  const [dueDay, setDueDay] = useState("1");

  useEffect(() => {
    if (open) startingBalance.current?.focus();
  }, [open]);

  async function submitOwn(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || saving) return;
    if (!usingDemo) {
      setError("This starter form is only available for the demo. Your saved ledger was not changed.");
      return;
    }
    const balanceCents = parseDollarsToCents(balance, { allowNegative: true });
    if (balance.trim() === "" || balanceCents === null) {
      setError("Enter the money you have now in dollars and cents. Use 0 if you are starting from nothing.");
      setBalanceInvalid(true);
      startingBalance.current?.focus();
      return;
    }
    setBalanceInvalid(false);
    const submittedAsOf = openingAsOf;
    const submittedPayday = payday;
    let income: Parameters<typeof createStarterLedger>[0]["income"] = null;
    if (incomeName.trim() || incomeAmount.trim()) {
      const amountCents = parseDollarsToCents(incomeAmount);
      if (!incomeName.trim() || amountCents === null || amountCents <= 0) {
        setError("A paycheck needs a name and an amount greater than zero, or leave both blank.");
        return;
      }
      income = { name: incomeName, amountCents, frequency, nextPayday: submittedPayday };
    }
    let bill: Parameters<typeof createStarterLedger>[0]["bill"] = null;
    if (billName.trim() || billAmount.trim()) {
      const amountCents = parseDollarsToCents(billAmount);
      const day = Number(dueDay);
      if (!billName.trim() || amountCents === null || amountCents <= 0 || !Number.isInteger(day) || day < 1 || day > 31) {
        setError("A bill needs a name, an amount greater than zero, and a due day from 1 to 31.");
        return;
      }
      bill = { name: billName, amountCents, dueDay: day };
    }
    const reserveCents = reserveInput === null ? initialReserveCents : parseDollarsToCents(reserveInput);
    if (reserveCents === null || reserveCents < 0) {
      setError("Enter a reserve in dollars and cents. Use 0 to skip it.");
      return;
    }
    const starter = createStarterLedger({ asOf: submittedAsOf, balanceCents, income, bill });
    if (!starter.ok) {
      setError(starter.error);
      return;
    }
    if (balanceCents !== 0 || bill) setPinnedOpeningAsOf(submittedAsOf);
    if (income && paydayInput === null) setPinnedPayday(submittedPayday);
    setSubmitting(true);
    const created = await createOwn(starter.state, reserveCents);
    setSubmitting(false);
    if (!created.ok) {
      setError(created.error);
      return;
    }
    setError(null);
    setPinnedOpeningAsOf((current) => (current === submittedAsOf ? null : current));
    setPinnedPayday((current) => (current === submittedPayday ? null : current));
    setOpen(false);
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
      document.getElementById("content")?.focus({ preventScroll: true });
    });
  }

  return (
    <div className="space-y-2.5">
      {usingDemo && (
        <section className="home-sample py-1.5 px-3.5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h2 className="text-sm font-semibold text-ink">Demo data — not your finances.</h2>
            <p className="text-xs text-muted">Explore a sample household or start a plan with your own numbers.</p>
          </div>
          <Button type="button" ref={startButton} className="min-h-9 px-3 text-xs" disabled={saving} onClick={() => setOpen(true)}>
            Enter my own numbers <ArrowRight size={14} aria-hidden="true" />
          </Button>
        </section>
      )}
      {usingDemo && open && (
        <form onSubmit={submitOwn} className="workspace-panel">
          <fieldset disabled={saving || submitting} className="m-0 min-w-0 space-y-4 border-0 p-0">
            <h2 className="text-lg font-semibold">Your numbers</h2>
            <p className="text-sm text-muted">
              This starts an empty plan in this browser. No sample entries carry over. If the next check is uncertain, leave the name and amount blank. You can add pay and bills later.
            </p>
            <h3 className="border-t border-line pt-3 text-sm font-semibold">1. Available money</h3>
            <label className="block text-sm font-medium">
              Money you have now ($)
              <input
                id="home-opening-balance"
                ref={startingBalance}
                className={`${fieldClass} mt-1`}
                inputMode="decimal"
                value={balance}
                aria-invalid={balanceInvalid || undefined}
                aria-describedby={balanceInvalid ? "home-opening-error" : undefined}
                onChange={(e) => {
                  setBalance(e.target.value);
                  if (balanceInvalid) {
                    setBalanceInvalid(false);
                    setError(null);
                  }
                }}
              />
            </label>
            {balanceInvalid && (
              <p id="home-opening-error" className="text-sm text-danger" role="alert">
                {error}
              </p>
            )}
            {pinnedOpeningAsOf !== null && pinnedOpeningAsOf !== asOf && (
              <p className="text-sm text-muted">Opening balance date: {formatDateLabel(pinnedOpeningAsOf)}.</p>
            )}
            <h3 className="border-t border-line pt-3 text-sm font-semibold">
              2. Upcoming income <span className="font-normal text-muted">· Optional</span>
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium">
                Paycheck name
                <input
                  className={`${fieldClass} mt-1`}
                  value={incomeName}
                  onChange={(e) => setIncomeName(e.target.value)}
                  placeholder="Job"
                />
              </label>
              <label className="block text-sm font-medium">
                Take-home amount ($)
                <input
                  className={`${fieldClass} mt-1`}
                  inputMode="decimal"
                  value={incomeAmount}
                  onChange={(e) => setIncomeAmount(e.target.value)}
                />
              </label>
              <label className="block text-sm font-medium">
                How often
                <select
                  className={`${fieldClass} mt-1`}
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as IncomeItem["frequency"])}
                >
                  <option>One-time</option>
                  <option>Weekly</option>
                  <option>Bi-weekly</option>
                  <option>Monthly</option>
                </select>
              </label>
              <label className="block text-sm font-medium">
                Next payday
                <input
                  className={`${fieldClass} mt-1`}
                  type="date"
                  value={payday}
                  onChange={(e) => {
                    setPayday(e.target.value);
                    setPinnedPayday(null);
                  }}
                />
              </label>
            </div>
            <h3 className="border-t border-line pt-3 text-sm font-semibold">
              3. Regular bills <span className="font-normal text-muted">· Optional</span>
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium">
                A regular bill
                <input
                  className={`${fieldClass} mt-1`}
                  value={billName}
                  onChange={(e) => setBillName(e.target.value)}
                  placeholder="Rent"
                />
              </label>
              <label className="block text-sm font-medium">
                Bill amount ($)
                <input
                  className={`${fieldClass} mt-1`}
                  inputMode="decimal"
                  value={billAmount}
                  onChange={(e) => setBillAmount(e.target.value)}
                />
              </label>
              <label className="block text-sm font-medium">
                Due day
                <input
                  className={`${fieldClass} mt-1`}
                  inputMode="numeric"
                  value={dueDay}
                  onChange={(e) => setDueDay(e.target.value)}
                />
              </label>
            </div>
            <h3 className="border-t border-line pt-3 text-sm font-semibold">4. Reserve</h3>
            <label className="block text-sm font-medium">
              Cash to keep in reserve ($)
              <input
                className={`${fieldClass} mt-1`}
                inputMode="decimal"
                value={reserveInput ?? formatDollarsInput(initialReserveCents)}
                onChange={(event) => setReserveInput(event.target.value)}
              />
            </label>
            <p className="text-sm text-muted">
              This stays in your account. Use 0 to skip. Other forecast settings and budget targets stay as set in this browser.
            </p>
            {error && !balanceInvalid && (
              <p className="text-sm text-danger" role="alert">
                {error}
              </p>
            )}
            <p className="border-t border-line pt-3 text-sm text-muted">
              After setup, use Plan to add debt minimums and include them in your forecast.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">Save and show my plan</Button>
              <Button
                type="button"
                variant="quiet"
                onClick={() => {
                  setOpen(false);
                  startButton.current?.focus();
                }}
              >
                Back to sample overview
              </Button>
            </div>
          </fieldset>
        </form>
      )}
      {needsSchedule && !usingDemo && (
        <Notice tone="warning" title="Add your paycheck and bills">
          Your recorded money and any debt entries are already saved. Add a paycheck or a bill to include upcoming
          money and payments in the plan. Nothing already recorded is replaced.
          <div className="mt-3 flex flex-wrap gap-3">
            <Button type="button" variant="primary" disabled={saving} onClick={() => onNavigate("money")}>
              Add a paycheck
            </Button>
            <Button type="button" variant="quiet" disabled={saving} onClick={() => onNavigate("bills")}>
              Add a bill
            </Button>
          </div>
        </Notice>
      )}

      {forecast && !(usingDemo && open) && (
        <ForecastBody
          asOf={asOf}
          forecast={forecast}
          usingDemo={usingDemo}
          onNavigate={onNavigate}
          onRecordPurchase={onRecordPurchase}
          saving={saving}
        />
      )}

      <section className="workspace-panel" hidden={usingDemo && open}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Recent activity</h2>
          <Button type="button" variant="quiet" disabled={saving} onClick={() => onNavigate("money")}>
            Open Money <ArrowRight size={16} aria-hidden="true" />
          </Button>
        </div>
        {recentActivity.length === 0 ? (
          <p className="mt-3 text-sm text-muted">There are no posted entries to show yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {recentActivity.map((entry, index) => (
              <li key={entry.id ?? index} className="home-activity-row">
                {entry.amount_cents < 0 ? (
                  <ArrowUpRight size={18} aria-hidden="true" />
                ) : (
                  <ArrowDownLeft size={18} aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">{entry.description || entry.category || entry.type}</p>
                  <p className="text-xs text-muted">
                    {formatDateLabel(entry.date)} · {entry.type}
                  </p>
                </div>
                <p className="min-w-0 break-words text-right text-sm font-semibold tabular-nums">
                  {formatMoney(entry.amount_cents)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
