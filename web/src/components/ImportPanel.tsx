"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { addDaysIso } from "@/lib/dates";
import { CATEGORY_PREFERENCE, categoryPreference, expenseRules, merchant, importEdit, needsClassification, prepareImport, recurring, reminderDue, review, selectUnmatched, type Batch, type ReviewRow } from "@/lib/imports";
import { parseDollarsToCents, type EditResult } from "@/lib/ledger-edits";
import { formatMoney } from "@/lib/money-format";
import { defaultLedgerLockManager } from "@/lib/persistence";
import { projectBillPayments } from "@/lib/scenario-builder";
import { activityCsv, decodeStatement, MAX_BYTES, receiptTotal, statement, type Line } from "@/lib/statement";
import type { PersistenceResult } from "@/lib/sync-state";
import type { LedgerState } from "@/lib/types";
import { Button, fieldClass, Panel } from "./ui";

function exportActivity(state: LedgerState) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([activityCsv(state.transactions)], { type: "text/csv;charset=utf-8" }));
  a.download = "activity.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

function Reminders({ state, asOf }: { state: LedgerState; asOf: string }) {
  const [enabled, enable] = useState(false);
  const [alert, setAlert] = useState("");
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    function check() {
      if (!reminderDue(enabled, new Date().getHours(), asOf, last.current)) return;
      const due = projectBillPayments(state, asOf, addDaysIso(asOf, 2)).slots.length;
      if (due) {
        last.current = asOf;
        setAlert("Check Bills for payments due by tomorrow.");
      }
    }
    check();
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, [enabled, asOf, state]);
  return <>
    <label className="flex gap-2 items-center min-h-11"><input type="checkbox" checked={enabled}
      onChange={e => { enable(e.target.checked); setAlert(""); }} />
      Remind me about bills while Money stays open (8 am–8 pm local, once daily)
    </label>
    <p role="status">{alert}</p>
  </>;
}

async function imageText(file: File) {
  type Detector = new () => { detect(image: ImageBitmap): Promise<{ rawValue: string }[]> };
  const Reader = (window as Window & { TextDetector?: Detector }).TextDetector;
  if (!Reader || file.size > 8_000_000) throw Error("Use a smaller photo or enter the receipt manually.");
  const image = await createImageBitmap(file);
  try { return (await new Reader().detect(image)).map(part => part.rawValue).join("\n"); }
  finally { image.close(); }
}

export function ImportPanel({ state, asOf, saving, onEdit, onDiscardDraft }: {
  state: LedgerState; asOf: string; saving: boolean;
  onDiscardDraft?: (key: string) => void;
  onEdit: (edit: EditResult, draftKey: string) => Promise<PersistenceResult>;
}) {
  const [csvOpen, setCsvOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [encoding, setEncoding] = useState("utf-8");
  const [order, setOrder] = useState<"ISO" | "MDY" | "DMY">("ISO");
  const [comma, setComma] = useState(false);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(asOf);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<Batch>();
  const [stage, setStage] = useState<{ mapping: string; base: LedgerState; rows: ReviewRow[] }>();
  const rules = useRef(new Map<string, string>());
  const [learn, setLearn] = useState(false);
  const [preferenceWarning, setPreferenceWarning] = useState("");
  function updateLearning(enabled?: boolean) {
    const result = categoryPreference(enabled);
    setLearn(result.active);
    setPreferenceWarning(result.verified ? "" :
      "Could not verify this browser setting. The choice applies here only. Check it after reopening Money.");
  }
  useEffect(() => {
    updateLearning();
    function refresh(event: StorageEvent) {
      if (event.key === CATEGORY_PREFERENCE || event.key === null) updateLearning();
    }
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  const [page, setPage] = useState(0);
  const patterns = useMemo(() => recurring(state.transactions.filter(t => t.date <= asOf)), [state, asOf]);
  const preview = useMemo(() => {
    if (!stage) return null;
    if (stage.base !== state) return "The ledger changed. Cancel this preview and start again.";
    try { return prepareImport(state, stage.rows, asOf); }
    catch (e) { return (e as Error).message; }
  }, [stage, state, asOf]);

  function begin(mapping: string, lines: Line[]) {
    setCsvOpen(false); setReceiptOpen(false);
    setStage({ mapping, base: state, rows: review(lines, state, rules.current, learn ? expenseRules(state, asOf) : undefined) });
    setMessage("");
    setPage(0);
  }

  async function load(file: File, image: boolean) {
    setMessage("");
    setBusy(true);
    if (image) { setText(""); setAmount(""); }
    try {
      if (image) {
        const extracted = await imageText(file);
        setText(extracted);
        setAmount(receiptTotal(extracted));
        if (!receiptTotal(extracted)) setMessage("Check the receipt and enter the final amount manually.");
      } else {
        if (file.size > MAX_BYTES) throw Error("Choose a statement under 1 MB.");
        const parsed = statement(decodeStatement(await file.arrayBuffer(), encoding), order, comma);
        begin(parsed.mapping, parsed.lines);
      }
    } catch (e) {
      setMessage(image ? "Could not read this photo locally. Enter the details manually." : (e as Error).message);
    } finally { setBusy(false); }
  }

  function patch(index: number, data: Partial<ReviewRow>) {
    if (stage) setStage({ ...stage, rows: stage.rows.map((row, i) => i === index ? { ...row, ...data } : row) });
  }

  async function save(batch: Batch, reverse = false) {
    if (!defaultLedgerLockManager()) return setMessage("To protect simultaneous edits, import requires a browser supporting Web Locks.");
    setBusy(true);
    try {
      const saved = await onEdit(importEdit(state, batch, reverse), "import");
      if (!saved.ok) return setMessage(saved.error);
      setStage(undefined);
      setUndo(reverse ? undefined : batch);
      setMessage(reverse ? "Import undone." : `Added ${batch.count} entries. Review your balance and upcoming bills.`);
      setName(""); setAmount(""); setText("");
    } finally { setBusy(false); }
  }

  return <Panel title="Statements and receipts" lede="Files stay on this device. Entries you save become part of the ledger and any future vault sync.">
    <fieldset disabled={busy || saving} className="min-w-0 space-y-3 text-sm break-words">
      {!stage && <>
        <details onToggle={e => setCsvOpen(e.currentTarget.open)}>
          <summary className="cursor-pointer min-h-11 font-semibold">Import a CSV statement</summary>
          <p>Posted USD transactions only. Use Date, Description and Amount (negative for spending) or separate Debit and Credit columns. Up to 1,000 rows and 1 MB per file.</p>
          <div className="grid gap-3 sm:grid-cols-3 my-3">
            <label>Date order<select className={fieldClass} value={order} onChange={e => setOrder(e.target.value as typeof order)}>
              <option value="ISO">YYYY-MM-DD</option><option value="MDY">MM/DD/YYYY</option><option value="DMY">DD/MM/YYYY</option>
            </select></label>
            <label>Amount style<select className={fieldClass} value={comma ? "comma" : "dot"} onChange={e => setComma(e.target.value === "comma")}>
              <option value="dot">1,234.56</option><option value="comma">1.234,56</option>
            </select></label>
            <label>Encoding<select className={fieldClass} value={encoding} onChange={e => setEncoding(e.target.value)}>
              <option>utf-8</option><option>windows-1252</option><option>utf-16le</option>
            </select></label>
          </div>
          {csvOpen && <label>Statement file<input type="file" className="block w-full min-h-11" accept=".csv,.tsv,.txt"
            onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void load(file, false); }} /></label>}
        </details>
        <details onToggle={e => setReceiptOpen(e.currentTarget.open)}>
          <summary className="cursor-pointer min-h-11 font-semibold">Add a receipt</summary>
          <p>Enter the final charge including tax and tip. If your browser supports local text detection, you can also scan a photo.</p>
          {receiptOpen && <label>Receipt photo<input className="block w-full min-h-11" type="file" accept="image/jpeg,image/png" capture="environment"
            onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void load(file, true); }} /></label>}
          <label>Receipt text (optional)<textarea className={fieldClass} value={text}
            onChange={e => { setText(e.target.value); setAmount(receiptTotal(e.target.value)); }} /></label>
          <div className="grid gap-3 sm:grid-cols-3 my-3">
            <label>Merchant<input className={fieldClass} value={name} onChange={e => setName(e.target.value)} /></label>
            <label>Purchase date<input className={fieldClass} type="date" max={asOf} value={date} onChange={e => setDate(e.target.value)} /></label>
            <label>Final charge ($)<input className={fieldClass} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
          </div>
          <Button onClick={() => {
            const cents = parseDollarsToCents(amount);
            if (!cents || !name.trim() || !date || date > asOf) return setMessage("Check the merchant, purchase date and final amount.");
            begin("Receipt · check tax and tip", [{ description: name.trim(), date, amount_cents: -cents }]);
          }}>Preview receipt</Button>
        </details>
        {undo?.after === state && <Button variant="quiet" onClick={() => save(undo, true)}>Undo last import ({undo.count})</Button>}
        <Button variant="quiet" onClick={() => exportActivity(state)}>Download activity CSV (unencrypted)</Button>
        <label className="flex gap-2 items-center min-h-11">
          <input type="checkbox" checked={learn} onChange={e => updateLearning(e.target.checked)} />
          Suggest categories from this plan’s past expenses
        </label>
        <p>Only the on/off choice is saved for this browser. Edit an expense category in activity to change future suggestions. Session rules take priority.</p>
        <p role="status">{preferenceWarning}</p>
        <Button variant="quiet" onClick={() => {
          rules.current.clear();
          updateLearning(false);
          setMessage("Session rules cleared and suggestions from past expenses turned off here. Recorded entries are unchanged.");
        }}>Reset merchant rules</Button>
      </>}
      {stage && <>
        <p>{stage.mapping} · {stage.rows.length} records</p>
        <p>Exclude activity already in your starting balance and transfers within your cash pool. A matching date and amount may be a duplicate. Check each selection. For bills already paid, update the bill separately without adding another debit.</p>
        <p>Match split deposits to the same scheduled payday. A match advances that schedule. An unmatched deposit leaves expected pay in the forecast.</p>
        <Button variant="quiet" onClick={() => setStage({ ...stage, rows: selectUnmatched(stage.rows) })}>
          Select unmatched entries without warnings
        </Button>
        {stage.rows.slice(page * 20, page * 20 + 20).map((row, n) => {
          const i = page * 20 + n;
          const kind = row.amount_cents > 0 ? "Income" : "Expense";
          return <fieldset key={i} className="min-w-0 rounded-xl border border-line p-3 space-y-2">
            <legend>Record {i + 1} · {row.date} · {formatMoney(row.amount_cents)}</legend>
            {needsClassification(row) ? <label>Review {row.description}
              <select className={fieldClass} value={row.kind ?? ""} onChange={e => {
                const selected = e.target.value === kind;
                patch(i, { selected, kind: selected ? kind : undefined, schedule: undefined, payday: undefined });
              }}>
                <option value="">Exclude from import</option>
                <option value={kind}>Add as {kind.toLowerCase()}</option>
              </select>
            </label> : <label className="flex gap-2 items-center min-h-11"><input type="checkbox" checked={row.selected}
              onChange={e => patch(i, { selected: e.target.checked })} />Add {row.description} as {kind.toLowerCase()}</label>}
            {row.possibleDuplicate && <strong>Possible duplicate in ledger</strong>}
            <p>{row.reason}</p>
            <label>Category<input className={fieldClass} maxLength={40} value={row.category} onChange={e => patch(i, { category: e.target.value })} /></label>
            {row.kind === "Expense" && !needsClassification(row) && <Button variant="quiet" disabled={!row.category.trim()} onClick={() => {
              const key = merchant(row.description);
              const previous = rules.current.get(key);
              if (previous && previous !== row.category.trim() &&
                  !window.confirm(`Replace the session category “${previous}” with “${row.category.trim()}” for this merchant?`)) return;
              rules.current.set(key, row.category.trim());
              setMessage("Rule saved for future previews while Money stays open.");
            }}>Remember category while Money stays open</Button>}
            {row.kind === "Income" && state.incomes.length > 0 && <>
              <label>Paycheck match<select className={fieldClass} value={row.schedule ?? ""} onChange={e => {
                const schedule = e.target.value === "" ? undefined : Number(e.target.value);
                patch(i, { schedule, payday: schedule === undefined ? undefined : state.incomes[schedule].next_payday });
              }}>
                <option value="">Unmatched</option>
                {state.incomes.map((income, j) => <option key={j} value={j}>{j + 1}. {income.name} · {income.next_payday} · {formatMoney(income.expected_amount ?? income.amount_cents)}</option>)}
              </select></label>
              {row.schedule !== undefined && <label>Payday to consume (advances past earlier dates)<input type="date" className={fieldClass} value={row.payday} onChange={e => patch(i, { payday: e.target.value })} /></label>}
            </>}
          </fieldset>;
        })}
        {page > 0 && <Button variant="quiet" onClick={() => setPage(page - 1)}>Previous records</Button>}
        {(page + 1) * 20 < stage.rows.length && <Button variant="quiet" onClick={() => setPage(page + 1)}>Next records</Button>}
        {typeof preview === "string" ? <p role="status">{preview}</p> : preview && <>
          {[...preview.paydays].map(([index, group]) => {
            const income = state.incomes[index];
            return <p key={index}>{income.name} · {group.date} received {formatMoney(group.total)} · difference {formatMoney(group.total - (income.expected_amount ?? income.amount_cents))} · next {group.next ?? "none"}</p>;
          })}
          <p role="status">Adding {preview.count} of {stage.rows.length} · net {formatMoney(preview.total)} · ledger total {formatMoney(preview.after.current_balance_cents)}</p>
          <p>Undo is available until the next edit or leaving Money. Export a backup in Advanced before a large import.</p>
          <Button onClick={() => save(preview)}>Confirm import</Button>
        </>}
        <Button variant="quiet" onClick={() => { setStage(undefined); setMessage(""); onDiscardDraft?.("import"); }}>Cancel preview</Button>
      </>}
      <p role="status">{busy ? "Working locally…" : message}</p>
      {patterns.length > 0 && <details>
        <summary className="cursor-pointer min-h-11">Possible repeating activity</summary>
        <p>Based on three similar entries. Check existing schedules before adding anything in Money or Bills.</p>
        {patterns.map(({ cadence, latest }, i) => <p key={i}>{latest.description} · possible {latest.type === "Income" ? "paycheck" : "bill or subscription"} about every {cadence} days · last {latest.date} {formatMoney(latest.amount_cents)}</p>)}
      </details>}
      <Reminders state={state} asOf={asOf} />
    </fieldset>
  </Panel>;
}
