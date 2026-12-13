import {
  finalDisposition,
  VISIT_DISPOSITION,
  visitClosesCase,
  type Disposition,
  type VisitOutcome,
} from '@wansurvey/schema';

/** What a visit without an interview does to its case. */
export interface VisitDecision {
  /** The visit's own disposition (`VISIT_DISPOSITION`). */
  disposition: Disposition;
  /** The case closes with this visit. */
  final: boolean;
  /** It closes because the project's visits ran out (`closure` `attempts_exhausted`). */
  exhausted: boolean;
  /** The case's disposition from now on: the visit's, or the final one of its whole history. */
  caseDisposition: string;
  /** When the case is to be visited again (an appointment), while it stays open. */
  nextContactAt: Date | null;
}

/**
 * Applies the project's contact rules to a visit, as the telephone does to a call (`outcome` in
 * `cati.service.ts`): a refusal, a language barrier or an address not to be visited close the
 * case; any other outcome leaves it open until the case has had `maxVisits` visits, and the last
 * one closes it, unless the household agreed an appointment (it asked to be visited again, as a
 * callback does not use up a call either). A case that closes takes the final disposition of
 * everything recorded about it (`finalDisposition`): an interview or a refusal of an earlier
 * contact beats nobody at home now.
 *
 * `visitsBefore`: the case's earlier visits without an interview (calls do not count);
 * `history`: the dispositions recorded about the case so far (`dispositionHistory`).
 */
export function decideVisit(v: {
  outcome: VisitOutcome;
  appointmentAt: Date | null;
  visitsBefore: number;
  maxVisits: number;
  history: readonly string[];
}): VisitDecision {
  const disposition = VISIT_DISPOSITION[v.outcome];
  const closes = visitClosesCase(v.outcome);
  const exhausted = !closes && v.outcome !== 'appointment' && v.visitsBefore + 1 >= v.maxVisits;
  const final = closes || exhausted;
  return {
    disposition,
    final,
    exhausted,
    caseDisposition: final
      ? finalDisposition([...v.history, disposition], 'NON_CONTACT')
      : disposition,
    nextContactAt: final ? null : v.appointmentAt,
  };
}
