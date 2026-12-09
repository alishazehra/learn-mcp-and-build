import { z } from "zod";

/**
 * Plain-language reporting periods. The model chooses a name and the server
 * turns it into UTC boundaries, so the same request always covers the same
 * dates and two people asking for "last month" see the same range.
 */
export const periodNames = [
  "this_month",
  "last_month",
  "last_quarter",
  "last_6_months",
  "year_to_date",
  "last_12_months",
  "last_30_days",
] as const;

export type PeriodName = (typeof periodNames)[number];

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export const periodFields = {
  period: z.enum(periodNames).optional()
    .describe("Named period such as this_month, last_month, last_quarter, year_to_date or last_12_months."),
  month: z.string().regex(monthPattern, "month must look like 2026-07").optional()
    .describe("One calendar month in YYYY-MM form."),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
} as const;

export type PeriodInput = {
  period?: PeriodName;
  month?: string;
  from?: string;
  to?: string;
};

export type ResolvedPeriod = { from?: string; to?: string; label: string; key: string };

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function startOfMonth(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex, 1));
}

/** Inclusive last millisecond of a calendar month. */
function endOfMonth(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex + 1, 1) - 1);
}

function monthLabel(date: Date): string {
  return `${monthNames[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function rangeLabel(start: Date, end: Date): string {
  return start.getUTCFullYear() === end.getUTCFullYear()
    ? `${monthNames[start.getUTCMonth()]}-${monthNames[end.getUTCMonth()]} ${end.getUTCFullYear()}`
    : `${monthLabel(start)} to ${monthLabel(end)}`;
}

/** Returns a message when the period selector is ambiguous, or null when it is fine. */
export function periodInputError(input: PeriodInput): string | null {
  const hasFrom = input.from !== undefined;
  const hasTo = input.to !== undefined;
  if (hasFrom && hasTo && Date.parse(input.from!) > Date.parse(input.to!)) {
    return "from must be earlier than or equal to to.";
  }
  const custom = hasFrom || hasTo;
  const forms = [input.period !== undefined, input.month !== undefined, custom].filter(Boolean).length;
  if (forms > 1) return "Use only one of period, month, or from and to.";
  return null;
}

/** Zod refinement used by every tool that accepts a period. */
export function refinePeriodInput(input: PeriodInput, ctx: z.RefinementCtx): void {
  const error = periodInputError(input);
  if (error) ctx.addIssue({ code: "custom", message: error, path: ["period"] });
}

/**
 * Turns a period selector into inclusive UTC boundaries and a display label.
 * Returns undefined when no selector is supplied, which means "all recorded
 * orders" for the calling tool.
 */
export function resolvePeriod(input: PeriodInput, now: Date = new Date()): ResolvedPeriod | undefined {
  if (periodInputError(input)) return undefined;
  const year = now.getUTCFullYear();
  const monthIndex = now.getUTCMonth();
  const iso = (date: Date) => date.toISOString();

  if (input.from || input.to) {
    return { ...(input.from ? { from: input.from } : {}), ...(input.to ? { to: input.to } : {}), label: "Selected period", key: "custom" };
  }

  if (input.month) {
    const [inputYear, inputMonth] = input.month.split("-").map(Number);
    const start = startOfMonth(inputYear!, inputMonth! - 1);
    return { from: iso(start), to: iso(endOfMonth(inputYear!, inputMonth! - 1)), label: monthLabel(start), key: "month" };
  }

  switch (input.period) {
    case "this_month":
      return {
        from: iso(startOfMonth(year, monthIndex)),
        to: iso(now),
        label: `This month (${monthLabel(now)})`,
        key: "this_month",
      };
    case "last_month": {
      const start = startOfMonth(year, monthIndex - 1);
      return { from: iso(start), to: iso(endOfMonth(year, monthIndex - 1)), label: `Last month (${monthLabel(start)})`, key: "last_month" };
    }
    case "last_quarter": {
      const quarterStart = Math.floor(monthIndex / 3) * 3;
      const start = startOfMonth(year, quarterStart - 3);
      const end = new Date(startOfMonth(year, quarterStart).getTime() - 1);
      return { from: iso(start), to: iso(end), label: `Last quarter (${rangeLabel(start, end)})`, key: "last_quarter" };
    }
    case "last_6_months": {
      const start = startOfMonth(year, monthIndex - 5);
      return { from: iso(start), to: iso(now), label: `Last 6 months (${rangeLabel(start, now)})`, key: "last_6_months" };
    }
    case "year_to_date": {
      const start = startOfMonth(year, 0);
      return { from: iso(start), to: iso(now), label: `Year to date (${rangeLabel(start, now)})`, key: "year_to_date" };
    }
    case "last_12_months": {
      const start = startOfMonth(year, monthIndex - 11);
      return { from: iso(start), to: iso(now), label: `Last 12 months (${rangeLabel(start, now)})`, key: "last_12_months" };
    }
    case "last_30_days": {
      const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      return { from: iso(start), to: iso(now), label: "Last 30 days", key: "last_30_days" };
    }
    default:
      return undefined;
  }
}

/** Short label for a YYYY-MM or YYYY-MM-DD month string, used by chart points. */
export function monthPointLabel(month: string): string {
  const key = month.slice(0, 7);
  const match = monthPattern.exec(key);
  if (!match) return month;
  const [year, index] = key.split("-").map(Number);
  return `${monthNames[index! - 1]} ${year}`;
}
