import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  type OnModuleInit,
} from '@nestjs/common';
import { createInterview, stableStringify } from '@wansurvey/logic';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { compileRule, maskSample, ruleError } from '../cases/case-logic.js';
import { CasesService } from '../cases/cases.service.js';
import { can, type AuthContext } from '../common/auth-context.js';
import type { InterviewRow } from '../interviews/interviews-repo.js';
import { InterviewsService } from '../interviews/interviews.service.js';
import { PAPI_REPO, type PapiRepo, type PapiTx } from './papi-repo.js';
import { byCode } from '../common/sort.js';
import { badFilter, notFound, orNotFound } from '../common/errors.js';

/**
 * Entries that were keyed and sent, whatever review made of them since (a rejected one is
 * keyed again).
 */
const KEYED = ['submitted', 'in_review', 'approved', 'returned', 'resubmitted'];

export const FormsQuery = z.object({
  questionnaireId: z.uuid().optional(),
  /** Comma-separated case ids, or a case rule; one of them. */
  caseIds: z
    .string()
    .max(20_000)
    .optional()
    .transform((v) => (v ? v.split(',').filter(Boolean) : undefined))
    .pipe(z.array(z.uuid()).max(200).optional()),
  filter: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** A value typed by the supervisor when both entries are wrong: what a question can hold. */
const TypedValue = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.array(z.union([z.string().max(1000), z.number()])).max(500),
]);

export const ResolveBody = z
  .strictObject({
    choice: z.enum(['first', 'second', 'other']),
    /** With `other`: the value read on the paper form. */
    value: TypedValue.optional(),
    /** Why, kept in the audit log. */
    note: z.string().trim().max(500).optional(),
  })
  .refine((b) => (b.choice === 'other') === (b.value !== undefined), {
    message: 'value is given with choice "other", and only then',
    path: ['value'],
  });

/** The device id under which supervisors' resolutions are numbered. */
const REVIEW_DEVICE = 'review';

/**
 * Paper interviewing (spec §6.5; decisions P1–P4): printable forms per case, keying by
 * clerks, and double entry with the differences resolved by a supervisor.
 */
@Injectable()
export class PapiService implements OnModuleInit {
  constructor(
    @Inject(PAPI_REPO) private readonly repo: PapiRepo,
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.runtime.onSubmitted(async (t, row, _disposition, writer) => {
      if (row.mode !== 'PAPI') return;
      await this.afterSubmit(this.repo.extend(t), row, writer);
    });
  }

  /** Forms to print: the questionnaire version and, per case, the cover data (P1, P2). */
  async forms(tx: PapiTx, ctx: AuthContext, projectId: string, q: z.infer<typeof FormsQuery>) {
    if (q.filter) {
      const err = ruleError(q.filter);
      if (err) throw badFilter(err);
    }
    // Only questionnaires fielded on paper (Q1).
    const list = await this.runtime.questionnairesFor(tx, projectId, 'PAPI');
    const chosen = orNotFound(
      q.questionnaireId ? list.find((x) => x.id === q.questionnaireId) : list[0],
      'Questionnaire not found',
    );
    const version = await this.runtime.latestVersion(tx, projectId, chosen.id, 'PAPI');
    const all = can(ctx.memberships, 'cases.read_all', projectId);
    const settings = await this.cases.settings(tx, projectId);
    const pii = await this.cases.piiFields(tx, projectId);
    // Filtered as the forms show the cases: without `pii.view`, personal fields masked.
    const rows = this.cases
      .forRules(
        ctx,
        projectId,
        pii,
        (
          await tx.formCases(projectId, {
            userId: all ? null : ctx.userId,
            ...(q.caseIds?.length ? { caseIds: q.caseIds } : {}),
            questionnaireId: chosen.id,
          })
        ).map((r) => ({ ...r, sample: this.cases.pii.read(r) })),
      )
      .filter(compileRule(q.filter))
      .slice(0, q.caseIds?.length ? 200 : q.limit);
    const auto = this.cases.autoReveal(ctx, projectId, settings);
    const shown = rows.filter((r) => auto && r.assignedTo === ctx.userId);
    if (shown.length) await this.cases.recordAutoViews(tx, ctx, projectId, shown, 'list');
    return {
      questionnaire: chosen,
      version: version.version,
      compiled: version.compiled,
      cases: rows.map((r) => ({
        id: r.id,
        externalId: r.externalId,
        sample: maskSample(r.sample, pii, auto && r.assignedTo === ctx.userId),
      })),
    };
  }

  /**
   * Which entry of a case a clerk keys next (P3): the first, the second (by someone else,
   * when the project keys twice), or none.
   */
  async nextPass(tx: PapiTx, ctx: AuthContext, projectId: string, caseId: string) {
    const settings = await this.cases.settings(tx, projectId);
    const done = (await tx.paperInterviews(caseId)).filter((i) => KEYED.includes(i.status));
    const first = done.find((i) => i.entryPass === 1);
    if (!first) return 1;
    if (!settings.papi.doubleEntry || done.some((i) => i.entryPass === 2))
      throw new ConflictException({ code: 'CASE_CLOSED', message: 'This form has been keyed' });
    if (first.interviewerId === ctx.userId)
      throw new ConflictException({
        code: 'SAME_CLERK',
        message: 'The second entry must be keyed by another person',
      });
    return 2;
  }

  /**
   * Finds a case by the id on the form (typed or scanned from the QR code). Only a case the
   * person may key is found: one they hold (or a free one, when cases are taken from a pool),
   * any for whoever may see every case, and otherwise only a case waiting for its second
   * keying (done by someone who does not hold it) or their own entry in progress.
   *
   * A case that exists but is not the person's to key says so (`CASE_NOT_YOURS`), and a
   * withdrawn one that it is withdrawn (`CASE_WITHDRAWN`), so a clerk with the form in hand knows
   * whom to ask instead of doubting the id (M4). Neither names the case's holder nor sends its
   * internal id; only an id that is not in the project is not found.
   */
  async lookup(tx: PapiTx, ctx: AuthContext, projectId: string, externalId: string) {
    const c = await tx.caseByExternalId(projectId, externalId.trim());
    if (!c) throw notFound('No case with this id');
    if (c.status === 'withdrawn') throw caseWithdrawn();
    const holds =
      c.assignedTo === ctx.userId ||
      can(ctx.memberships, 'cases.read_all', projectId) ||
      (!c.assignedTo && (await this.cases.settings(tx, projectId)).assignmentMode === 'pool');
    const open = (await tx.paperInterviews(c.id)).find((i) => i.status === 'in_progress');
    if (open) {
      if (!holds && open.interviewerId !== ctx.userId) throw notYours();
      return {
        caseId: c.id,
        externalId: c.externalId,
        pass: open.entryPass,
        resume: open.interviewerId === ctx.userId ? open.id : null,
      };
    }
    if (!holds) {
      const pass = await this.nextPass(tx, ctx, projectId, c.id).catch(() => 0);
      if (pass !== 2) throw notYours();
      return { caseId: c.id, externalId: c.externalId, pass, resume: null };
    }
    const pass = await this.nextPass(tx, ctx, projectId, c.id);
    return { caseId: c.id, externalId: c.externalId, pass, resume: null };
  }

  /**
   * After a paper interview is submitted, with double entry: the first entry leaves the case
   * waiting for the second; the second is compared with the first, variable by variable, and
   * the case stays open until every difference is resolved.
   */
  private async afterSubmit(
    tx: PapiTx,
    row: InterviewRow,
    writer: { tenantId: string; userId: string | null },
  ) {
    const caseId = row.caseId;
    // A resubmission after review is not a new entry.
    if (row.mode !== 'PAPI' || !caseId || row.submissions > 1) return;
    const settings = await this.cases.settings(tx, row.projectId);
    if (!settings.papi.doubleEntry) return;
    const reopen = () => tx.reopenCase(caseId);
    if (row.entryPass === 1) {
      await reopen();
      await this.cases.events(tx, writer.userId, [
        { caseId, type: 'first_entry_done', details: { interviewId: row.id } },
      ]);
      return;
    }
    const first = await tx.firstEntry(caseId, KEYED);
    if (!first) return;
    const a = (first.answers ?? {}) as Record<string, unknown>;
    const b = (row.answers ?? {}) as Record<string, unknown>;
    const differ = [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((k) => stableStringify(a[k] ?? null) !== stableStringify(b[k] ?? null))
      .sort(byCode);
    if (differ.length) {
      await tx.insertMismatches(
        differ.map((variable) => ({
          projectId: row.projectId,
          caseId,
          firstInterviewId: first.id,
          secondInterviewId: row.id,
          variable,
          firstValue: a[variable] ?? null,
          secondValue: b[variable] ?? null,
        })),
      );
      await reopen();
    }
    await this.cases.events(tx, writer.userId, [
      {
        caseId,
        type: differ.length ? 'entries_differ' : 'entries_match',
        details: { first: first.id, second: row.id, differences: differ.length },
      },
    ]);
  }

  mismatches(tx: PapiTx, projectId: string, status: 'open' | 'resolved' | 'all') {
    return tx.mismatches(projectId, status);
  }

  agreement(tx: PapiTx, projectId: string) {
    return tx.entryAgreement(projectId);
  }

  /**
   * A supervisor chooses the right value: it is written to the first entry (the record kept)
   * as a reviewer's change; when no difference remains, the case is finished.
   */
  async resolve(
    tx: PapiTx,
    ctx: AuthContext,
    projectId: string,
    id: string,
    choice: 'first' | 'second' | 'other',
    typed?: { value?: unknown; note?: string },
  ) {
    const m = orNotFound(await tx.lockMismatch(projectId, id), 'Difference not found');
    if (m.status !== 'open')
      throw new ConflictException({ code: 'RESOLVED', message: 'Already resolved' });
    const value =
      choice === 'first' ? m.firstValue : choice === 'second' ? m.secondValue : typed?.value;
    // The answer kept now: review may have changed the first entry since it was compared.
    let current = m.firstValue;
    if (choice === 'other') {
      // A typed value goes through the engine like a reviewer's correction: type, range, codes.
      const row = orNotFound(await tx.interview(m.firstInterviewId), 'Entry not found');
      current = ((row.answers ?? {}) as Record<string, unknown>)[m.variable] ?? null;
      const compiled = await this.runtime.compiledOf(tx, row.questionnaireVersionId);
      const s = createInterview(compiled, {
        ...this.runtime.engineOptions(row),
        state: row.state as never,
      });
      const r = s.setAnswer(m.variable, value as never, 'reviewer');
      if (!r.ok) throw new BadRequestException({ code: 'BAD_VALUE', message: r.error });
      const errors = s.validate(m.variable).errors;
      if (errors.length)
        throw new BadRequestException({
          code: 'INVALID_ANSWER',
          message: errors.map((e) => e.message).join(' '),
          errors,
        });
    }
    const now = new Date();
    await tx.resolveMismatch(m.id, { value, by: ctx.userId, at: now });
    if (
      choice === 'other' ||
      (choice === 'second' &&
        stableStringify(value ?? null) !== stableStringify(m.firstValue ?? null))
    ) {
      await tx.overwriteAnswer(m.firstInterviewId, m.variable, value, now);
      const next = await tx.nextEventSeq(m.firstInterviewId, REVIEW_DEVICE);
      await tx.insertAnswerEvents(m.firstInterviewId, REVIEW_DEVICE, [
        {
          seq: next,
          variable: m.variable,
          oldValue: current,
          newValue: value,
          at: now,
          byUserId: ctx.userId,
          source: 'reviewer',
          reason: 'double_entry',
        },
      ]);
    }
    await this.audit.audited(tx, ctx, {
      action: 'entry.resolved',
      targetType: 'case',
      targetId: m.caseId,
      details: {
        variable: m.variable,
        choice,
        ...(choice === 'other' ? { value } : {}),
        ...(typed?.note ? { note: typed.note } : {}),
      },
    });
    let finished = false;
    if (!(await tx.openMismatches(m.secondInterviewId))) {
      const first = await tx.interview(m.firstInterviewId);
      await tx.finaliseCase(m.caseId, first?.disposition ?? 'COMPLETE');
      await this.cases.events(tx, ctx.userId, [
        { caseId: m.caseId, type: 'entries_resolved', details: { first: m.firstInterviewId } },
      ]);
      finished = true;
    }
    return { resolved: true, value, caseFinished: finished };
  }
}

/** The case is someone else's to key: who may give it to the caller is said by the client. */
const notYours = () =>
  new ForbiddenException({
    code: 'CASE_NOT_YOURS',
    message: 'This case is not yours to key; a supervisor or the project manager can assign it',
  });

const caseWithdrawn = () =>
  new ConflictException({ code: 'CASE_WITHDRAWN', message: 'This case was withdrawn' });
