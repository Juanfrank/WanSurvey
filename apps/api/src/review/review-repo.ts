import { Injectable } from '@nestjs/common';
import { sql as ksql, type Selectable } from 'kysely';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { readJson } from '../db/mssql/json.js';

import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { instant } from '../db/mssql/instant.js';
import { MssqlInterviewsTx, type InterviewsTx } from '../interviews/interviews-repo.js';
import { InterviewsStore } from '../interviews/interviews-store.mssql.js';
import { REVIEW_DEVICE, ReviewStore } from './review-store.mssql.js';
import type { DurationMedian } from './flags.js';
import { low } from '../common/text.js';

/**
 * The database side of answer review, whichever engine runs (the pattern of
 * `auth/auth-repo.ts`). A transaction here is also an `InterviewsTx`.
 */
export interface ReviewQuery {
  status: string[];
  interviewerId?: string;
  q?: string;
  mode?: string;
  disposition?: string;
  flag?: string;
  sampled?: boolean;
  sort?: 'risk';
  from?: string;
  to?: string;
  page: number;
  limit: number;
}

export interface CommentRow {
  id: string;
  variable: string | null;
  body: string;
  author: string | null;
  authorId: string;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface OtherText {
  key: string;
  value: string;
  interview_id: string;
}

export interface ReviewTx extends InterviewsTx {
  queue(
    projectId: string,
    q: ReviewQuery,
  ): Promise<{
    total: number;
    rows: {
      id: string;
      externalId: string | null;
      interviewer: string | null;
      interviewerId: string | null;
      mode: string;
      status: string;
      disposition: string | null;
      submittedAt: Date | null;
      activeMs: number;
      flags: unknown;
      sampled: boolean;
      submissions: number;
      comments: number;
      /** Who keyed the second paper entry folded into this one, if any. */
      secondClerk: string | null;
      /** Differences between the two paper entries not yet resolved. */
      openDifferences: number;
    }[];
    interviewers: { id: string; name: string | null; interviews: number; flagged: number }[];
  }>;
  openDifferences(interviewId: string): Promise<number>;
  ownQuality(
    projectId: string,
    userId: string,
  ): Promise<{
    rows: {
      status: string;
      disposition: string | null;
      activeMs: number;
      submissions: number;
      flags: Record<string, unknown>;
    }[];
    teamMedianMs: number | null;
  }>;
  externalIdOf(caseId: string): Promise<string | null>;
  dwellSample(
    versionId: string,
    excludeId: string,
    interviews: number,
  ): Promise<{ key: string; ms: number }[]>;
  /** The answers of an interviewer's latest `interviews` counted interviews of a version. */
  interviewerAnswers(
    versionId: string,
    interviewerId: string,
    excludeId: string,
    interviews: number,
  ): Promise<{ id: string; answers: Record<string, unknown> }[]>;
  /** How many of an interviewer's other submitted interviews of a project are in the review sample. */
  sampledCount(projectId: string, interviewerId: string, excludeId: string): Promise<number>;
  /** The median active time of the latest `interviews` counted completes of a version and mode. */
  durationMedian(
    versionId: string,
    mode: string,
    excludeId: string,
    interviews: number,
  ): Promise<DurationMedian>;
  /** Start fixes no worse than `maxAccuracy` metres (or without a reported accuracy). */
  interviewerPositions(
    projectId: string,
    interviewerId: string,
    excludeId: string,
    since: Date,
    maxAccuracy: number,
  ): Promise<{ lat: number; lng: number }[]>;
  caseAddress(caseId: string): Promise<{ lat: number; lng: number } | null>;
  riskCandidates(
    projectId: string,
    since: Date,
  ): Promise<
    {
      id: string;
      interviewerId: string | null;
      caseId: string | null;
      versionId: string;
      flags: Record<string, unknown>;
    }[]
  >;
  setFlags(id: string, flags: Record<string, unknown>): Promise<void>;
  projectIds(): Promise<string[]>;
  paradataOf(
    interviewId: string,
    types: string[],
  ): Promise<{ type: string; payload: unknown; at: Date }[]>;
  comments(interviewId: string): Promise<CommentRow[]>;
  addComment(v: {
    interviewId: string;
    variable: string | null;
    body: string;
    authorId: string;
  }): Promise<void>;
  comment(id: string): Promise<{ id: string; interviewId: string; resolvedAt: Date | null } | null>;
  setResolved(id: string, at: Date | null): Promise<void>;
  setReviewStatus(id: string, status: string, userId: string, now: Date): Promise<void>;
  /** After a return: the case is being worked again. */
  caseInProgress(caseId: string, now: Date): Promise<void>;
  /** After a rejection that reopens the case: fresh or assigned, without a result. */
  reopenCase(caseId: string, now: Date): Promise<void>;
  setCaseDisposition(caseId: string, disposition: string | null, now: Date): Promise<void>;
  /** A case of the project, as the misidentification needs it (locked until the end). */
  caseState(
    projectId: string,
    caseId: string,
  ): Promise<{ id: string; externalId: string; status: string; disposition: string | null } | null>;
  /** The interviews of a case that are not yet rejected. */
  openInterviewsOfCase(
    caseId: string,
  ): Promise<{ id: string; status: string; submittedAt: Date | null }[]>;
  /** Finishes a case with a result and takes it out of every queue. */
  closeCase(caseId: string, disposition: string, now: Date): Promise<void>;
  submitCounts(interviewId: string): Promise<{ warnings: number; differences: number }>;
  /** The next change number under the review device. */
  nextReviewSeq(interviewId: string): Promise<number>;
  saveCorrection(
    id: string,
    v: {
      state: unknown;
      answers: Record<string, unknown>;
      stateVersion: number;
      stateDevice: string;
      disposition: string | null;
      now: Date;
    },
  ): Promise<void>;
  returnedTo(
    projectId: string,
    userId: string,
  ): Promise<
    {
      id: string;
      externalId: string | null;
      mode: string;
      reviewedAt: Date | null;
      reviewer: string | null;
      comment: string | null;
      questions: { variable: string; body: string }[];
    }[]
  >;
  otherTexts(projectId: string, variable?: string): Promise<OtherText[]>;
  codedTexts(
    projectId: string,
    variable?: string,
  ): Promise<{ variable: string; text: string; code: number }[]>;
  codesOf(projectId: string, variable: string): Promise<{ code: number; label: string }[]>;
  /** Replaces the codes of a variable; the codes in use that would go are returned instead. */
  saveCodeList(
    projectId: string,
    variable: string,
    codes: { code: number; label: string }[],
  ): Promise<{ inUse: number[] }>;
  codeExists(projectId: string, variable: string, code: number): Promise<boolean>;
  /** Codes (or removes the code of) texts and writes it to the interviews with them. */
  assignCode(v: {
    projectId: string;
    variable: string;
    keys: string[];
    code: number | null;
    userId: string;
  }): Promise<number>;
}

export interface ReviewRepo {
  inTenant<T>(tenantId: string, fn: (t: ReviewTx) => Promise<T>): Promise<T>;
  extend(t: InterviewsTx): ReviewTx;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

export class MssqlReviewTx extends MssqlInterviewsTx implements ReviewTx {
  constructor(
    tx: MssqlTx,
    tenantId: string,
    cstore: CasesStore,
    istore: InterviewsStore,
    private readonly review: ReviewStore,
  ) {
    super(tx, tenantId, cstore, istore);
  }

  async queue(projectId: string, q: ReviewQuery) {
    const r = await this.review.queue(this.tx, { projectId, ...q });
    return {
      total: r.total,
      rows: r.rows.map((x) => ({
        id: x.id,
        externalId: x.external_id,
        interviewer: x.interviewer,
        interviewerId: x.interviewer_id ? low(x.interviewer_id) : null,
        mode: x.mode,
        status: x.status,
        disposition: x.disposition,
        submittedAt: x.submitted_at,
        activeMs: x.active_ms,
        flags: x.flags,
        sampled: !!x.sampled,
        submissions: x.submissions,
        comments: x.comments,
        secondClerk: x.second_clerk,
        openDifferences: x.open_differences,
      })),
      interviewers: r.interviewers,
    };
  }

  openDifferences(interviewId: string) {
    return this.review.openDifferences(this.tx, interviewId);
  }

  ownQuality(projectId: string, userId: string) {
    return this.review.ownQuality(this.tx, projectId, userId);
  }

  dwellSample(versionId: string, excludeId: string, interviews: number) {
    return this.review.dwellSample(this.tx, versionId, excludeId, interviews);
  }
  interviewerAnswers(
    versionId: string,
    interviewerId: string,
    excludeId: string,
    interviews: number,
  ) {
    return this.review.interviewerAnswers(this.tx, versionId, interviewerId, excludeId, interviews);
  }
  sampledCount(projectId: string, interviewerId: string, excludeId: string) {
    return this.review.sampledCount(this.tx, projectId, interviewerId, excludeId);
  }
  durationMedian(versionId: string, mode: string, excludeId: string, interviews: number) {
    return this.review.durationMedian(this.tx, versionId, mode, excludeId, interviews);
  }
  interviewerPositions(
    projectId: string,
    interviewerId: string,
    excludeId: string,
    since: Date,
    maxAccuracy: number,
  ) {
    return this.review.interviewerPositions(
      this.tx,
      projectId,
      interviewerId,
      excludeId,
      since,
      maxAccuracy,
    );
  }
  caseAddress(caseId: string) {
    return this.review.caseAddress(this.tx, caseId);
  }
  riskCandidates(projectId: string, since: Date) {
    return this.review.riskCandidates(this.tx, projectId, since);
  }
  setFlags(id: string, flags: Record<string, unknown>) {
    return this.review.setFlags(this.tx, id, flags);
  }

  async externalIdOf(caseId: string) {
    const c = await this.tx
      .selectFrom('cases')
      .select('external_id')
      .where('id', '=', caseId)
      .executeTakeFirst();
    return c?.external_id ?? null;
  }

  async paradataOf(interviewId: string, types: string[]) {
    const rows = await this.tx
      .selectFrom('interview_paradata')
      .select(['type', 'payload', 'at'])
      .where('interview_id', '=', interviewId)
      .where('type', 'in', types)
      .orderBy('at')
      .execute();
    return rows.map((r) => ({
      type: r.type,
      payload: readJson<unknown>(r.payload),
      at: r.at,
    }));
  }

  async comments(interviewId: string) {
    const rows = await this.tx
      .selectFrom('review_comments as c')
      .leftJoin('users as u', 'u.id', 'c.author_id')
      .select([
        'c.id',
        'c.variable',
        'c.body',
        'u.name as author',
        'c.author_id',
        'c.created_at',
        'c.resolved_at',
      ])
      .where('c.interview_id', '=', interviewId)
      .orderBy('c.created_at')
      .orderBy('c.id')
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      variable: r.variable,
      body: r.body,
      author: r.author,
      authorId: low(r.author_id),
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
    }));
  }

  async addComment(v: {
    interviewId: string;
    variable: string | null;
    body: string;
    authorId: string;
  }) {
    await this.review.addComment(this.tx, {
      tenantId: this.tenantId,
      interviewId: v.interviewId,
      variable: v.variable,
      body: v.body,
      authorId: v.authorId,
    });
  }

  async comment(id: string) {
    const c = await this.tx
      .selectFrom('review_comments')
      .select(['id', 'interview_id', 'resolved_at'])
      .where('id', '=', id)
      .executeTakeFirst();
    return c
      ? {
          id: low(c.id),
          interviewId: low(c.interview_id),
          resolvedAt: c.resolved_at,
        }
      : null;
  }

  async setResolved(id: string, at: Date | null) {
    await this.tx
      .updateTable('review_comments')
      .set({ resolved_at: at ? instant(at) : null })
      .where('id', '=', id)
      .execute();
  }

  async caseState(projectId: string, caseId: string) {
    // Locked: two misidentifications of the same case at once wait for each other, so the
    // second sees MISIDENTIFIED and adds no second comment or event.
    const r = (
      await ksql<
        Pick<Selectable<MssqlSchema['cases']>, 'id' | 'external_id' | 'status' | 'disposition'>
      >`
        SELECT id, external_id, status, disposition FROM cases WITH (UPDLOCK, ROWLOCK)
        WHERE id = ${caseId} AND project_id = ${projectId}`.execute(this.tx)
    ).rows[0];
    return r
      ? {
          id: low(r.id),
          externalId: r.external_id,
          status: r.status,
          disposition: r.disposition,
        }
      : null;
  }

  async openInterviewsOfCase(caseId: string) {
    const rows = await this.tx
      .selectFrom('interviews')
      .select(['id', 'status', 'submitted_at'])
      .where('case_id', '=', caseId)
      .where('status', '<>', 'rejected')
      .execute();
    return rows.map((r) => ({ id: low(r.id), status: r.status, submittedAt: r.submitted_at }));
  }

  async closeCase(caseId: string, disposition: string, now: Date) {
    await this.tx
      .updateTable('cases')
      .set({
        status: 'finalised',
        disposition,
        next_contact_at: null,
        callback_user_id: null,
        queue_pin_user_id: null,
        call_lock_user_id: null,
        call_lock_until: null,
        updated_at: instant(now),
      })
      .where('id', '=', caseId)
      .execute();
  }

  async setReviewStatus(id: string, status: string, userId: string, now: Date) {
    await this.tx
      .updateTable('interviews')
      .set({
        status,
        reviewed_by: userId,
        reviewed_at: instant(now),
        updated_at: instant(now),
      })
      .where('id', '=', id)
      .execute();
  }

  caseInProgress(caseId: string) {
    return this.review.caseInProgress(this.tx, caseId);
  }

  reopenCase(caseId: string) {
    return this.review.reopenCase(this.tx, caseId);
  }

  setCaseDisposition(caseId: string, disposition: string | null) {
    return this.review.setCaseDisposition(this.tx, caseId, disposition);
  }

  async submitCounts(interviewId: string) {
    const res = await ksql<{ warnings: number; differences: number }>`
      SELECT
        (SELECT COUNT(*) FROM interview_paradata
          WHERE interview_id = ${interviewId} AND type = 'warning_confirmed') AS warnings,
        (SELECT COUNT(*) FROM entry_mismatches
          WHERE second_interview_id = ${interviewId}) AS differences`.execute(this.tx);
    return { warnings: res.rows[0]?.warnings ?? 0, differences: res.rows[0]?.differences ?? 0 };
  }

  async nextReviewSeq(interviewId: string) {
    const r = await this.tx
      .selectFrom('interview_answer_events')
      .select(ksql<number>`COALESCE(MAX(seq), 0)`.as('n'))
      .where('interview_id', '=', interviewId)
      .where('device_id', '=', REVIEW_DEVICE)
      .executeTakeFirstOrThrow();
    return r.n + 1;
  }

  async saveCorrection(id: string, v: Parameters<ReviewTx['saveCorrection']>[1]) {
    await this.tx
      .updateTable('interviews')
      .set({
        state: JSON.stringify(v.state),
        answers: JSON.stringify(v.answers),
        state_version: v.stateVersion,
        state_device: v.stateDevice,
        disposition: v.disposition,
        updated_at: instant(v.now),
      })
      .where('id', '=', id)
      .execute();
  }

  async returnedTo(projectId: string, userId: string) {
    const rows = await this.review.returnedTo(this.tx, projectId, userId);
    return rows.map((r) => ({
      id: r.id,
      externalId: r.external_id,
      mode: r.mode,
      reviewedAt: r.reviewed_at,
      reviewer: r.reviewer,
      comment: r.comment,
      questions: r.questions,
    }));
  }

  otherTexts(projectId: string, variable?: string) {
    return this.review.otherTexts(this.tx, projectId, variable);
  }

  codedTexts(projectId: string, variable?: string) {
    return this.review.codedTexts(this.tx, projectId, variable);
  }

  codesOf(projectId: string, variable: string) {
    return this.review.codes(this.tx, projectId, variable);
  }

  saveCodeList(projectId: string, variable: string, codes: { code: number; label: string }[]) {
    return this.review.saveCodeList(this.tx, {
      tenantId: this.tenantId,
      projectId,
      variable,
      codes,
    });
  }

  async codeExists(projectId: string, variable: string, code: number) {
    const ok = await this.tx
      .selectFrom('open_codes')
      .select('id')
      .where('project_id', '=', projectId)
      .where('variable', '=', variable)
      .where('code', '=', code)
      .executeTakeFirst();
    return !!ok;
  }

  assignCode(v: {
    projectId: string;
    variable: string;
    keys: string[];
    code: number | null;
    userId: string;
  }) {
    return this.review.assignCode(this.tx, {
      tenantId: this.tenantId,
      projectId: v.projectId,
      variable: v.variable,
      texts: v.keys,
      code: v.code,
      userId: v.userId,
    });
  }
}

@Injectable()
export class MssqlReviewRepo implements ReviewRepo {
  private readonly cstore = new CasesStore();
  private readonly istore = new InterviewsStore();
  private readonly review = new ReviewStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: ReviewTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlReviewTx(tx, tenantId, this.cstore, this.istore, this.review)),
    );
  }

  extend(t: InterviewsTx): ReviewTx {
    const h = t.handle();
    return new MssqlReviewTx(h.tx, h.tenantId, this.cstore, this.istore, this.review);
  }
}

export const REVIEW_REPO = Symbol('REVIEW_REPO');
