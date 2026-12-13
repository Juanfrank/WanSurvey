import type { MssqlTx } from '../db/mssql/database.js';
import { low } from '../common/text.js';

/** A face-to-face visit without an interview, as the case's history shows it. */
export interface VisitRow {
  id: string;
  at: Date;
  outcome: string;
  disposition: string | null;
  /** The date and time agreed for the next visit, if any. */
  appointmentAt: Date | null;
  note: string | null;
  interviewer: string | null;
}

/**
 * A case's visits without an interview, newest first: the attempts of mode CAPI (0054), which
 * the device that made them sent. For the device's copy of the case, the case's details and the
 * contact rules (how many visits it has had).
 */
export async function caseVisits(tx: MssqlTx, caseId: string): Promise<VisitRow[]> {
  const rows = await tx
    .selectFrom('call_attempts as a')
    .leftJoin('users as u', 'u.id', 'a.interviewer_id')
    .select([
      'a.id',
      'a.started_at',
      'a.outcome',
      'a.disposition',
      'a.callback_at',
      'a.note',
      'u.name as interviewer',
    ])
    .where('a.case_id', '=', caseId)
    .where('a.mode', '=', 'CAPI')
    .orderBy('a.started_at', 'desc')
    .execute();
  return rows.map((r) => ({
    id: low(r.id),
    at: r.started_at,
    outcome: r.outcome ?? '',
    disposition: r.disposition,
    appointmentAt: r.callback_at,
    note: r.note,
    interviewer: r.interviewer,
  }));
}
