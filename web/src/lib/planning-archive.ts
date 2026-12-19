import type { KeyValueStorage } from "./budget-targets";
import { isIsoDate } from "./dates";
import { validateReview, type Comparison, type Context, type Review } from "./planning";

export type Snapshot = { name: string; comparison: Comparison; jobLabel: string };
export type Archive = { saved: Snapshot[]; review: Review | null };
export const PLANNING_ARCHIVE_KEY = "montecarlo_demo_planning_v1";

function validSnapshot({ name, comparison: c, jobLabel }: Snapshot) {
  const s = c.stress;
  return (
    typeof name === "string" &&
    name.trim() &&
    name.length <= 64 &&
    typeof jobLabel === "string" &&
    typeof c.revision === "string" &&
    isIsoDate(c.asOf) &&
    isIsoDate(c.until) &&
    [
      c.opening,
      c.reserve,
      s.days,
      s.upfront,
      s.monthly,
      s.months,
      s.final,
      s.unexpected,
      s.goalMonthly,
      s.cutPercent,
      s.delayDays,
    ].every(Number.isSafeInteger) &&
    (s.recovery === null || isIsoDate(s.recovery)) &&
    Array.isArray(c.choices) &&
    c.choices.length === 3 &&
    c.choices.every((item) => isIsoDate(item.start) && typeof item.truncated === "boolean") &&
    [c.baseline, c.shocksOnly, ...c.choices].every(
      (item) =>
        isIsoDate(item.date) &&
        typeof item.cause === "string" &&
        Number.isSafeInteger(item.low) &&
        Number.isSafeInteger(item.end) &&
        [item.belowReserve, item.exhausted].every((date) => date === null || isIsoDate(date)),
    )
  );
}

export function readArchive(raw: string | null): Archive {
  if (raw === null) return { saved: [], review: null };
  if (raw.length > 500_000) throw new Error("Storage limit reached.");
  const value: Archive = JSON.parse(raw);
  if (!Array.isArray(value.saved) || value.saved.length > 20 || !value.saved.every(validSnapshot)) {
    throw new Error("Check saved comparisons.");
  }
  const r = value.review;
  if (r !== null) {
    if (
      !isIsoDate(r.date) ||
      !Number.isSafeInteger(r.end) ||
      !Array.isArray(r.lines) ||
      !r.lines.every((line) => typeof line.label === "string" && Number.isSafeInteger(line.amount))
    ) {
      throw new Error("Check saved review.");
    }
    validateReview(r);
  }
  return value;
}

export function loadArchive(store: KeyValueStorage) {
  const raw = store.getItem(PLANNING_ARCHIVE_KEY);
  return { raw, value: readArchive(raw) };
}

export function writeArchive(store: KeyValueStorage, previous: string | null, archive: Archive) {
  const raw = JSON.stringify(archive);
  const value = readArchive(raw);
  if (store.getItem(PLANNING_ARCHIVE_KEY) !== previous)
    throw new Error("Saved comparisons changed. Reload before editing.");
  store.setItem(PLANNING_ARCHIVE_KEY, raw);
  return { raw, value };
}

export function stale(context: Context, snapshot: Snapshot) {
  const c = snapshot.comparison;
  return c.asOf !== context.asOf || c.reserve !== context.reserve || c.revision !== context.state.updated_at;
}
