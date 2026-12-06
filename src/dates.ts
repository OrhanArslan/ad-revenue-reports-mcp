/** Date helpers. All dates are YYYY-MM-DD strings in the account's reporting time zone. */

const DAY_MS = 86_400_000;

export const PERIODS = ["today", "yesterday", "last_7_days", "last_30_days", "this_month", "last_month"] as const;
export type Period = (typeof PERIODS)[number];
export interface DateRange { start: string; end: string }

export const PERIOD_HELP =
  "Preset period in the account's time zone: today, yesterday, last_7_days (the 7 complete days before today), " +
  "last_30_days (30 complete days before today), this_month (1st of the month until today), last_month (the previous calendar month).";

function utc(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

export function addDays(date: string, days: number): string {
  return new Date(utc(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now)
      .map(part => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function resolvePeriod(period: Period, timeZone: string, now: Date = new Date()): DateRange {
  const today = todayIn(timeZone, now);
  switch (period) {
    case "today":
      return { start: today, end: today };
    case "yesterday": {
      const day = addDays(today, -1);
      return { start: day, end: day };
    }
    case "last_7_days":
      return { start: addDays(today, -7), end: addDays(today, -1) };
    case "last_30_days":
      return { start: addDays(today, -30), end: addDays(today, -1) };
    case "this_month":
      return { start: `${today.slice(0, 8)}01`, end: today };
    case "last_month": {
      const end = addDays(`${today.slice(0, 8)}01`, -1);
      return { start: `${end.slice(0, 8)}01`, end };
    }
  }
}

/** Resolves either a preset period or explicit dates; throws a message the model can act on. */
export function resolveRange(
  input: { period?: Period; start_date?: string; end_date?: string },
  timeZone: string
): DateRange {
  if (input.period) {
    if (input.start_date || input.end_date) {
      throw new Error("Pass either 'period' or 'start_date'/'end_date', not both.");
    }
    return resolvePeriod(input.period, timeZone);
  }
  if (!input.start_date || !input.end_date) {
    throw new Error("Provide 'period' (e.g. 'last_7_days') or both 'start_date' and 'end_date' (YYYY-MM-DD).");
  }
  if (input.start_date > input.end_date) {
    throw new Error(`start_date (${input.start_date}) must not be after end_date (${input.end_date}).`);
  }
  return { start: input.start_date, end: input.end_date };
}

/** The range of equal length that ends the day before `range` starts. */
export function previousRange(range: DateRange): DateRange {
  const length = Math.round((utc(range.end) - utc(range.start)) / DAY_MS) + 1;
  return { start: addDays(range.start, -length), end: addDays(range.start, -1) };
}
