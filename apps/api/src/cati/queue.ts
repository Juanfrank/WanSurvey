import { callWindowOf, isTimeZone, must, withinHours, type CatiSettings } from '@wansurvey/schema';

/** A case as the call queue sees it. */
export interface QueueCase {
  id: string;
  priority: number;
  attempts: number;
  lastAttemptAt: Date | null;
  nextContactAt: Date | null;
  disposition: string | null;
  assignedTo: string | null;
  callbackUserId: string | null;
  /** The caller who made this case the next one to call (their callbacks list). */
  pinnedBy?: string | null;
  callLockUserId: string | null;
  callLockUntil: Date | null;
  /** The respondent's time zone as stored in the sample (may be missing or invalid). */
  timezone: unknown;
  /** The call windows (`CatiSettings.callWindows`) its attempts so far fell in. */
  windowsTried?: string[];
}

export interface QueueOptions {
  me: string;
  now: Date;
  settings: CatiSettings;
  /** Pool mode: unassigned cases can be called by anyone. */
  pool: boolean;
  projectTimezone: string;
}

/** The respondent's time zone (K3): the case's `timezone` when valid, else the project's. */
export const caseTimezone = (tz: unknown, projectTimezone: string) =>
  typeof tz === 'string' && isTimeZone(tz) ? tz : projectTimezone;

const isCallback = (c: QueueCase) => c.disposition === 'CALLBACK' && !!c.nextContactAt;

/** Distinct call windows a case's attempts must cover (no more than there are windows). */
export const requiredWindows = (s: CatiSettings) =>
  Math.min(s.minCallWindows, s.callWindows.length);

/**
 * The windows the attempts at `times` fell in, in the respondent's time zone (`tz`), each once.
 * An attempt outside every window counts for none.
 */
export function windowsOf(times: Date[], tz: string, s: CatiSettings): string[] {
  const out = new Set<string>();
  for (const at of times) {
    const w = callWindowOf(at, tz, s.callWindows);
    if (w) out.add(w);
  }
  return [...out];
}

/**
 * Whether a case has used its attempts: `maxAttempts` made and, when the project asks for it
 * (`minCallWindows`), attempts in that many distinct call windows. `windowsTried` includes the
 * attempt being recorded, when one is.
 */
export function attemptsUsed(attempts: number, windowsTried: string[], s: CatiSettings): boolean {
  return attempts >= s.maxAttempts && new Set(windowsTried).size >= requiredWindows(s);
}

/** Why a case cannot be called now, or null when it can. */
export function ineligible(c: QueueCase, o: QueueOptions): string | null {
  if (c.assignedTo ? c.assignedTo !== o.me : !o.pool) return 'not_yours';
  if (c.callLockUserId && c.callLockUserId !== o.me && c.callLockUntil && c.callLockUntil > o.now)
    return 'locked';
  // A callback the caller made the next one is called before it is due.
  if (c.nextContactAt && c.nextContactAt > o.now && c.pinnedBy !== o.me) return 'not_due';
  const tz = caseTimezone(c.timezone, o.projectTimezone);
  if (isCallback(c)) {
    // A callback promised to someone else waits for them.
    if (c.callbackUserId && c.callbackUserId !== o.me) return 'not_yours';
  } else if (c.attempts >= o.settings.maxAttempts) {
    const tried = c.windowsTried ?? [];
    if (attemptsUsed(c.attempts, tried, o.settings)) return 'max_attempts';
    // Past its attempts but not its windows: one more attempt, only in a window not tried.
    const w = callWindowOf(o.now, tz, o.settings.callWindows);
    if (!w || tried.includes(w)) return 'window_tried';
  }
  if (!withinHours(o.now, tz, o.settings.callingHours)) return 'outside_hours';
  return null;
}

/**
 * Whether a retry would now be in a call window its attempts have not tried: such a case is
 * served before one of the same priority called at this time of the week already.
 */
const newWindow = (c: QueueCase, o: Pick<QueueOptions, 'now' | 'settings' | 'projectTimezone'>) => {
  const w = callWindowOf(
    o.now,
    caseTimezone(c.timezone, o.projectTimezone),
    o.settings.callWindows,
  );
  return w !== null && !(c.windowsTried ?? []).includes(w);
};

/**
 * Sort key (K1): callbacks due now (mine first, then anyone's), then cases never tried, then
 * due retries; by priority within each group, then (retries) one whose call window now has not
 * been tried, then the longest-waiting. `fresh`: that window is new for the case.
 */
export function rank(c: QueueCase, me: string, fresh = false): number[] {
  // Group -1: what the caller made the next one to call.
  const group =
    c.pinnedBy === me
      ? -1
      : isCallback(c)
        ? c.callbackUserId === me
          ? 0
          : 1
        : c.attempts === 0
          ? 2
          : 3;
  return [
    group,
    group < 2 ? (c.nextContactAt?.getTime() ?? 0) : 0,
    -c.priority,
    group === 3 && !fresh ? 1 : 0,
    c.lastAttemptAt?.getTime() ?? 0,
  ];
}

const compare = (a: number[], b: number[]) => {
  for (const [i, x] of a.entries()) {
    const y = must(b[i], `key ${i} of both cases`);
    if (x !== y) return x - y;
  }
  return 0;
};

/** The cases that can be called now, best first. */
export function eligibleInOrder(cs: QueueCase[], o: QueueOptions): QueueCase[] {
  return cs
    .filter((c) => !ineligible(c, o))
    .map((c) => ({ c, k: rank(c, o.me, newWindow(c, o)) }))
    .sort((a, b) => compare(a.k, b.k) || a.c.id.localeCompare(b.c.id))
    .map((x) => x.c);
}

/** The next case to call, or why there is none (the most common reason among candidates). */
export function nextEligible(
  cs: QueueCase[],
  o: QueueOptions,
): { case: QueueCase } | { reason: string } {
  const [first] = eligibleInOrder(cs, o);
  if (first) return { case: first };
  const counts = new Map<string, number>();
  for (const c of cs) {
    // None is eligible here, so each has a reason.
    const r = ineligible(c, o);
    if (r) counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0];
  return { reason: top?.[0] ?? 'empty' };
}

/**
 * A number as the caller reads it: its last four digits only ("••4321"). The whole number goes
 * to the phone through the dial link (`telLink`), not to the screen.
 */
export const lastDigits = (v: string) => `••${v.replace(/\D/g, '').slice(-4)}`;

/**
 * The `tel:` link (RFC 3966) that hands a number to the phone: its digits and leading `+`, and an
 * extension written after it ("x12", "ext. 12", "anexo 12") as `;ext=12`.
 */
export function telLink(value: string): string {
  const m = must(
    /^(.*?)(?:\s*(?:x|ext\.?|extension|anexo|anx\.?)\s*(\d+))?\s*$/i.exec(value),
    'a phone number on one line',
  );
  const number = must(m[1], 'the number part of a phone number').replace(/[^\d+]/g, '');
  return `tel:${number}${m[2] ? `;ext=${m[2]}` : ''}`;
}
