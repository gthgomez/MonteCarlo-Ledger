"use client";

import React, { useEffect, useRef, useState } from "react";
import { Button, Field, Notice, Panel, fieldClass } from "./ui";
import { formatDollarsInput, formatMoney as money } from "../lib/money-format";
import { SAMPLE_LEDGER_STATE } from "../lib/types";
import { parseDollarsToCents } from "../lib/ledger-edits";
import {
  changes,
  compareDebts,
  review,
  reviewCadence,
  reviewGoal,
  reviewUntil,
  type Comparison,
  type Context,
  type Stress,
} from "../lib/planning";
import {
  PLANNING_ARCHIVE_KEY,
  loadArchive,
  stale,
  writeArchive,
  type Archive,
  type Snapshot,
} from "../lib/planning-archive";

// Fictional examples expressed in dollars. Never seed the real ledger.
const templates = {
  Purchase: [650, 0, 1, 0],
  "Moving out": [1200, 950, 12, 0],
  Vehicle: [2000, 350, 18, 500],
  Education: [400, 250, 9, 150],
  Vacation: [300, 0, 3, 900],
  Subscription: [0, 15, 12, 0],
  "Rent increase": [0, 100, 12, 0],
  "Income shock only": [0, 0, 1, 0],
};

function dollars(data: FormData, key: string) {
  const value = parseDollarsToCents(String(data.get(key)));
  if (value === null) throw new Error("Enter a nonnegative amount with up to two decimal places.");
  return value;
}

function Cost({ label, name, value }: { label: string; name: string; value: number }) {
  return (
    <Field label={label + " ($)"}>
      <input className={fieldClass} required name={name} inputMode="decimal" defaultValue={value} />
    </Field>
  );
}

function Results({ snapshot }: { snapshot: Snapshot }) {
  const { comparison: c, jobLabel } = snapshot;
  const s = c.stress;
  const options = [
    { label: "Original", ...c.baseline, truncated: false },
    { label: "Shocks and goal only", ...c.shocksOnly, truncated: false },
    ...c.choices.map((row) => ({ label: "Start " + row.start, ...row })),
  ];
  return (
    <div className="space-y-3 break-words text-sm">
      <p>
        From {c.asOf} through {c.until} · Opening {money(c.opening)} · Reserve {money(c.reserve)}
      </p>
      <p>
        {money(s.upfront)} upfront + {money(s.monthly)} each month for {s.months} months + {money(s.final)} at
        the end. {jobLabel} reduced by {s.cutPercent}% and delayed {s.delayDays} days
        {s.recovery ? " until " + s.recovery : " throughout"}. Unexpected cost today {money(s.unexpected)}.
        Monthly savings {money(s.goalMonthly)}.
      </p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {options.map((row) => (
          <article className="min-w-0 rounded-xl border border-line bg-inset p-3" key={row.label}>
            <h4 className="font-semibold">{row.label}</h4>
            <p className="my-1 text-lg font-semibold tabular-nums">{money(row.low)} low</p>
            <p>
              {row.date} · {row.cause}
            </p>
            <p className={row.belowReserve ? "font-bold text-danger" : ""}>
              Below reserve · {row.belowReserve ?? "No"}
            </p>
            <p>At or below zero · {row.exhausted ?? "No"}</p>
            <p>Ending cash · {money(row.end)}</p>
            {row.truncated && (
              <p className="font-semibold text-warning">Later costs fall outside this window.</p>
            )}
          </article>
        ))}
      </div>
      <p>
        Compare the first two cards to isolate the shocks and savings. The remaining cards add the same
        commitment at different dates. A later start may push costs past the last day.
      </p>
    </div>
  );
}

function Payoff({ state, asOf }: Context) {
  const [amount, setAmount] = useState("100");
  const extra = parseDollarsToCents(amount);
  const rows = React.useMemo(() => {
    try {
      return extra === null ? null : compareDebts(asOf, state.liabilities, extra);
    } catch {
      return null;
    }
  }, [state, asOf, extra]);
  if (!state.liabilities.some((d) => d.is_active !== false && d.balance_cents > 0)) return null;
  return (
    <details>
      <summary className="min-h-11 cursor-pointer font-semibold">Compare debt payments</summary>
      <Field label="Extra each month ($)">
        <input
          className={fieldClass}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      <p className="my-2 text-sm">
        A larger first payment leaves less cash for bills. Each strategy pays monthly minimums after interest.
        Extras go to one debt at a time. Dates assume monthly cycles starting one month from today. Check
        lender terms and cash separately.
      </p>
      {!rows ? (
        <Notice tone="warning">Check amounts and debt schedules.</Notice>
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          {rows.map((row) => (
            <div key={row.strategy} className="min-w-0 break-words rounded-xl border border-line p-3 text-sm">
              <h4 className="font-semibold">
                {
                  {
                    minimums: "Minimums only",
                    avalanche: "Highest APR first",
                    snowball: "Smallest balance first",
                  }[row.strategy]
                }
              </h4>
              {row.payoff ? (
                <>
                  <p>First payment · {money(row.firstPayment)}</p>
                  <p>Paid off · {row.payoff}</p>
                  <p>Interest · {money(row.interest)}</p>
                  <p>Total · {money(row.total)}</p>
                </>
              ) : (
                <p>No payoff within the model limits of 360 months or the supported amount range.</p>
              )}
            </div>
          ))}
        </div>
      )}
    </details>
  );
}

function Weekly({
  context,
  previous,
  save,
}: {
  context: Context;
  previous: Archive["review"];
  save: (review: Archive["review"]) => void;
}) {
  const [amount, setAmount] = useState(() => formatDollarsInput(reviewGoal(previous)));
  useEffect(
    () => setAmount(formatDollarsInput(reviewGoal(previous))),
    [previous?.goalMonthly, previous?.date],
  );
  const summary = React.useMemo(() => {
    try {
      const goal = parseDollarsToCents(amount);
      if (goal === null) return null;
      const current = review(context, goal, previous);
      return {
        current,
        cadence: reviewCadence(previous, context.asOf),
        delta: previous && changes(previous, current),
      };
    } catch {
      return null;
    }
  }, [context.state, context.asOf, previous, amount]);
  return (
    <details>
      <summary className="min-h-11 cursor-pointer font-semibold">
        Weekly review {summary?.cadence.status === "due" && "· Ready"}
      </summary>
      <p className="mb-2 text-sm">
        Compare rolling 30-day schedules. As time passes, some bills and checks leave the window and others
        enter. A new monthly savings goal starts today and keeps its payment day across reviews. Exclude money
        already scheduled and record past transfers in the ledger.
      </p>
      <Field label="Monthly savings for this review ($)">
        <input
          className={fieldClass}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      {summary ? (
        <div className="my-3 space-y-2 text-sm">
          <p>
            {summary.current.date} through {reviewUntil(summary.current.date)} · Ending cash{" "}
            {money(summary.current.end)}
          </p>
          {summary.current.goalMonthly ? <p>Monthly goal started {summary.current.goalAnchor}.</p> : null}
          {summary.delta && previous && (
            <>
              {summary.cadence.status === "expired" && (
                <Notice>
                  These schedules no longer overlap. Compare the historical totals below, then save today’s
                  plan to restart weekly reviews.
                </Notice>
              )}
              {summary.cadence.missed > 0 && (
                <p>
                  You missed {summary.cadence.missed} weekly{" "}
                  {summary.cadence.missed === 1 ? "review" : "reviews"}. This comparison goes back to the last
                  saved plan.
                </p>
              )}
              <p>
                Previous plan · {previous.date} through {reviewUntil(previous.date)} · Ending cash{" "}
                {money(previous.end)}
              </p>
              <p>Change in ending cash · {money(summary.delta.total)}</p>
              {summary.delta.lines.length === 0 ? (
                <p>No changes.</p>
              ) : (
                <ul className="max-h-64 overflow-auto break-words" tabIndex={0}>
                  {summary.delta.lines.map((line) => (
                    <li key={line.label}>
                      {line.label
                        .replace(" · scheduled-income · ", " · Pay · ")
                        .replace(" · posted-transaction · ", " · Recorded · ")
                        .replace(" · debt-minimum · ", " · Debt minimum · ")}{" "}
                      · {money(line.amount)}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <Button onClick={() => save(summary.current)}>
            {previous ? "Mark reviewed" : "Enable and save this review"}
          </Button>
        </div>
      ) : (
        <Notice tone="warning">Check the date and amounts.</Notice>
      )}
      {previous && (
        <Button variant="quiet" onClick={() => save(null)}>
          Turn off and erase last review
        </Button>
      )}
    </details>
  );
}

export function PlanningLab(props: Context) {
  // The built-in sample is created with a new timestamp at every page load.
  // An untouched demo should retain its comparisons after a browser restart.
  const context = React.useMemo(
    () =>
      props.state === SAMPLE_LEDGER_STATE
        ? { ...props, state: { ...props.state, updated_at: "builtin-sample-v1" } }
        : props,
    [props.state, props.asOf, props.reserve],
  );
  const [template, setTemplate] = useState<keyof typeof templates>("Purchase");
  const [upfront, monthly, months, final] = templates[template];
  const [preview, setPreview] = useState<Snapshot | null>(null);
  const [archive, setArchive] = useState<ReturnType<typeof loadArchive> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const worker = useRef<Worker | null>(null);

  useEffect(() => {
    function refresh(event?: StorageEvent) {
      if (event && event.key !== null && event.key !== PLANNING_ARCHIVE_KEY) return;
      try {
        setArchive(loadArchive(localStorage));
      } catch {
        setArchive(null);
        setError("Could not open the saved demo. Existing data was left alone.");
      }
    }
    refresh();
    window.addEventListener("storage", refresh);
    return () => {
      worker.current?.terminate();
      window.removeEventListener("storage", refresh);
    };
  }, []);

  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
    setPreview(null);
    setError("");
  }

  function calculate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    cancel();
    const data = new FormData(e.currentTarget);
    const income = context.state.incomes[Number(data.get("income"))];
    try {
      const stress: Stress = {
        upfront: dollars(data, "upfront"),
        monthly: dollars(data, "monthly"),
        final: dollars(data, "final"),
        unexpected: dollars(data, "unexpected"),
        goalMonthly: dollars(data, "goal"),
        months: Number(data.get("months")),
        days: Number(data.get("days")),
        cutPercent: Number(data.get("cut")),
        delayDays: Number(data.get("delay")),
        recovery: String(data.get("recovery")) || null,
        job: income?.id ?? null,
      };
      const task = new Worker(new URL("../lib/planning.worker.ts", import.meta.url));
      worker.current = task;
      setBusy(true);
      task.onmessage = ({ data }) => {
        if (worker.current !== task) return;
        cancel();
        if (data.error) setError(data.error);
        else setPreview({ name: template, comparison: data.result, jobLabel: income?.name ?? "All jobs" });
      };
      task.onerror = () => {
        if (worker.current !== task) return;
        cancel();
        setError("The browser could not finish the comparison.");
      };
      task.postMessage({ context, stress });
    } catch {
      cancel();
      setError("Check dollar amounts and browser support for background calculations.");
    }
  }

  async function save(value: Archive) {
    if (!archive) return;
    try {
      if (!navigator.locks) {
        setError("Saving comparisons requires browser support for Web Locks.");
        return;
      }
      await navigator.locks.request(PLANNING_ARCHIVE_KEY, { ifAvailable: true }, lock => {
        if (!lock) throw Error("Another tab is saving.");
        setArchive(writeArchive(localStorage, archive.raw, value));
      });
      setError("");
    } catch {
      setError(
        "Could not save. Check for changes in another tab, browser storage limits or more than 20 snapshots.",
      );
    }
  }
  const saved = archive?.value.saved ?? [];
  const keep = (saved: Snapshot[]) => archive && save({ ...archive.value, saved });

  return (
    <Panel
      title="Planning lab · Demo only"
      tier="standard"
      lede="Use fictional data here. Scheduled estimates assume fixed prices, no investment return and no random variation. Pay or bills may differ. Saved results and reviews stay unencrypted in this browser and never sync."
    >
      <div className="space-y-4">
        <form onSubmit={calculate} onChange={cancel} className="space-y-3">
          <Field label="Example">
            <select
              className={fieldClass}
              value={template}
              onChange={(e) => setTemplate(e.target.value as keyof typeof templates)}
            >
              {Object.keys(templates).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </Field>
          <p className="text-sm">
            Enter only added costs. Monthly charges begin on the start date. Shorten the term to cancel early.
            The final payment falls one month after the last monthly charge.
          </p>
          <div key={template} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Cost label="Upfront" name="upfront" value={upfront} />
            <Cost label="Monthly" name="monthly" value={monthly} />
            <Field label="Months until cancellation">
              <input
                className={fieldClass}
                type="number"
                min={1}
                max={24}
                required
                defaultValue={months}
                name="months"
              />
            </Field>
            <Cost label="Final payment" name="final" value={final} />
          </div>
          <h3 className="font-semibold">What else might change?</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Scheduled pay affected">
              <select name="income" className={fieldClass}>
                <option value="-1">All jobs</option>
                {context.state.incomes.map(
                  (job, i) =>
                    job.id != null && (
                      <option key={i} value={i}>
                        {job.name} · {i + 1}
                      </option>
                    ),
                )}
              </select>
            </Field>
            <Field label="Pay cut (%) · 100 for job loss">
              <input
                className={fieldClass}
                required
                type="number"
                min={0}
                max={100}
                defaultValue={0}
                name="cut"
              />
            </Field>
            <Field label="Delay each check (days)">
              <input
                className={fieldClass}
                required
                type="number"
                min={0}
                max={365}
                defaultValue={0}
                name="delay"
              />
            </Field>
            <Field label="Normal pay resumes (optional)">
              <input className={fieldClass} type="date" name="recovery" />
            </Field>
            <Cost label="Unexpected cost today" name="unexpected" value={0} />
            <Cost label="Additional monthly goal from today" name="goal" value={0} />
            <Field label="Days to compare">
              <input
                className={fieldClass}
                type="number"
                min={32}
                max={730}
                required
                defaultValue={90}
                name="days"
              />
            </Field>
          </div>
          <Button type="submit" disabled={busy}>
            Compare start dates
          </Button>
        </form>
        {(busy || preview) && (
          <Button variant="quiet" onClick={cancel}>
            {busy ? "Cancel" : "Clear preview"}
          </Button>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {preview && (
          <>
            <Results snapshot={preview} />
            <Button disabled={!archive} onClick={() => keep([...saved, preview])}>
              Save demo comparison
            </Button>
          </>
        )}
        {saved.map((item, i) => (
          <details key={i + item.name}>
            <summary className="min-h-11 cursor-pointer break-words font-semibold">
              {item.name} · {item.comparison.asOf} {stale(context, item) && "· Older plan, rerun before use"}
            </summary>
            <Results snapshot={item} />
            <form
              className="mt-2 flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const name = String(new FormData(e.currentTarget).get("name")).trim();
                keep(saved.map((v, j) => (i === j ? { ...v, name } : v)));
              }}
            >
              <Field label="Snapshot name">
                <input className={fieldClass} required name="name" maxLength={64} defaultValue={item.name} />
              </Field>
              <Button type="submit" variant="quiet">
                Rename
              </Button>
              <Button
                type="button"
                variant="quiet"
                onClick={() => keep([...saved, { ...item, name: "Copy " + item.name.slice(0, 59) }])}
              >
                Clone
              </Button>
              <Button type="button" variant="danger" onClick={() => keep(saved.filter((_, j) => i !== j))}>
                Delete snapshot
              </Button>
            </form>
          </details>
        ))}
        <Payoff {...context} />
        {archive && (
          <Weekly
            context={context}
            previous={archive.value.review}
            save={(review) => save({ saved, review })}
          />
        )}
        {archive?.raw && (
          <a
            download="demo-plans.json"
            className="underline"
            href={"data:application/json;charset=utf-8," + encodeURIComponent(archive.raw)}
          >
            Export unencrypted demo results and review
          </a>
        )}
      </div>
    </Panel>
  );
}
