import { deriveVaultKeys, encryptVault, decryptVault } from "./crypto";
import { isIsoDate, addDaysIso, addMonthsClamped } from "./dates";
import { purchaseChoices, validateReview, type Review } from "./planning";

const format = "MonteCarlo.Decisions.1";
export const maxFileBytes = 1_000_000;
export type Choice = ReturnType<typeof purchaseChoices>;
export type SavedChoice = { name: string; result: Choice };
export type Decisions = { saved: SavedChoice[]; review: Review | null };

function onlyFields(value: object, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw Error("Unexpected comparison data.");
}

// The user explicitly opens a separate encrypted file, never a browser-global
// profile. The file contains observations, not editable ledger or access state.
function validate(book: Decisions): Decisions {
  const integer = Number.isSafeInteger;
  const day = (s: string) => typeof s === "string" && isIsoDate(s);
  onlyFields(book, ["saved", "review"]);
  if (!Array.isArray(book.saved) || book.saved.length > 20) throw Error("Check saved choices.");
  for (const entry of book.saved) {
    onlyFields(entry, ["name", "result"]);
    const { name, result: r } = entry;
    onlyFields(r, ["asOf", "until", "cents", "reserve", "revision", "now", "after",
      "nextMonth", "beforeLatePay", "waitForLatePay", "pendingWeek"]);
    if (typeof name !== "string" || !name.trim() || name.length > 64 ||
        !day(r.asOf) || !day(r.until) || r.until !== addDaysIso(r.asOf, 89) ||
        typeof r.revision !== "string" || !r.revision.trim() || !integer(r.cents) || r.cents < 1 ||
        !integer(r.reserve) || r.reserve < 0 || !r.now || !r.nextMonth ||
        (r.after === null) !== (r.beforeLatePay === null)) throw Error("Invalid comparison.");
    const within = (s: string) => day(s) && s >= r.asOf && s <= r.until;
    for (const row of [r.pendingWeek, r.now, r.after, r.nextMonth, r.beforeLatePay, r.waitForLatePay]) {
      if (row === null) continue;
      onlyFields(row, ["start", "date", "low", "end", "cause", "belowReserve", "exhausted"]);
      const crossing = (date: string | null) => date !== null && within(date) && date <= row.date;
      if (!within(row.start) || !within(row.date) || !integer(row.low) || !integer(row.end)
        || typeof row.cause !== "string" || row.low > row.end ||
        (row.low < r.reserve ? !crossing(row.belowReserve) : row.belowReserve !== null) ||
        (row.low <= 0 ? !crossing(row.exhausted) : row.exhausted !== null)) throw Error("Invalid row.");
    }
    // The same purchase changes timing only. All on-time alternatives must
    // end alike. Delayed pay can leave the window, in which case waiting
    // for it is unavailable and buying on the scheduled date loses income.
    const delayed = r.after && addDaysIso(r.after.start, 3);
    const wait = delayed && within(delayed) ? delayed : null;
    const week = addDaysIso(r.asOf, 6);
    if (r.pendingWeek === undefined || (!!r.pendingWeek !== !!(r.after && r.after.start <= week)) ||
        (r.pendingWeek && (r.pendingWeek.start !== r.asOf || r.pendingWeek.date > week)) ||
        r.now.start !== r.asOf || r.nextMonth.start !== addMonthsClamped(r.asOf, 1) ||
        r.now.end !== r.nextMonth.end || r.after?.start !== r.beforeLatePay?.start ||
        (r.waitForLatePay?.start ?? null) !== wait ||
        (r.after && r.after.end !== r.now.end) ||
        (r.waitForLatePay && r.waitForLatePay.end !== r.now.end) ||
        (r.beforeLatePay && (wait ? r.beforeLatePay.end !== r.now.end : r.beforeLatePay.end >= r.now.end))) {
      throw Error("Inconsistent comparison.");
    }
  }
  if (book.review !== null) {
    onlyFields(book.review, ["date", "lines", "end", "goalAnchor", "goalMonthly"]);
    if (!Array.isArray(book.review.lines) || typeof book.review.date !== "string" ||
        (book.review.goalAnchor !== undefined && typeof book.review.goalAnchor !== "string"))
      throw Error("Invalid review.");
    for (const line of book.review.lines) {
      onlyFields(line, ["label", "amount"]);
      if (typeof line.label !== "string") throw Error("Invalid review line.");
    }
    validateReview(book.review);
  }
  return book;
}

export async function exportDecisions(book: Decisions, password: string) {
  if (password.trim().length < 14) throw Error("Use at least 14 characters.");
  const plaintext = JSON.stringify({ format, book: validate(book) });
  const { saltB64, encKey } = await deriveVaultKeys(password);
  const file = JSON.stringify({ format, saltB64, ...await encryptVault(plaintext, encKey) });
  if (file.length > maxFileBytes) throw Error("File too large.");
  return file;
}

export async function importDecisions(file: string, password: string): Promise<Decisions> {
  try {
    if (file.length > maxFileBytes) throw Error();
    const data = JSON.parse(file);
    onlyFields(data, ["format", "saltB64", "nonce_b64", "ciphertext_b64"]);
    if (data.format !== format || typeof data.saltB64 !== "string" || atob(data.saltB64).length !== 16
       || typeof data.nonce_b64 !== "string" || atob(data.nonce_b64).length !== 12
       || typeof data.ciphertext_b64 !== "string") throw Error();
    const { encKey } = await deriveVaultKeys(password, data.saltB64);
    const decoded = JSON.parse(await decryptVault(data.ciphertext_b64, data.nonce_b64, encKey));
    onlyFields(decoded, ["format", "book"]);
    if (decoded.format !== format) throw Error();
    return validate(decoded.book);
  } catch {
    throw Error("Cannot open this comparison file. Check the file and password.");
  }
}
