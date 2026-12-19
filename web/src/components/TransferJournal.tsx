"use client";

import { useEffect, useRef, useState } from "react";
import { formatDollarsInput, formatMoney } from "@/lib/money-format";
import { LEDGER_STORAGE_KEY, TRANSFER_STORAGE_KEY } from "@/lib/persistence";
import { encodeTransfers, previewTransfers, readTransfers, saveTransfers, transfer, type Transfer } from "@/lib/transfers";
import { Button, fieldClass, GlassSurface } from "./ui";

function download(entries: Transfer[]) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([encodeTransfers(entries)!], { type: "application/json" }));
  link.download = "local-transfers.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function TransferRows({ rows, label, render }: {
  rows: Transfer[];
  label: string;
  render: (row: Transfer, index: number) => React.ReactNode;
}) {
  const [page, setPage] = useState(0);
  const size = 20;
  const last = Math.max(0, Math.ceil(rows.length / size) - 1);
  const offset = Math.min(page, last) * size;
  return <>
    <ul aria-label={label} className="divide-y divide-line break-words">
      {rows.slice(offset, offset + size).map((row, index) => render(row, offset + index))}
    </ul>
    {last > 0 && <div className="flex flex-wrap items-center gap-2">
      <Button variant="quiet" disabled={!offset} onClick={() => setPage(offset / size - 1)}>Previous transfers</Button>
      <span role="status">Page {offset / size + 1} of {last + 1}</span>
      <Button variant="quiet" disabled={page >= last} onClick={() => setPage(page + 1)}>Next transfers</Button>
    </div>}
  </>;
}

export function TransferJournal({ ledger, asOf }: { ledger: string; asOf: string }) {
  const [history, setHistory] = useState<{ raw: string | null; entries: Transfer[] }>();
  const [preview, setPreview] = useState<Transfer[]>();
  const [undo, setUndo] = useState<Transfer[]>();
  const [editing, setEditing] = useState<number>();
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    setPreview(undefined);
    function invalidate() {
      setPreview(undefined);
      setHistory(undefined);
      setUndo(undefined);
      setEditing(undefined);
      setMessage("Transfer records are unavailable or changed in another tab. Reload before editing.");
    }
    try {
      if (localStorage.getItem(LEDGER_STORAGE_KEY) !== ledger) invalidate();
      else {
        const raw = localStorage.getItem(TRANSFER_STORAGE_KEY);
        setHistory({ raw, entries: readTransfers(raw) });
      }
    } catch { invalidate(); }
    function check(e: StorageEvent) {
      if (e.key === null || e.key === LEDGER_STORAGE_KEY || e.key === TRANSFER_STORAGE_KEY) invalidate();
    }
    window.addEventListener("storage", check);
    return () => {
      window.removeEventListener("storage", check);
      pending.current?.abort();
    };
  }, [ledger]);

  async function write(entries: Transfer[], reverse = false) {
    if (!history || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    try {
      await saveTransfers(ledger, history.raw, entries, controller.signal);
      if (controller.signal.aborted) return;
      setPreview(undefined);
      setUndo(reverse ? undefined : history.entries);
      setHistory({ raw: encodeTransfers(entries), entries });
      setEditing(undefined);
      setMessage(reverse ? "Transfer change undone." : "Transfer history saved locally. Cash is unchanged.");
      form.current?.reset();
    } catch (error) {
      if (!controller.signal.aborted) setMessage((error as Error).message);
    } finally {
      pending.current = null;
      setSaving(false);
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!history || pending.current) return;
    const data = new FormData(event.currentTarget);
    try {
      const entry = transfer(String(data.get("from")), String(data.get("to")), String(data.get("date")), String(data.get("amount")), asOf);
      const duplicate = history.entries.some((row, i) => i !== editing && row.date === entry.date &&
        row.cents === entry.cents && row.from === entry.from && row.to === entry.to);
      if (duplicate && !window.confirm("A matching transfer already exists. Record a separate transfer?")) return;
      const entries = history.entries.slice();
      if (editing === undefined) entries.unshift(entry);
      else entries[editing] = entry;
      void write(entries);
    } catch (error) { setMessage((error as Error).message); }
  }

  const current = editing === undefined ? undefined : history?.entries[editing];
  return <GlassSurface tier="standard">
    <details>
      <summary className="cursor-pointer py-3 font-semibold">Transfers between my accounts</summary>
      <p>Use this only when both accounts are included in your cash total. Transfers leave cash, income, spending and forecasts unchanged. Record fees separately as expenses.</p>
      <p className="my-3 text-sm text-muted">Stored unencrypted in this browser only. Replacing or resetting the ledger clears this list. Export it separately before a restore. Use nicknames, never account numbers.</p>
      {history && <fieldset disabled={saving} className="min-w-0 space-y-3">
        {!history.entries.length && <div className="space-y-2">
          <label className="block">Restore a transfer file into this empty list
            <input type="file" accept=".json" className={fieldClass} onChange={async event => {
              const input = event.currentTarget;
              const file = input.files?.[0];
              input.value = "";
              setPreview(undefined);
              setMessage("");
              if (!file) return;
              input.disabled = true;
              try {
                if (file.size > 10 * 1024 * 1024) throw Error();
                const rows = previewTransfers(await file.text(), asOf);
                if (input.isConnected && localStorage.getItem(LEDGER_STORAGE_KEY) === ledger) setPreview(rows);
              } catch {
                setMessage("Use an exported transfer file up to 10 MB with dates through today. Nothing was restored.");
              } finally { input.disabled = false; }
            }}/>
          </label>
          {preview && <div className="space-y-2">
            <p>Check that these {preview.length} transfers belong to this plan. Repeated entries are kept. Cash will stay unchanged.</p>
            <TransferRows rows={preview} label="Transfers to restore" render={(row,i)=>
              <li key={i}>{row.date} · {row.from} → {row.to} · {formatMoney(row.cents)}</li>} />
            <Button onClick={()=>write(preview)}>Restore listed transfers</Button>
            <Button variant="quiet" onClick={()=>setPreview(undefined)}>Discard transfer preview</Button>
          </div>}
        </div>}
        <form ref={form} key={editing ?? "new"} className="grid gap-3 sm:grid-cols-2" onSubmit={submit} autoComplete="off">
          <label>From account<input className={fieldClass} name="from" autoFocus={current !== undefined} maxLength={40} required defaultValue={current?.from} /></label>
          <label>To account<input className={fieldClass} name="to" maxLength={40} required defaultValue={current?.to} /></label>
          <label>Transferred ($)<input className={fieldClass} name="amount" inputMode="decimal" required defaultValue={current && formatDollarsInput(current.cents)} /></label>
          <label>Transfer date<input className={fieldClass} name="date" type="date" required max={asOf} defaultValue={current?.date ?? asOf} /></label>
          <Button type="submit">{current ? "Save transfer edit" : "Record transfer"}</Button>
          <Button type="button" variant="quiet" onClick={() => { setEditing(undefined); setMessage(""); form.current?.reset(); }}>Cancel transfer</Button>
        </form>
        <div className="flex flex-wrap gap-2">
          {undo && !current && <Button variant="quiet" onClick={() => write(undo, true)}>Undo last transfer change</Button>}
          {history.entries.length > 0 && <Button variant="quiet" onClick={() => download(history.entries)}>Export transfers (unencrypted JSON)</Button>}
        </div>
        <TransferRows rows={history.entries} label="Saved transfers" render={(row, i) => <li key={i} className="py-2 break-words">
            <p>{row.from} → {row.to} · {formatMoney(row.cents)} · {row.date}</p>
            <Button variant="quiet" disabled={!!current} onClick={() => {
              setEditing(i);
              setMessage("");
            }}>Edit transfer {i + 1}</Button>
            <Button variant="quiet" disabled={!!current} onClick={() => {
              if (window.confirm("Remove this transfer from local history?")) void write(history.entries.filter((_, index) => index !== i));
            }}>Remove transfer {i + 1}</Button>
          </li>} />
      </fieldset>}
      <p role="status">{saving ? "Saving transfer…" : message}</p>
    </details>
  </GlassSurface>;
}
