import { Injectable } from '@nestjs/common';
import type { ExportInterview } from '@wansurvey/exporters';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { sql as ksql, type Selectable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { MssqlCasesTx, type CasesTx } from '../cases/cases-repo.js';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { COUNTED } from '../common/statuses.js';
import { Engine } from '../db/engine.js';
import { instant } from '../db/mssql/instant.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { dayStart, nextDay } from '../stats/zoned-day.js';
import { readJson } from '../db/mssql/json.js';
import { low } from '../common/text.js';

/**
 * The reads behind toplines, crosstabs, exports and share links, whichever engine runs (the
 * pattern of `auth/auth-repo.ts`). A transaction here is also a `CasesTx`.
 */
export interface ReadFilter {
  questionnaireId?: string;
  mode?: string;
  from?: string;
  to?: string;
  interviewerId?: string;
  approvedOnly?: boolean;
}

export interface ReadSource {
  questionnaireId: string;
  versionId: string;
  name: string;
  compiled: CompiledQuestionnaire;
  tz: string;
}

export interface ReadPage {
  after: { at: string; id: string } | null;
  size: number;
}

export interface ShareRow {
  id: string;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  tokenEnc: string;
  /** The summary it opens counts approved interviews only. */
  approvedOnly: boolean;
}

export interface AnalysisTx extends CasesTx {
  /**
   * The project's questionnaires that have a published version: first the one whose last interview
   * was submitted most recently (the one shown when none is chosen), then those without interviews,
   * newest published first.
   */
  questionnairesWithVersions(
    projectId: string,
  ): Promise<{ id: string; name: string; version: number }[]>;
  /** The latest version of a questionnaire, with the project's zone. */
  latestVersion(
    projectId: string,
    questionnaireId: string,
  ): Promise<{ id: string; name: string; compiled: CompiledQuestionnaire; tz: string } | null>;
  readInterviews(
    projectId: string,
    src: ReadSource,
    f: ReadFilter,
    opts: { paradata?: boolean; completesOnly?: boolean },
    page: ReadPage | null,
  ): Promise<{ interviews: ExportInterview[]; after: { at: string; id: string } | null }>;
  /** A cheap fingerprint of the project's interviews and published versions. */
  dataStamp(projectId: string): Promise<string>;
  projectBrief(
    projectId: string,
  ): Promise<{ name: string; code: string; settings: unknown } | null>;

  // Share links
  shareLinks(projectId: string): Promise<ShareRow[]>;
  createShareLink(v: {
    projectId: string;
    tokenHash: string;
    tokenEnc: string;
    createdBy: string;
    expiresAt: Date | null;
    approvedOnly: boolean;
  }): Promise<string>;
  revokeShareLink(projectId: string, id: string): Promise<boolean>;
  /** The project a link opens and whether it shows approved interviews only. */
  shareLinkInfo(id: string): Promise<{ projectId: string; approvedOnly: boolean } | null>;
}

export interface AnalysisRepo {
  inTenant<T>(tenantId: string, fn: (t: AnalysisTx) => Promise<T>): Promise<T>;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

type Row = {
  id: string;
  caseId: string | null;
  caseCode: string | null;
  mode: string;
  status: string;
  disposition: string | null;
  exitReason: string | null;
  interviewer: string | null;
  startedAt: Date;
  submittedAt: Date | null;
  activeMs: number;
  version: number;
  language: string;
  answers: Record<string, unknown>;
  flags: Record<string, unknown>;
  context: ExportInterview['context'];
  back: number | null;
  notes: number | null;
  pauses: number | null;
  warnings: number | null;
  role: string | null;
  stratum: string | null;
  prob: number | null;
  weight: number | null;
  pageAt: string;
};

function shape(
  rows: Row[],
  paradata: boolean | undefined,
  page: ReadPage | null,
): { interviews: ExportInterview[]; after: { at: string; id: string } | null } {
  const last = rows.at(-1);
  return {
    after: page && last && rows.length === page.size ? { at: last.pageAt, id: last.id } : null,
    interviews: rows.map(({ role, stratum, prob, weight, pageAt: _at, ...r }) => ({
      ...r,
      sampling: { role, stratum, prob, weight },
      paradata: paradata
        ? {
            backMoves: r.back ?? 0,
            notes: r.notes ?? 0,
            pauses: r.pauses ?? 0,
            warnings: r.warnings ?? 0,
          }
        : undefined,
    })),
  };
}

export class MssqlAnalysisTx extends MssqlCasesTx implements AnalysisTx {
  async questionnairesWithVersions(projectId: string) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['questionnaires']>, 'id' | 'name'> & {
        // MAX over the questionnaire's versions, of which the JOIN keeps at least one.
        version: number;
      }
    >`
      SELECT x.id, x.name, x.version FROM (
        SELECT q.id, q.name, MAX(v.version) AS version, MAX(v.published_at) AS published,
          (SELECT MAX(i.submitted_at) FROM interviews i
            JOIN questionnaire_versions iv ON iv.id = i.questionnaire_version_id
            WHERE iv.questionnaire_id = q.id) AS last_submitted
        FROM questionnaires q JOIN questionnaire_versions v ON v.questionnaire_id = q.id
        WHERE q.project_id = ${projectId}
        GROUP BY q.id, q.name
      ) x
      ORDER BY CASE WHEN x.last_submitted IS NULL THEN 1 ELSE 0 END, x.last_submitted DESC,
        x.published DESC`.execute(this.tx);
    return res.rows.map((r) => ({ ...r, id: low(r.id) }));
  }

  async latestVersion(projectId: string, questionnaireId: string) {
    const r = await this.tx
      .selectFrom('questionnaire_versions as v')
      .innerJoin('questionnaires as q', 'q.id', 'v.questionnaire_id')
      .innerJoin('projects as p', 'p.id', 'q.project_id')
      .select(['v.id', 'q.name', 'v.compiled', 'p.timezone as tz'])
      .where('q.id', '=', questionnaireId)
      .where('q.project_id', '=', projectId)
      .orderBy('v.version', 'desc')
      .top(1)
      .executeTakeFirst();
    return r
      ? {
          id: low(r.id),
          name: r.name,
          compiled: readJson<CompiledQuestionnaire>(r.compiled),
          tz: r.tz,
        }
      : null;
  }

  async readInterviews(
    projectId: string,
    src: ReadSource,
    f: ReadFilter,
    opts: { paradata?: boolean; completesOnly?: boolean },
    page: ReadPage | null,
  ) {
    const statuses = ksql.join(
      (f.approvedOnly ? ['approved'] : [...COUNTED]).map((s) => ksql`${s}`),
    );
    const from = f.from ? dayStart(f.from, src.tz) : null;
    const to = f.to ? dayStart(nextDay(f.to), src.tz) : null;
    const paradataCols = opts.paradata
      ? ksql`, pd.back, pd.notes, pd.pauses, pd.warnings`
      : ksql`, NULL AS back, NULL AS notes, NULL AS pauses, NULL AS warnings`;
    const paradataJoin = opts.paradata
      ? ksql`OUTER APPLY (
          SELECT SUM(CASE WHEN type = 'navigate_back' THEN 1 ELSE 0 END) AS back,
                 SUM(CASE WHEN type = 'note_added' THEN 1 ELSE 0 END) AS notes,
                 SUM(CASE WHEN type = 'pause' THEN 1 ELSE 0 END) AS pauses,
                 SUM(CASE WHEN type = 'warning_confirmed' THEN 1 ELSE 0 END) AS warnings
          FROM interview_paradata pd WHERE pd.interview_id = i.id) pd`
      : ksql``;
    const res = await ksql<
      Pick<
        Selectable<MssqlSchema['interviews']>,
        | 'id'
        | 'case_id'
        | 'mode'
        | 'status'
        | 'disposition'
        | 'exit_reason'
        | 'started_at'
        | 'active_ms'
        | 'language'
        | 'answers'
        | 'flags'
      > &
        Pick<Selectable<MssqlSchema['questionnaire_versions']>, 'version'> & {
          // Only submitted interviews are read.
          submitted_at: Date;
          // The interviewer, the case and its frame unit are LEFT JOINs.
          case_code: string | null;
          interviewer: string | null;
          role: string | null;
          stratum: string | null;
          prob: number | null;
          weight: number | null;
          // SUMs over the paradata: NULL without any, or without the paradata asked for.
          back: number | null;
          notes: number | null;
          pauses: number | null;
          warnings: number | null;
          page_at: string;
          // What the routing read besides the answers (JSON_QUERY: NULL when absent).
          case_data: string | null;
          params: string | null;
        }
    >`
      SELECT ${page ? ksql`TOP (${page.size})` : ksql``}
             i.id, i.case_id, c.external_id AS case_code, i.mode, i.status, i.disposition, i.exit_reason,
             u.name AS interviewer, c.selection_role AS role, fu.stratum,
             c.inclusion_prob AS prob, c.base_weight AS weight, i.started_at, i.submitted_at,
             i.active_ms, v.version, i.language, i.answers, i.flags,
             CONVERT(varchar(40), i.submitted_at, 127) AS page_at,
             JSON_QUERY(i.context, '$.case') AS case_data, JSON_QUERY(i.context, '$.params') AS params
             ${paradataCols}
      FROM interviews i
      JOIN questionnaire_versions v ON v.id = i.questionnaire_version_id
      LEFT JOIN users u ON u.id = i.interviewer_id
      LEFT JOIN cases c ON c.id = i.case_id
      LEFT JOIN frame_units fu ON fu.id = c.frame_unit_id
      ${paradataJoin}
      WHERE i.project_id = ${projectId} AND v.questionnaire_id = ${src.questionnaireId}
        AND i.entry_pass = 1 AND i.status IN (${statuses})
        ${opts.completesOnly ? ksql`AND i.disposition = 'COMPLETE'` : ksql``}
        ${f.mode ? ksql`AND i.mode = ${f.mode}` : ksql``}
        ${f.interviewerId ? ksql`AND i.interviewer_id = ${f.interviewerId}` : ksql``}
        ${from ? ksql`AND i.submitted_at >= ${instant(from)}` : ksql``}
        ${to ? ksql`AND i.submitted_at < ${instant(to)}` : ksql``}
        AND i.submitted_at IS NOT NULL
        ${
          page?.after
            ? ksql`AND (i.submitted_at > CAST(${page.after.at} AS datetimeoffset(3))
                    OR (i.submitted_at = CAST(${page.after.at} AS datetimeoffset(3))
                        AND i.id > CAST(${page.after.id} AS uniqueidentifier)))`
            : ksql``
        }
      ORDER BY i.submitted_at, i.id`.execute(this.tx);
    const rows = res.rows.map((r) => ({
      id: low(r.id),
      caseId: r.case_id ? low(r.case_id) : null,
      caseCode: r.case_code,
      mode: r.mode,
      status: r.status,
      disposition: r.disposition,
      exitReason: r.exit_reason,
      interviewer: r.interviewer,
      startedAt: r.started_at,
      submittedAt: r.submitted_at,
      activeMs: r.active_ms,
      version: r.version,
      language: r.language,
      answers: readJson<Record<string, unknown>>(r.answers),
      flags: readJson<Record<string, unknown>>(r.flags),
      // The case's data without its personal fields (stored sealed, never read here): routing
      // on a personal field is replayed as if it were empty.
      context: {
        ...(r.case_data ? { case: readJson<Record<string, unknown>>(r.case_data) } : {}),
        ...(r.params ? { params: readJson<Record<string, string>>(r.params) } : {}),
      },
      back: r.back,
      notes: r.notes,
      pauses: r.pauses,
      warnings: r.warnings,
      role: r.role,
      stratum: r.stratum,
      prob: r.prob,
      weight: r.weight,
      pageAt: r.page_at,
    }));
    return shape(rows, opts.paradata, page);
  }

  async dataStamp(projectId: string) {
    // MAX over no rows is NULL.
    const a = await ksql<{ n: number; m: string | null }>`
      SELECT COUNT(*) AS n, CONVERT(varchar(40), MAX(updated_at), 127) AS m
      FROM interviews WHERE project_id = ${projectId}`.execute(this.tx);
    const b = await ksql<{ m: string | null }>`
      SELECT CONVERT(varchar(40), MAX(v.published_at), 127) AS m
      FROM questionnaire_versions v JOIN questionnaires qq ON qq.id = v.questionnaire_id
      WHERE qq.project_id = ${projectId}`.execute(this.tx);
    // What the dataset reads besides the interviews: the project's time zone (the days of the
    // date filters) and when sampling last changed the weights or strata.
    const c = await ksql<{ tz: string | null; m: string | null }>`
      SELECT p.timezone AS tz, CONVERT(varchar(40), ai.changed_at, 127) AS m
      FROM projects p LEFT JOIN analysis_inputs ai ON ai.project_id = p.id
      WHERE p.id = ${projectId}`.execute(this.tx);
    return `${a.rows[0]?.n ?? 0}:${a.rows[0]?.m ?? ''}|${b.rows[0]?.m ?? ''}|${c.rows[0]?.tz ?? ''}|${c.rows[0]?.m ?? ''}`;
  }

  async projectBrief(projectId: string) {
    const p = await this.tx
      .selectFrom('projects')
      .select(['name', 'code', 'settings'])
      .where('id', '=', projectId)
      .executeTakeFirst();
    return p ? { name: p.name, code: p.code, settings: readJson(p.settings) } : null;
  }

  async shareLinks(projectId: string) {
    const rows = await this.tx
      .selectFrom('share_links')
      .select(['id', 'created_at', 'expires_at', 'revoked_at', 'token_enc', 'approved_only'])
      .where('project_id', '=', projectId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      tokenEnc: r.token_enc,
      approvedOnly: !!r.approved_only,
    }));
  }

  async createShareLink(v: Parameters<AnalysisTx['createShareLink']>[0]) {
    const id = randomUUID();
    await this.tx
      .insertInto('share_links')
      .values({
        id,
        tenant_id: this.tenantId,
        project_id: v.projectId,
        token_hash: v.tokenHash,
        token_enc: v.tokenEnc,
        created_by: v.createdBy,
        expires_at: v.expiresAt ? instant(v.expiresAt) : null,
        revoked_at: null,
        approved_only: v.approvedOnly,
      })
      .execute();
    return id;
  }

  async revokeShareLink(projectId: string, id: string) {
    const r = await this.tx
      .updateTable('share_links')
      .set({ revoked_at: ksql<Date>`SYSDATETIMEOFFSET()` })
      .where('id', '=', id)
      .where('project_id', '=', projectId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  async shareLinkInfo(id: string) {
    const r = await this.tx
      .selectFrom('share_links')
      .select(['project_id', 'approved_only'])
      .where('id', '=', id)
      .executeTakeFirst();
    return r ? { projectId: low(r.project_id), approvedOnly: !!r.approved_only } : null;
  }
}

@Injectable()
export class MssqlAnalysisRepo implements AnalysisRepo {
  private readonly cstore = new CasesStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: AnalysisTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlAnalysisTx(tx, tenantId, this.cstore)),
    );
  }
}

export const ANALYSIS_REPO = Symbol('ANALYSIS_REPO');
