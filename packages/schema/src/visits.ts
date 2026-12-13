import { DISPOSITIONS, type Disposition } from './disposition.js';

/**
 * What can happen on a face-to-face visit that ends without an interview (an interview's own
 * result comes from the interview). Each gives the case an AAPOR disposition, as the outcome of
 * a call does (`OUTCOME_DISPOSITION` in `cati.ts`); in the order the device lists them, the most
 * frequent first.
 */
export const VISIT_OUTCOMES = [
  'nobody_home',
  'respondent_away',
  'appointment',
  'refusal',
  'language_barrier',
  'address_not_found',
  'not_a_dwelling',
] as const;
export type VisitOutcome = (typeof VISIT_OUTCOMES)[number];

/** Disposition each outcome of a visit gives the case. */
export const VISIT_DISPOSITION: Record<VisitOutcome, Disposition> = {
  nobody_home: 'NOBODY_HOME',
  // Someone at home said the person is away: the household was reached (2.21), as a callback.
  respondent_away: 'RESPONDENT_UNAVAILABLE',
  appointment: 'RESPONDENT_UNAVAILABLE',
  refusal: 'REFUSAL',
  language_barrier: 'LANGUAGE_BARRIER',
  address_not_found: 'ADDRESS_NOT_FOUND',
  not_a_dwelling: 'NOT_A_DWELLING',
};

/** Outcomes that finish the case at once (the others leave it for another visit). */
export const visitClosesCase = (o: VisitOutcome) => DISPOSITIONS[VISIT_DISPOSITION[o]].final;

/** Outcomes that need the date and time agreed for the next visit. */
export const needsVisitTime = (o: VisitOutcome) => o === 'appointment';

/** Outcomes that may carry the date and time of the next visit (optional but for an appointment). */
export const takesVisitTime = (o: VisitOutcome) => o === 'appointment' || o === 'respondent_away';
