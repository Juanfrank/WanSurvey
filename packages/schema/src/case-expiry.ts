import { z } from 'zod';
import { must } from './must.js';
import { zonedParts, zonedToUtc } from './time.js';

/**
 * When a case's deadline is counted from:
 * - `assigned`: its assignment (reassigning starts the period again);
 * - `added`: when it entered the project (created or imported); reassigning does not;
 * - `date`: a date of the project (`fromDate`, `fromTime`), the same for every case;
 * - `deadline`: no period: every case is due at that date (and time, or the end of that day).
 */
export const CASE_EXPIRY_FROM = ['assigned', 'added', 'date', 'deadline'] as const;
export type CaseExpiryFrom = (typeof CASE_EXPIRY_FROM)[number];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The most days a period may last (ten years), and the most hours. */
export const CASE_EXPIRY_MAX_DAYS = 3650;
export const CASE_EXPIRY_MAX_HOURS = 87_600;

/**
 * A project's case deadline (decision C15 in docs/decisions.md has the examples):
 * `amount` hours or days from `from`, counting calendar days or business days (Monday to
 * Friday, minus the project's `holidays`), due at the same time of day (`exactTime`) or at the
 * end of the last day. All in the project's time zone.
 */
export const CaseExpiry = z
  .object({
    from: z.enum(CASE_EXPIRY_FROM).default('assigned'),
    /** For `date` and `deadline`: the project-local day. */
    fromDate: z.iso.date().nullable().default(null),
    /** And its time (HH:mm); none: the start of the day (`date`) or its end (`deadline`). */
    fromTime: z.string().regex(HHMM).nullable().default(null),
    amount: z.number().int().min(0).max(CASE_EXPIRY_MAX_HOURS).default(2),
    unit: z.enum(['hours', 'days']).default('days'),
    /** Business days skip Saturdays, Sundays and the holidays; with hours, so do their hours. */
    dayKind: z.enum(['calendar', 'business']).default('calendar'),
    holidays: z.array(z.iso.date()).max(366).default([]),
    /** Days only: due at the starting time of day (true) or at 23:59:59 of the last day. */
    exactTime: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if ((v.from === 'date' || v.from === 'deadline') && !v.fromDate)
      ctx.addIssue({ code: 'custom', path: ['fromDate'], message: 'Choose the date' });
    if (v.from !== 'deadline' && v.amount < 1)
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'At least 1' });
    if (v.unit === 'days' && v.amount > CASE_EXPIRY_MAX_DAYS)
      ctx.addIssue({
        code: 'custom',
        path: ['amount'],
        message: `At most ${CASE_EXPIRY_MAX_DAYS} days`,
      });
  });
export type CaseExpiry = z.infer<typeof CaseExpiry>;

/** The fields of the fieldwork settings a deadline is read from. */
export interface CaseExpirySource {
  caseExpiry?: CaseExpiry | null;
  caseExpiryDays?: number | null;
  caseExpiryHours?: number | null;
}

const base = (v: Partial<CaseExpiry>): CaseExpiry => ({
  from: 'assigned',
  fromDate: null,
  fromTime: null,
  amount: 2,
  unit: 'days',
  dayKind: 'calendar',
  holidays: [],
  exactTime: true,
  ...v,
});

/**
 * The project's deadline, or null when cases do not expire. Projects set up before
 * `caseExpiry` keep theirs: `caseExpiryHours` (or else `caseExpiryDays`, as 24-hour days)
 * from the assignment, exactly as before.
 */
export function caseExpiryOf(f: CaseExpirySource): CaseExpiry | null {
  if (f.caseExpiry) return f.caseExpiry;
  if (f.caseExpiryHours) return base({ amount: f.caseExpiryHours, unit: 'hours' });
  if (f.caseExpiryDays) return base({ amount: f.caseExpiryDays * 24, unit: 'hours' });
  return null;
}

// ─── Local days ─────────────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` in `tz` at `at`. */
export function localDate(at: Date, tz: string): string {
  const p = zonedParts(at, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The day `n` days after `day` (both `YYYY-MM-DD`). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = Date.UTC(
    must(y, `the year of ${day}`),
    must(m, `the month of ${day}`) - 1,
    must(d, `the day of ${day}`) + n,
  );
  return new Date(date).toISOString().slice(0, 10);
}

/** 0 Sunday … 6 Saturday. */
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** The first instant of a local day (its 00:00, or the first minute that exists). */
const dayStart = (day: string, tz: string) => zonedToUtc(`${day}T00:00`, tz).getTime();

/** The instant the next local day starts: the "24:00" of `day`. */
function dayEnd(day: string, tz: string, after: number): number {
  const next = dayStart(addDays(day, 1), tz);
  // A zone whose midnight is skipped could land before `after`: an hour later is safe.
  return next > after ? next : after + 3_600_000;
}

/** Whether a day counts: every day for calendar days; Monday to Friday minus holidays else. */
export function countsAsDay(
  day: string,
  rule: Pick<CaseExpiry, 'dayKind' | 'holidays'>,
  holidays?: Set<string>,
): boolean {
  if (rule.dayKind === 'calendar') return true;
  const w = weekday(day);
  return w !== 0 && w !== 6 && !(holidays ?? new Set(rule.holidays)).has(day);
}

/** The `n`th counting day after `day` (`day` itself when `n` is 0). */
function nthDayAfter(day: string, n: number, counts: (d: string) => boolean): string {
  let d = day;
  // Every week has five weekdays and holidays are at most 366: the loop ends.
  for (let k = 0; k < n;) {
    d = addDays(d, 1);
    if (counts(d)) k++;
  }
  return d;
}

/**
 * `start` plus the period (`amount` `unit`) in `tz`:
 * - hours, calendar: that many hours (real ones, also across a change of clock);
 * - hours, business: only the hours of business days count (Friday 18:00 + 12 business hours:
 *   6 on Friday, none at the weekend, Monday 06:00);
 * - days: the same time of day that many days later on the wall clock (`exactTime`), or the
 *   end of that day (23:59:59). With business days a start on a day that does not count
 *   starts at the next one: Saturday 10:00 + 1 business day is the end of Monday.
 */
export function addPeriod(
  start: Date,
  rule: Pick<CaseExpiry, 'amount' | 'unit' | 'dayKind' | 'holidays' | 'exactTime'>,
  tz: string,
): Date {
  const holidays = new Set(rule.holidays);
  const counts = (d: string) => countsAsDay(d, rule, holidays);
  const t0 = start.getTime();
  if (rule.unit === 'hours') {
    let left = rule.amount * 3_600_000;
    if (rule.dayKind === 'calendar' || left === 0) return new Date(t0 + left);
    let t = t0;
    // Bounded by the period (ten years at most) plus the days skipped.
    for (;;) {
      const day = localDate(new Date(t), tz);
      const end = dayEnd(day, tz, t);
      if (counts(day)) {
        if (left <= end - t) return new Date(t + left);
        left -= end - t;
      }
      t = end;
    }
  }
  const day = localDate(start, tz);
  if (rule.amount === 0) return rule.exactTime ? start : new Date(dayEnd(day, tz, t0) - 1000);
  const last = nthDayAfter(day, rule.amount, counts);
  const endOfLast = dayEnd(last, tz, t0);
  // Without the time, or from a day that does not count: the end (23:59:59) of the last day.
  if (!rule.exactTime || !counts(day)) return new Date(endOfLast - 1000);
  // The same wall-clock time, seconds included.
  const p = zonedParts(start, tz);
  const ms = (t0 % 60_000) + (t0 % 60_000 < 0 ? 60_000 : 0);
  return new Date(zonedToUtc(`${last}T${pad(p.hour)}:${pad(p.minute)}`, tz).getTime() + ms);
}

/** The instant of a project date (and time, else its start), in its time zone. */
export const projectInstant = (day: string, time: string | null, tz: string) =>
  zonedToUtc(`${day}T${time ?? '00:00'}`, tz);

/** What a case's deadline is computed from. */
export interface CaseDueFacts {
  assignedAt: Date | null;
  /** When it entered the project. */
  addedAt: Date | null;
  /** When it was last reopened, if it was: the period starts again from then. */
  restartedAt?: Date | null;
}

/**
 * When the case is due under `rule`, or null when it has no deadline (not assigned with
 * `assigned`). A reopened case (`restartedAt`) gets the same period counted from its reopening;
 * with a fixed `deadline` it keeps the date while it is ahead, and has none once it has passed.
 */
export function caseDueAt(rule: CaseExpiry, tz: string, c: CaseDueFacts): Date | null {
  const restarted = c.restartedAt ?? null;
  switch (rule.from) {
    case 'assigned':
      return c.assignedAt ? addPeriod(c.assignedAt, rule, tz) : null;
    case 'added': {
      const start = restarted ?? c.addedAt;
      return start ? addPeriod(start, rule, tz) : null;
    }
    case 'date': {
      if (!rule.fromDate) return null;
      // Reopened before that date (or before the rule was chosen): from the date all the same.
      const from = projectInstant(rule.fromDate, rule.fromTime, tz);
      const start = restarted && restarted.getTime() > from.getTime() ? restarted : from;
      return addPeriod(start, rule, tz);
    }
    case 'deadline': {
      if (!rule.fromDate) return null;
      const due = rule.fromTime
        ? projectInstant(rule.fromDate, rule.fromTime, tz)
        : new Date(dayEnd(rule.fromDate, tz, 0) - 1000);
      return restarted && restarted.getTime() >= due.getTime() ? null : due;
    }
  }
}
