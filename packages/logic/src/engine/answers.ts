import type { AnswerValue, LocalizedText, Question } from '@wansurvey/schema';
import { pickText } from '@wansurvey/schema';
import { MAX_TEXT_ANSWER } from '@wansurvey/schema/constants';
import type { ChangeResult } from './types.js';

export function fail(error: string): ChangeResult {
  return { ok: false, error, cleared: [], restored: [], ended: null };
}

export function normaliseEmpty(v: AnswerValue): AnswerValue {
  if (v === '' || (Array.isArray(v) && v.length === 0)) return null;
  return v;
}

export function pickLanguage(text: LocalizedText, lang: string, fallback: string): string | null {
  return pickText(text, lang, fallback) ?? null;
}

export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A value the engine writes itself (a formula, a prefill), with a text cut to the longest kept: a
 * longer one would be refused by the server with the whole change it travels in.
 */
export function capText(v: AnswerValue): AnswerValue {
  return typeof v === 'string' && v.length > MAX_TEXT_ANSWER ? v.slice(0, MAX_TEXT_ANSWER) : v;
}

/** A link parameter as the answer its question takes, or undefined when it cannot be one. */
export function fromParam(q: Question, raw: string): AnswerValue | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const n = Number(s);
  switch (q.type) {
    case 'text':
      return s.slice(0, q.maxLength ?? 500);
    case 'numeric':
      return Number.isFinite(n) ? n : undefined;
    case 'single':
    case 'yesno':
    case 'scale':
      return Number.isFinite(n) ? n : s;
    case 'multi':
      return s.split(/[,;]/).map((x) => (Number.isFinite(Number(x)) ? Number(x) : x.trim()));
    case 'date':
    case 'time':
    case 'datetime':
      return s;
    default:
      return undefined;
  }
}

/** Spaces and punctuation left by a value left out ("Hola , gracias" → "Hola, gracias"). */
export function tidyBlanks(s: string): string {
  return s
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]([,.;:?!)])/g, '$1')
    .replace(/([¿¡(])[ \t]+/g, '$1')
    .replace(/,(\s*[,.?!])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function structuredCloneJson<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

/**
 * `respondent.*` for piping, from the case's name fields (English or Spanish names). Masked
 * values are left out.
 */
export function respondentFromCase(sample: Record<string, unknown>): Record<string, unknown> {
  const str = (v: unknown) => (typeof v === 'string' && v && v !== '•••' ? v : undefined);
  return {
    firstName: str(sample.first_name) ?? str(sample.nombre) ?? '',
    lastName: str(sample.last_name) ?? str(sample.apellido) ?? '',
  };
}
