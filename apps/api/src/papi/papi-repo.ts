import { Injectable } from '@nestjs/common';
import { must, roleMatrix, type Role } from '@wansurvey/schema';
import { sql as ksql, type Selectable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { instant } from '../db/mssql/instant.js';
import { MAX_JOB_ATTEMPTS, STUCK_AFTER_MS } from '../jobs/claims.js';
import { claimJob, fenceClaim, holdsClaim } from '../jobs/claim.mssql.js';
import {
  MssqlInterviewsTx,
  toCase,
  type CaseFull,
  type InterviewRow,
  type InterviewsTx,
} from '../interviews/interviews-repo.js';
import { InterviewsStore } from '../interviews/interviews-store.mssql.js';
import { readJson } from '../db/mssql/json.js';

/**
 * The database side of paper interviewing (double entry) and scanned forms, whichever engine
 * runs (the pattern of `auth/auth-repo.ts`). A transaction here is also an `InterviewsTx`.
 */
export interface MismatchRow {
  id: string;
  tenantId: string;
  projectId: string;
  caseId: string;
  firstInterviewId: string;
  secondInterviewId: string;
  variable: string;
  firstValue: unknown;
  secondValue: unknown;
  status: string;
  resolvedValue: unknown;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}
export interface BatchView {
  id: string;
  tenantId: string;
  projectId: string;
  uploadedBy: string | null;
  fileName: string;
  pdf: Buffer | null;
  status: string;
  pages: number;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  startedAt: Date | null;
  attempts: number;
  /** The current claim of the worker reading it (see `jobs/claims.ts`); null: never taken. */
  claimToken: string | null;
}
export interface FormView {
  id: string;
  tenantId: string;
  projectId: string;
  batchId: string;
  caseId: string;
  questionnaireVersionId: string;
  lang: string;
  interviewId: string | null;
  status: string;
  pagesExpected: number;
  pagesFound: number[];
  issues: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface FormCase {
  id: string;
  externalId: string;
  sample: unknown;
  samplePii: string | null;
  status: string;
  priority: number;
  modePreference: string | null;
  assignedTo: string | null;
}

export interface MismatchListing {
  id: string;
  caseId: string;
  externalId: string;
  variable: string;
  firstValue: unknown;
  secondValue: unknown;
  status: string;
  resolvedValue: unknown;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  firstInterviewId: string;
  questionnaireVersionId: string;
  /** Who keyed each entry (the clerks' names). */
  firstClerk: string | null;
  secondClerk: string | null;
}

/** How often the two keyings of a form agree (double entry), for data-quality follow-up. */
export interface EntryAgreement {
  /** Forms keyed twice and compared. */
  forms: number;
  /** Of those, the ones with at least one difference. */
  formsWithDifferences: number;
  /** Per clerk: compared forms keyed, and resolved differences where their value was not kept. */
  clerks: { name: string; forms: number; errors: number }[];
  /** The questions with the most differences. */
  variables: { variable: string; differences: number }[];
}

export interface NewForm {
  id: string;
  projectId: string;
  batchId: string;
  caseId: string;
  questionnaireVersionId: string;
  lang: string;
  pagesExpected: number;
  pagesFound: number[];
  interviewId?: string;
  status: string;
  issues: unknown[];
}

export interface NewPage {
  id: string;
  batchId: string;
  formId: string | null;
  pageNo: number;
  formPage: number | null;
  problem: string | null;
  transform: unknown;
  width: number;
  height: number;
  image: Buffer;
}

export interface PapiTx extends InterviewsTx {
  // ─── Forms to print, keying, double entry ───────────────────────────────────────────
  /** Cases of the project for printing, by external id; `userId` restricts to the person's own. */
  formCases(
    projectId: string,
    q: { userId: string | null; caseIds?: string[]; questionnaireId?: string },
  ): Promise<FormCase[]>;
  /** The PAPI interviews of a case, newest first. */
  paperInterviews(caseId: string): Promise<InterviewRow[]>;
  caseByExternalId(
    projectId: string,
    externalId: string,
  ): Promise<{ id: string; externalId: string; status: string; assignedTo: string | null } | null>;
  /** The case goes back in progress (it waits for a second keying or for differences). */
  reopenCase(caseId: string): Promise<void>;
  /** The first keying of a case that was sent. */
  firstEntry(caseId: string, statuses: string[]): Promise<InterviewRow | null>;
  insertMismatches(
    rows: {
      projectId: string;
      caseId: string;
      firstInterviewId: string;
      secondInterviewId: string;
      variable: string;
      firstValue: unknown;
      secondValue: unknown;
    }[],
  ): Promise<void>;
  mismatches(projectId: string, status: 'open' | 'resolved' | 'all'): Promise<MismatchListing[]>;
  entryAgreement(projectId: string): Promise<EntryAgreement>;
  lockMismatch(projectId: string, id: string): Promise<MismatchRow | null>;
  resolveMismatch(id: string, v: { value: unknown; by: string; at: Date }): Promise<void>;
  /** Sets (or, with null, drops) one answer of an interview, in its answers and in its state. */
  overwriteAnswer(interviewId: string, variable: string, value: unknown, at: Date): Promise<void>;
  nextEventSeq(interviewId: string, deviceId: string): Promise<number>;
  openMismatches(secondInterviewId: string): Promise<number>;

  // ─── Scans ──────────────────────────────────────────────────────────────────────────
  insertBatch(v: {
    projectId: string;
    uploadedBy: string;
    fileName: string;
    pdf: Buffer;
  }): Promise<string>;
  /**
   * Takes the batch once, under a new claim (`claimToken`): a queued one, or one whose worker
   * was lost (its heartbeat stale).
   */
  claimBatch(id: string): Promise<BatchView | null>;
  /**
   * Renews the claim's heartbeat while `token` holds the batch running; false once it was taken
   * by another worker (or ended). Run before the worker's writes in the same transaction, it
   * fences them: the batch cannot be taken again until they commit.
   */
  holdsBatch(id: string, token: string): Promise<boolean>;
  /** As `holdsBatch`, throwing `LostClaim` when the batch is no longer this worker's. */
  fenceBatch(id: string, token: string): Promise<void>;
  /**
   * Marks the batch failed and drops its PDF (nothing more will be read from it), while
   * `token` holds it; false (nothing written) otherwise.
   */
  failBatch(id: string, token: string, error: string): Promise<boolean>;
  finishBatch(id: string, token: string, pages: number): Promise<boolean>;
  caseInProject(projectId: string, id: string): Promise<CaseFull | null>;
  /**
   * Whether the person may see every case of the project (`cases.read_all`), by the roles
   * they hold now: a scanned batch is read in the background, without their session.
   */
  seesAllCases(projectId: string, userId: string): Promise<boolean>;
  insertForm(v: NewForm): Promise<void>;
  /** Stores pages of the batch, while `token` holds it (`LostClaim` otherwise). */
  insertPages(batchId: string, token: string, rows: NewPage[]): Promise<void>;
  /** After the forms are made: which form each stored page belongs to, or why none. */
  linkPages(rows: { id: string; formId: string | null; problem: string | null }[]): Promise<void>;
  /**
   * Deletes the pages stored by an earlier attempt at reading the batch (its worker was lost),
   * while `token` holds it (`LostClaim` otherwise): a worker whose batch was taken again never
   * deletes the new owner's pages.
   */
  clearPages(batchId: string, token: string): Promise<void>;
  /** An interview of the case already keyed, or being keyed. */
  hasTakenInterview(caseId: string): Promise<boolean>;
  /** `viewer`: only batches the person uploaded or with forms of cases they hold; null: all. */
  batches(
    projectId: string,
    viewer: string | null,
  ): Promise<
    {
      id: string;
      fileName: string;
      status: string;
      pages: number;
      error: string | null;
      createdAt: Date;
      uploadedBy: string | null;
      /** Whether `viewer` uploaded it (they see its unread pages). */
      mine: boolean;
    }[]
  >;
  /** `holder`: only forms of cases the person holds; null: all. */
  scanForms(
    batchIds: string[],
    holder: string | null,
  ): Promise<
    {
      id: string;
      batchId: string;
      caseId: string;
      externalId: string;
      interviewId: string | null;
      status: string;
      pagesExpected: number;
      pagesFound: number[];
      issues: unknown;
      interviewStatus: string | null;
    }[]
  >;
  strayPages(
    batchIds: string[],
  ): Promise<{ batchId: string; pageNo: number; problem: string | null }[]>;
  formOfInterview(interviewId: string): Promise<FormView | null>;
  formOf(projectId: string, id: string): Promise<FormView | null>;
  formPages(formId: string): Promise<
    {
      id: string;
      formPage: number | null;
      transform: unknown;
      width: number;
      height: number;
    }[]
  >;
  /**
   * A scanned page's image, when the page belongs to the project. `viewer`: only a page of a
   * form whose case the person holds (or whose interview they key), or an unread page of a
   * batch they uploaded; null: any.
   */
  pageImage(projectId: string, pageId: string, viewer: string | null): Promise<Buffer | null>;
  /** The person keying the second round holds the interview; null when it is finished. */
  claimInterview(interviewId: string, userId: string): Promise<string | null>;
  assignCase(caseId: string, userId: string): Promise<void>;
  questionnaireName(id: string): Promise<string | null>;
  versionIdOf(questionnaireId: string, version: number): Promise<string | null>;
}

export interface PapiRepo {
  inTenant<T>(tenantId: string, fn: (t: PapiTx) => Promise<T>): Promise<T>;
  /** The same transaction, seen as paper (for the submit hook). */
  extend(t: InterviewsTx): PapiTx;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

const low = (s: string) => s.toLowerCase();
const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());
const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));

type Row<T extends keyof MssqlSchema> = Selectable<MssqlSchema[T]>;

function toMismatch(r: Row<'entry_mismatches'>): MismatchRow {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    caseId: low(r.case_id),
    firstInterviewId: low(r.first_interview_id),
    secondInterviewId: low(r.second_interview_id),
    variable: r.variable,
    firstValue: readJson(r.first_value),
    secondValue: readJson(r.second_value),
    status: r.status,
    resolvedValue: readJson(r.resolved_value),
    resolvedBy: lowOrNull(r.resolved_by),
    resolvedAt: r.resolved_at,
    createdAt: r.created_at,
  };
}

function toBatch(r: Row<'papi_scan_batches'>): BatchView {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    uploadedBy: lowOrNull(r.uploaded_by),
    fileName: r.file_name,
    pdf: r.pdf,
    status: r.status,
    pages: r.pages,
    error: r.error,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    startedAt: r.started_at,
    attempts: r.attempts,
    claimToken: r.claim_token ? low(r.claim_token) : null,
  };
}

function toForm(r: Row<'papi_scan_forms'>): FormView {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    batchId: low(r.batch_id),
    caseId: low(r.case_id),
    questionnaireVersionId: low(r.questionnaire_version_id),
    lang: r.lang,
    interviewId: lowOrNull(r.interview_id),
    status: r.status,
    pagesExpected: r.pages_expected,
    pagesFound: readJson<number[]>(r.pages_found),
    issues: readJson(r.issues),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class MssqlPapiTx extends MssqlInterviewsTx implements PapiTx {
  constructor(
    private readonly pmtx: MssqlTx,
    private readonly pmten: string,
    cstore: CasesStore,
    istore: InterviewsStore,
  ) {
    super(pmtx, pmten, cstore, istore);
  }

  async formCases(
    projectId: string,
    q: { userId: string | null; caseIds?: string[]; questionnaireId?: string },
  ) {
    const res = await ksql<
      Pick<
        Row<'cases'>,
        | 'id'
        | 'external_id'
        | 'sample'
        | 'sample_pii'
        | 'status'
        | 'priority'
        | 'mode_preference'
        | 'assigned_to'
      >
    >`
      SELECT id, external_id, sample, sample_pii, status, priority, mode_preference, assigned_to
      FROM cases
      WHERE project_id = ${projectId}
        ${q.userId ? ksql`AND assigned_to = ${q.userId}` : ksql``}
        ${
          q.caseIds?.length
            ? ksql`AND id IN (SELECT value FROM OPENJSON(${JSON.stringify(q.caseIds)}))`
            : ksql``
        }
        ${
          q.questionnaireId
            ? ksql`AND (questionnaire_id IS NULL OR questionnaire_id = ${q.questionnaireId})`
            : ksql``
        }
      ORDER BY external_id`.execute(this.pmtx);
    return res.rows.map((r) => ({
      id: low(r.id),
      externalId: r.external_id,
      sample: readJson(r.sample),
      samplePii: r.sample_pii,
      status: r.status,
      priority: r.priority,
      modePreference: r.mode_preference,
      assignedTo: lowOrNull(r.assigned_to),
    }));
  }

  async paperInterviews(caseId: string) {
    const res = await ksql<Pick<Row<'interviews'>, 'id'>>`
      SELECT id FROM interviews WHERE case_id = ${caseId} AND mode = 'PAPI'
      ORDER BY started_at DESC`.execute(this.pmtx);
    const out: InterviewRow[] = [];
    for (const r of res.rows) {
      const row = await this.interview(low(r.id));
      if (row) out.push(row);
    }
    return out;
  }

  async caseByExternalId(projectId: string, externalId: string) {
    const c = await this.pmtx
      .selectFrom('cases')
      .select(['id', 'external_id', 'status', 'assigned_to'])
      .where('project_id', '=', projectId)
      .where('external_id', '=', externalId)
      .executeTakeFirst();
    return c
      ? {
          id: low(c.id),
          externalId: c.external_id,
          status: c.status,
          assignedTo: lowOrNull(c.assigned_to),
        }
      : null;
  }

  async reopenCase(caseId: string) {
    await this.pmtx
      .updateTable('cases')
      .set({
        status: 'in_progress',
        disposition: null,
        updated_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', caseId)
      .execute();
  }

  async firstEntry(caseId: string, statuses: string[]) {
    const r = await this.pmtx
      .selectFrom('interviews')
      .select('id')
      .where('case_id', '=', caseId)
      .where('mode', '=', 'PAPI')
      .where('entry_pass', '=', 1)
      .where('status', 'in', statuses)
      .top(1)
      .executeTakeFirst();
    return r ? this.interview(low(r.id)) : null;
  }

  async insertMismatches(rows: Parameters<PapiTx['insertMismatches']>[0]) {
    const first = rows[0];
    if (!first) return;
    const items = rows.map((r) => ({
      id: randomUUID(),
      variable: r.variable,
      first: json(r.firstValue),
      second: json(r.secondValue),
    }));
    await ksql`
      INSERT INTO entry_mismatches (id, tenant_id, project_id, case_id, first_interview_id,
        second_interview_id, variable, first_value, second_value)
      SELECT j.id, ${this.pmten}, ${first.projectId}, ${first.caseId}, ${first.firstInterviewId},
        ${first.secondInterviewId}, j.variable, j.first, j.second
      FROM OPENJSON(${JSON.stringify(items)}) WITH (
        id uniqueidentifier, variable nvarchar(450), [first] nvarchar(max), [second] nvarchar(max)
      ) j`.execute(this.pmtx);
  }

  async mismatches(projectId: string, status: 'open' | 'resolved' | 'all') {
    const res = await ksql<
      Pick<
        Row<'entry_mismatches'>,
        | 'id'
        | 'case_id'
        | 'variable'
        | 'first_value'
        | 'second_value'
        | 'status'
        | 'resolved_value'
        | 'resolved_at'
        | 'first_interview_id'
      > &
        Pick<Row<'cases'>, 'external_id'> &
        Pick<Row<'interviews'>, 'questionnaire_version_id'> & {
          // LEFT JOINs.
          resolver: string | null;
          first_clerk: string | null;
          second_clerk: string | null;
        }
    >`
      SELECT TOP (1000) m.id, m.case_id, c.external_id, m.variable, m.first_value, m.second_value,
        m.status, m.resolved_value, u.name AS resolver, m.resolved_at, m.first_interview_id,
        i.questionnaire_version_id, u1.name AS first_clerk, u2.name AS second_clerk
      FROM entry_mismatches m
      JOIN cases c ON c.id = m.case_id
      JOIN interviews i ON i.id = m.first_interview_id
      LEFT JOIN interviews i2 ON i2.id = m.second_interview_id
      LEFT JOIN users u ON u.id = m.resolved_by
      LEFT JOIN users u1 ON u1.id = i.interviewer_id
      LEFT JOIN users u2 ON u2.id = i2.interviewer_id
      WHERE m.project_id = ${projectId} ${status === 'all' ? ksql`` : ksql`AND m.status = ${status}`}
      ORDER BY c.external_id, m.variable`.execute(this.pmtx);
    return res.rows.map((r) => ({
      id: low(r.id),
      caseId: low(r.case_id),
      externalId: r.external_id,
      variable: r.variable,
      firstValue: readJson(r.first_value),
      secondValue: readJson(r.second_value),
      status: r.status,
      resolvedValue: readJson(r.resolved_value),
      resolvedBy: r.resolver,
      resolvedAt: r.resolved_at,
      firstInterviewId: low(r.first_interview_id),
      questionnaireVersionId: low(r.questionnaire_version_id),
      firstClerk: r.first_clerk,
      secondClerk: r.second_clerk,
    }));
  }

  async entryAgreement(projectId: string): Promise<EntryAgreement> {
    // Every comparison of two keyings leaves one case event (afterSubmit).
    const pairs = ksql`
      SELECT e.type, TRY_CAST(JSON_VALUE(e.details, '$.first') AS uniqueidentifier) AS f,
        TRY_CAST(JSON_VALUE(e.details, '$.second') AS uniqueidentifier) AS s
      FROM case_events e JOIN cases c ON c.id = e.case_id
      WHERE c.project_id = ${projectId} AND e.type IN ('entries_match', 'entries_differ')`;
    const totals = await ksql<{ forms: number; differ: number }>`
      SELECT COUNT(*) AS forms, ISNULL(SUM(CASE WHEN p.type = 'entries_differ' THEN 1 ELSE 0 END), 0)
        AS differ
      FROM (${pairs}) p`.execute(this.pmtx);
    const forms = await ksql<Pick<Row<'users'>, 'id' | 'name'> & { forms: number }>`
      SELECT u.id, u.name, COUNT(*) AS forms
      FROM (${pairs}) p
      CROSS APPLY (VALUES (p.f), (p.s)) v (iid)
      JOIN interviews i ON i.id = v.iid
      JOIN users u ON u.id = i.interviewer_id
      GROUP BY u.id, u.name`.execute(this.pmtx);
    // A resolved difference counts against the clerk whose value was not kept.
    const errors = await ksql<{ id: string; errors: number }>`
      SELECT i.interviewer_id AS id, COUNT(*) AS errors
      FROM entry_mismatches m
      CROSS APPLY (VALUES (m.first_interview_id, m.first_value),
        (m.second_interview_id, m.second_value)) v (iid, val)
      JOIN interviews i ON i.id = v.iid
      WHERE m.project_id = ${projectId} AND m.status = 'resolved'
        -- Compared as the difference was found: exactly (not by the database's collation).
        AND ISNULL(v.val, N'null') COLLATE Latin1_General_BIN2
          <> ISNULL(m.resolved_value, N'null') COLLATE Latin1_General_BIN2
        AND i.interviewer_id IS NOT NULL
      GROUP BY i.interviewer_id`.execute(this.pmtx);
    const variables = await ksql<
      Pick<Row<'entry_mismatches'>, 'variable'> & { differences: number }
    >`
      SELECT TOP (5) variable, COUNT(*) AS differences FROM entry_mismatches
      WHERE project_id = ${projectId}
      GROUP BY variable ORDER BY COUNT(*) DESC, variable`.execute(this.pmtx);
    const errorsOf = new Map(errors.rows.map((r) => [low(r.id), Number(r.errors)]));
    return {
      forms: Number(totals.rows[0]?.forms ?? 0),
      formsWithDifferences: Number(totals.rows[0]?.differ ?? 0),
      clerks: forms.rows
        .map((r) => ({
          name: r.name,
          forms: Number(r.forms),
          errors: errorsOf.get(low(r.id)) ?? 0,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      variables: variables.rows.map((r) => ({
        variable: r.variable,
        differences: Number(r.differences),
      })),
    };
  }

  async lockMismatch(projectId: string, id: string) {
    const res = await ksql<Row<'entry_mismatches'>>`
      SELECT * FROM entry_mismatches WITH (UPDLOCK, ROWLOCK)
      WHERE id = ${id} AND project_id = ${projectId}`.execute(this.pmtx);
    return res.rows[0] ? toMismatch(res.rows[0]) : null;
  }

  async resolveMismatch(id: string, v: { value: unknown; by: string; at: Date }) {
    await this.pmtx
      .updateTable('entry_mismatches')
      .set({
        status: 'resolved',
        resolved_value: json(v.value),
        resolved_by: v.by,
        resolved_at: instant(v.at),
      })
      .where('id', '=', id)
      .execute();
  }

  async overwriteAnswer(interviewId: string, variable: string, value: unknown, at: Date) {
    // The row is locked by the caller's transaction; the documents are edited here.
    const row = await this.interview(interviewId, true);
    if (!row) return;
    const answers = { ...((row.answers ?? {}) as Record<string, unknown>) };
    const state = { ...((row.state ?? {}) as Record<string, unknown>) };
    const stateAnswers = { ...((state.answers ?? {}) as Record<string, unknown>) };
    if (value === null) {
      delete answers[variable];
      delete stateAnswers[variable];
    } else {
      answers[variable] = value;
      stateAnswers[variable] = value;
    }
    if (state.answers !== undefined || value !== null) state.answers = stateAnswers;
    await this.pmtx
      .updateTable('interviews')
      .set({
        answers: JSON.stringify(answers),
        state: JSON.stringify(state),
        updated_at: instant(at),
      })
      .where('id', '=', interviewId)
      .execute();
  }

  async nextEventSeq(interviewId: string, deviceId: string) {
    const res = await ksql<{ n: number }>`
      SELECT ISNULL(MAX(seq), 0) + 1 AS n FROM interview_answer_events
      WHERE interview_id = ${interviewId} AND device_id = ${deviceId}`.execute(this.pmtx);
    return Number(must(res.rows[0], 'the row of an aggregate').n);
  }

  async openMismatches(secondInterviewId: string) {
    const res = await ksql<{ n: number }>`
      SELECT COUNT(*) AS n FROM entry_mismatches
      WHERE second_interview_id = ${secondInterviewId} AND status = 'open'`.execute(this.pmtx);
    return Number(must(res.rows[0], 'the row of a count').n);
  }

  async insertBatch(v: { projectId: string; uploadedBy: string; fileName: string; pdf: Buffer }) {
    const id = randomUUID();
    await this.pmtx
      .insertInto('papi_scan_batches')
      .values({
        id,
        tenant_id: this.pmten,
        project_id: v.projectId,
        uploaded_by: v.uploadedBy,
        file_name: v.fileName,
        pdf: v.pdf,
        error: null,
        finished_at: null,
        started_at: null,
      })
      .execute();
    return id;
  }

  async claimBatch(id: string) {
    const token = await claimJob(this.pmtx, 'papi_scan_batches', id, {
      maxAttempts: MAX_JOB_ATTEMPTS,
      stuckMs: STUCK_AFTER_MS,
    });
    if (!token) return null;
    const r = await this.pmtx
      .selectFrom('papi_scan_batches')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return r ? toBatch(r) : null;
  }

  holdsBatch(id: string, token: string) {
    return holdsClaim(this.pmtx, 'papi_scan_batches', id, token);
  }

  fenceBatch(id: string, token: string) {
    return fenceClaim(this.pmtx, 'papi_scan_batches', id, token);
  }

  async failBatch(id: string, token: string, error: string) {
    const res = await this.pmtx
      .updateTable('papi_scan_batches')
      // The upload is not kept once it cannot be read: it holds the forms' personal answers.
      .set({
        status: 'failed',
        error,
        pdf: ksql<null>`CAST(NULL AS varbinary(max))`,
        finished_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', id)
      .where('claim_token', '=', token)
      .where('status', '=', 'running')
      .executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  async finishBatch(id: string, token: string, pages: number) {
    const res = await this.pmtx
      .updateTable('papi_scan_batches')
      .set({
        status: 'done',
        pages,
        pdf: ksql<null>`CAST(NULL AS varbinary(max))`,
        finished_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', id)
      .where('claim_token', '=', token)
      .where('status', '=', 'running')
      .executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  async caseInProject(projectId: string, id: string) {
    const res = await ksql<Row<'cases'>>`
      SELECT * FROM cases WHERE id = ${id} AND project_id = ${projectId}`.execute(this.pmtx);
    return res.rows[0] ? toCase(res.rows[0]) : null;
  }

  async seesAllCases(projectId: string, userId: string) {
    // Someone no longer active in the organisation reads nothing more.
    const member = await this.pmtx
      .selectFrom('tenant_members as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .select(['m.status as member', 'u.status as user'])
      .where('m.user_id', '=', userId)
      .executeTakeFirst();
    if (!member || member.member !== 'active' || member.user !== 'active') return false;
    const t = await this.pmtx.selectFrom('tenants').select('role_permissions').executeTakeFirst();
    const matrix = roleMatrix(t ? (JSON.parse(t.role_permissions) as never) : undefined);
    const grants = await this.pmtx
      .selectFrom('memberships')
      .select(['role', 'project_id'])
      .where('user_id', '=', userId)
      .execute();
    return grants.some(
      (g) =>
        (g.project_id === null || low(g.project_id) === projectId) &&
        g.role in matrix &&
        matrix[g.role as Role].includes('cases.read_all'),
    );
  }

  async insertForm(v: NewForm) {
    await this.pmtx
      .insertInto('papi_scan_forms')
      .values({
        id: v.id,
        tenant_id: this.pmten,
        project_id: v.projectId,
        batch_id: v.batchId,
        case_id: v.caseId,
        questionnaire_version_id: v.questionnaireVersionId,
        lang: v.lang,
        interview_id: v.interviewId ?? null,
        status: v.status,
        pages_expected: v.pagesExpected,
        pages_found: JSON.stringify(v.pagesFound),
        issues: JSON.stringify(v.issues),
      })
      .execute();
  }

  async insertPages(batchId: string, token: string, rows: NewPage[]) {
    await this.fenceBatch(batchId, token);
    // Images are large: one statement each keeps a request small.
    for (const p of rows)
      await this.pmtx
        .insertInto('papi_scan_pages')
        .values({
          id: p.id,
          tenant_id: this.pmten,
          batch_id: p.batchId,
          form_id: p.formId,
          page_no: p.pageNo,
          form_page: p.formPage,
          problem: p.problem,
          transform: json(p.transform),
          width: p.width,
          height: p.height,
          image: p.image,
        })
        .execute();
  }

  async linkPages(rows: { id: string; formId: string | null; problem: string | null }[]) {
    if (!rows.length) return;
    await ksql`
      UPDATE p SET form_id = j.form_id, problem = j.problem
      FROM papi_scan_pages p
      JOIN OPENJSON(${JSON.stringify(rows)}) WITH (
        id uniqueidentifier '$.id', form_id uniqueidentifier '$.formId',
        problem nvarchar(40) '$.problem'
      ) j ON j.id = p.id`.execute(this.pmtx);
  }

  async clearPages(batchId: string, token: string) {
    await this.fenceBatch(batchId, token);
    await this.pmtx.deleteFrom('papi_scan_pages').where('batch_id', '=', batchId).execute();
  }

  async hasTakenInterview(caseId: string) {
    const r = await this.pmtx
      .selectFrom('interviews')
      .select('id')
      .where('case_id', '=', caseId)
      .where('status', 'in', ['in_progress', 'submitted', 'in_review', 'approved'])
      .top(1)
      .executeTakeFirst();
    return !!r;
  }

  async batches(projectId: string, viewer: string | null) {
    const res = await ksql<
      Pick<
        Row<'papi_scan_batches'>,
        'id' | 'file_name' | 'status' | 'pages' | 'error' | 'created_at'
      > & {
        // LEFT JOIN.
        uploader: string | null;
        mine: number;
      }
    >`
      SELECT TOP (50) b.id, b.file_name, b.status, b.pages, b.error, b.created_at, u.name AS uploader,
        CASE WHEN b.uploaded_by = ${viewer} THEN 1 ELSE 0 END AS mine
      FROM papi_scan_batches b LEFT JOIN users u ON u.id = b.uploaded_by
      WHERE b.project_id = ${projectId}
        ${
          viewer
            ? ksql`AND (b.uploaded_by = ${viewer} OR EXISTS (
                SELECT 1 FROM papi_scan_forms f JOIN cases c ON c.id = f.case_id
                WHERE f.batch_id = b.id AND c.assigned_to = ${viewer}))`
            : ksql``
        }
      ORDER BY b.created_at DESC`.execute(this.pmtx);
    return res.rows.map((r) => ({
      id: low(r.id),
      fileName: r.file_name,
      status: r.status,
      pages: r.pages,
      error: r.error,
      createdAt: r.created_at,
      uploadedBy: r.uploader,
      mine: r.mine === 1,
    }));
  }

  async scanForms(batchIds: string[], holder: string | null) {
    const res = await ksql<
      Pick<
        Row<'papi_scan_forms'>,
        | 'id'
        | 'batch_id'
        | 'case_id'
        | 'interview_id'
        | 'status'
        | 'pages_expected'
        | 'pages_found'
        | 'issues'
      > &
        Pick<Row<'cases'>, 'external_id'> & {
          // LEFT JOIN.
          interview_status: string | null;
        }
    >`
      SELECT f.id, f.batch_id, f.case_id, c.external_id, f.interview_id, f.status,
        f.pages_expected, f.pages_found, f.issues, i.status AS interview_status
      FROM papi_scan_forms f
      JOIN cases c ON c.id = f.case_id
      LEFT JOIN interviews i ON i.id = f.interview_id
      WHERE f.batch_id IN (SELECT value FROM OPENJSON(${JSON.stringify(batchIds)}))
        ${holder ? ksql`AND c.assigned_to = ${holder}` : ksql``}
      ORDER BY c.external_id`.execute(this.pmtx);
    return res.rows.map((r) => ({
      id: low(r.id),
      batchId: low(r.batch_id),
      caseId: low(r.case_id),
      externalId: r.external_id,
      interviewId: lowOrNull(r.interview_id),
      status: r.status,
      pagesExpected: r.pages_expected,
      pagesFound: readJson<number[]>(r.pages_found),
      issues: readJson(r.issues),
      interviewStatus: r.interview_status,
    }));
  }

  async strayPages(batchIds: string[]) {
    const res = await ksql<Pick<Row<'papi_scan_pages'>, 'batch_id' | 'page_no' | 'problem'>>`
      SELECT batch_id, page_no, problem FROM papi_scan_pages
      WHERE batch_id IN (SELECT value FROM OPENJSON(${JSON.stringify(batchIds)}))
        AND problem IS NOT NULL
      ORDER BY page_no`.execute(this.pmtx);
    return res.rows.map((r) => ({
      batchId: low(r.batch_id),
      pageNo: r.page_no,
      problem: r.problem,
    }));
  }

  async formOfInterview(interviewId: string) {
    const r = await this.pmtx
      .selectFrom('papi_scan_forms')
      .selectAll()
      .where('interview_id', '=', interviewId)
      .executeTakeFirst();
    return r ? toForm(r) : null;
  }

  async formOf(projectId: string, id: string) {
    const r = await this.pmtx
      .selectFrom('papi_scan_forms')
      .selectAll()
      .where('id', '=', id)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return r ? toForm(r) : null;
  }

  async formPages(formId: string) {
    const rows = await this.pmtx
      .selectFrom('papi_scan_pages')
      .select(['id', 'form_page', 'transform', 'width', 'height'])
      .where('form_id', '=', formId)
      .orderBy('form_page')
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      formPage: r.form_page,
      transform: readJson<unknown>(r.transform),
      width: r.width,
      height: r.height,
    }));
  }

  async pageImage(projectId: string, pageId: string, viewer: string | null) {
    const res = await ksql<Pick<Row<'papi_scan_pages'>, 'image'>>`
      SELECT p.image FROM papi_scan_pages p
      JOIN papi_scan_batches b ON b.id = p.batch_id
      WHERE p.id = ${pageId} AND b.project_id = ${projectId}
        ${
          viewer
            ? ksql`AND ((p.form_id IS NULL AND b.uploaded_by = ${viewer}) OR EXISTS (
                SELECT 1 FROM papi_scan_forms f
                JOIN cases c ON c.id = f.case_id
                LEFT JOIN interviews i ON i.id = f.interview_id
                WHERE f.id = p.form_id
                  AND (c.assigned_to = ${viewer} OR i.interviewer_id = ${viewer})))`
            : ksql``
        }`.execute(this.pmtx);
    return res.rows[0]?.image ?? null;
  }

  async claimInterview(interviewId: string, userId: string) {
    const res = await ksql<Pick<Row<'interviews'>, 'id'>>`
      UPDATE interviews SET interviewer_id = ${userId}, updated_at = SYSDATETIMEOFFSET()
      OUTPUT inserted.id
      WHERE id = ${interviewId} AND status = 'in_progress'`.execute(this.pmtx);
    return res.rows[0] ? low(res.rows[0].id) : null;
  }

  async assignCase(caseId: string, userId: string) {
    await this.pmtx
      .updateTable('cases')
      .set({ assigned_to: userId, updated_at: ksql<Date>`SYSDATETIMEOFFSET()` })
      .where('id', '=', caseId)
      .execute();
  }

  async questionnaireName(id: string) {
    const q = await this.pmtx
      .selectFrom('questionnaires')
      .select('name')
      .where('id', '=', id)
      .executeTakeFirst();
    return q?.name ?? null;
  }

  async versionIdOf(questionnaireId: string, version: number) {
    const v = await this.pmtx
      .selectFrom('questionnaire_versions')
      .select('id')
      .where('questionnaire_id', '=', questionnaireId)
      .where('version', '=', version)
      .executeTakeFirst();
    return v ? low(v.id) : null;
  }
}

@Injectable()
export class MssqlPapiRepo implements PapiRepo {
  private readonly cstore = new CasesStore();
  private readonly istore = new InterviewsStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: PapiTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlPapiTx(tx, tenantId, this.cstore, this.istore)),
    );
  }

  extend(t: InterviewsTx): PapiTx {
    const h = t.handle();
    return new MssqlPapiTx(h.tx, h.tenantId, this.cstore, this.istore);
  }
}

export const PAPI_REPO = Symbol('PAPI_REPO');
