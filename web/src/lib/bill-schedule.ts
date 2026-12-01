import { addDaysIso, addMonthsClamped, daysBetween } from "./dates";
import type { PaymentItem, PaymentRecurrence } from "./types";

export const billFrequencies: { value: PaymentRecurrence; label: string; snapshot23?: boolean }[] = [
  { value: "One-time", label: "Just once" },
  { value: "Weekly", label: "Every week" },
  { value: "Bi-weekly", label: "Every two weeks" },
  { value: "Semi-monthly", label: "Twice a month", snapshot23: true },
  { value: "Monthly", label: "Every month" },
  { value: "Bi-monthly", label: "Every 2 months", snapshot23: true },
  { value: "Quarterly", label: "Every 3 months", snapshot23: true },
  { value: "Semiannual", label: "Every 6 months", snapshot23: true },
  { value: "Annual", label: "Every year", snapshot23: true },
  { value: "Custom", label: "Custom", snapshot23: true },
];

const monthSteps: Partial<Record<PaymentRecurrence, number>> = {
  Monthly: 1, "Bi-monthly": 2, Quarterly: 3, Semiannual: 6, Annual: 12,
};

function monthsBetween(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + toMonth - fromMonth;
}

/** Old monthly plans can lack a start date. Use the first day on or after today. */
export function firstMonthlyBillDate(asOf: string, dueDay: number): string {
  const thisMonth = addMonthsClamped(asOf, 0, dueDay);
  return thisMonth >= asOf ? thisMonth : addMonthsClamped(asOf, 1, dueDay);
}

type Schedule = Pick<PaymentItem, "due_date" | "due_day" | "recurrence" | "interval_days">;

/** All scheduled dates in [from, until), retaining calendar and interval anchors. */
export function* billScheduleDates(schedule: Schedule, from: string, until: string): Generator<string> {
  const start = schedule.due_date ?? (schedule.recurrence === "Monthly" ? from : null);
  if (!start || start >= until || from >= until) return;
  const lower = start < from ? from : start;
  if (schedule.recurrence === "One-time") {
    if (start >= lower) yield start;
    return;
  }
  const anchorDay = schedule.due_day ?? Number(start.slice(-2));
  if (schedule.recurrence === "Semi-monthly") {
    for (let offset = 0; offset <= monthsBetween(lower, until); offset += 1) {
      const days = anchorDay < 15 ? [1, 15] : [15, 31];
      for (const day of days) {
        const date = addMonthsClamped(lower, offset, day);
        if (date >= lower && date < until) yield date;
      }
    }
    return;
  }
  const monthStep = monthSteps[schedule.recurrence];
  if (monthStep !== undefined) {
    if (!schedule.due_date && !schedule.due_day) return;
    const firstOffset = Math.max(0, Math.floor(monthsBetween(start, lower) / monthStep) * monthStep);
    const lastOffset = monthsBetween(start, until);
    for (let offset = firstOffset; offset <= lastOffset; offset += monthStep) {
      const date = addMonthsClamped(start, offset, anchorDay);
      if (date >= lower && date < until) yield date;
    }
    return;
  }
  const dayStep = schedule.recurrence === "Custom" ? schedule.interval_days
    : schedule.recurrence === "Weekly" ? 7 : 14;
  if (dayStep === undefined || !Number.isInteger(dayStep) || dayStep < 1) return;
  const firstOffset = Math.ceil(daysBetween(start, lower) / dayStep) * dayStep;
  const stopOffset = daysBetween(start, until);
  for (let offset = firstOffset; offset < stopOffset; offset += dayStep) {
    yield addDaysIso(start, offset);
  }
}

export function isBillScheduleDate(schedule: Schedule, date: string): boolean {
  return billScheduleDates(schedule, date, addDaysIso(date, 1)).next().value === date;
}
