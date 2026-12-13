import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  type OnModuleInit,
} from '@nestjs/common';
import { createInterview } from '@wansurvey/logic';
import { Disposition, MANAGE_PROJECT, type Permission } from '@wansurvey/schema';
import { z } from 'zod';
import { AuditService, type AuditAction } from '../audit/audit.service.js';
import { CasesService } from '../cases/cases.service.js';
import { can, isClosed, type AuthContext } from '../common/auth-context.js';
import { pageParam } from '../common/paging.js';
import { hide, maskContact, maskSample } from '../cases/case-logic.js';
import type { InterviewRow } from '../interviews/interviews-repo.js';
import { InterviewsService } from '../interviews/interviews.service.js';
import { personalVariables } from '../privacy/personal-variables.js';
import { REVIEW_REPO, type ReviewRepo, type ReviewTx } from './review-repo.js';
import { COUNTED } from './review-store.mssql.js';
import { StatsService } from '../stats/stats.service.js';
import { ReviewRisk } from './review-risk.service.js';
import { FLAG_KINDS, computeFlags, inSample } from './flags.js';
import { median as medianOf } from './risk.js';
import { baseName } from '../common/text.js';
import { notFound, orNotFound, projectClosed } from '../common/errors.js';

/** The latest completes of a version and mode whose median length speeding is measured by. */
const MEDIAN_SAMPLE = 500;

export const QueueQuery = z.object({
  status: z
    .string()
    .default('submitted,in_review')
    .transform((v) => v.split(',').filter(Boolean))
    .pipe(z.array(z.enum(['submitted', 'in_review', 'approved', 'returned', 'rejected'])).min(1)),
  interviewerId: z.uuid().optional(),
  /** Part of the case's id ("HH00" finds HH0001…HH0099). */
  q: z.string().trim().max(100).optional(),
  mode: z.enum(['CATI', 'CAPI', 'CAWI', 'PAPI']).optional(),
  disposition: Disposition.optional(),
  flag: z.enum(FLAG_KINDS).optional(),
  sort: z.enum(['risk']).optional(),
  sampled: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const MisidentifiedBody = z.strictObject({
  /** What happened: who the person turned out to be, or how the record was wrong. */
  note: z.string().trim().min(3).max(1000),
});

export const TransitionBody = z.strictObject({
  to: z.enum(['in_review', 'approved', 'returned', 'rejected']),
  comment: z.string().max(4000).optional(),
});

export const CorrectBody = z.strictObject({
  variable: z.string().min(1).max(200),
  value: z.unknown(),
  reason: z.string().min(3).max(500),
});

export const CommentBody = z.strictObject({
  variable: z.string().min(1).max(200).nullable().optional(),
  body: z.string().min(1).max(4000),
});

type To = z.infer<typeof TransitionBody>['to'];

/** Who may move an interview from one status to another (R1). */
const TRANSITIONS: Record<string, Partial<Record<To, Permission>>> = {
  submitted: {
    in_review: 'interviews.review',
    returned: 'interviews.review',
    approved: 'interviews.approve',
    rejected: 'interviews.approve',
  },
  in_review: {
    returned: 'interviews.review',
    approved: 'interviews.approve',
    rejected: 'interviews.approve',
  },
  // Reopening an approved interview is for whoever runs the project.
  approved: { in_review: MANAGE_PROJECT },
};

/**
 * How long whoever approved an interview may take the approval back themselves, as an undo of
 * a key pressed by mistake; after it, reopening is for whoever runs the project (above).
 */
export const UNDO_APPROVAL_MS = 2 * 60_000;

/** Decisions nobody takes on an interview they conducted themselves (see `ownWork`). */
const SELF_DECIDED: ReadonlySet<To> = new Set<To>(['approved', 'rejected']);

const AUDIT: Record<To, AuditAction> = {
  in_review: 'interview.reviewed',
  approved: 'interview.approved',
  returned: 'interview.returned',
  rejected: 'interview.rejected',
};

/**
 * Answers rebuilt from the engine, with the codes given to "other" texts (`<VAR>_CODE`, which
 * the engine does not hold) kept while their text is unchanged. The sync does the same in SQL.
 */
export function keepCodes(
  /** As stored: JSON, which can be `null`. */
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(before ?? {})) {
    if (!k.endsWith('_CODE')) continue;
    const other = `${k.slice(0, -5)}_OTHER`;
    if (other in after && JSON.stringify(after[other]) === JSON.stringify(before?.[other]))
      out[k] = v;
  }
  return { ...out, ...after };
}

/** The device under which reviewers' changes are numbered. */
const REVIEW_DEVICE = 'review';
const REVIEWABLE = ['submitted', 'in_review'];

/**
 * Answer review (spec §10.1; decisions R1–R6): quality flags and a random sample at every
 * submission, the review queue and screen, status changes, corrections that re-run the
 * logic, comment threads, and coding of "other" texts.
 */
@Injectable()
export class ReviewService implements OnModuleInit {
  constructor(
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    private readonly audit: AuditService,
    private readonly stats: StatsService,
    private readonly risk: ReviewRisk,
    @Inject(REVIEW_REPO) private readonly repo: ReviewRepo,
  ) {}

  onModuleInit() {
    // The flags are written by the submission's own update.
    this.runtime.onSubmitting((t, row) => this.flags(this.repo.extend(t), row));
  }

  /** Flags and the sample, computed at each submission (R2, R3). */
  private async flags(t: ReviewTx, row: InterviewRow) {
    const settings = (await this.cases.settings(t, row.projectId)).review;
    const compiled = await this.runtime.compiledOf(t, row.questionnaireVersionId);
    const s = createInterview(compiled, {
      ...this.runtime.engineOptions(row),
      state: row.state as never,
    });
    const c = await t.submitCounts(row.id);
    const complete = (s.status().disposition ?? 'COMPLETE') === 'COMPLETE';
    const answers = (row.answers ?? {}) as Record<string, unknown>;
    const flags = computeFlags({
      compiled,
      answers,
      path: s.pathKeys(),
      activeMs: row.activeMs,
      warningsConfirmed: c.warnings,
      doubleEntryDifferences: c.differences,
      settings,
      complete,
      durationMedian:
        complete && settings.speedingMedianPercent > 0
          ? await t.durationMedian(row.questionnaireVersionId, row.mode, row.id, MEDIAN_SAMPLE)
          : null,
    });
    const at = {
      id: row.id,
      projectId: row.projectId,
      interviewerId: row.interviewerId,
      caseId: row.caseId,
      versionId: row.questionnaireVersionId,
    };
    const duplicate = await this.risk.nearDuplicateOf(t, at, compiled, answers, settings.risk);
    if (duplicate) flags.nearDuplicate = duplicate;
    const withRisk = await this.risk.riskSignals(t, at, settings.risk, flags);
    // The random share, and every interviewer's first submissions until they have their minimum
    // in the sample (one with few interviews could otherwise never be reviewed).
    const sampled =
      inSample(row.id, settings.samplePercent) ||
      (settings.sampleMinPerInterviewer > 0 &&
        row.interviewerId !== null &&
        (await t.sampledCount(row.projectId, row.interviewerId, row.id)) <
          settings.sampleMinPerInterviewer);
    return { flags: withRisk, sampled };
  }

  /**
   * Whether this is the caller deciding on, or correcting, an interview they conducted: refused
   * (four eyes), except for whoever runs the project, so a small team with one manager is not
   * stuck; their decision is marked in the activity log.
   */
  private ownWork(ctx: AuthContext, row: { interviewerId: string | null; projectId: string }) {
    if (row.interviewerId !== ctx.userId) return false;
    return can(ctx.memberships, MANAGE_PROJECT, row.projectId) ? 'manager' : 'refused';
  }

  private reviewer(ctx: AuthContext, projectId: string) {
    return (
      can(ctx.memberships, 'interviews.review', projectId) ||
      can(ctx.memberships, 'interviews.approve', projectId)
    );
  }

  /** Interviews to review, newest submission first, with their flags (R2). */
  async queue(t: ReviewTx, projectId: string, q: z.infer<typeof QueueQuery>) {
    const r = await t.queue(projectId, q);
    return {
      total: r.total,
      page: q.page,
      limit: q.limit,
      rows: r.rows,
      interviewers: r.interviewers,
    };
  }

  private async load(t: ReviewTx, id: string, lock = false) {
    const row = orNotFound(await t.interview(id, lock), 'Interview not found');
    return row;
  }

  /**
   * Reviewers of the project, or the interviewer whose interview it is. Whoever runs the project
   * reads it too (to reopen an approved interview), without reviewing it.
   */
  private async access(
    t: ReviewTx,
    ctx: AuthContext,
    id: string,
    lock = false,
    opts: { manager?: boolean } = {},
  ) {
    const row = await this.load(t, id, lock);
    const reviewer = this.reviewer(ctx, row.projectId);
    const manager = !!opts.manager && can(ctx.memberships, MANAGE_PROJECT, row.projectId);
    // The interviewer's own, while they still conduct or key in its project: the guard only
    // knows they do somewhere, and someone taken off the project keeps no access to it.
    const own =
      row.interviewerId === ctx.userId &&
      (can(ctx.memberships, 'interviews.conduct', row.projectId) ||
        can(ctx.memberships, 'dataentry.key', row.projectId));
    if (!reviewer && !manager && !own) throw notFound('Interview not found');
    return { row, reviewer, manager };
  }

  /** Everything the review screen shows (R4). */
  async detail(t: ReviewTx, ctx: AuthContext, id: string) {
    const { row, reviewer, manager } = await this.access(t, ctx, id, false, { manager: true });
    const compiled = await this.runtime.compiledOf(t, row.questionnaireVersionId);
    const externalId = row.caseId ? await t.externalIdOf(row.caseId) : null;
    const who = row.interviewerId ? await t.userName(row.interviewerId) : null;
    const para = await t.paradataOf(id, [
      'leave_question',
      'note_added',
      'warning_confirmed',
      'paper_meta',
    ]);
    const timings: Record<string, number> = {};
    const notes: { key: string; text: string; at: Date }[] = [];
    const warnings: { key: string; ruleId: string }[] = [];
    let paper: unknown = null;
    for (const p of para) {
      const d = p.payload as Record<string, unknown>;
      if (p.type === 'leave_question' && typeof d.key === 'string')
        timings[d.key] = (timings[d.key] ?? 0) + Number(d.ms ?? 0);
      else if (p.type === 'note_added')
        notes.push({ key: String(d.key ?? ''), text: String(d.text ?? ''), at: p.at });
      else if (p.type === 'warning_confirmed')
        warnings.push({ key: String(d.key ?? ''), ruleId: String(d.ruleId ?? '') });
      else if (p.type === 'paper_meta') paper = d;
    }
    const history = (await t.answerEventsOf([id])).map(({ interviewId: _i, seq: _s, ...h }) => h);
    // Without `pii.view`, personal case fields, contacts and answers to personal questions are
    // masked, as in the case's answer history.
    const canSee = this.cases.canSeePii(ctx, row.projectId);
    const personal = canSee ? new Set<string>() : personalVariables(compiled);
    const piiFields = canSee ? new Set<string>() : await this.cases.piiFields(t, row.projectId);
    const isPersonal = (key: string) => personal.has(baseName(key));
    const maskValues = (values: unknown) =>
      values && typeof values === 'object'
        ? Object.fromEntries(
            Object.entries(values).map(([k, v]) => [k, isPersonal(k) ? hide(v) : v]),
          )
        : values;
    const context = this.runtime.contextOf(row);
    const state = row.state as Record<string, unknown>;
    // A first paper entry is approved only once its differences with the second are resolved.
    const openDifferences = row.entryPass === 1 ? await t.openDifferences(id) : 0;
    const closed = isClosed(ctx, row.projectId);
    const allowed =
      reviewer || manager
        ? (Object.entries(TRANSITIONS[row.status] ?? {}) as [To, Permission][])
            .filter(([, perm]) => can(ctx.memberships, perm, row.projectId))
            .map(([to]) => to)
            // An approved interview is not reopened once the project is closed.
            .filter((to) => !(row.status === 'approved' && to === 'in_review' && closed))
            .filter((to) => to !== 'approved' || !openDifferences)
            .filter((to) => !SELF_DECIDED.has(to) || this.ownWork(ctx, row) !== 'refused')
        : [];
    return {
      interview: {
        id: row.id,
        projectId: row.projectId,
        caseId: row.caseId,
        externalId,
        interviewer: who,
        mode: row.mode,
        language: row.language,
        status: row.status,
        disposition: row.disposition,
        startedAt: row.startedAt,
        submittedAt: row.submittedAt,
        activeMs: row.activeMs,
        totalMs: row.totalMs,
        flags: row.flags,
        sampled: row.sampled,
        submissions: row.submissions,
        state: canSee
          ? state
          : { ...state, answers: maskValues(state.answers), stash: maskValues(state.stash) },
        entryPass: row.entryPass,
        openDifferences,
      },
      context: canSee
        ? context
        : {
            ...context,
            case: maskSample(context.case ?? {}, piiFields, false),
            ...(context.contacts
              ? { contacts: context.contacts.map((x) => maskContact(x, false)) }
              : {}),
          },
      compiled,
      timings,
      notes,
      warnings,
      paper,
      history: canSee
        ? history
        : history.map((h) =>
            isPersonal(h.variable)
              ? { ...h, oldValue: hide(h.oldValue), newValue: hide(h.newValue) }
              : h,
          ),
      comments: await this.comments(t, id),
      allowed,
      // Whoever approved it may take that back for a short while (null: they may not).
      undoUntil: this.undoUntil(ctx, row)?.toISOString() ?? null,
      // Rejecting sends the case back to the field (the project's review settings), or not.
      rejectReopensCase:
        !!row.caseId && (await this.cases.settings(t, row.projectId)).review.rejectReopensCase,
      canCorrect:
        REVIEWABLE.includes(row.status) &&
        can(ctx.memberships, 'interviews.correct', row.projectId) &&
        this.ownWork(ctx, row) !== 'refused',
      canComment: reviewer || row.status === 'returned',
    };
  }

  /**
   * Until when the person asking may take back their own approval of this interview (see
   * `UNDO_APPROVAL_MS`), or null: not approved by them, too long ago, or the project closed.
   */
  private undoUntil(ctx: AuthContext, row: InterviewRow): Date | null {
    if (row.status !== 'approved' || !row.reviewedAt || row.reviewedBy !== ctx.userId) return null;
    if (isClosed(ctx, row.projectId)) return null;
    if (!can(ctx.memberships, 'interviews.approve', row.projectId)) return null;
    const until = new Date(new Date(row.reviewedAt).getTime() + UNDO_APPROVAL_MS);
    return until.getTime() > Date.now() ? until : null;
  }

  async comments(t: ReviewTx, id: string) {
    return t.comments(id);
  }

  async addComment(t: ReviewTx, ctx: AuthContext, id: string, body: z.infer<typeof CommentBody>) {
    const { row, reviewer } = await this.access(t, ctx, id);
    if (!reviewer && row.status !== 'returned')
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Comments are closed' });
    await t.addComment({
      interviewId: id,
      variable: body.variable ?? null,
      body: body.body,
      authorId: ctx.userId,
    });
    return this.comments(t, id);
  }

  async resolveComment(t: ReviewTx, ctx: AuthContext, commentId: string) {
    const c = orNotFound(await t.comment(commentId), 'Comment not found');
    await this.access(t, ctx, c.interviewId);
    await t.setResolved(commentId, c.resolvedAt ? null : new Date());
    return this.comments(t, c.interviewId);
  }

  /**
   * Moves an interview between review statuses (R1). Returning needs a comment and reopens
   * the interview for its interviewer; rejecting keeps it for the audit trail and, by
   * default, sends the case back to be interviewed again.
   */
  async transition(
    t: ReviewTx,
    ctx: AuthContext,
    id: string,
    body: z.infer<typeof TransitionBody>,
  ) {
    const row = await this.load(t, id, true);
    const perm = TRANSITIONS[row.status]?.[body.to];
    if (!perm)
      throw new ConflictException({
        code: 'BAD_TRANSITION',
        message: `An interview that is ${row.status} cannot become ${body.to}`,
      });
    // Whoever approved it a moment ago takes the approval back (an undo), without the
    // permission to reopen.
    const undo = body.to === 'in_review' && this.undoUntil(ctx, row) !== null;
    if (!undo && !can(ctx.memberships, perm, row.projectId))
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may not do this' });
    const own = SELF_DECIDED.has(body.to) ? this.ownWork(ctx, row) : false;
    if (own === 'refused')
      throw new ForbiddenException({
        code: 'OWN_INTERVIEW',
        message: 'Someone else must approve or reject an interview you conducted',
      });
    // Reopening an approved interview sends it back to reviewers: not once the project closed.
    if (row.status === 'approved' && isClosed(ctx, row.projectId))
      throw projectClosed('This project is closed: reopen the project first');
    if (body.to === 'approved' && row.entryPass === 1 && (await t.openDifferences(id)))
      throw new ConflictException({
        code: 'ENTRIES_DIFFER',
        message: 'Resolve the differences between the two paper entries first',
      });
    // Rejecting has no way back: it is never done without saying why.
    if (body.to === 'rejected' && !body.comment?.trim())
      throw new BadRequestException({
        code: 'COMMENT_REQUIRED',
        message: 'Say why the interview is rejected',
      });
    if (body.to === 'returned') {
      if (!body.comment?.trim())
        throw new BadRequestException({
          code: 'COMMENT_REQUIRED',
          message: 'Say what the interviewer should fix',
        });
      if (!row.interviewerId)
        throw new ConflictException({
          code: 'NO_INTERVIEWER',
          message: 'Web interviews have no interviewer to return them to',
        });
    }
    const now = new Date();
    await t.setReviewStatus(id, body.to, ctx.userId, now);
    if (body.comment?.trim())
      await t.addComment({
        interviewId: id,
        variable: null,
        body: body.comment.trim(),
        authorId: ctx.userId,
      });
    if (row.caseId) {
      const settings = (await this.cases.settings(t, row.projectId)).review;
      if (body.to === 'returned') await t.caseInProgress(row.caseId, now);
      if (body.to === 'rejected' && settings.rejectReopensCase) await t.reopenCase(row.caseId, now);
      await this.cases.events(t, ctx.userId, [
        {
          caseId: row.caseId,
          type: `interview_${body.to}`,
          details: { interviewId: id, ...(body.comment ? { comment: body.comment } : {}) },
        },
      ]);
    }
    await this.audit.audited(t, ctx, {
      action: AUDIT[body.to],
      targetType: 'interview',
      targetId: id,
      // The project and case too, so the activity log can be filtered by them.
      details: {
        from: row.status,
        to: body.to,
        projectId: row.projectId,
        caseId: row.caseId,
        externalId: row.caseId ? await t.externalIdOf(row.caseId) : null,
        // The manager decided on an interview they conducted themselves.
        ...(own === 'manager' ? { ownInterview: true } : {}),
        ...(undo ? { undo: true } : {}),
      },
    });
    if (row.submittedAt) await this.stats.touched(t, row.tenantId, row.projectId, row.submittedAt);
    return { status: body.to };
  }

  /**
   * A person reached was not the one of the original record. The case is finished as not
   * eligible (`MISIDENTIFIED`) and every interview made with the wrong person is rejected, so no
   * report counts them (the statistics of the days involved are recomputed). The case's history
   * keeps who did it, why, and what the case and its interviews were before.
   */
  async misidentified(
    t: ReviewTx,
    ctx: AuthContext,
    projectId: string,
    caseId: string,
    note: string,
  ) {
    const c = orNotFound(await t.caseState(projectId, caseId), 'Case not found');
    if (c.disposition === 'MISIDENTIFIED') return { disposition: c.disposition, rejected: [] };
    const interviews = await t.openInterviewsOfCase(caseId);
    if (interviews.length && !can(ctx.memberships, 'interviews.approve', projectId))
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Interviews of this case must be rejected: that needs the review permission',
      });
    const now = new Date();
    for (const i of interviews) {
      await t.setReviewStatus(i.id, 'rejected', ctx.userId, now);
      await t.addComment({
        interviewId: i.id,
        variable: null,
        body: note,
        authorId: ctx.userId,
      });
      if (i.submittedAt) await this.stats.touched(t, ctx.tenantId, projectId, i.submittedAt);
    }
    await t.closeCase(caseId, 'MISIDENTIFIED', now);
    await this.cases.events(t, ctx.userId, [
      {
        caseId,
        type: 'misidentified',
        details: {
          note,
          from: { status: c.status, disposition: c.disposition },
          interviews: interviews.map((i) => ({ id: i.id, status: i.status })),
        },
      },
    ]);
    await this.audit.audited(t, ctx, {
      action: 'case.misidentified',
      targetType: 'case',
      targetId: caseId,
      details: { projectId, interviews: interviews.length },
    });
    return { disposition: 'MISIDENTIFIED', rejected: interviews.map((i) => i.id) };
  }

  /**
   * A reviewer's correction (R5): the value goes through the engine like any answer, so
   * validation runs and answers that fall off the path are cleared and recorded. A change
   * that would open questions with no answer is refused (return the interview instead).
   */
  async correct(t: ReviewTx, ctx: AuthContext, id: string, body: z.infer<typeof CorrectBody>) {
    const row = await this.load(t, id, true);
    if (!can(ctx.memberships, 'interviews.correct', row.projectId))
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may not correct answers' });
    const own = this.ownWork(ctx, row);
    if (own === 'refused')
      throw new ForbiddenException({
        code: 'OWN_INTERVIEW',
        message: 'Someone else must correct an interview you conducted',
      });
    if (!REVIEWABLE.includes(row.status))
      throw new ConflictException({
        code: 'NOT_IN_REVIEW',
        message: 'Only submitted interviews or those in review can be corrected',
      });
    const compiled = await this.runtime.compiledOf(t, row.questionnaireVersionId);
    const s = createInterview(compiled, {
      ...this.runtime.engineOptions(row),
      state: row.state as never,
    });
    s.drainEvents();
    if (!s.pathKeys().includes(body.variable))
      throw new BadRequestException({
        code: 'NOT_ON_PATH',
        message: 'This question is not on the interview’s path',
      });
    const r = s.setAnswer(body.variable, body.value as never, 'reviewer');
    if (!r.ok) throw new BadRequestException({ code: 'BAD_VALUE', message: r.error });
    const errors = s.validate(body.variable).errors;
    if (errors.length)
      throw new BadRequestException({
        code: 'INVALID_ANSWER',
        message: errors.map((e) => e.message).join(' '),
        errors,
      });
    // Walk on from the corrected question: the rest of the path must still be answered.
    for (let i = 0; i < 100_000 && s.status().state === 'in_progress'; i++) if (!s.next().ok) break;
    if (s.status().state === 'in_progress')
      throw new ConflictException({
        code: 'PATH_INCOMPLETE',
        message: 'This change opens questions that have no answer; return the interview instead',
        opened: s.currentKey(),
      });
    const events = s.drainEvents();
    if (!events.length) {
      // The value it already has: no answer changes and no new version. The reason is kept as a
      // comment unless it is the one this reviewer left last on the question (a retried request).
      const last = (await t.comments(id)).filter((c) => c.variable === body.variable).at(-1);
      if (last?.body !== body.reason || last.authorId !== ctx.userId)
        await t.addComment({
          interviewId: id,
          variable: body.variable,
          body: body.reason,
          authorId: ctx.userId,
        });
      return { cleared: [], restored: [], disposition: row.disposition };
    }
    let seq = await t.nextReviewSeq(id);
    const now = new Date();
    await t.insertAnswerEvents(
      id,
      REVIEW_DEVICE,
      events.map((e) => ({
        seq: seq++,
        variable: e.key,
        oldValue: e.oldValue ?? null,
        newValue: e.newValue ?? null,
        at: now,
        byUserId: ctx.userId,
        source: 'reviewer',
        reason: e.key === body.variable ? 'correction' : (e.reason ?? null),
      })),
    );
    const disposition = s.status().disposition ?? row.disposition;
    await t.saveCorrection(id, {
      state: s.state(),
      answers: keepCodes(row.answers as Record<string, unknown>, s.getAnswers()),
      // A device holding a copy of this interview (returned later) takes the new state.
      stateVersion: row.stateVersion + 1,
      stateDevice: REVIEW_DEVICE,
      disposition,
      now,
    });
    await t.addComment({
      interviewId: id,
      variable: body.variable,
      body: body.reason,
      authorId: ctx.userId,
    });
    if (row.caseId && disposition !== row.disposition)
      await t.setCaseDisposition(row.caseId, disposition, now);
    // The value before and after, so the audit says what was changed and not only where; an
    // answer to a question marked personal is not copied into the log (its answer history keeps
    // it, masked for whoever may not see it).
    const change = events.find((e) => e.key === body.variable);
    const values = personalVariables(compiled).has(baseName(body.variable))
      ? { valuesWithheld: 'personal' }
      : { before: change?.oldValue ?? null, after: change?.newValue ?? null };
    await this.audit.audited(t, ctx, {
      action: 'interview.corrected',
      targetType: 'interview',
      targetId: id,
      details: {
        variable: body.variable,
        ...values,
        reason: body.reason,
        cleared: r.cleared.length,
        // The project and case too, so the activity log can answer "who changed X in case Y".
        projectId: row.projectId,
        caseId: row.caseId,
        externalId: row.caseId ? await t.externalIdOf(row.caseId) : null,
        ...(own === 'manager' ? { ownInterview: true } : {}),
      },
    });
    return {
      cleared: r.cleared.map((c) => c.key),
      restored: r.restored.map((c) => c.key),
      disposition,
    };
  }

  /** The caller's interviews returned for fixing, with the latest comment. */
  async returned(t: ReviewTx, ctx: AuthContext, projectId: string) {
    return t.returnedTo(projectId, ctx.userId);
  }

  /**
   * The caller's own quality signals (what a reviewer sees about them): how their submitted
   * interviews fared in review, the flags they carry and their median length beside the team's.
   */
  async ownQuality(t: ReviewTx, ctx: AuthContext, projectId: string) {
    const { rows, teamMedianMs } = await t.ownQuality(projectId, ctx.userId);
    const count = (status: string) => rows.filter((r) => r.status === status).length;
    const flags: Partial<Record<(typeof FLAG_KINDS)[number], number>> = {};
    for (const r of rows)
      for (const k of FLAG_KINDS) if (r.flags[k] !== undefined) flags[k] = (flags[k] ?? 0) + 1;
    const lengths = rows
      .filter((r) => r.disposition === 'COMPLETE' && COUNTED.includes(r.status))
      .map((r) => r.activeMs)
      .sort((a, b) => a - b);
    const median = lengths.length ? medianOf(lengths) : null;
    return {
      submitted: rows.length,
      approved: count('approved'),
      rejected: count('rejected'),
      // Sent back at least once: still waiting for the fix, or fixed and sent again.
      returned: rows.filter((r) => r.status === 'returned' || r.submissions > 1).length,
      flagged: rows.filter((r) => FLAG_KINDS.some((k) => r.flags[k] !== undefined)).length,
      flags,
      medianMs: median,
      teamMedianMs,
    };
  }
}
