import { sql as ksql, type RawBuilder, type Selectable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { chunks } from '../common/chunks.js';
import { low } from '../common/text.js';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { refreshDueOf } from './due.js';
import { decisionsJson, finalDispositions } from './final-disposition.js';

/**
 * Closing fieldwork closes the cases still pending, in one of two ways, kept in `cases.closure`
 * so that the same closing can be undone when it is reopened:
 * - `fieldwork_closed`: the questionnaire's fieldwork was closed (`questionnaire_completed`);
 * - `project_closed`: the project was closed (or archived) with the case still pending.
 */
export type FieldworkClosure = 'fieldwork_closed' | 'project_closed';

/** The cases a closing reaches: a questionnaire's or a whole project's. */
export type ClosureScope = { questionnaireId: string } | { projectId: string };

const inScope = (s: ClosureScope): RawBuilder<unknown> =>
  'questionnaireId' in s
    ? ksql`c.questionnaire_id = ${s.questionnaireId}`
    : ksql`c.project_id = ${s.projectId}`;

/**
 * A pending case that a closing closes: new or assigned, not on a device and not being
 * interviewed. Those are left to finish (what is done on a device before the close is still
 * received; an interview in progress still closes its case when it is sent).
 */
const PENDING = ksql`c.status IN ('fresh', 'assigned') AND c.checked_out_device IS NULL
  AND NOT EXISTS (SELECT 1 FROM interviews iv
                  WHERE iv.case_id = c.id AND iv.status = 'in_progress')`;

/** What a closing of this scope would do now: how many cases close, how many stay open. */
export async function closingCounts(
  tx: MssqlTx,
  scope: ClosureScope,
): Promise<{ closable: number; keptOpen: number }> {
  const r = await ksql<{ closable: number; keptOpen: number }>`
    SELECT COALESCE(SUM(x.pending), 0) AS closable, COALESCE(SUM(1 - x.pending), 0) AS keptOpen
    FROM (
      -- Per case first: SQL Server does not aggregate over a subquery (NOT EXISTS).
      SELECT CASE WHEN ${PENDING} THEN 1 ELSE 0 END AS pending
      FROM cases c
      WHERE ${inScope(scope)} AND c.status IN ('fresh', 'assigned', 'in_progress')
    ) x`.execute(tx);
  const row = r.rows[0];
  return { closable: row?.closable ?? 0, keptOpen: row?.keptOpen ?? 0 };
}

/** How many cases of this scope a closing closed and are still closed by it. */
export async function closedBy(
  tx: MssqlTx,
  scope: ClosureScope,
  closure: FieldworkClosure,
): Promise<number> {
  const r = await ksql<{ n: number }>`
    SELECT COUNT(*) AS n FROM cases c
    WHERE ${inScope(scope)} AND c.status = 'finalised' AND c.closure = ${closure}`.execute(tx);
  return r.rows[0]?.n ?? 0;
}

/**
 * Closes the pending cases of the scope (locked first), each with the final disposition of its
 * history (`finalDisposition`: a refusal or a no-answer is kept; FIELDWORK_CLOSED, 3.90, only
 * when nothing was recorded), and records a `closed` event on each; returns how many.
 */
export async function closePendingCases(
  tx: MssqlTx,
  v: { tenantId: string; actorUserId: string; scope: ClosureScope; closure: FieldworkClosure },
): Promise<number> {
  const pending = await ksql<Pick<Selectable<MssqlSchema['cases']>, 'id'>>`
    SELECT c.id FROM cases c WITH (UPDLOCK, ROWLOCK)
    WHERE ${inScope(v.scope)} AND ${PENDING}`.execute(tx);
  const finals = await finalDispositions(
    tx,
    pending.rows.map((r) => low(r.id)),
    'FIELDWORK_CLOSED',
  );
  const closed: (Pick<Selectable<MssqlSchema['cases']>, 'id' | 'disposition'> & {
    was_disposition: string | null;
    was_next_contact_at: Date | null;
  })[] = [];
  for (const part of chunks([...finals], 1000)) {
    // What the case had before is kept with the event, for reopening it as it was.
    const done = await ksql<(typeof closed)[number]>`
      UPDATE c SET status = 'finalised', disposition = j.d, closure = ${v.closure},
                   next_contact_at = NULL, updated_at = SYSDATETIMEOFFSET()
      OUTPUT inserted.id, inserted.disposition, deleted.disposition AS was_disposition,
             deleted.next_contact_at AS was_next_contact_at
      FROM cases c
      JOIN OPENJSON(${decisionsJson(new Map(part))})
        WITH (id uniqueidentifier '$.id', d nvarchar(64) '$.d') j ON j.id = c.id
      WHERE ${inScope(v.scope)} AND ${PENDING}`.execute(tx);
    closed.push(...done.rows);
  }
  const reason = v.closure === 'project_closed' ? 'project_closed' : 'questionnaire_completed';
  for (const part of chunks(closed, 300))
    await tx
      .insertInto('case_events')
      .values(
        part.map((c) => ({
          id: randomUUID(),
          tenant_id: v.tenantId,
          case_id: c.id,
          actor_user_id: v.actorUserId,
          type: 'closed',
          details: JSON.stringify({
            ...v.scope,
            reason,
            disposition: c.disposition,
            previous: {
              disposition: c.was_disposition,
              nextContactAt: c.was_next_contact_at
                ? new Date(c.was_next_contact_at).toISOString()
                : null,
            },
          }),
        })),
      )
      .execute();
  return closed.length;
}

/**
 * Reopens the cases of the scope that this kind of closing closed, as they were: each goes back
 * to whoever held it (or to the unassigned ones) with the disposition and the next contact it
 * had before (kept with its `closed` event), and a new deadline period from now, as a case
 * reopened by hand. Returns how many.
 */
export async function reopenClosedCases(
  tx: MssqlTx,
  v: { tenantId: string; actorUserId: string; scope: ClosureScope; closure: FieldworkClosure },
): Promise<number> {
  const res = await ksql<Pick<Selectable<MssqlSchema['cases']>, 'id' | 'status'>>`
    UPDATE c SET
      status = CASE WHEN c.assigned_to IS NULL THEN 'fresh' ELSE 'assigned' END,
      disposition = JSON_VALUE(e.details, '$.previous.disposition'),
      next_contact_at = TRY_CAST(JSON_VALUE(e.details, '$.previous.nextContactAt')
                                 AS datetimeoffset),
      closure = NULL, updated_at = SYSDATETIMEOFFSET(), due_restart_at = SYSDATETIMEOFFSET()
    OUTPUT inserted.id, inserted.status
    FROM cases c
    OUTER APPLY (SELECT TOP 1 ev.details FROM case_events ev
                 WHERE ev.case_id = c.id AND ev.type = 'closed'
                 ORDER BY ev.at DESC, ev.id DESC) e
    WHERE ${inScope(v.scope)} AND c.status = 'finalised' AND c.closure = ${v.closure}`.execute(tx);
  const ids = res.rows.map((r) => low(r.id));
  await refreshDueOf(tx, ids);
  const reopened = v.closure === 'project_closed' ? 'project_reopened' : 'questionnaire_reopened';
  for (const part of chunks(res.rows, 300))
    await tx
      .insertInto('case_events')
      .values(
        part.map((c) => ({
          id: randomUUID(),
          tenant_id: v.tenantId,
          case_id: c.id,
          actor_user_id: v.actorUserId,
          type: 'status_changed',
          details: JSON.stringify({ from: 'finalised', to: c.status, reopened, ...v.scope }),
        })),
      )
      .execute();
  return ids.length;
}
