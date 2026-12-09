import { utcToZoned, type CallOutcome } from '@wansurvey/schema';
import type { OutcomeGroup } from '../calls-logic.js';

/** How each group of outcomes looks: answered stands out, the final ones read as such. */
export const GROUP_CLS: Record<OutcomeGroup, string> = {
  reached:
    'border-indigo-300 bg-indigo-50/60 font-semibold has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-100',
  notReached: 'border-slate-200 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50',
  reschedule: 'border-slate-200 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50',
  final: 'border-red-200 bg-red-50/40 has-[:checked]:border-red-600 has-[:checked]:bg-red-50',
};

/**
 * Outcomes an answered call can still end with, when its interview stopped early (in the order
 * their groups are shown, so the keys read 1–4).
 */
export const INTERRUPTED: CallOutcome[] = ['refusal', 'do_not_contact', 'callback', 'appointment'];

export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

export const isTyping = (el: EventTarget | null) =>
  el instanceof Element &&
  !!el.closest('textarea, select, input:not([type=radio]):not([type=checkbox])');

/** `YYYY-MM-DDTHH:mm` in the respondent's zone, `days` from now at `hhmm` (or now + minutes). */
export function localAt(tz: string, opts: { minutes?: number; days?: number; hhmm?: string }) {
  if (opts.minutes !== undefined)
    return utcToZoned(new Date(Date.now() + opts.minutes * 60_000), tz);
  const today = utcToZoned(new Date(), tz).slice(0, 10);
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (opts.days ?? 0));
  return `${d.toISOString().slice(0, 10)}T${opts.hhmm ?? '10:00'}`;
}
