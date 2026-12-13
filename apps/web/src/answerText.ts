import type { InterviewSession } from '@wansurvey/logic';
import { calendarDay } from './format.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * An answer as a person reads it, in the interview's language: a code with its label
 * ("2 · Bueno"), the labels of a multiple answer, a grid as its rows with their answers
 * ("Tiempo de espera: Bueno (4) · Personal: Muy bueno (5)"), a date in the regional format, and
 * Don't know / Refused by their labels. `key` is the answer's place (`HH[2].AGE`): the variable
 * is its last name. Anything else is shown as it is stored.
 */
export function answerText(v: unknown, session: InterviewSession, key: string): string {
  if (v === null || v === undefined || v === '') return '—';
  const name = key.replace(/\[\d+\]/g, '').replace(/^.*\./s, '');
  if (isObject(v) && '$special' in v)
    return session.specialLabel((v as { $special: 'DK' }).$special);
  if (typeof v === 'string' && DAY.test(v) && !session.labelOf(name, v)) return calendarDay(v);
  if (typeof v === 'number' || typeof v === 'string') {
    const label = session.labelOf(name, v);
    return label ? `${v} · ${label}` : String(v);
  }
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object'))
    return v.length
      ? v.map((x) => session.labelOf(name, x as string) ?? String(x)).join(', ')
      : '—';
  if (isObject(v)) {
    const rows = Object.entries(v);
    if (!rows.length) return '—';
    return rows
      .map(([row, col]) => {
        const rowLabel = session.rowLabelOf(name, row) ?? row;
        if (col === null || col === undefined || col === '') return `${rowLabel}: —`;
        if (isObject(col) && '$special' in col)
          return `${rowLabel}: ${session.specialLabel((col as { $special: 'DK' }).$special)}`;
        const label =
          typeof col === 'number' || typeof col === 'string' ? session.labelOf(name, col) : null;
        return `${rowLabel}: ${label ? `${label} (${String(col)})` : JSON.stringify(col)}`;
      })
      .join(' · ');
  }
  return JSON.stringify(v);
}
