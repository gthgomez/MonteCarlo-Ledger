import { isIsoDate } from "./dates";
import { parseDollarsToCents } from "./ledger-edits";
import { formatDollarsInput } from "./money-format";
import type { TransactionItem } from "./types";

export interface Line { date: string; description: string; amount_cents: number; sourceKind?: string }
export const MAX_BYTES = 1_000_000;

export function decodeStatement(bytes: ArrayBuffer, encoding: string) {
  if (bytes.byteLength > MAX_BYTES) throw Error("Use a file under 1 MB.");
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

// Strict quoting, including doubled quotes and embedded newlines. A malformed
// record must abort the preview, never shift columns or skip a transaction.
function records(text: string, separator: string) {
  const rows: string[][] = [];
  let row: string[] = [], value = "", quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? "\n";
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === separator || c === "\n" || c === "\r") {
      if (c === separator || row.length || value || closed) row.push(value.trim());
      value = "";
      closed = false;
      if (c !== separator && row.length) { rows.push(row); row = []; }
      if (row.length > 80 || rows.length > 1001) throw Error("Split into files of up to 1,000 rows and 80 columns.");
    } else if (closed || (c === '"' && value)) throw Error("Check quotes in this CSV.");
    else if (c === '"') quoted = true;
    else value += c;
  }
  if (quoted) throw Error("Unclosed quote.");
  return rows;
}

function cents(value: string, comma: boolean) {
  let raw = value.replace(/^\((.+)\)$/, "-$1").replace(/^([+-]?)\$\s*/, "$1");
  if (comma) raw = raw.replace(/[.,]/g, c => c === "." ? "," : ".");
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return null;
  return parseDollarsToCents(raw.replace(/^\+|,/g, ""), { allowNegative: true });
}

export function statement(text: string, order: "ISO" | "MDY" | "DMY", comma: boolean) {
  if (text.length > MAX_BYTES || text.includes("\0")) throw Error("Check encoding and file size.");
  const source = text.replace(/^\uFEFF/, "").trimStart();
  const header = source.split(/[\r\n]/, 1)[0];
  const delimiters = [",", ";", "\t", "|"].filter(c => header.includes(c));
  if (delimiters.length !== 1) throw Error("Use one separator in the header (comma, semicolon, tab or pipe).");
  const [columns, ...rows] = records(source, delimiters[0]);
  function find(pattern: RegExp) {
    const matches = columns.flatMap((name, i) => pattern.test(name) ? [i] : []);
    if (matches.length > 1) throw Error("Ambiguous columns. Keep one column per field.");
    return matches[0] ?? -1;
  }
  const day = find(/^(?:(?:transaction|posting|posted) )?date$/i);
  const note = find(/^(?:description|merchant|payee|memo|details|narrative)$/i);
  const amount = find(/^(?:amount|transaction amount|signed amount)$/i);
  const debit = find(/^(?:debit|withdrawal|money out)$/i);
  const credit = find(/^(?:credit|deposit|money in)$/i);
  const kind = find(/^(?:kind|type|transaction type)$/i);
  const status = find(/^(?:status|state)$/i);
  if (!rows.length || day < 0 || note < 0 || (amount >= 0 ? debit >= 0 || credit >= 0 : debit < 0 || credit < 0))
    throw Error("Include Date, Description and either Amount or both Debit and Credit. Include at least one row.");
  const mapping = `Date ← ${columns[day]} · Note ← ${columns[note]} · ` +
    (amount >= 0 ? `Signed dollars ← ${columns[amount]}` : `Out ← ${columns[debit]} · In ← ${columns[credit]}`);
  const lines = rows.map((row, i) => {
    const error = Error(`Check record ${i + 1} for a posted status, date, description and one nonzero dollar amount.`);
    if (row.length !== columns.length || !row[note] || row[note].length > 500 ||
        (status >= 0 && !/^(posted|cleared|completed|settled)$/i.test(row[status]))) throw error;
    let date = row[day];
    const match = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(date);
    if (match && order !== "ISO") {
      const [, a, b, y] = match;
      const [m, d] = order === "MDY" ? [a, b] : [b, a];
      date = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }
    if (!isIsoDate(date)) throw error;
    let value;
    if (amount >= 0) value = cents(row[amount], comma);
    else {
      const out = cents(row[debit] || "0", comma), incoming = cents(row[credit] || "0", comma);
      if (out === null || incoming === null || out < 0 || incoming < 0 || (out && incoming)) throw error;
      value = incoming - out;
    }
    if (!value) throw error;
    return { date, description: row[note], amount_cents: value, ...(kind >= 0 ? { sourceKind: row[kind] } : {}) };
  });
  return { mapping, lines };
}

function cell(text: string) {
  const guarded = /^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/u.test(text) ? "'" + text : text;
  return '"' + guarded.replace(/"/g, '""') + '"';
}

export function activityCsv(rows: TransactionItem[]) {
  return ["Date,Description,Amount,Category,Kind", ...rows.map(row =>
    [cell(row.date), cell(row.description ?? ""), formatDollarsInput(row.amount_cents), cell(row.category ?? ""), cell(row.type)].join(",")
  )].join("\r\n");
}

export function receiptTotal(text: string): string {
  const totals = text.split(/[\r\n]/).flatMap(line => {
    const match = /^\s*(?:(?:grand |final )?total|amount paid)\s*:?\s*(\$?[\d,.]+)\s*$/i.exec(line);
    return match ? [cents(match[1], false)] : [];
  });
  return totals.length === 1 && totals[0] && totals[0] > 0 ? formatDollarsInput(totals[0]) : "";
}
