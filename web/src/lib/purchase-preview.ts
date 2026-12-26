import { toSafeNumber } from "../contract/money";
import { purchaseSchedule, type Context } from "./planning";

/** In-memory only. Both columns use the same arrival assumption, including
 * when today's purchase comes before an unconfirmed paycheck due today. */
export function purchasePreview(context: Context, cents: number, late: boolean, horizonDays = 90) {
  const { opening, until, payday, delayedPayday, option } = purchaseSchedule(context, cents, horizonDays);
  const { asOf, reserve } = context;
  function preview(date: string | null, delay: boolean) {
    const path = option(date, delay);
    if (!path) return null;
    return {
      ...path.summary,
      margin: toSafeNumber(BigInt(path.summary.low) - BigInt(reserve)),
      rows: path.rows,
      purchaseIndex: path.purchaseIndex,
    };
  }
  const now = preview(asOf, late)!;
  const arrival = late ? delayedPayday : payday;
  return {
    asOf, until, opening, reserve, cents, payday, delayedPayday, now,
    wait: arrival === asOf ? now : preview(arrival, late),
    beforeLatePay: late && payday === asOf ? now : preview(payday, true),
  };
}

export type PurchasePreview = ReturnType<typeof purchasePreview>;
export type PurchaseOption = PurchasePreview["now"];

/** The deterministic example has no model. A real forecast must also support
 * spending today, even if the selected schedule alone would allow it. */
export function purchaseVerdict(plan: PurchasePreview, planningMargin: number | null | undefined) {
  const { now, wait } = plan;
  if (now.margin < 0) {
    if (!wait) return "short";
    return wait.margin < 0 ? "both-short" : "wait";
  }
  if (plan.payday === plan.asOf && wait === now) return "confirm";
  if (planningMargin === null || (planningMargin !== undefined && planningMargin < plan.cents)) return "review";
  return "fits";
}

/** Align by the insertion points, not by names, dates or amounts. Both paths
 * contain precisely the same other events. Carry forward the engine's last
 * balance when the purchase only happens in the opposite column. */
export function comparisonRows({ opening, asOf, now, wait }: PurchasePreview) {
  const rows = [{ name: "Starting cash", date: asOf, today: opening, later: wait ? opening : null }];
  let i = 0, j = 0;
  while (i < now.rows.length || (wait && j < wait.rows.length)) {
    const buy = i === now.purchaseIndex;
    const defer = j === wait?.purchaseIndex;
    const event = defer ? wait!.rows[j] : now.rows[i];
    if (!defer || buy) i++;
    if (wait && (!buy || defer)) j++;
    rows.push({
      name: buy && defer ? "Purchase" : buy ? "Purchase today" : defer ? "Purchase after pay" : event.name,
      date: event.date,
      today: now.rows[i - 1]?.balance_after_cents ?? opening,
      later: wait ? wait.rows[j - 1]?.balance_after_cents ?? opening : null,
    });
  }
  return rows;
}
