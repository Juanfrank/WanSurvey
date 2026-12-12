import { must } from '@wansurvey/schema';

/**
 * Interviewer metrics (M4, M5): pure formulas, unit tested against hand-computed figures.
 * Rates are fractions (0–1) or null when the denominator is zero.
 */

/** Case counts by AAPOR disposition group. */
export interface AaporCounts {
  /** 1.1 complete interviews */
  I: number;
  /** 1.2 partial interviews */
  P: number;
  /** 2.1x refusals and break-offs */
  R: number;
  /** 2.2x non-contacts */
  NC: number;
  /** 2.3x other eligible non-interviews */
  O: number;
  /** 3.x unknown eligibility */
  U: number;
  /** 4.x not eligible (left out of every rate) */
  NE: number;
}

export const emptyCounts = (): AaporCounts => ({ I: 0, P: 0, R: 0, NC: 0, O: 0, U: 0, NE: 0 });

/** Adds `n` cases (one by default) by their AAPOR code ("1.1", "2.12"…); no code counts as unknown eligibility. */
export function addDisposition(counts: AaporCounts, aapor: string | null | undefined, n = 1): void {
  if (!aapor) counts.U += n;
  else if (aapor === '1.1') counts.I += n;
  else if (aapor.startsWith('1.')) counts.P += n;
  else if (aapor.startsWith('2.1')) counts.R += n;
  else if (aapor.startsWith('2.2')) counts.NC += n;
  else if (aapor.startsWith('2.')) counts.O += n;
  else if (aapor.startsWith('3.')) counts.U += n;
  else counts.NE += n;
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

/** AAPOR Standard Definitions: response rate 1, cooperation rate 1, refusal rate 1, contact rate 1. */
export function aaporRates(c: AaporCounts) {
  const all = c.I + c.P + (c.R + c.NC + c.O) + c.U;
  return {
    rr1: ratio(c.I, all),
    coop1: ratio(c.I, c.I + c.P + c.R + c.O),
    ref1: ratio(c.R, all),
    con1: ratio(c.I + c.P + c.R + c.O, all),
  };
}

/** How `e` was set: declared in the project settings, or estimated from the resolved cases. */
export type EligibilityMethod = 'declared' | 'resolved_proportion';

/**
 * e, the share of the cases of unknown eligibility (3.x) taken to be eligible: the project's own
 * figure when it declares one, otherwise the proportion eligible among the cases whose
 * eligibility was resolved, (I + P + R + NC + O) / (I + P + R + NC + O + NE), the default
 * AAPOR describes ("proportional allocation"). Null when nothing was resolved yet.
 */
export function eligibilityRate(
  c: AaporCounts,
  declared: number | null,
): { e: number | null; method: EligibilityMethod } {
  if (declared !== null) return { e: declared, method: 'declared' };
  const eligible = c.I + c.P + c.R + c.NC + c.O;
  return { e: ratio(eligible, eligible + c.NE), method: 'resolved_proportion' };
}

export const RATE_KEYS = [
  'rr1',
  'rr2',
  'rr3',
  'rr4',
  'rr5',
  'rr6',
  'coop1',
  'coop2',
  'coop3',
  'coop4',
  'ref1',
  'ref2',
  'ref3',
  'con1',
  'con2',
  'con3',
] as const;
export type RateKey = (typeof RATE_KEYS)[number];

/**
 * Every response, cooperation, refusal and contact rate of the AAPOR Standard Definitions (10th
 * ed., 2023) from final case counts and `e`. RR1, COOP1, REF1 and CON1 are the ones of
 * `aaporRates`; the rates with `e` are null while it is unknown. Partial interviews count as
 * responses in the even-numbered RR and COOP rates; every denominator includes them.
 */
export function allAaporRates(c: AaporCounts, e: number | null): Record<RateKey, number | null> {
  const interviews = c.I + c.P;
  const known = interviews + c.R + c.NC + c.O;
  const eU = e === null ? null : e * c.U;
  const withE = (n: number) => (eU === null ? null : ratio(n, known + eU));
  const contacted = interviews + c.R + c.O;
  return {
    ...aaporRates(c),
    rr2: ratio(interviews, known + c.U),
    rr3: withE(c.I),
    rr4: withE(interviews),
    rr5: ratio(c.I, known),
    rr6: ratio(interviews, known),
    coop2: ratio(interviews, contacted),
    coop3: ratio(c.I, interviews + c.R),
    coop4: ratio(interviews, interviews + c.R),
    ref2: withE(c.R),
    ref3: ratio(c.R, known),
    con2: eU === null ? null : ratio(contacted, known + eU),
    con3: ratio(contacted, known),
  };
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  const hi = must(s[m], 'the middle value');
  return s.length % 2 ? hi : (must(s[m - 1], 'the value below the middle') + hi) / 2;
}

export function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/**
 * Values further than `k` scaled median absolute deviations from the median: -1 low, 1 high,
 * 0 within. The MAD is scaled by 1.4826 so it estimates the standard deviation of normal data.
 * With fewer than 4 values, or no spread at all, nothing is an outlier.
 */
export function outliers(values: (number | null)[], k = 2): (-1 | 0 | 1)[] {
  const present = values.filter((v): v is number => v !== null && Number.isFinite(v));
  const med = median(present);
  if (med === null || present.length < 4) return values.map(() => 0);
  const mad = must(median(present.map((v) => Math.abs(v - med))), 'the median deviation') * 1.4826;
  if (mad === 0) return values.map(() => 0);
  return values.map((v) =>
    v === null || !Number.isFinite(v) ? 0 : v > med + k * mad ? 1 : v < med - k * mad ? -1 : 0,
  );
}

/** Everything gathered for one interviewer over the period. */
export interface InterviewerInput {
  interviewerId: string;
  name: string;
  /** Completes by local day (YYYY-MM-DD). */
  completesByDay: Record<string, number>;
  submitted: number;
  approved: number;
  rejected: number;
  /** Active time of each complete interview, in ms. */
  completeLengthsMs: number[];
  /** Items on the path of the completes, and how many of them were don't know / refused. */
  items: number;
  itemsNonResponse: number;
  speeding: number;
  straightlining: number;
  backMoves: number;
  dials: number;
  /** The final outcome of the cases this interviewer finalised (their last act closed the case). */
  cases: AaporCounts;
  /** Each of their calls and visits by its own result: contact and cooperation per attempt. */
  attempts: AaporCounts;
  /** Seconds between an answer on the device and its arrival on the server (CAPI). */
  syncLatencyS: number[];
}

export const METRIC_KEYS = [
  'completes',
  'perHour',
  'meanMinutes',
  'medianMinutes',
  'rr1',
  'coop1',
  'ref1',
  'con1',
  'dialsPerComplete',
  'itemNonResponse',
  'speeding',
  'straightlining',
  'rejectionRate',
  'backPerInterview',
  'syncLatencyS',
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

export interface InterviewerMetrics {
  interviewerId: string;
  name: string;
  completesByDay: Record<string, number>;
  values: Record<MetricKey, number | null>;
  /** Metrics outside ±2 scaled MAD of the team (filled by `rankTeam`). */
  outliers: Partial<Record<MetricKey, -1 | 1>>;
}

export function interviewerMetrics(x: InterviewerInput): InterviewerMetrics {
  const completes = x.completeLengthsMs.length;
  const activeMs = x.completeLengthsMs.reduce((a, b) => a + b, 0);
  // The outcome rates count each case once, for whoever finalised it; contact and cooperation
  // count every attempt, for whoever made it (an attempt passed on to a colleague who then
  // completed the interview is still the first one's contact).
  const outcome = aaporRates(x.cases);
  const perAttempt = aaporRates(x.attempts);
  const rates = {
    rr1: outcome.rr1,
    ref1: outcome.ref1,
    coop1: perAttempt.coop1,
    con1: perAttempt.con1,
  };
  const m = mean(x.completeLengthsMs);
  const md = median(x.completeLengthsMs);
  return {
    interviewerId: x.interviewerId,
    name: x.name,
    completesByDay: x.completesByDay,
    values: {
      completes,
      perHour: activeMs > 0 ? completes / (activeMs / 3_600_000) : null,
      meanMinutes: m === null ? null : m / 60_000,
      medianMinutes: md === null ? null : md / 60_000,
      ...rates,
      dialsPerComplete: x.dials ? ratio(x.dials, completes) : null,
      itemNonResponse: ratio(x.itemsNonResponse, x.items),
      speeding: ratio(x.speeding, completes),
      straightlining: ratio(x.straightlining, completes),
      rejectionRate: ratio(x.rejected, x.approved + x.rejected),
      backPerInterview: ratio(x.backMoves, completes),
      syncLatencyS: median(x.syncLatencyS),
    },
    outliers: {},
  };
}

/** Marks each interviewer's metrics that stand out from the team; ranks by completes. */
export function rankTeam(rows: InterviewerMetrics[]): InterviewerMetrics[] {
  for (const key of METRIC_KEYS) {
    const flags = outliers(rows.map((r) => r.values[key]));
    rows.forEach((r, i) => {
      const f = flags[i];
      if (f) r.outliers[key] = f;
    });
  }
  return [...rows].sort(
    (a, b) => (b.values.completes ?? 0) - (a.values.completes ?? 0) || a.name.localeCompare(b.name),
  );
}
