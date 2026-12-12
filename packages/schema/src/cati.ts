import { z } from 'zod';
import { DISPOSITIONS, type Disposition } from './disposition.js';
import { withinHours, zonedParts } from './time.js';

/** What can happen on a call (spec §6.2). */
export const CALL_OUTCOMES = [
  'answered',
  'no_answer',
  'busy',
  'voicemail',
  'wrong_number',
  'disconnected',
  'refusal',
  'callback',
  'appointment',
  /** The person asks not to be contacted again: their contacts go on the no-contact list. Last, so the digit shortcuts of the others stay. */
  'do_not_contact',
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** Disposition each outcome gives the case (K4). Answered: the interview decides. */
export const OUTCOME_DISPOSITION: Record<CallOutcome, Disposition | null> = {
  answered: null,
  no_answer: 'NO_ANSWER',
  busy: 'BUSY',
  voicemail: 'ANSWERING_MACHINE',
  wrong_number: 'WRONG_NUMBER',
  disconnected: 'DISCONNECTED',
  refusal: 'REFUSAL',
  do_not_contact: 'REFUSAL',
  callback: 'CALLBACK',
  appointment: 'CALLBACK',
};

/** Outcomes that finish the case. */
export const isFinalOutcome = (o: CallOutcome) => {
  const d = OUTCOME_DISPOSITION[o];
  return !!d && DISPOSITIONS[d].final;
};

/** Outcomes that need a time to call again. */
export const needsCallbackTime = (o: CallOutcome) => o === 'callback' || o === 'appointment';

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * A time window of calls, in the respondent's time zone: weekdays (Monday to Friday) or the
 * weekend, between two times (equal ends: all day). People are home at different times, so
 * attempts spread over windows reach more of them than attempts at one hour (Statistics
 * Canada, Survey Methods and Practices; RTI call scheduling).
 */
export const CallWindow = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  days: z.enum(['weekdays', 'weekend']),
  from: HHMM,
  to: HHMM,
});
export type CallWindow = z.infer<typeof CallWindow>;

export const DEFAULT_CALL_WINDOWS: CallWindow[] = [
  { id: 'weekday_morning', days: 'weekdays', from: '09:00', to: '13:00' },
  { id: 'weekday_afternoon', days: 'weekdays', from: '13:00', to: '17:00' },
  { id: 'weekday_evening', days: 'weekdays', from: '17:00', to: '21:00' },
  { id: 'weekend', days: 'weekend', from: '09:00', to: '21:00' },
];

/** The first window `at` falls in, in time zone `tz`, or null when none. */
export function callWindowOf(at: Date, tz: string, windows: CallWindow[]): string | null {
  const p = zonedParts(at, tz);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  const weekend = day === 0 || day === 6;
  const w = windows.find(
    (x) => (x.days === 'weekend') === weekend && withinHours(at, tz, { from: x.from, to: x.to }),
  );
  return w?.id ?? null;
}

export const CatiSettings = z.object({
  /** Calling hours in the respondent's time zone. */
  callingHours: z.object({ from: HHMM, to: HHMM }).default({ from: '09:00', to: '21:00' }),
  maxAttempts: z.number().int().min(1).max(50).default(8),
  /** Minutes before trying again after each temporary outcome. */
  retryMinutes: z
    .object({
      no_answer: z.number().int().min(1).max(10_080),
      busy: z.number().int().min(1).max(10_080),
      voicemail: z.number().int().min(1).max(10_080),
    })
    .default({ no_answer: 120, busy: 15, voicemail: 240 }),
  /**
   * The windows attempts are spread over: the queue serves first, among cases of the same
   * priority, a retry whose window now is one its attempts have not tried yet.
   */
  callWindows: z.array(CallWindow).max(12).default(DEFAULT_CALL_WINDOWS),
  /**
   * Distinct windows a case's attempts must have covered before it closes for having used its
   * attempts: until then a case past `maxAttempts` gets one more attempt in each window not
   * tried yet (at most this many more). 0: the attempts alone count, as before.
   */
  minCallWindows: z.number().int().min(0).max(12).default(0),
});
export type CatiSettings = z.infer<typeof CatiSettings>;
