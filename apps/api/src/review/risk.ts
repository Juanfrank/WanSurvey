import {
  isAnswered,
  isSpecial,
  stableStringify,
  type CompiledQuestionnaire,
} from '@wansurvey/logic';
import { must, type Question, type RiskSettings } from '@wansurvey/schema';
import type { Flags } from './flags.js';
import { baseName } from '../common/text.js';

/** Fraud-risk signals (ADR 0001, decision 2): pure functions; the service feeds them data. */

export interface Point {
  lat: number;
  lng: number;
}

/** A position the device gave, with the accuracy it reported (metres, 68% radius) if any. */
export interface Fix extends Point {
  accuracy?: number;
}

/**
 * A fix the device says is worse than this is left out of every check: a phone indoors or
 * without satellites reports hundreds or thousands of metres (Wi-Fi or cell tower), and such
 * a point puts interviews "in the same place" or "far from the address" by chance.
 */
export const MAX_FIX_ACCURACY_METRES = 100;

/**
 * The usable position of a `gps` paradata payload taken at `when` (`start` or `end`): numbers
 * for both coordinates, and an accuracy, when the device gave one, no worse than
 * `MAX_FIX_ACCURACY_METRES`. Null otherwise (no fix, an error, or too imprecise).
 */
export function fixOf(payload: unknown, when: 'start' | 'end'): Fix | null {
  // Paradata come from the devices: the payload may be any JSON, `null` included.
  const p = payload as { when?: unknown; lat?: unknown; lng?: unknown; accuracy?: unknown } | null;
  if (!p || p.when !== when) return null;
  const { lat, lng, accuracy } = p;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (typeof accuracy !== 'number' || !Number.isFinite(accuracy)) return { lat, lng };
  return accuracy <= MAX_FIX_ACCURACY_METRES ? { lat, lng, accuracy } : null;
}

/**
 * Metres between two fixes that their accuracies cannot explain: the distance less both
 * radii, never below 0. A check on it fires only for a distance the positions really show.
 */
const beyondError = (a: Fix, b: Fix) =>
  Math.max(0, metresBetween(a, b) - (a.accuracy ?? 0) - (b.accuracy ?? 0));

/** Great-circle distance in metres. */
export function metresBetween(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  const mid = must(v[m], 'the middle value');
  return v.length % 2 ? mid : (must(v[m - 1], 'the value before the middle') + mid) / 2;
}

// The last dotted part, without row numbers: `HH[1].AGE` is `AGE`.

/** Median time on each question (by variable name) over other interviews' timings. */
export function medianDwell(samples: { key: string; ms: number }[]): Map<string, number> {
  const by = new Map<string, number[]>();
  for (const s of samples) {
    const k = baseName(s.key);
    const list = by.get(k);
    if (list) list.push(s.ms);
    else by.set(k, [s.ms]);
  }
  return new Map([...by].map(([k, v]) => [k, median(v)]));
}

/** Too few comparisons say nothing: a question needs a median, and the interview several. */
const MIN_TIMED = 5;
const MIN_MEDIAN_MS = 1000;

/** Questions answered in less than `fraction` of the median time. Null: not enough to judge. */
export function shortPages(
  own: { key: string; ms: number }[],
  medians: Map<string, number>,
  cfg: Pick<RiskSettings, 'shortPageFraction' | 'shortPageShare'>,
): Flags['shortPages'] | undefined {
  const timed = own.filter((o) => (medians.get(baseName(o.key)) ?? 0) >= MIN_MEDIAN_MS);
  if (timed.length < MIN_TIMED) return undefined;
  const short = timed.filter(
    (o) => o.ms < (medians.get(baseName(o.key)) ?? 0) * cfg.shortPageFraction,
  ).length;
  return short / timed.length >= cfg.shortPageShare ? { short, of: timed.length } : undefined;
}

/**
 * How many interviews (this one included) lie within `metres` of this one's position. Only a
 * cluster of `min` or more is reported, so a household visited twice is not a signal.
 */
export function positionCluster(
  mine: Point,
  others: Point[],
  cfg: Pick<RiskSettings, 'clusterMetres' | 'clusterMinInterviews'>,
): Flags['positionCluster'] | undefined {
  const near = others.filter((o) => metresBetween(mine, o) <= cfg.clusterMetres).length + 1;
  return near >= cfg.clusterMinInterviews
    ? { interviews: near, metres: cfg.clusterMetres }
    : undefined;
}

/**
 * Distance to the case's address from the interview's fixes (start and end, where both are
 * usable): the nearer one counts, less its accuracy, so an interview that was at the address
 * at either moment is not flagged.
 */
export function farFromAddress(
  mine: Fix | Fix[],
  address: Point | null,
  cfg: Pick<RiskSettings, 'farFromAddressMetres'>,
): Flags['farFromAddress'] | undefined {
  const fixes = Array.isArray(mine) ? mine : [mine];
  if (!address || !fixes.length || cfg.farFromAddressMetres === null) return undefined;
  const metres = Math.min(...fixes.map((f) => beyondError(f, address)));
  return metres > cfg.farFromAddressMetres ? { metres } : undefined;
}

/**
 * Start and end of a face-to-face interview farther apart than `movedMetres` (beyond what
 * their accuracies explain): the interview was not done in one place, as a household visit is.
 */
export function positionMoved(
  start: Fix | null,
  end: Fix | null,
  cfg: Pick<RiskSettings, 'movedMetres'>,
): Flags['positionMoved'] | undefined {
  if (!start || !end || cfg.movedMetres === null) return undefined;
  const metres = beyondError(start, end);
  return metres > cfg.movedMetres ? { metres } : undefined;
}

/**
 * Near duplicates (Kuriakose and Robbins 2016) need enough questions to compare: with a few,
 * honest respondents of one area agree on most of them by chance.
 */
export const MIN_COMPARED = 20;

/** Question types whose answers are compared: closed answers, not texts, dates or times. */
const COMPARED = new Set<Question['type']>([
  'single',
  'multi',
  'numeric',
  'grid',
  'ranking',
  'scale',
  'yesno',
]);

/**
 * An interview's answers as the near-duplicate check compares them: one entry per answered
 * question (per row in rosters, per row of a grid), its value written canonically. Personal
 * questions and open answers are left out.
 */
export function answerLeaves(
  compiled: CompiledQuestionnaire,
  answers: Record<string, unknown>,
): Map<string, string> {
  const types = new Map<string, Question['type']>();
  const rosters = new Set<string>();
  for (const n of compiled.nodes) {
    const def = n.def as { name?: string };
    if (!def.name) continue;
    if (n.kind === 'roster') rosters.add(def.name);
    if (
      n.kind === 'question' &&
      COMPARED.has((n.def as Question).type) &&
      !(n.def as Question).personal
    )
      types.set(def.name, (n.def as Question).type);
  }
  const out = new Map<string, string>();
  const walk = (level: Record<string, unknown>, prefix: string) => {
    for (const [k, v] of Object.entries(level)) {
      if (rosters.has(k) && Array.isArray(v)) {
        v.forEach((row, i) => {
          if (row && typeof row === 'object')
            walk(row as Record<string, unknown>, `${prefix}${k}[${i + 1}].`);
        });
        continue;
      }
      const type = types.get(k);
      if (!type || !isAnswered(v)) continue;
      if (type === 'grid' && v && typeof v === 'object' && !Array.isArray(v) && !isSpecial(v)) {
        for (const [row, code] of Object.entries(v as Record<string, unknown>))
          if (isAnswered(code)) out.set(`${prefix}${k}.${row}`, stableStringify(code));
        continue;
      }
      out.set(prefix + k, stableStringify(v));
    }
  };
  walk(answers, '');
  return out;
}

/**
 * The highest share of matching answers between this interview and any of `others` (the same
 * interviewer's): of the questions answered in either, those with the same answer in both.
 * Reported above `nearDuplicatePercent` only, and only over `MIN_COMPARED` questions or more.
 */
export function nearDuplicate(
  mine: Map<string, string>,
  others: { id: string; leaves: Map<string, string> }[],
  cfg: Pick<RiskSettings, 'nearDuplicatePercent'>,
): Flags['nearDuplicate'] | undefined {
  if (cfg.nearDuplicatePercent >= 100) return undefined;
  let best: { same: number; of: number; interview: string } | undefined;
  for (const o of others) {
    let of = mine.size;
    let same = 0;
    for (const [k, v] of o.leaves) {
      const m = mine.get(k);
      if (m === undefined) of++;
      else if (m === v) same++;
    }
    if (of < MIN_COMPARED) continue;
    if (!best || same * best.of > best.same * of) best = { same, of, interview: o.id };
  }
  if (!best || best.same * 100 <= cfg.nearDuplicatePercent * best.of) return undefined;
  return {
    // One decimal, cut rather than rounded: 85.04% shows as 85.0, never as a 85 it is above.
    percent: Math.floor((best.same * 1000) / best.of) / 10,
    of: best.of,
    interview: best.interview,
  };
}

/** The flags that count as fraud signals, with the weight each adds. */
export function riskOf(flags: Flags, weights: RiskSettings['weights']): number {
  let r = 0;
  if (flags.speeding !== undefined) r += weights.speeding;
  if (flags.straightlining?.length) r += weights.straightlining;
  if (flags.shortPages) r += weights.shortPages;
  if (flags.positionCluster) r += weights.positionCluster;
  if (flags.farFromAddress) r += weights.farFromAddress;
  if (flags.positionMoved) r += weights.positionMoved;
  if (flags.nearDuplicate) r += weights.nearDuplicate;
  return r;
}
