import { z } from 'zod';

/**
 * Final and temporary outcome codes, grouped after the AAPOR Standard Definitions
 * (1.x interview, 2.x eligible non-interview, 3.x unknown eligibility, 4.x not eligible).
 */
export const DISPOSITIONS = {
  COMPLETE: { aapor: '1.1', group: 'interview', final: true },
  PARTIAL: { aapor: '1.2', group: 'interview', final: true },
  REFUSAL: { aapor: '2.11', group: 'eligible_non_interview', final: true },
  BREAK_OFF: { aapor: '2.12', group: 'eligible_non_interview', final: true },
  NON_CONTACT: { aapor: '2.20', group: 'eligible_non_interview', final: true },
  RESPONDENT_UNAVAILABLE: { aapor: '2.21', group: 'eligible_non_interview', final: false },
  LANGUAGE_BARRIER: { aapor: '2.33', group: 'eligible_non_interview', final: true },
  /** A visit found nobody at the address (AAPOR in-person 2.24); another visit may. */
  NOBODY_HOME: { aapor: '2.24', group: 'eligible_non_interview', final: false },
  NO_ANSWER: { aapor: '3.13', group: 'unknown_eligibility', final: false },
  BUSY: { aapor: '3.12', group: 'unknown_eligibility', final: false },
  ANSWERING_MACHINE: { aapor: '3.14', group: 'unknown_eligibility', final: false },
  CALLBACK: { aapor: '2.21', group: 'eligible_non_interview', final: false },
  NOT_STARTED: { aapor: '3.10', group: 'unknown_eligibility', final: false },
  EMAIL_BOUNCED: { aapor: '3.21', group: 'unknown_eligibility', final: false },
  /** The interviewer could not find the address (AAPOR in-person 3.18). */
  ADDRESS_NOT_FOUND: { aapor: '3.18', group: 'unknown_eligibility', final: true },
  WRONG_NUMBER: { aapor: '4.41', group: 'not_eligible', final: true },
  DISCONNECTED: { aapor: '4.31', group: 'not_eligible', final: true },
  /** The address is not a home, or nobody lives there (AAPOR in-person 4.5 and 4.6). */
  NOT_A_DWELLING: { aapor: '4.50', group: 'not_eligible', final: true },
  SCREENED_OUT: { aapor: '4.70', group: 'not_eligible', final: true },
  QUOTA_FULL: { aapor: '4.80', group: 'not_eligible', final: true },
  /** The person reached is not the one of the original record (marked by a supervisor). */
  MISIDENTIFIED: { aapor: '4.90', group: 'not_eligible', final: true },
  /** Not worked within the project's deadline after assignment (unknown eligibility). */
  EXPIRED: { aapor: '3.90', group: 'unknown_eligibility', final: true },
  /** Still pending when its questionnaire was marked completed. */
  FIELDWORK_CLOSED: { aapor: '3.90', group: 'unknown_eligibility', final: true },
} as const;

export type Disposition = keyof typeof DISPOSITIONS;
export const Disposition = z.enum(Object.keys(DISPOSITIONS) as [Disposition, ...Disposition[]]);

export type DispositionGroup = (typeof DISPOSITIONS)[Disposition]['group'];

/**
 * Where each code stands when a case's contact history is reduced to one final disposition,
 * following the AAPOR hierarchy (Standard Definitions, 10th ed., 2023): the higher wins. An
 * interview beats everything; then ineligibility learnt from the person (screened out, quota
 * full, not the person of the record); then an eligible non-interview with contact (refusal or
 * break-off, then other reasons such as language); then an address seen not to be a home (or no
 * longer one: whoever was there moved away), which no visit or call that failed contradicts;
 * then eligible but never reached in person (a callback means the household answered and the
 * respondent was not available; a visit may also find nobody at home); then a number that cannot
 * reach anyone (wrong or disconnected), which says nothing about the person once someone
 * confirmed them; and last the codes of unknown eligibility, the most informative first (an
 * address not found, then an answering machine, which says the number works; no answer at least
 * once beats always busy).
 */
const PRECEDENCE: Record<Disposition, number> = {
  COMPLETE: 100,
  PARTIAL: 95,
  SCREENED_OUT: 90,
  QUOTA_FULL: 89,
  MISIDENTIFIED: 88,
  BREAK_OFF: 81,
  REFUSAL: 80,
  LANGUAGE_BARRIER: 70,
  NOT_A_DWELLING: 65,
  NON_CONTACT: 60,
  RESPONDENT_UNAVAILABLE: 59,
  CALLBACK: 58,
  NOBODY_HOME: 57,
  WRONG_NUMBER: 51,
  DISCONNECTED: 50,
  ADDRESS_NOT_FOUND: 35,
  ANSWERING_MACHINE: 34,
  NO_ANSWER: 33,
  BUSY: 32,
  EMAIL_BOUNCED: 31,
  NOT_STARTED: 30,
  EXPIRED: 21,
  FIELDWORK_CLOSED: 20,
};

/**
 * The code a case keeps when the winner of its history was only a step on the way: someone at
 * the number asked to call back (2.21), or a visit found nobody at home (2.24), and the case
 * then ran out, so it ends as an eligible non-contact (2.20). Every other code is final as it is (an "always busy" 3.12 is a final AAPOR
 * code, even though it only schedules another call while attempts remain).
 */
const AS_FINAL: Partial<Record<Disposition, Disposition>> = {
  CALLBACK: 'NON_CONTACT',
  RESPONDENT_UNAVAILABLE: 'NON_CONTACT',
  NOBODY_HOME: 'NON_CONTACT',
};

const isDisposition = (d: unknown): d is Disposition =>
  typeof d === 'string' && Object.hasOwn(DISPOSITIONS, d);

/**
 * The final disposition of a case from everything recorded about it: the dispositions of its
 * calls and interviews (in progress ones as `interviewOutcome` classifies them) and the case's
 * own current one, in any order. Unknown or empty entries are ignored; with nothing known the
 * case closes with `fallback` (how it was closed: EXPIRED, FIELDWORK_CLOSED, 3.90). Pure, and
 * the same whatever the order of `history` (see the tests for the whole hierarchy).
 */
export function finalDisposition(
  history: Iterable<string | null | undefined>,
  fallback: Disposition = 'FIELDWORK_CLOSED',
): Disposition {
  let best: Disposition | null = null;
  for (const d of history) {
    if (!isDisposition(d)) continue;
    if (best === null || PRECEDENCE[d] > PRECEDENCE[best]) best = d;
  }
  if (best === null) return fallback;
  return AS_FINAL[best] ?? best;
}

/** Where a code stands in the hierarchy of `finalDisposition` (higher wins); -1 when unknown. */
export const dispositionPrecedence = (d: string | null | undefined): number =>
  isDisposition(d) ? PRECEDENCE[d] : -1;

/** How much of an interview was answered, as `InterviewSession.completeness()` counts it. */
export interface Completeness {
  /** Questions on the interview's path (routing applied), less those answered "not applicable". */
  applicable: number;
  /** Of those, answered with anything other than a refusal ("don't know" counts). */
  answered: number;
}

/**
 * Complete (1.1), partial (1.2) or break-off (2.12) by the share of applicable questions
 * answered, with the project's thresholds (`outcomes` in the project settings). Only an
 * interview that reached its end can be complete: one that stopped on the way is at most
 * partial, so every 1.1 has its data among the submitted interviews.
 */
export function interviewOutcome(
  c: Completeness,
  t: { completeShare: number; partialShare: number },
  reachedEnd: boolean,
): 'COMPLETE' | 'PARTIAL' | 'BREAK_OFF' {
  const share = c.applicable > 0 ? c.answered / c.applicable : 1;
  if (reachedEnd && share >= t.completeShare) return 'COMPLETE';
  return share >= t.partialShare ? 'PARTIAL' : 'BREAK_OFF';
}
