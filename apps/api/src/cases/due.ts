import { createHash } from 'node:crypto';
import { sql, type RawBuilder, type Selectable } from 'kysely';
import { caseDueAt, caseExpiryOf, projectSettings, type CaseExpiry } from '@wansurvey/schema';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';

/**
 * Each open case keeps its deadline in `cases.due_at` (migration 0037), computed here with the
 * shared `caseDueAt` (the project's time zone, business days, holidays, end of day). A case is
 * computed again when what it was computed from changed: its starting instant (`due_anchor`:
 * the assignment, its addition or its reopening) or the rule and time zone of the project
 * (`due_rule`, a fingerprint). So one call fits every case after any change, and the writes that
 * assign, add or reopen cases only have to call it with the ids they touched.
 */

/** Open cases: the ones a deadline applies to. */
export const OPEN_STATUSES = ['fresh', 'assigned', 'in_progress'] as const;

/** The same as SQL literals (N'…'), so the filtered index `cases_due_rule_idx` applies. */
const OPEN_SQL = sql.raw(OPEN_STATUSES.map((s) => `N'${s}'`).join(', '));

/** Cases computed per round trip. */
const BATCH = 2000;

export interface ProjectDueRule {
  rule: CaseExpiry | null;
  tz: string;
  /** The fingerprint kept on each case computed with this rule and time zone. */
  fingerprint: string;
}

/** The fingerprint of a rule in a time zone (`none` when cases do not expire). */
export function dueFingerprint(rule: CaseExpiry | null, tz: string): string {
  if (!rule) return 'none';
  const key = JSON.stringify([
    rule.from,
    rule.fromDate,
    rule.fromTime,
    rule.amount,
    rule.unit,
    rule.dayKind,
    [...new Set(rule.holidays)].sort(),
    rule.exactTime,
    tz,
  ]);
  return createHash('sha256').update(key).digest('hex').slice(0, 40);
}

export async function projectDueRule(
  tx: MssqlTx,
  projectId: string,
): Promise<ProjectDueRule | null> {
  const p = await tx
    .selectFrom('projects')
    .select(['settings', 'timezone'])
    .where('id', '=', projectId)
    .executeTakeFirst();
  if (!p) return null;
  const stored: unknown = typeof p.settings === 'string' ? JSON.parse(p.settings) : p.settings;
  const rule = caseExpiryOf(projectSettings(stored).fieldwork);
  const tz = p.timezone || 'UTC';
  return { rule, tz, fingerprint: dueFingerprint(rule, tz) };
}

/** The instant a case's deadline counts from under the rule, as SQL over `cases c`. */
function anchorOf(rule: CaseExpiry | null): RawBuilder<Date | null> {
  if (!rule) return sql`CAST(NULL AS datetimeoffset(3))`;
  if (rule.from === 'assigned') return sql`c.assigned_at`;
  if (rule.from === 'added') return sql`COALESCE(c.due_restart_at, c.created_at)`;
  // A project date (or a fixed deadline): the same for every case, unless it was reopened.
  return sql`c.due_restart_at`;
}

/**
 * Computes the deadline of the project's open cases whose deadline is missing or out of date
 * (only among `ids` when given); returns how many were written. `rule` only looks for cases
 * never computed or computed with another rule (an index seek, cheap enough before a list is
 * read); `all` also for cases whose starting instant changed (a scan of the open cases, for the
 * hourly job and after writes, which give `ids`).
 *
 * A whole project is computed by one transaction at a time (an application lock): after a new
 * rule, simultaneous readers would otherwise all rewrite the same rows. `wait: false` (readers)
 * leaves the work to whoever holds the lock.
 */
export async function refreshDue(
  tx: MssqlTx,
  projectId: string,
  ids?: string[],
  opts: { known?: ProjectDueRule; check?: 'rule' | 'all'; wait?: boolean } = {},
): Promise<number> {
  const known = opts.known;
  const check = opts.check ?? 'all';
  if (ids && !ids.length) return 0;
  const p = known ?? (await projectDueRule(tx, projectId));
  if (!p) return 0;
  const resource = `case-due:${projectId.toLowerCase()}`;
  if (!ids) {
    const got = await sql<{ r: number }>`
      DECLARE @r int;
      EXEC @r = sp_getapplock @Resource = ${resource}, @LockMode = 'Exclusive',
        @LockOwner = 'Transaction', @LockTimeout = ${opts.wait === false ? 0 : 30_000};
      SELECT @r AS r;`.execute(tx);
    if ((got.rows[0]?.r ?? -1) < 0) return 0;
  }
  const n = await compute(tx, projectId, p, check, ids);
  // (On an error the transaction ends, and the lock with it.)
  if (!ids)
    await sql`EXEC sp_releaseapplock @Resource = ${resource}, @LockOwner = 'Transaction'`.execute(
      tx,
    );
  return n;
}

async function compute(
  tx: MssqlTx,
  projectId: string,
  p: ProjectDueRule,
  check: 'rule' | 'all',
  ids?: string[],
): Promise<number> {
  const anchor = anchorOf(p.rule);
  const scopes = ids ? chunk(ids, BATCH) : [null];
  let written = 0;
  for (const part of scopes) {
    let last = '';
    for (;;) {
      const res = await sql<
        Pick<
          Selectable<MssqlSchema['cases']>,
          'id' | 'assigned_at' | 'created_at' | 'due_restart_at'
        > & { anchor: Date | null }
      >`
        SELECT TOP (${BATCH}) c.id, c.assigned_at, c.created_at, c.due_restart_at,
               ${anchor} AS anchor
        FROM cases c
        WHERE c.project_id = ${projectId}
          AND c.status IN (${OPEN_SQL})
          ${part ? sql`AND c.id IN (SELECT CAST(j.[value] AS uniqueidentifier) FROM OPENJSON(${JSON.stringify(part)}) j)` : sql``}
          AND (c.due_rule IS NULL OR c.due_rule <> ${p.fingerprint}
            ${
              check === 'all'
                ? sql`OR (${anchor} IS NULL AND c.due_anchor IS NOT NULL)
            OR (${anchor} IS NOT NULL AND (c.due_anchor IS NULL OR c.due_anchor <> ${anchor}))`
                : sql``
            })
        ORDER BY c.id`.execute(tx);
      const head = res.rows[0];
      if (!head) break;
      // The same first row twice: nothing written last time would be written now either.
      const first = head.id.toLowerCase();
      if (first === last) break;
      last = first;
      const rows = res.rows.map((r) => ({
        id: r.id,
        d: p.rule
          ? (caseDueAt(p.rule, p.tz, {
              assignedAt: r.assigned_at,
              addedAt: r.created_at,
              restartedAt: r.due_restart_at,
            })?.toISOString() ?? null)
          : null,
        a: r.anchor ? new Date(r.anchor).toISOString() : null,
      }));
      await sql`
        UPDATE c SET due_at = j.d, due_anchor = j.a, due_rule = ${p.fingerprint}
        FROM cases c
        JOIN OPENJSON(${JSON.stringify(rows)}) WITH (
          id uniqueidentifier, d datetimeoffset(3), a datetimeoffset(3)
        ) j ON j.id = c.id`.execute(tx);
      written += rows.length;
      if (res.rows.length < BATCH) break;
    }
  }
  return written;
}

/** The same for cases of any project, by id (a case released or reopened by its id alone). */
export async function refreshDueOf(tx: MssqlTx, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const byProject = new Map<string, string[]>();
  for (const part of chunk(ids, BATCH)) {
    const rows = await tx
      .selectFrom('cases')
      .select(['id', 'project_id'])
      .where('id', 'in', part)
      .execute();
    for (const r of rows) {
      const k = r.project_id.toLowerCase();
      byProject.set(k, [...(byProject.get(k) ?? []), r.id.toLowerCase()]);
    }
  }
  let n = 0;
  for (const [projectId, own] of byProject) n += await refreshDue(tx, projectId, own);
  return n;
}

const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));
