import type { AnswerOption, AnswerValue, Question, SpecialKind } from '@wansurvey/schema';
import { MAX_TEXT_ANSWER } from '@wansurvey/schema/constants';
import { formatKey, type Frame } from '../keys.js';
import type { CompiledExpr, CompiledNode } from '../model.js';
import { matchesPattern } from '../safeRegex.js';
import { matchesTextFormat } from '../textFormats.js';
import { isAnswered, isSpecial, looseEquals, parseIsoDate, type Value } from '../values.js';

/** What the built-in checks need from the interview (the parts that read its state). */
export interface CheckHost {
  offeredSpecials(q: Question): SpecialKind[];
  visibleOptions(node: CompiledNode, frames: Frame[], key: string): AnswerOption[];
  cached(node: CompiledNode, slot: string, expr: CompiledExpr, frames: Frame[]): Value;
}

export const DEFAULT_MESSAGES = {
  required: 'An answer is required',
  invalidCode: 'Select one of the listed options',
  notNumber: 'Enter a number',
  integer: 'Enter a whole number',
  decimals: (n: number) => `Use at most ${n} decimal place(s)`,
  min: (n: unknown) => `The minimum is ${n}`,
  max: (n: unknown) => `The maximum is ${n}`,
  minSel: (n: number) => `Select at least ${n}`,
  maxSel: (n: number) => `Select at most ${n}`,
  exclusive: 'This option cannot be combined with others',
  maxLength: (n: number) => `Use at most ${n} characters`,
  pattern: 'The answer does not have the expected format',
  email: 'Enter an e-mail address, such as name@example.com',
  phone: 'Enter a telephone number, such as 8095551234 or +1 809 555 1234',
  date: 'Enter a valid date',
  special: 'This answer is not available here',
  gridRow: 'Answer every row',
  ranking: 'Rank each option once',
};

/** Structural check of a value against the question type; rejects malformed input. */
export function shapeError(node: CompiledNode, value: AnswerValue): string | null {
  if (value === null) return null;
  const q = node.def as Question;
  if (isSpecial(value)) {
    if (value.$special === 'NA') return DEFAULT_MESSAGES.special;
    return null; // whether DK/RF is offered is a validation error, not a shape error
  }
  const isCode = (v: unknown) => typeof v === 'number' || typeof v === 'string';
  switch (q.type) {
    case 'single':
    case 'yesno':
      return isCode(value) ? null : 'Expected a single code';
    case 'multi':
    case 'ranking':
      return Array.isArray(value) && value.every(isCode) ? null : 'Expected a list of codes';
    case 'numeric':
    case 'scale':
      return typeof value === 'number' && Number.isFinite(value)
        ? null
        : DEFAULT_MESSAGES.notNumber;
    case 'text':
    case 'time':
      return typeof value === 'string' ? null : 'Expected text';
    case 'date':
    case 'datetime':
      return typeof value === 'string' ? null : DEFAULT_MESSAGES.date;
    case 'grid':
      return typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.values(value).every((v) => isCode(v) || isSpecial(v))
        ? null
        : 'Expected one code per row';
  }
}

export function builtInChecks(
  node: CompiledNode,
  frames: Frame[],
  value: Value,
  host: CheckHost,
): { ruleId: string; message: string; params?: Record<string, string | number> }[] {
  const q = node.def as Question;
  const out: { ruleId: string; message: string; params?: Record<string, string | number> }[] = [];
  const add = (ruleId: string, message: string, params?: Record<string, string | number>) =>
    out.push({ ruleId, message, ...(params ? { params } : {}) });
  if (isSpecial(value)) {
    if (!host.offeredSpecials(q).includes(value.$special)) add('special', DEFAULT_MESSAGES.special);
    return out;
  }
  const key = formatKey(frames, q.name);
  const options = host.visibleOptions(node, frames, key);
  const inOptions = (c: Value) => options.some((o) => looseEquals(o.code, c));
  switch (q.type) {
    case 'single':
    case 'yesno':
      if (!inOptions(value)) add('invalid_code', DEFAULT_MESSAGES.invalidCode);
      break;
    case 'multi': {
      const arr = value as Value[];
      if (!arr.every(inOptions)) add('invalid_code', DEFAULT_MESSAGES.invalidCode);
      if (new Set(arr.map(String)).size !== arr.length)
        add('invalid_code', 'Each option can be selected once');
      if (q.minSelections !== undefined && arr.length < q.minSelections)
        add('min_selections', DEFAULT_MESSAGES.minSel(q.minSelections), {
          n: String(q.minSelections),
        });
      if (q.maxSelections !== undefined && arr.length > q.maxSelections)
        add('max_selections', DEFAULT_MESSAGES.maxSel(q.maxSelections), {
          n: String(q.maxSelections),
        });
      const exclusive = options.filter((o) => o.exclusive).map((o) => o.code);
      if (arr.length > 1 && arr.some((c) => exclusive.some((e) => looseEquals(e, c))))
        add('exclusive', DEFAULT_MESSAGES.exclusive);
      break;
    }
    case 'ranking': {
      const arr = value as Value[];
      if (!arr.every(inOptions) || new Set(arr.map(String)).size !== arr.length)
        add('ranking', DEFAULT_MESSAGES.ranking);
      break;
    }
    case 'numeric': {
      const n = value as number;
      const decimals = q.decimals ?? 0;
      if (decimals === 0 && !Number.isInteger(n)) add('integer', DEFAULT_MESSAGES.integer);
      else if (
        decimals > 0 &&
        Math.abs(Math.round(n * 10 ** decimals) - n * 10 ** decimals) > 1e-6
      ) {
        add('decimals', DEFAULT_MESSAGES.decimals(decimals), { n: String(decimals) });
      }
      if (q.min !== undefined && n < q.min)
        add('min', DEFAULT_MESSAGES.min(q.min), { n: String(q.min) });
      if (q.max !== undefined && n > q.max)
        add('max', DEFAULT_MESSAGES.max(q.max), { n: String(q.max) });
      break;
    }
    case 'scale': {
      const n = value as number;
      const min = q.scale?.min ?? q.min ?? (q.scale?.style === 'nps' ? 0 : undefined);
      const max = q.scale?.max ?? q.max ?? (q.scale?.style === 'nps' ? 10 : undefined);
      if (min !== undefined && n < min) add('min', DEFAULT_MESSAGES.min(min), { n: String(min) });
      if (max !== undefined && n > max) add('max', DEFAULT_MESSAGES.max(max), { n: String(max) });
      const step = q.scale?.step ?? 1;
      if (min !== undefined && Math.abs((n - min) / step - Math.round((n - min) / step)) > 1e-9)
        add('step', `Use steps of ${step}`, { n: String(step) });
      break;
    }
    case 'text': {
      const s = value as string;
      // The question's own limit, and never more than the longest text the server keeps.
      const max = Math.min(q.maxLength ?? MAX_TEXT_ANSWER, MAX_TEXT_ANSWER);
      const tooLong = s.length > max;
      if (tooLong) add('max_length', DEFAULT_MESSAGES.maxLength(max), { n: String(max) });
      // The linear-time matcher, not RegExp: a pattern such as (a+)+$ would hang the server on a
      // long answer (the pattern is the author's, the answer anyone's). A text that is too
      // long is not matched at all: that error is the one to show, and the match would cost
      // time in proportion to whatever length was sent.
      if (q.pattern !== undefined && !tooLong && matchesPattern(q.pattern, s) === false)
        add('pattern', DEFAULT_MESSAGES.pattern);
      if (q.format === 'email' && !matchesTextFormat('email', s))
        add('email', DEFAULT_MESSAGES.email);
      if (q.format === 'phone' && !matchesTextFormat('phone', s))
        add('phone', DEFAULT_MESSAGES.phone);
      break;
    }
    case 'time':
      if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value as string))
        add('time', 'Enter a valid time (HH:MM)');
      break;
    case 'date':
    case 'datetime': {
      // Approximate dates keep 00 for an unknown day or month; limits compare them as the 1st.
      const approx =
        q.type === 'date' &&
        q.approximateDate === true &&
        /^\d{4}-(0\d|1[0-2])-([0-2]\d|3[01])$/.test(value as string);
      const ms = parseIsoDate(approx ? (value as string).replace(/-00(?=-|$)/g, '-01') : value);
      if (ms === null || (q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value as string))) {
        add('date', DEFAULT_MESSAGES.date);
        break;
      }
      const bound = (
        lit: string | undefined,
        expr: CompiledExpr | undefined,
        slot: string,
      ): Value => (expr ? host.cached(node, slot, expr, frames) : (lit ?? null));
      const min = bound(q.minDate, node.minDate, 'minDate');
      const max = bound(q.maxDate, node.maxDate, 'maxDate');
      const minMs = parseIsoDate(min);
      const maxMs = parseIsoDate(max);
      if (minMs !== null && ms < minMs)
        add('min_date', DEFAULT_MESSAGES.min(min), { n: String(min) });
      if (maxMs !== null && ms > maxMs)
        add('max_date', DEFAULT_MESSAGES.max(max), { n: String(max) });
      break;
    }
    case 'grid': {
      const obj = value as Record<string, Value>;
      const rows = q.rows ?? [];
      for (const [row, code] of Object.entries(obj)) {
        if (!rows.some((r) => String(r.code) === row)) add('grid_row', `Unknown row ${row}`);
        else if (!isSpecial(code) && !inOptions(code))
          add('invalid_code', DEFAULT_MESSAGES.invalidCode);
      }
      if (q.required !== false && rows.some((r) => !isAnswered(obj[String(r.code)] ?? null)))
        add('grid_rows', DEFAULT_MESSAGES.gridRow);
      break;
    }
  }
  return out;
}

/** A link's value is one of the question's answers (an option code, a point of the scale). */
export function fitsOptions(q: Question, options: AnswerOption[], v: AnswerValue): boolean {
  const codes = options.map((o) => String(o.code));
  switch (q.type) {
    case 'single':
      return codes.includes(String(v));
    case 'multi':
      return Array.isArray(v) && v.every((c) => codes.includes(String(c)));
    case 'yesno':
      return v === 1 || v === 2;
    case 'scale':
      return typeof v === 'number' && (!q.scale || (v >= q.scale.min && v <= q.scale.max));
    default:
      return true;
  }
}
