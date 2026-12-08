import { sql, type Selectable } from 'kysely';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { hasNoContact } from '../registry/registry-store.mssql.js';

/**
 * CATI on SQL Server (Kysely): the call queue's candidates and the lock that serialises one
 * caller's requests, for `cati-repo.ts`. Calls, attempts and what a call does to its case are in
 * `cati-repo.ts`. The rules (calling hours, retries, outcomes) stay in `cati.service.ts`. Takes the transaction of `MssqlDatabase.withTenant`.
 */
export type CaseRow = Selectable<MssqlSchema['cases']>;

export interface QueueQuery {
  projectId: string;
  userId: string;
  /** The questionnaire being called: its cases and those of no questionnaire. */
  questionnaireId?: string;
  /** Pool mode: cases nobody holds can be called too. */
  pool: boolean;
  maxAttempts: number;
  limit: number;
}

export class CatiStore {
  /**
   * One request at a time per caller and project, so a caller never holds two open calls: an
   * application lock owned by the transaction (`sp_getapplock`).
   */
  async lockUserQueue(tx: MssqlTx, projectId: string, userId: string): Promise<void> {
    await sql`
      DECLARE @r int;
      EXEC @r = sp_getapplock @Resource = ${`cati:${projectId}:${userId}`}, @LockMode = N'Exclusive',
        @LockOwner = N'Transaction', @LockTimeout = 30000;
      IF @r < 0 THROW 50040, 'Could not take the call queue lock', 1;`.execute(tx);
  }

  /**
   * The cases a person can call now, best first: a booked callback, one for them, one never
   * called, higher priority, longest without a call. The conditions of the queue:
   * callable status and mode, held by the person (or free in pool mode), not locked by someone
   * else, due, attempts left (or a callback), a valid phone, an active questionnaire, not downloaded
   * to a device and not being interviewed face to face.
   */
  async candidates(tx: MssqlTx, q: QueueQuery): Promise<CaseRow[]> {
    const res = await sql<CaseRow>`
      SELECT TOP (${q.limit}) c.* FROM cases c
      WHERE c.project_id = ${q.projectId}
        ${q.questionnaireId ? sql`AND (c.questionnaire_id = ${q.questionnaireId} OR c.questionnaire_id IS NULL)` : sql``}
        AND c.status IN ('fresh', 'assigned', 'in_progress')
        AND (c.mode_preference IS NULL OR c.mode_preference = 'CATI')
        AND ${q.pool ? sql`(c.assigned_to = ${q.userId} OR c.assigned_to IS NULL)` : sql`c.assigned_to = ${q.userId}`}
        AND (c.call_lock_until IS NULL OR c.call_lock_until < SYSDATETIMEOFFSET() OR c.call_lock_user_id = ${q.userId})
        AND (c.next_contact_at IS NULL OR c.next_contact_at <= SYSDATETIMEOFFSET() OR c.queue_pin_user_id = ${q.userId})
        AND (c.attempts < ${q.maxAttempts} OR c.disposition = 'CALLBACK')
        AND EXISTS (SELECT 1 FROM contacts ct WHERE ct.case_id = c.id AND ct.type = 'phone' AND ct.valid = 1)
        AND NOT EXISTS (SELECT 1 FROM questionnaires qq WHERE qq.id = c.questionnaire_id AND qq.state <> 'active')
        AND c.checked_out_device IS NULL
        AND NOT ${hasNoContact('c', 'CATI')}
        AND NOT EXISTS (SELECT 1 FROM interviews iv WHERE iv.case_id = c.id AND iv.status = 'in_progress' AND iv.mode <> 'CATI')
      ORDER BY
        CASE WHEN c.queue_pin_user_id = ${q.userId} THEN 1 ELSE 0 END DESC,
        CASE WHEN c.disposition = 'CALLBACK' AND c.next_contact_at IS NOT NULL THEN 1 ELSE 0 END DESC,
        CASE WHEN c.callback_user_id = ${q.userId} THEN 1 ELSE 0 END DESC,
        CASE WHEN c.attempts = 0 THEN 1 ELSE 0 END DESC,
        c.priority DESC,
        c.last_attempt_at ASC,
        c.created_at,
        c.id`.execute(tx);
    return res.rows.map((r) => ({ ...r, id: r.id.toLowerCase() }));
  }
}
