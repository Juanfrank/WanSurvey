import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { refreshDue } from './due.js';

/**
 * The writes of cases that the repositories share (`cases-repo.ts` and the ones built on it):
 * the append-only history and assignment under row locks. Takes the transaction of
 * `MssqlDatabase.withTenant`. The queries of cases, sample fields and contacts are in
 * `cases-repo.ts` and `sampling-repo.ts`.
 *
 * Bulk writes send ONE JSON parameter and open it with OPENJSON: SQL Server allows 2100 parameters
 * per statement, which a row-by-row INSERT of a large sample would exceed.
 */

/** Ids per statement when they travel as parameters (the limit is 2100). */
const ID_CHUNK = 1000;
const chunks = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

export class CasesStore {
  // History (append-only)

  async addEvents(
    tx: MssqlTx,
    tenantId: string,
    actorUserId: string | null,
    events: { caseId: string; type: string; details?: Record<string, unknown> }[],
  ): Promise<void> {
    for (const part of chunks(events, 2000)) {
      if (!part.length) continue;
      const rows = part.map((e) => ({
        id: randomUUID(),
        caseId: e.caseId,
        type: e.type,
        details: JSON.stringify(e.details ?? {}),
      }));
      await sql`
        INSERT INTO case_events (id, tenant_id, case_id, type, details, actor_user_id)
        SELECT j.id, ${tenantId}, j.caseId, j.type, j.details, ${actorUserId}
        FROM OPENJSON(${JSON.stringify(rows)}) WITH (
          id uniqueidentifier, caseId uniqueidentifier, type nvarchar(64), details nvarchar(max)
        ) j`.execute(tx);
    }
  }

  // Assignment

  /**
   * Gives cases to a person (or takes them back with `userId` null): fresh cases become assigned
   * and, on unassigning, assigned ones become fresh again. Rows are locked first, so two
   * supervisors assigning the same cases queue up. Cases that already belong to the person, or do
   * not meet `only`, are left alone. Returns the cases changed; the caller writes the history events.
   */
  async assignRows(
    tx: MssqlTx,
    v: {
      projectId: string;
      caseIds: string[];
      userId: string | null;
      only?: { statuses?: string[]; unassigned?: boolean; holder?: string };
    },
  ): Promise<{ id: string; from: string | null }[]> {
    let changed: { id: string; from: string | null }[] = [];
    for (const part of chunks(v.caseIds, ID_CHUNK)) {
      let q = sql<Pick<Selectable<MssqlSchema['cases']>, 'id'> & { from: string | null }>`
        SELECT id, assigned_to AS [from] FROM cases WITH (UPDLOCK, ROWLOCK)
        WHERE project_id = ${v.projectId} AND id IN (${sql.join(part)})`;
      if (v.only?.statuses?.length) q = sql`${q} AND status IN (${sql.join(v.only.statuses)})`;
      if (v.only?.unassigned) q = sql`${q} AND assigned_to IS NULL`;
      if (v.only?.holder) q = sql`${q} AND assigned_to = ${v.only.holder}`;
      q = sql`${q} ORDER BY id`;
      const before = (await q.execute(tx)).rows
        .map((r) => ({ id: r.id.toLowerCase(), from: r.from?.toLowerCase() ?? null }))
        .filter((b) => b.from !== v.userId);
      if (!before.length) continue;
      await tx
        .updateTable('cases')
        .set({
          assigned_to: v.userId,
          assigned_at: v.userId ? sql<Date>`SYSDATETIMEOFFSET()` : null,
          status: v.userId
            ? sql<string>`CASE WHEN status = 'fresh' THEN 'assigned' ELSE status END`
            : sql<string>`CASE WHEN status = 'assigned' THEN 'fresh' ELSE status END`,
          updated_at: sql<Date>`SYSDATETIMEOFFSET()`,
        })
        .where(
          'id',
          'in',
          before.map((b) => b.id),
        )
        .execute();
      changed = changed.concat(before);
    }
    // Assigning (or taking back) starts (or ends) a deadline counted from the assignment.
    await refreshDue(
      tx,
      v.projectId,
      changed.map((c) => c.id),
    );
    return changed;
  }
}
