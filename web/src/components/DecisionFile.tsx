"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CalendarDays, FileLock2 } from "lucide-react";
import { Button, Field, Notice, fieldClass } from "./ui";
import { formatMoney as money } from "../lib/money-format";
import { parseDollarsToCents } from "../lib/ledger-edits";
import { purchaseChoices, review, reviewCadence, reviewDifferences, type Context } from "../lib/planning";
import {
  exportDecisions, importDecisions, maxFileBytes, type Choice, type Decisions, type SavedChoice,
} from "../lib/decision-file";

function gap(reserve: number, low: number) {
  const amount = BigInt(reserve) - BigInt(low);
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? money(Number(amount)) : "More than the display limit";
}

function Results({ value }: { value: Choice }) {
  const rows = [
    ["Today", value.now], ["Once pay arrives", value.after], ["Next month", value.nextMonth],
  ] as const;
  return <div className="space-y-3 text-sm">
    <p>{money(value.cents)} purchase, {money(value.reserve)} reserve. Projection through {value.until}.</p>
    {value.pendingWeek && value.pendingWeek.belowReserve &&
      <Notice tone="warning" title="What if no scheduled pay arrives this week?">
        Buying today would leave a low of {money(value.pendingWeek.low)} on {value.pendingWeek.date}
        {" "}after {value.pendingWeek.cause}. That is {gap(value.reserve,value.pendingWeek.low)} below reserve.
        Check that pay has cleared before relying on it.
      </Notice>}
    <p>These three alternatives assume every scheduled deposit clears on time.</p>
    <div className="grid gap-2 sm:grid-cols-3">
      {rows.map(([title, row]) => <div key={title} className="min-w-0 rounded-xl border border-line bg-inset p-3">
        <h4 className="font-semibold">{title}</h4>
        {row ? <>
          <p className="text-muted">{row.start}</p>
          <p className="my-2 text-lg font-semibold tabular-nums">{money(row.low)} low</p>
          <p>{row.cause} on {row.date}</p>
          <p className={row.belowReserve ? "font-semibold text-danger" : "text-muted"}>
            {row.belowReserve ? gap(value.reserve, row.low) + " below reserve at the low. First below reserve on " + row.belowReserve : "At or above reserve if pay arrives as entered"}
          </p>
        </> : <p>No scheduled deposit in this window.</p>}
      </div>)}
    </div>
    {value.beforeLatePay && <Notice tone={value.beforeLatePay.belowReserve ? "warning" : "info"}
      title="What if the next payday slips three days?">
      Buying on {value.beforeLatePay.start} would leave a low of {money(value.beforeLatePay.low)}.
      {value.waitForLatePay ? " Waiting until the deposit arrives on " + value.waitForLatePay.start +
        " would leave " + money(value.waitForLatePay.low) + " at the lowest point." :
        " The delayed deposit falls outside this window."} Check that the deposit has cleared before relying on it.
    </Notice>}
  </div>;
}

function ReviewPanel({ book, context, update }: {
  book: Decisions; context: Context; update: (next: Decisions) => void;
}) {
  const prior = book.review;
  let current, cadence, difference;
  try {
    current = review(context, 0);
    cadence = reviewCadence(prior, context.asOf);
    difference = prior && reviewDifferences(prior, current);
  } catch {
    return <Notice tone="warning">Review unavailable. Check the plan size and dates.</Notice>;
  }
  const next = current;
  return <div className="space-y-2">
    <h4 className="flex items-center gap-2 font-semibold"><CalendarDays size={18} aria-hidden/>Weekly check-in</h4>
    <p>Next 30 days · {money(next.end)} ending cash. Reviews run only when opened.</p>
    {prior && difference && <>
      <p>Compared with {prior.date} · {money(difference.total)} change in ending cash.</p>
      {cadence.status === "expired" ? <p>These windows no longer overlap. Start again from today.</p> :
        cadence.status === "due" && <p>Ready for review. Missed weeks since the last review: {cadence.missed}.</p>}
      {difference.lines.length ? <ul className="max-h-48 space-y-1 overflow-y-auto" tabIndex={0}>
        {difference.lines.map(l => <li key={l.label}>{l.group} · {l.label} · {money(l.amount)}</li>)}
      </ul> : <p>No changes since this review.</p>}
    </>}
    <div className="flex flex-wrap gap-2">
      <Button variant="quiet" onClick={() => update({ ...book, review: next })}>
        {prior ? "Update review" : "Include weekly review"}
      </Button>
      {prior && <Button variant="quiet" onClick={() => update({ ...book, review: null })}>Remove review from this tab</Button>}
    </div>
  </div>;
}

// A study build enables editing with fictional inputs. No real subscription
// is asserted. Opening, exporting and closing a file stay available for free.
export function DecisionFile({ context, onDraft }: { context: Context | null; onDraft: (dirty: boolean) => void }) {
  const [book, setBook] = useState<Decisions>({ saved: [], review: null });
  const [preview, setPreview] = useState<SavedChoice | null>(null);
  const [incoming, setIncoming] = useState<Decisions | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [edited, setEdited] = useState(false);
  const [message, setMessage] = useState("");
  const hasData = book.saved.length > 0 || !!book.review;

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    onDraft(edited);
    if (edited) window.addEventListener("beforeunload", warn);
    return () => { onDraft(false); window.removeEventListener("beforeunload", warn); };
  }, [edited, onDraft]);

  function update(value: Decisions) {
    if (value.saved.length > 20) { setError("Keep up to 20 choices per file."); return; }
    setIncoming(null);
    setBook(value);
    setEdited(!!value.review || !!value.saved.length);
    setMessage("");
    setError("");
    setPreview(null);
  }
  function compare(cents: number | null, name: string) {
    if (!context) return;
    setPreview(null);
    setError("");
    try {
      if (!cents || !name.trim()) throw Error();
      setPreview({ name: name.trim(), result: purchaseChoices(context, cents) });
    } catch {
      setError("Check the positive purchase amount, name, dates and plan size.");
    }
  }
  function close(value: Decisions) {
    setBook(value); setIncoming(null); setPreview(null); setEdited(false); setError(""); setMessage("");
  }
  async function transfer(e: FormEvent<HTMLFormElement>, mode: "open" | "save") {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("password"));
    setBusy(true); setError(""); setMessage(""); setIncoming(null);
    try {
      if (mode === "save") {
        if (password !== data.get("confirm")) throw Error("Passwords do not match.");
        const sealed = await exportDecisions(book, password);
        const link = document.createElement("a");
        const url = URL.createObjectURL(new Blob([sealed], { type: "application/json" }));
        link.href = url; link.download = "montecarlo-choices.json"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        setEdited(false);
        setMessage("Download requested. Check the file before leaving this page.");
      } else {
        const file = data.get("file");
        if (!(file instanceof File) || file.size > maxFileBytes) throw Error("Choose a comparison file under 1 MB.");
        setIncoming(await importDecisions(await file.text(), password));
      }
      form.reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process this file.");
    } finally {
      setBusy(false);
    }
  }
  return <details className="mg-glass p-4 text-sm [overflow-wrap:anywhere]" open={context ? true : undefined}>
    <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-base font-semibold">
      <FileLock2 size={19} aria-hidden/>{context ? "Saved choices · Study" : "Open a saved comparison"}
    </summary>
    <p className="mb-3 text-muted">Separate encrypted file, outside your ledger and vault. Nothing posts or syncs.
      Close it before sharing this device. Earlier downloads are unchanged. Forgotten passwords cannot be recovered.</p>
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      {context && <>
        <p>Research preview for fictional plans. Fixed 90-day schedule with no random variation. No purchase or sign-up.</p>
        <form className="grid items-end gap-2 sm:grid-cols-3" onChange={() => setPreview(null)}
          onSubmit={e => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            compare(parseDollarsToCents(String(data.get("cost"))), String(data.get("label")));
          }}>
          <Field label="Choice name"><input required maxLength={64} name="label" className={fieldClass}/></Field>
          <Field label="Cost today ($)"><input required inputMode="decimal" name="cost" className={fieldClass}/></Field>
          <Button type="submit">Compare with payday <ArrowRight size={16} aria-hidden/></Button>
        </form>
        {preview && preview.result.revision === context.state.updated_at && preview.result.asOf === context.asOf && preview.result.reserve === context.reserve && <div className="space-y-3" role="region" aria-label="Comparison preview">
          <h3 className="font-semibold">{preview.name} · Preview</h3>
          <Results value={preview.result}/>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => update({ ...book, saved: [...book.saved, preview] })}>Add to file</Button>
            <Button variant="quiet" onClick={() => setPreview(null)}>Dismiss preview</Button>
          </div>
        </div>}
      </>}
      {book.saved.map((s, i) => <details className="rounded-xl border border-line p-3" key={i + ":" + s.name}>
        <summary className="min-h-11 cursor-pointer font-semibold">{s.name} · Saved {s.result.asOf}</summary>
        {context && (s.result.revision !== context.state.updated_at || s.result.reserve !== context.reserve ||
          s.result.asOf !== context.asOf) && <p className="font-semibold text-warning">Older plan. Preview again before deciding.</p>}
        <p className="mb-2">Historical snapshot. Check against the latest plan before relying on it.</p>
        <Results value={s.result}/>
        {context && <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={e => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get("name")).trim();
          if (name) update({ ...book, saved: book.saved.map((item,j) => j === i ? { ...item, name } : item) });
        }}>
          <Field label="Saved choice name"><input name="name" required defaultValue={s.name} maxLength={64} className={fieldClass}/></Field>
          <Button type="submit" variant="quiet">Rename choice</Button>
          <Button type="button" variant="quiet" onClick={() => compare(s.result.cents, s.name)}>Preview on current plan</Button>
          <Button type="button" variant="quiet" onClick={() => update({ ...book,
            saved: [...book.saved, { ...s, name: "Copy " + s.name.slice(0,59) }] })}>Duplicate choice</Button>
          <Button type="button" variant="danger" onClick={() => update({ ...book, saved: book.saved.filter((_,j) => j !== i) })}>Remove choice</Button>
        </form>}
      </details>)}
      {context ? <ReviewPanel context={context} book={book} update={update}/> : book.review &&
        <details><summary className="cursor-pointer">Saved review · {book.review.date} · {money(book.review.end)} ending cash</summary>
          {book.review.lines.map(l => <p key={l.label}>{l.label} · {money(l.amount)}</p>)}</details>}
      {hasData && <form className="space-y-2 border-t border-line pt-3" onSubmit={e => transfer(e, "save")}>
        {edited && <p role="status" className="font-semibold text-warning">Download to keep edits before leaving Plan. Earlier files stay unchanged.</p>}
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="New file password"><input type="password" autoComplete="new-password" required minLength={14} placeholder="At least 14 characters" className={fieldClass} name="password"/></Field>
          <Field label="Repeat file password"><input type="password" autoComplete="new-password" required minLength={14} placeholder="At least 14 characters" className={fieldClass} name="confirm"/></Field>
        </div>
        <div className="flex flex-wrap gap-2"><Button type="submit">Download encrypted choices</Button>
          <Button type="button" variant="quiet" onClick={() => {
            if (!edited || window.confirm("Discard unsaved changes and close?")) close({ saved: [], review: null });
          }}>Close file</Button></div>
      </form>}
      {!hasData && <form className="grid items-end gap-2 sm:grid-cols-3" onSubmit={e => transfer(e, "open")}>
        <Field label="Comparison file"><input type="file" required accept=".json" className={fieldClass} name="file"/></Field>
        <Field label="Comparison password"><input type="password" required autoComplete="off" name="password" className={fieldClass}/></Field>
        <Button variant="quiet" type="submit">Check file</Button>
      </form>}
      {incoming && !hasData && <div className="space-y-2">
        <p>{incoming.saved.length} saved choices · {incoming.review ? "Includes review" : "No review"}. Opening will not replace your ledger.</p>
        <Button onClick={() => close(incoming)}>Open in this tab</Button>{" "}
        <Button variant="quiet" onClick={() => setIncoming(null)}>Cancel opening</Button>
      </div>}
      {message && <p role="status">{message}</p>}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </fieldset>
  </details>;
}
