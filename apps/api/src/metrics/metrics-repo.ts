import { Injectable } from '@nestjs/common';
import { must } from '@wansurvey/schema';
import { sql as ksql, type Selectable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { MssqlCasesTx, type CasesTx } from '../cases/cases-repo.js';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { COUNTED } from '../common/statuses.js';
import { Engine } from '../db/engine.js';
import { instant } from '../db/mssql/instant.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { dayStart, nextDay } from '../stats/zoned-day.js';
import { low, lowOrNull } from '../common/text.js';

/**
 * The database side of goals and interviewer metrics, whichever engine runs (the pattern of
 * `auth/auth-repo.ts`). A transaction here is also a `CasesTx`.
 */
export interface GoalRow {
  id: string;
  tenantId: string;
  projectId: string;
  questionnaireId: string | null;
  userId: string | null;
  frequency: string;
  startsOn: string;
  endsOn: string;
  target: number;
  createdBy: string | null;
  createdAt: Date;
}

export interface GoalListRow {
  id: string;
  userId: string | null;
  name: string | null;
  frequency: string;
  questionnaireId: string | null;
  startsOn: string;
  endsOn: string;
  target: number;
}

export interface MetricsFilter {
  projectId: string;
  from?: string;
  to?: string;
  mode?: string;
  /** Only this person's figures (no team view). */
  userId?: string;
  timezone: string;
}

/** A case as the outcome rates and the disposition table read it. */
export interface OutcomeCase {
  id: string;
  externalId: string;
  questionnaireId: string | null;
  status: string;
  disposition: string | null;
  closure: string | null;
  attempts: number;
  waveId: string | null;
  waveName: string | null;
  updatedAt: Date;
}

export interface MetricsTx extends CasesTx {
  // Goals
  goals(projectId: string, scope: { userId?: string }): Promise<GoalListRow[]>;
  goalCompletes(
    projectId: string,
    g: { userId: string | null; questionnaireId: string | null },
    from: string,
    to: string,
    tz: string,
  ): Promise<number>;
  insertGoal(v: {
    projectId: string;
    userId: string | null;
    frequency: string;
    questionnaireId: string | null;
    startsOn: string;
    endsOn: string;
    target: number;
    createdBy: string;
  }): Promise<GoalRow>;
  goal(projectId: string, id: string): Promise<GoalRow | null>;
  updateGoal(
    id: string,
    patch: { frequency?: string; startsOn?: string; endsOn?: string; target?: number },
  ): Promise<GoalRow>;
  deleteGoal(projectId: string, id: string): Promise<boolean>;

  // Metrics
  statsDaily(f: MetricsFilter): Promise<
    {
      id: string;
      day: string;
      submitted: number;
      completes: number;
      approved: number;
      rejected: number;
    }[]
  >;
  completeInterviews(f: MetricsFilter): Promise<
    {
      id: string;
      active_ms: number;
      items: number;
      specials: number;
      speeding: boolean;
      straight: boolean;
      back: number;
    }[]
  >;
  dialCounts(f: MetricsFilter): Promise<{ id: string; n: number }[]>;
  /**
   * Cases closed by an interviewer's own act in the period (their call or interview was the last
   * thing recorded on a case closed by its result, or by running out of attempts), with the
   * case's final disposition. Cases closed by their deadline or their questionnaire are nobody's.
   */
  finalisedCases(
    f: MetricsFilter,
  ): Promise<{ id: string; disposition: string | null; n: number }[]>;
  /** Each interviewer's calls and face-to-face interviews in the period, by their own result. */
  attemptResults(
    f: MetricsFilter,
  ): Promise<{ id: string; disposition: string | null; n: number }[]>;
  syncLatency(f: MetricsFilter): Promise<{ id: string; s: number | null }[]>;
  /**
   * The project's cases for the outcome rates (withdrawn ones are out of the sample), each with
   * the web outreach that first invited it, if any.
   */
  outcomeCases(projectId: string): Promise<OutcomeCase[]>;
  userNames(ids: string[]): Promise<{ id: string; name: string }[]>;
}

export interface MetricsRepo {
  inTenant<T>(tenantId: string, fn: (t: MetricsTx) => Promise<T>): Promise<T>;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

/** The UTC bounds of a range of local days: from the start of `from` to the end of `to`. */
function bounds(f: MetricsFilter) {
  return {
    from: f.from ? dayStart(f.from, f.timezone) : null,
    to: f.to ? dayStart(nextDay(f.to), f.timezone) : null,
  };
}

type Goal = Selectable<MssqlSchema['interviewer_goals']>;

/** A goal as `GOAL_COLS` reads it: its dates as `YYYY-MM-DD` text. */
function goalRow(
  r: Omit<Goal, 'starts_on' | 'ends_on'> & { starts_on: string; ends_on: string },
): GoalRow {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    questionnaireId: lowOrNull(r.questionnaire_id),
    userId: lowOrNull(r.user_id),
    frequency: r.frequency,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    target: r.target,
    createdBy: lowOrNull(r.created_by),
    createdAt: r.created_at,
  };
}

const GOAL_COLS = ksql.raw(
  `id, tenant_id, project_id, questionnaire_id, user_id, frequency,
   CONVERT(varchar(10), starts_on, 23) AS starts_on, CONVERT(varchar(10), ends_on, 23) AS ends_on,
   target, created_by, created_at`,
);

export class MssqlMetricsTx extends MssqlCasesTx implements MetricsTx {
  async goals(projectId: string, scope: { userId?: string }) {
    const res = await ksql<
      Pick<Goal, 'id' | 'user_id' | 'frequency' | 'questionnaire_id' | 'target'> & {
        // The user is a LEFT JOIN (a goal for everyone has none); the dates are text.
        name: string | null;
        starts_on: string;
        ends_on: string;
      }
    >`
      SELECT g.id, g.user_id, u.name, g.frequency, g.questionnaire_id,
             CONVERT(varchar(10), g.starts_on, 23) AS starts_on,
             CONVERT(varchar(10), g.ends_on, 23) AS ends_on, g.target
      FROM interviewer_goals g LEFT JOIN users u ON u.id = g.user_id
      WHERE g.project_id = ${projectId}
        ${scope.userId ? ksql`AND (g.user_id = ${scope.userId} OR g.user_id IS NULL)` : ksql``}
      ORDER BY g.starts_on, u.name`.execute(this.tx);
    return res.rows.map((r) => ({
      id: low(r.id),
      userId: lowOrNull(r.user_id),
      name: r.name,
      frequency: r.frequency,
      questionnaireId: lowOrNull(r.questionnaire_id),
      startsOn: r.starts_on,
      endsOn: r.ends_on,
      target: r.target,
    }));
  }

  async goalCompletes(
    projectId: string,
    g: { userId: string | null; questionnaireId: string | null },
    from: string,
    to: string,
    tz: string,
  ) {
    const res = await ksql<{ n: number }>`
      SELECT COUNT(*) AS n
      FROM interviews i
      JOIN questionnaire_versions v ON v.id = i.questionnaire_version_id
      WHERE i.project_id = ${projectId}
        ${g.userId ? ksql`AND i.interviewer_id = ${g.userId}` : ksql``}
        AND i.disposition = 'COMPLETE'
        AND i.status IN ('submitted', 'in_review', 'approved', 'returned')
        AND i.entry_pass = 1
        AND i.submitted_at >= ${instant(dayStart(from, tz))}
        AND i.submitted_at < ${instant(dayStart(nextDay(to), tz))}
        ${g.questionnaireId ? ksql`AND v.questionnaire_id = ${g.questionnaireId}` : ksql``}`.execute(
      this.tx,
    );
    return res.rows[0]?.n ?? 0;
  }

  async insertGoal(v: Parameters<MetricsTx['insertGoal']>[0]) {
    const id = randomUUID();
    await this.tx
      .insertInto('interviewer_goals')
      .values({
        id,
        tenant_id: this.tenantId,
        project_id: v.projectId,
        questionnaire_id: v.questionnaireId,
        user_id: v.userId,
        frequency: v.frequency,
        starts_on: v.startsOn,
        ends_on: v.endsOn,
        target: v.target,
        created_by: v.createdBy,
      })
      .execute();
    return must(await this.goal(v.projectId, id), 'the goal just created');
  }

  async goal(projectId: string, id: string) {
    const res = await ksql<Parameters<typeof goalRow>[0]>`
      SELECT ${GOAL_COLS} FROM interviewer_goals
      WHERE id = ${id} AND project_id = ${projectId}`.execute(this.tx);
    return res.rows[0] ? goalRow(res.rows[0]) : null;
  }

  async updateGoal(
    id: string,
    patch: { frequency?: string; startsOn?: string; endsOn?: string; target?: number },
  ) {
    const set = {
      ...(patch.frequency !== undefined ? { frequency: patch.frequency } : {}),
      ...(patch.startsOn !== undefined ? { starts_on: patch.startsOn } : {}),
      ...(patch.endsOn !== undefined ? { ends_on: patch.endsOn } : {}),
      ...(patch.target !== undefined ? { target: patch.target } : {}),
    };
    if (Object.keys(set).length)
      await this.tx.updateTable('interviewer_goals').set(set).where('id', '=', id).execute();
    const res = await ksql<Parameters<typeof goalRow>[0]>`
      SELECT ${GOAL_COLS} FROM interviewer_goals WHERE id = ${id}`.execute(this.tx);
    // Read by the caller in this transaction.
    return goalRow(must(res.rows[0], 'the goal being changed'));
  }

  async deleteGoal(projectId: string, id: string) {
    const r = await this.tx
      .deleteFrom('interviewer_goals')
      .where('id', '=', id)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return Number(r.numDeletedRows) > 0;
  }

  private range(col: string, f: MetricsFilter) {
    const b = bounds(f);
    return ksql`${b.from ? ksql`AND ${ksql.raw(col)} >= ${instant(b.from)}` : ksql``}
      ${b.to ? ksql`AND ${ksql.raw(col)} < ${instant(b.to)}` : ksql``}`;
  }
  private mode(col: string, f: MetricsFilter) {
    return f.mode ? ksql`AND ${ksql.raw(col)} = ${f.mode}` : ksql``;
  }
  private who(col: string, f: MetricsFilter) {
    return f.userId ? ksql`AND ${ksql.raw(col)} = ${f.userId}` : ksql``;
  }

  async statsDaily(f: MetricsFilter) {
    const res = await ksql<{
      id: string;
      day: string;
      submitted: number;
      completes: number;
      approved: number;
      rejected: number;
    }>`
      SELECT interviewer_id AS id, CONVERT(varchar(10), day, 23) AS day, SUM(submitted) AS submitted,
             SUM(completes) AS completes, SUM(approved) AS approved, SUM(rejected) AS rejected
      FROM stats_daily
      WHERE project_id = ${f.projectId} AND interviewer_id IS NOT NULL
        ${f.from ? ksql`AND day >= ${f.from}` : ksql``} ${f.to ? ksql`AND day <= ${f.to}` : ksql``}
        ${this.mode('mode', f)} ${this.who('interviewer_id', f)}
      GROUP BY interviewer_id, day`.execute(this.tx);
    return res.rows.map((r) => ({ ...r, id: low(r.id) }));
  }

  async completeInterviews(f: MetricsFilter) {
    const counted = ksql.join(COUNTED.map((s) => ksql`${s}`));
    const res = await ksql<{
      id: string;
      active_ms: number;
      items: number;
      specials: number;
      speeding: number;
      straight: number;
      back: number;
    }>`
      SELECT i.interviewer_id AS id, i.active_ms,
        (SELECT COUNT(*) FROM OPENJSON(i.answers)) AS items,
        (SELECT COUNT(*) FROM OPENJSON(i.answers) e
          WHERE e.type = 5 AND JSON_PATH_EXISTS(e.[value], '$."$special"') = 1) AS specials,
        JSON_PATH_EXISTS(i.flags, '$.speeding') AS speeding,
        JSON_PATH_EXISTS(i.flags, '$.straightlining') AS straight,
        (SELECT COUNT(*) FROM interview_paradata pd
          WHERE pd.interview_id = i.id AND pd.type = 'navigate_back') AS back
      FROM interviews i
      WHERE i.project_id = ${f.projectId} AND i.interviewer_id IS NOT NULL AND i.entry_pass = 1
        AND i.status IN (${counted}) AND i.disposition = 'COMPLETE'
        ${this.range('i.submitted_at', f)} ${this.mode('i.mode', f)} ${this.who('i.interviewer_id', f)}`.execute(
      this.tx,
    );
    return res.rows.map((r) => ({
      ...r,
      id: low(r.id),
      speeding: !!r.speeding,
      straight: !!r.straight,
    }));
  }

  async dialCounts(f: MetricsFilter) {
    const res = await ksql<{ id: string; n: number }>`
      SELECT interviewer_id AS id, COUNT(*) AS n FROM call_attempts
      WHERE project_id = ${f.projectId} AND mode = 'CATI'
        ${this.range('started_at', f)} ${this.who('interviewer_id', f)}
      GROUP BY interviewer_id`.execute(this.tx);
    return res.rows.map((r) => ({ ...r, id: low(r.id) }));
  }

  async finalisedCases(f: MetricsFilter) {
    const res = await ksql<{ id: string; disposition: string | null; n: number }>`
      SELECT x.who AS id, c.disposition, COUNT(*) AS n
      FROM cases c
      CROSS APPLY (
        SELECT TOP 1 a.who, a.at, a.mode FROM (
          SELECT ca.interviewer_id AS who, ca.ended_at AS at, ca.mode
          FROM call_attempts ca
          WHERE ca.case_id = c.id AND ca.ended_at IS NOT NULL AND ca.disposition IS NOT NULL
          UNION ALL
          SELECT i.interviewer_id, COALESCE(i.submitted_at, i.ended_at), i.mode
          FROM interviews i
          WHERE i.case_id = c.id AND i.entry_pass = 1
            AND i.status NOT IN ('in_progress', 'rejected')
            AND COALESCE(i.submitted_at, i.ended_at) IS NOT NULL
        ) a
        ORDER BY a.at DESC
      ) x
      WHERE c.project_id = ${f.projectId} AND c.status = 'finalised'
        AND (c.closure IS NULL OR c.closure = 'attempts_exhausted') AND x.who IS NOT NULL
        ${this.range('x.at', f)} ${this.mode('x.mode', f)} ${this.who('x.who', f)}
      GROUP BY x.who, c.disposition`.execute(this.tx);
    return res.rows.map((r) => ({ ...r, id: low(r.id) }));
  }

  async attemptResults(f: MetricsFilter) {
    const res = await ksql<{ id: string; disposition: string | null; n: number }>`
      SELECT a.id, a.disposition, COUNT(*) AS n FROM (
        -- Calls, and visits that ended without an interview.
        SELECT interviewer_id AS id, disposition FROM call_attempts
        WHERE project_id = ${f.projectId} AND disposition IS NOT NULL
          ${this.range('started_at', f)} ${this.mode('mode', f)} ${this.who('interviewer_id', f)}
        UNION ALL
        SELECT interviewer_id, disposition FROM interviews
        WHERE project_id = ${f.projectId} AND mode = 'CAPI' AND interviewer_id IS NOT NULL
          AND entry_pass = 1 AND disposition IS NOT NULL AND status <> 'rejected'
          ${this.range('started_at', f)} ${this.mode('mode', f)} ${this.who('interviewer_id', f)}
      ) a
      GROUP BY a.id, a.disposition`.execute(this.tx);
    return res.rows.map((r) => ({ ...r, id: low(r.id) }));
  }

  async syncLatency(f: MetricsFilter) {
    const res = await ksql<{ id: string; s: number | null }>`
      SELECT DISTINCT i.interviewer_id AS id,
        PERCENTILE_CONT(0.5) WITHIN GROUP (
          ORDER BY DATEDIFF_BIG(millisecond, e.at, e.received_at) / 1000.0
        ) OVER (PARTITION BY i.interviewer_id) AS s
      FROM interview_answer_events e JOIN interviews i ON i.id = e.interview_id
      WHERE i.project_id = ${f.projectId} AND i.mode = 'CAPI' AND i.interviewer_id IS NOT NULL
        AND e.received_at IS NOT NULL ${this.range('e.at', f)} ${this.who('i.interviewer_id', f)}`.execute(
      this.tx,
    );
    return res.rows.map((r) => ({ ...r, id: low(r.id) }));
  }

  async outcomeCases(projectId: string) {
    const res = await ksql<
      Pick<
        Selectable<MssqlSchema['cases']>,
        | 'id'
        | 'external_id'
        | 'questionnaire_id'
        | 'status'
        | 'disposition'
        | 'closure'
        | 'attempts'
        | 'updated_at'
      > & { wave_id: string | null; wave_name: string | null }
    >`
      SELECT c.id, c.external_id, c.questionnaire_id, c.status, c.disposition, c.closure,
             c.attempts, c.updated_at, w.id AS wave_id, w.name AS wave_name
      FROM cases c
      OUTER APPLY (SELECT TOP 1 wv.id, wv.name FROM invitations i JOIN waves wv ON wv.id = i.wave_id
                   WHERE i.case_id = c.id ORDER BY i.queued_at, i.id) w
      WHERE c.project_id = ${projectId} AND c.status <> 'withdrawn'
      ORDER BY c.external_id, c.id`.execute(this.tx);
    return res.rows.map((r) => ({
      id: low(r.id),
      externalId: r.external_id,
      questionnaireId: lowOrNull(r.questionnaire_id),
      status: r.status,
      disposition: r.disposition,
      closure: r.closure,
      attempts: r.attempts,
      waveId: lowOrNull(r.wave_id),
      waveName: r.wave_name,
      updatedAt: r.updated_at,
    }));
  }

  async userNames(ids: string[]) {
    const rows = await this.tx
      .selectFrom('users')
      .select(['id', 'name'])
      .where('id', 'in', ids)
      .execute();
    return rows.map((r) => ({ id: low(r.id), name: r.name }));
  }
}

@Injectable()
export class MssqlMetricsRepo implements MetricsRepo {
  private readonly cstore = new CasesStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: MetricsTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlMetricsTx(tx, tenantId, this.cstore)),
    );
  }
}

export const METRICS_REPO = Symbol('METRICS_REPO');
