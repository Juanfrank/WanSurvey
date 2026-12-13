import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  type OnModuleInit,
} from '@nestjs/common';
import { createInterview, respondentFromCase, type CompiledQuestionnaire } from '@wansurvey/logic';
import {
  CALL_OUTCOMES,
  OUTCOME_DISPOSITION,
  finalDisposition,
  hoursOpenAt,
  isFinalOutcome,
  must,
  needsCallbackTime,
  withinHours,
  type CallOutcome,
  type CatiSettings,
} from '@wansurvey/schema';
import { z } from 'zod';
import { CasesService } from '../cases/cases.service.js';
import { dispositionHistory } from '../cases/final-disposition.js';
import { RegistryService } from '../registry/registry.service.js';
import { can, isClosed, lateUploadAllowed, type AuthContext } from '../common/auth-context.js';
import type { CaseFull } from '../cases/cases-views.js';
import type { InterviewRow } from '../interviews/interviews-repo.js';
import { InterviewsService } from '../interviews/interviews.service.js';
import { CATI_REPO, type AttemptRow, type CatiRepo, type CatiTx } from './cati-repo.js';
import { DeviceId } from '../interviews/schemas.js';
import {
  attemptsUsed,
  caseTimezone,
  eligibleInOrder,
  ineligible,
  lastDigits,
  nextEligible,
  requiredWindows,
  telLink,
  windowsOf,
  type QueueCase,
  type QueueOptions,
} from './queue.js';
import { notFound, orNotFound, projectClosed } from '../common/errors.js';

/** How long a case stays with the caller while dialling (K2). */
export const CALL_LOCK_MS = 20 * 60_000;
/** While an answered call's interview runs. */
export const INTERVIEW_LOCK_MS = 4 * 60 * 60_000;
/** Candidates read per request; the best ones by the SQL order come first. */
const CANDIDATES = 200;

export const NextBody = z.strictObject({
  questionnaireId: z.uuid().optional(),
  /** Call this case now (from the caller's callbacks), if the queue rules allow it. */
  caseId: z.uuid().optional(),
});

/** A supervisor moves a callback to another time, or promises it to someone else (or anyone). */
export const MoveCallbackBody = z
  .strictObject({
    /** UTC instant of the new time, inside calling hours in the respondent's time zone. */
    at: z.iso.datetime({ offset: true }).optional(),
    /** Whom it is promised to: a person of the project, or null for whoever calls first. */
    userId: z.uuid().nullable().optional(),
  })
  .refine((b) => b.at !== undefined || b.userId !== undefined, {
    message: 'Give a new time, a person, or both',
  });
export type MoveCallbackBody = z.infer<typeof MoveCallbackBody>;

export const OutcomeBody = z.strictObject({
  outcome: z.enum(CALL_OUTCOMES),
  contactId: z.uuid().optional(),
  /** UTC instant of a callback or appointment. */
  callbackAt: z.iso.datetime({ offset: true }).optional(),
  /** `me`: only the caller gets it; `anyone`: the case holder or, in pool mode, anyone. */
  callbackFor: z.enum(['me', 'anyone']).default('me'),
  note: z.string().max(2000).optional(),
  /** An answered call closed early: why (a code of the project's `earlyExit.reasons`). */
  exitReason: z.string().max(64).optional(),
  connectedMs: z.number().int().min(0).max(86_400_000).optional(),
  wrapUpMs: z.number().int().min(0).max(86_400_000).optional(),
  /** Answered: the interview to start (client id, as in `POST …/interviews`). */
  interview: z
    .strictObject({
      id: z.uuid(),
      deviceId: DeviceId,
      questionnaireId: z.uuid(),
      language: z.string().min(2).max(16).optional(),
    })
    .optional(),
});
export type OutcomeBody = z.infer<typeof OutcomeBody>;

/**
 * Telephone interviewing: serves the next case to call, records what happened on each call
 * and schedules retries and callbacks (spec §6.2, decisions K1–K6).
 */
@Injectable()
export class CatiService implements OnModuleInit {
  constructor(
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    private readonly registry: RegistryService,
    @Inject(CATI_REPO) private readonly repo: CatiRepo,
  ) {}

  onModuleInit() {
    // Submitting a telephone interview closes its call with the interview's disposition.
    this.runtime.onSubmitted(async (t, row, disposition) => {
      if (row.mode !== 'CATI' || !row.caseId) return;
      await this.repo.extend(t).closeCallOfInterview(row, disposition);
    });
  }

  private async projectTimezone(t: CatiTx, projectId: string) {
    return (await this.cases.project(t, projectId)).timezone;
  }

  /** The caller's call still open in this project: dialling, or answered with its interview. */
  private openAttempt(t: CatiTx, ctx: AuthContext, projectId: string) {
    return t.openAttempt(projectId, ctx.userId);
  }

  /** The caller's open call in this project, or null. */
  async current(t: CatiTx, ctx: AuthContext, projectId: string) {
    const open = await this.openAttempt(t, ctx, projectId);
    if (!open) return null;
    const c = await t.caseOf(open.caseId);
    return this.serve(t, ctx, projectId, must(c, 'the case of the open call'), open);
  }

  /**
   * Serves the next case to call: the caller's open call if there is one, otherwise the best
   * eligible case (K1), locked to the caller (K2). Simultaneous requests skip each other's
   * rows, so a case is never served twice.
   */
  async next(
    t: CatiTx,
    ctx: AuthContext,
    projectId: string,
    questionnaireId?: string,
    caseId?: string,
  ) {
    const settings = await this.cases.settings(t, projectId);
    // Nothing is called until the project has declared why it may contact this sample.
    if (!settings.contactBasis.phone)
      throw new ConflictException({
        code: 'NO_LAWFUL_BASIS',
        message: 'Declare the lawful basis for calling this sample first (Settings → Privacy)',
      });
    const tz = await this.projectTimezone(t, projectId);
    const now = new Date();
    // One request at a time per caller and project, so a caller never holds two open calls.
    await t.lockQueue(projectId, ctx.userId);
    const open = await this.openAttempt(t, ctx, projectId);
    if (open) {
      if (caseId && caseId !== open.caseId)
        throw new ConflictException({
          code: 'CALL_OPEN',
          message: 'Finish the open call before calling another case',
        });
      const c = await t.caseOf(open.caseId);
      return this.serve(
        t,
        ctx,
        projectId,
        must(c, 'the case of the open call'),
        open,
        questionnaireId,
      );
    }
    const pool = settings.assignmentMode === 'pool';
    if (caseId) {
      const c = await t.callable(projectId, caseId, true);
      if (!c) throw notFound('Case not found or not callable by phone', 'CANNOT_CALL');
      const tried = await this.windowsTried(t, [c], settings.cati, tz);
      const reason = ineligible(this.earlyAllowed(this.queueCase(c, tried.get(c.id)), now), {
        me: ctx.userId,
        now,
        settings: settings.cati,
        pool,
        projectTimezone: tz,
      });
      if (reason)
        throw new ConflictException({
          code: 'CANNOT_CALL',
          message: 'This case cannot be called now',
          reason,
        });
      return this.open(t, ctx, projectId, c, now, questionnaireId);
    }
    const rows = await t.candidates({
      projectId,
      questionnaireId,
      userId: ctx.userId,
      pool,
      maxAttempts: settings.cati.maxAttempts + requiredWindows(settings.cati),
      limit: CANDIDATES,
    });
    const options = { me: ctx.userId, now, settings: settings.cati, pool, projectTimezone: tz };
    const tried = await this.windowsTried(t, rows, settings.cati, tz);
    // Only the chosen case is locked; a case another caller is taking is skipped for the next.
    let c: CaseFull | undefined;
    for (const q of eligibleInOrder(
      rows.map((r) => this.queueCase(r, tried.get(r.id))),
      options,
    )) {
      const row = await t.lockSkipping(q.id);
      if (row && !ineligible(this.queueCase(row, tried.get(row.id)), options)) {
        c = row;
        break;
      }
    }
    if (!c) {
      const queue = rows.map((r) => this.queueCase(r, tried.get(r.id)));
      const pick = nextEligible(queue, options);
      const reason = 'reason' in pick ? pick.reason : 'locked';
      return {
        reason,
        nextAt: await t.upcoming(projectId, ctx.userId),
        opensAt: reason === 'outside_hours' ? this.opensAt(queue, options) : null,
        hours: settings.cati.callingHours,
      };
    }
    return this.open(t, ctx, projectId, c, now, questionnaireId);
  }

  /**
   * What "Next case" would serve now, without serving it (19): read only, so nothing is locked,
   * no call is opened and the queue is left as it is. Another caller may still take that case
   * first; this is a preview, not a reservation.
   */
  async peek(t: CatiTx, ctx: AuthContext, projectId: string, questionnaireId?: string) {
    const settings = await this.cases.settings(t, projectId);
    if (!settings.contactBasis.phone) return { next: null, reason: 'no_basis', nextAt: null };
    // "Next case" serves the caller's open call first.
    const open = await this.openAttempt(t, ctx, projectId);
    if (open) {
      const c = await t.caseOf(open.caseId);
      return {
        next: {
          kind: 'open',
          externalId: c?.externalId ?? '',
          attempts: c?.attempts ?? 0,
          at: null,
        },
        reason: null,
        nextAt: null,
      };
    }
    const tz = await this.projectTimezone(t, projectId);
    const now = new Date();
    const pool = settings.assignmentMode === 'pool';
    const rows = await t.candidates({
      projectId,
      questionnaireId,
      userId: ctx.userId,
      pool,
      maxAttempts: settings.cati.maxAttempts + requiredWindows(settings.cati),
      limit: CANDIDATES,
    });
    const options = { me: ctx.userId, now, settings: settings.cati, pool, projectTimezone: tz };
    const tried = await this.windowsTried(t, rows, settings.cati, tz);
    const queue = rows.map((r) => this.queueCase(r, tried.get(r.id)));
    const pick = nextEligible(queue, options);
    if (!('case' in pick))
      return {
        next: null,
        reason: pick.reason,
        nextAt: await t.upcoming(projectId, ctx.userId),
        ...(pick.reason === 'outside_hours'
          ? { opensAt: this.opensAt(queue, options), hours: settings.cati.callingHours }
          : {}),
      };
    const q = pick.case;
    const kind =
      q.pinnedBy === ctx.userId
        ? 'pinned'
        : q.disposition === 'CALLBACK' && q.nextContactAt
          ? 'callback'
          : q.attempts === 0
            ? 'new'
            : 'retry';
    const row = must(
      rows.find((r) => r.id === q.id),
      'the candidate picked from the queue',
    );
    return {
      next: {
        kind,
        externalId: row.externalId,
        attempts: q.attempts,
        at: kind === 'callback' || kind === 'pinned' ? q.nextContactAt : null,
      },
      reason: null,
      nextAt: null,
    };
  }

  /** Locks the case to the caller and opens a call on it. */
  private async open(
    t: CatiTx,
    ctx: AuthContext,
    projectId: string,
    c: CaseFull,
    now: Date,
    questionnaireId?: string,
  ) {
    await t.setCallLock(c.id, ctx.userId, new Date(now.getTime() + CALL_LOCK_MS));
    // The call this caller asked to be next has come: the case is no longer pinned.
    if (c.queuePinUserId) await t.patchCase(c.id, { queuePinUserId: null });
    const attempt = await t.startAttempt({ projectId, caseId: c.id, interviewerId: ctx.userId });
    return this.serve(t, ctx, projectId, c, attempt, questionnaireId);
  }

  /**
   * With nobody to call because of the hour: when calling hours next open for one of the cases
   * waiting for them, in its respondent's time zone (the earliest), so the queue can say when
   * calling can start instead of only that it cannot.
   */
  private opensAt(queue: QueueCase[], o: QueueOptions): Date | null {
    let first: Date | null = null;
    for (const c of queue) {
      if (ineligible(c, o) !== 'outside_hours') continue;
      const at = hoursOpenAt(
        o.now,
        caseTimezone(c.timezone, o.projectTimezone),
        o.settings.callingHours,
      );
      if (!first || at < first) first = at;
    }
    return first;
  }

  /** A callback may be called before its time when the caller chooses to (still in calling hours). */
  private earlyAllowed(q: QueueCase, now: Date): QueueCase {
    return q.nextContactAt && q.nextContactAt > now ? { ...q, nextContactAt: now } : q;
  }

  /**
   * The call windows each case's attempts fell in, in the respondent's time zone (the case's,
   * or `projectTimezone`); the call being recorded counts, its attempt row already exists.
   */
  private async windowsTried(
    t: CatiTx,
    cs: CaseFull[],
    settings: CatiSettings,
    projectTimezone: string,
  ): Promise<Map<string, string[]>> {
    const times = await t.attemptTimes(cs.map((c) => c.id));
    return new Map(
      cs.map((c) => [
        c.id,
        windowsOf(
          times.get(c.id) ?? [],
          caseTimezone((c.sample as Record<string, unknown>).timezone, projectTimezone),
          settings,
        ),
      ]),
    );
  }

  private queueCase(r: CaseFull, windowsTried: string[] = []): QueueCase {
    return {
      id: r.id,
      priority: r.priority,
      attempts: r.attempts,
      lastAttemptAt: r.lastAttemptAt,
      nextContactAt: r.nextContactAt,
      disposition: r.disposition,
      assignedTo: r.assignedTo,
      callbackUserId: r.callbackUserId,
      pinnedBy: r.queuePinUserId,
      callLockUserId: r.callLockUserId,
      callLockUntil: r.callLockUntil,
      timezone: (r.sample as Record<string, unknown>).timezone,
      windowsTried,
    };
  }

  /** Questionnaires with a version in use, by name. */
  async usable(t: CatiTx, projectId: string) {
    return t.usableQuestionnaires(projectId);
  }

  /** What the caller sees for a case: data, phones (K5), past calls and scripts. */
  private async serve(
    t: CatiTx,
    ctx: AuthContext,
    projectId: string,
    c: CaseFull,
    attempt: AttemptRow,
    questionnaireId?: string,
  ) {
    const settings = await this.cases.settings(t, projectId);
    const tz = caseTimezone(
      (c.sample as Record<string, unknown>).timezone,
      await this.projectTimezone(t, projectId),
    );
    const qs = await this.usable(t, projectId);
    // A case belongs to one questionnaire; the one asked for only counts for cases without.
    const qid =
      qs.find((q) => q.id === c.questionnaireId)?.id ??
      qs.find((q) => q.id === questionnaireId)?.id ??
      qs[0]?.id ??
      null;
    let openInterview: InterviewRow | undefined;
    if (attempt.interviewId) openInterview = (await t.interview(attempt.interviewId)) ?? undefined;
    // An interview under way keeps its own version (what it pipes); otherwise the latest.
    const resumed = openInterview?.status === 'in_progress' ? openInterview : undefined;
    const version = resumed
      ? {
          id: resumed.questionnaireVersionId,
          compiled: await this.runtime.compiledOf(t, resumed.questionnaireVersionId),
        }
      : qid
        ? await this.runtime.latestVersion(t, projectId, qid, undefined, { readOnly: true })
        : null;
    // Personal fields only as far as the questionnaire's texts and scripts use them.
    const context = await this.runtime.caseContext(t, ctx, projectId, c, settings, {
      versionId: version?.id ?? '',
      compiled: version?.compiled ?? null,
      mode: 'CATI',
    });
    // The caller dials the numbers but reads them masked (all but the last digits): the dial
    // link carries the number to the phone. Serving them is recorded once per case (K5).
    const phones = (await t.phones(c.id)).map((p) => ({
      id: p.id,
      label: p.label,
      masked: lastDigits(p.value),
      dial: telLink(p.value),
    }));
    await this.cases.recordAutoViews(
      t,
      ctx,
      projectId,
      [{ id: c.id, externalId: c.externalId }],
      'detail',
    );
    const history = await this.history(t, c.id);
    // The sample fields' labels, so the caller reads "Nombre" rather than `first_name`.
    const fieldLabels = Object.fromEntries(
      (await t.fields(projectId)).flatMap((f) => (f.label ? [[f.name, f.label]] : [])),
    );
    return {
      attempt: {
        id: attempt.id,
        startedAt: attempt.startedAt,
        outcome: attempt.outcome,
        interviewId: openInterview?.status === 'in_progress' ? openInterview.id : null,
      },
      case: {
        id: c.id,
        externalId: c.externalId,
        status: c.status,
        disposition: c.disposition,
        priority: c.priority,
        attempts: c.attempts,
        nextContactAt: c.nextContactAt,
        timezone: tz,
        // On screen, the sample's fields that are not personal: personal ones appear only
        // where the questionnaire's texts and scripts put them.
        sample: Object.fromEntries(
          Object.entries(context.case).filter(([k]) => !context.personal.includes(k)),
        ),
        fieldLabels,
      },
      phones,
      history,
      callingHours: settings.cati.callingHours,
      earlyExit: settings.earlyExit,
      questionnaires: qs,
      questionnaireId: qid,
      scripts:
        version && qid
          ? await this.scripts(t, ctx, { ...version, questionnaireId: qid }, context.case)
          : null,
    };
  }

  /** The case's calls, newest first, numbers shown by their last digits only (K6). */
  async history(t: CatiTx, caseId: string) {
    return t.attempts(caseId);
  }

  /** The questionnaire's telephone scripts, piped with the case data, in its main language. */
  private async scripts(
    t: CatiTx,
    ctx: AuthContext,
    v: { compiled: unknown; questionnaireId: string },
    sample: Record<string, unknown>,
  ) {
    const compiled = v.compiled as CompiledQuestionnaire;
    const s = createInterview(compiled, {
      mode: 'CATI',
      language: compiled.questionnaire.defaultLanguage,
      seed: v.questionnaireId,
      now: () => new Date(),
      context: { case: sample, ...(await this.people(t, ctx, sample)) },
    });
    const outcomes: Record<string, { id: string; text: string }[]> = {};
    for (const o of CALL_OUTCOMES) {
      const found = s.scriptsFor({
        at: 'callOutcome',
        outcome: o === 'appointment' ? 'callback' : o,
      });
      if (found.length) outcomes[o] = found;
    }
    return { intro: s.scriptsFor({ at: 'start' }), outcomes };
  }

  /** `respondent.*` from the case's name fields and `interviewer.*` from the caller, for piping. */
  private async people(t: CatiTx, ctx: AuthContext, sample: Record<string, unknown>) {
    const me = await t.names(ctx.userId);
    return {
      respondent: respondentFromCase(sample),
      interviewer: { firstName: me?.firstName ?? me?.name ?? '', name: me?.name ?? '' },
    };
  }

  /**
   * The caller's open call. The guard only knows they conduct in some project: recording an
   * outcome also needs the role in the call's own project (or, once it is closed, a call
   * started before the close by someone who held it then). Giving the case back (`giveBack`)
   * is left to whoever holds the call even after they were taken off the project, so the case
   * is not kept locked to them.
   */
  private async ownAttempt(t: CatiTx, ctx: AuthContext, id: string, giveBack = false) {
    const a = await t.attemptForUpdate(id);
    const conducts = (p: string, startedAt: Date) =>
      isClosed(ctx, p)
        ? lateUploadAllowed(ctx, p, startedAt, ['interviews.conduct'])
        : can(ctx.memberships, 'interviews.conduct', p);
    if (!a || a.interviewerId !== ctx.userId || !(giveBack || conducts(a.projectId, a.startedAt)))
      throw notFound('Call not found');
    if (a.disposition || (a.endedAt && a.outcome !== 'answered'))
      throw new ConflictException({
        code: 'CALL_CLOSED',
        message: 'This call is already recorded',
      });
    return a;
  }

  /**
   * Records what happened on a call (K4): answered starts or resumes the telephone interview;
   * final outcomes finish the case; temporary ones schedule a retry; callbacks and appointments
   * are booked inside calling hours in the respondent's time zone. An answered call whose
   * interview is still open can be closed as a callback (interrupted) or a refusal (break-off).
   */
  async outcome(t: CatiTx, ctx: AuthContext, attemptId: string, body: OutcomeBody) {
    const a = await this.ownAttempt(t, ctx, attemptId);
    // A call left open when the project closed is given back (release), not recorded.
    if (isClosed(ctx, a.projectId)) throw projectClosed();
    const c = orNotFound(await t.lockCaseById(a.caseId), 'Case not found');
    const now = new Date();
    if (
      c.callLockUserId &&
      c.callLockUserId !== ctx.userId &&
      c.callLockUntil &&
      c.callLockUntil > now
    )
      throw new ConflictException({
        code: 'LOCK_LOST',
        message: 'Someone else is calling this case now',
      });
    // "Answered" sent again on this call (the first reply was lost): the interview it started or
    // resumed is given back, as resuming it would, with no second event (I10).
    if (
      a.outcome === 'answered' &&
      body.outcome === 'answered' &&
      a.interviewId &&
      body.interview
    ) {
      const row = await this.runtime.start(t, ctx, a.projectId, {
        id: a.interviewId,
        caseId: c.id,
        questionnaireId: body.interview.questionnaireId,
        mode: 'CATI',
        deviceId: body.interview.deviceId,
        ...(body.interview.language ? { language: body.interview.language } : {}),
      });
      return { outcome: 'answered', interview: await this.runtime.payload(t, row, row.deviceId) };
    }
    const settings = await this.cases.settings(t, a.projectId);
    const interrupted = a.outcome === 'answered';
    if (interrupted) {
      const known = settings.earlyExit.reasons.some((r) => r.code === body.exitReason);
      if (body.exitReason && !known)
        throw new BadRequestException({
          code: 'EXIT_REASON_UNKNOWN',
          message: 'That is not one of the project’s early-exit reasons',
        });
      if (!body.exitReason && settings.earlyExit.required)
        throw new BadRequestException({
          code: 'EXIT_REASON_REQUIRED',
          message: 'Say why the interview stopped',
        });
    }
    if (
      interrupted &&
      !['callback', 'appointment', 'refusal', 'do_not_contact'].includes(body.outcome)
    )
      throw new BadRequestException({
        code: 'CALL_ANSWERED',
        message:
          'An answered call can only end as a callback, a refusal or a request not to be contacted',
      });

    let contact: { id: string; value: string } | null = null;
    if (body.contactId) {
      contact = await t.contactOf(c.id, body.contactId);
      if (!contact)
        throw new BadRequestException({ code: 'BAD_CONTACT', message: 'Unknown number' });
    }
    const common = {
      ...(contact ? { contactId: contact.id, numberMasked: lastDigits(contact.value) } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      ...(body.connectedMs !== undefined ? { connectedMs: body.connectedMs } : {}),
      ...(body.wrapUpMs !== undefined ? { wrapUpMs: body.wrapUpMs } : {}),
    };
    const counted = interrupted ? {} : { attempts: c.attempts + 1, lastAttemptAt: now };

    if (body.outcome === 'answered') {
      if (!body.interview)
        throw new BadRequestException({
          code: 'INTERVIEW_REQUIRED',
          message: 'Say which questionnaire to start',
        });
      const row = await this.runtime.start(t, ctx, a.projectId, {
        id: body.interview.id,
        caseId: c.id,
        questionnaireId: body.interview.questionnaireId,
        mode: 'CATI',
        deviceId: body.interview.deviceId,
        ...(body.interview.language ? { language: body.interview.language } : {}),
      });
      await t.patchAttempt(a.id, { ...common, outcome: 'answered', interviewId: row.id });
      await t.patchCase(c.id, {
        ...counted,
        callLockUserId: ctx.userId,
        callLockUntil: new Date(now.getTime() + INTERVIEW_LOCK_MS),
        updatedAt: now,
      });
      await this.event(t, ctx, c.id, a.id, 'answered', null);
      return { outcome: 'answered', interview: await this.runtime.payload(t, row, row.deviceId) };
    }

    const tz = caseTimezone(
      (c.sample as Record<string, unknown>).timezone,
      await this.projectTimezone(t, a.projectId),
    );
    let disposition: string = must(
      OUTCOME_DISPOSITION[body.outcome],
      `a disposition for the outcome ${body.outcome}`,
    );
    if (interrupted && (body.outcome === 'refusal' || body.outcome === 'do_not_contact'))
      disposition = 'BREAK_OFF';
    // The person asks not to be contacted again: every phone and e-mail of the case goes on the
    // no-contact list, for every channel (ADR 0002).
    if (body.outcome === 'do_not_contact')
      await this.registry.fromCall(t.handle().tx, ctx, c.id, settings.contactRules, body.note);
    // The case was finished meanwhile (on the web, say): the call is recorded, and the case
    // keeps its result and books no further call.
    if (c.status === 'finalised' || c.status === 'withdrawn') {
      await t.patchAttempt(a.id, { ...common, outcome: body.outcome, disposition, endedAt: now });
      await t.patchCase(c.id, {
        ...counted,
        callLockUserId: null,
        callLockUntil: null,
        updatedAt: now,
      });
      await this.event(t, ctx, c.id, a.id, body.outcome, c.disposition);
      return {
        outcome: body.outcome,
        disposition: c.disposition,
        final: true,
        nextContactAt: null,
      };
    }
    let callbackAt: Date | null = null;
    let finalCase = isFinalOutcome(body.outcome);
    let exhausted = false;
    let nextContactAt: Date | null = null;

    if (needsCallbackTime(body.outcome)) {
      if (!body.callbackAt)
        throw new BadRequestException({
          code: 'CALLBACK_TIME',
          message: 'Choose when to call back',
        });
      callbackAt = new Date(body.callbackAt);
      if (callbackAt.getTime() < now.getTime() - 60_000)
        throw new BadRequestException({
          code: 'CALLBACK_PAST',
          message: 'The callback time has passed',
        });
      if (!withinHours(callbackAt, tz, settings.cati.callingHours))
        throw new BadRequestException({
          code: 'OUTSIDE_CALLING_HOURS',
          message: 'The callback is outside calling hours in the respondent’s time zone',
        });
      nextContactAt = callbackAt;
    } else if (!finalCase) {
      const retry = settings.cati.retryMinutes[body.outcome as keyof CatiSettings['retryMinutes']];
      nextContactAt = new Date(now.getTime() + retry * 60_000);
      // The last allowed attempt ends the case, with the final disposition of its calls. With
      // call windows required, it also needs attempts in enough of them (`attemptsUsed`).
      const tried = requiredWindows(settings.cati)
        ? ((await this.windowsTried(t, [c], settings.cati, tz)).get(c.id) ?? [])
        : [];
      if (attemptsUsed(c.attempts + 1, tried, settings.cati)) {
        finalCase = true;
        exhausted = true;
      }
    }

    let caseDisposition = disposition;
    if (finalCase) {
      // The case ends: a telephone interview still open on it (this call's, or one a callback
      // left half done) stops here, as partial or break-off by how much was answered; on an
      // answered call that is the call's own result. The case then takes the final disposition
      // of everything recorded about it, after the AAPOR hierarchy (`finalDisposition`): an
      // interview beats a refusal, a refusal a non-contact, a callback a run of no-answers.
      const open = await t.openInterview(c.id);
      const broken =
        open?.mode === 'CATI' ? await this.runtime.breakOff(t, open.id, now, settings) : null;
      if (interrupted && broken && open?.id === a.interviewId) disposition = broken;
      const history = (await dispositionHistory(t.handle().tx, [c.id])).get(c.id) ?? [];
      caseDisposition = finalDisposition([...history, disposition], 'NON_CONTACT');
    }

    await t.patchAttempt(a.id, {
      ...common,
      outcome: body.outcome,
      disposition,
      callbackAt,
      endedAt: now,
    });
    await t.patchCase(c.id, {
      ...counted,
      disposition: caseDisposition,
      ...(finalCase ? { status: 'finalised' } : {}),
      ...(exhausted ? { closure: 'attempts_exhausted' } : {}),
      nextContactAt: finalCase ? null : nextContactAt,
      callbackUserId: callbackAt && body.callbackFor === 'me' ? ctx.userId : null,
      callLockUserId: null,
      callLockUntil: null,
      updatedAt: now,
    });
    if (interrupted && a.interviewId && body.exitReason)
      await t.setExit(a.interviewId, body.exitReason, body.note ?? null);
    await this.event(
      t,
      ctx,
      c.id,
      a.id,
      body.outcome,
      caseDisposition,
      callbackAt,
      interrupted && body.exitReason ? { exitReason: body.exitReason } : {},
    );
    return {
      outcome: body.outcome,
      disposition: caseDisposition,
      final: finalCase,
      nextContactAt: finalCase ? null : nextContactAt,
    };
  }

  private async event(
    t: CatiTx,
    ctx: AuthContext,
    caseId: string,
    attemptId: string,
    outcome: CallOutcome,
    disposition: string | null,
    callbackAt: Date | null = null,
    extra: Record<string, unknown> = {},
  ) {
    await this.cases.events(t, ctx.userId, [
      {
        caseId,
        type: 'call_attempt',
        details: {
          attemptId,
          outcome,
          disposition,
          ...(callbackAt ? { callbackAt } : {}),
          ...extra,
        },
      },
    ]);
  }

  /** Gives a case back without calling it: the call is closed without counting as an attempt. */
  async release(t: CatiTx, ctx: AuthContext, attemptId: string) {
    const a = await this.ownAttempt(t, ctx, attemptId, true);
    if (a.outcome === 'answered')
      throw new BadRequestException({
        code: 'CALL_ANSWERED',
        message: 'An answered call can only end as a callback or a refusal',
      });
    await t.patchAttempt(a.id, { endedAt: new Date() });
    await t.unlock(a.caseId, ctx.userId);
    return { released: true };
  }

  /**
   * Callbacks and appointments for the caller (theirs, or open to anyone on cases they may
   * call), soonest first, with whether each can be called now and, if not, why; and who booked
   * it, with their note. No phone numbers: those come with the call, where showing them is
   * recorded.
   */
  async pin(t: CatiTx, ctx: AuthContext, projectId: string, caseId: string, on: boolean) {
    const c = await t.callable(projectId, caseId, false);
    if (!c) throw notFound('Case not found or not callable by phone', 'CANNOT_CALL');
    if (on) {
      const settings = await this.cases.settings(t, projectId);
      const reason = ineligible(this.earlyAllowed(this.queueCase(c), new Date()), {
        me: ctx.userId,
        now: new Date(),
        settings: settings.cati,
        pool: settings.assignmentMode === 'pool',
        projectTimezone: await this.projectTimezone(t, projectId),
      });
      // Only the caller's own cases: what is elsewhere (hours, a lock) clears by the time it is called.
      if (reason === 'not_yours')
        throw new ConflictException({ code: 'CANNOT_CALL', message: 'Not your case', reason });
    } else if (c.queuePinUserId !== ctx.userId) return { pinned: false };
    await t.patchCase(c.id, { queuePinUserId: on ? ctx.userId : null, updatedAt: c.updatedAt });
    return { pinned: on };
  }

  /**
   * Moves a callback or appointment (who runs the field work: an interviewer away, a
   * respondent who asked for another day). The new time follows the rules of booking one:
   * not past, inside calling hours in the respondent's time zone. Promised to someone else, a
   * case held by another person goes to them with it, or nobody could call it (a case held by
   * one person is called by that person only). Recorded in the case's history.
   */
  async moveCallback(
    t: CatiTx,
    ctx: AuthContext,
    projectId: string,
    caseId: string,
    body: MoveCallbackBody,
  ) {
    const c = await t.caseOf(caseId);
    if (c?.projectId !== projectId) throw notFound('Case not found');
    if (
      c.disposition !== 'CALLBACK' ||
      !c.nextContactAt ||
      (c.status !== 'fresh' && c.status !== 'assigned')
    )
      throw new ConflictException({
        code: 'NO_CALLBACK',
        message: 'This case has no callback waiting',
      });
    const settings = await this.cases.settings(t, projectId);
    const now = new Date();
    let at: Date | undefined;
    if (body.at) {
      at = new Date(body.at);
      const tz = caseTimezone(
        (c.sample as Record<string, unknown>).timezone,
        await this.projectTimezone(t, projectId),
      );
      if (at.getTime() < now.getTime() - 60_000)
        throw new BadRequestException({ code: 'CALLBACK_PAST', message: 'The time has passed' });
      if (!withinHours(at, tz, settings.cati.callingHours))
        throw new BadRequestException({
          code: 'OUTSIDE_CALLING_HOURS',
          message: 'The callback is outside calling hours in the respondent’s time zone',
        });
    }
    const to = body.userId;
    if (to) await this.cases.assertAssignee(t, projectId, to);
    if (to && c.assignedTo && c.assignedTo !== to)
      await this.cases.assign(t, ctx, projectId, [c.id], to, 'callback', {
        statuses: ['assigned'],
      });
    await t.patchCase(c.id, {
      ...(at ? { nextContactAt: at } : {}),
      ...(to !== undefined ? { callbackUserId: to } : {}),
      // A pin was the previous person's choice to call it next.
      ...(to !== undefined && to !== c.callbackUserId ? { queuePinUserId: null } : {}),
      updatedAt: now,
    });
    await this.cases.events(t, ctx.userId, [
      {
        caseId: c.id,
        type: 'callback_moved',
        details: {
          ...(at ? { from: c.nextContactAt, at } : {}),
          ...(to !== undefined ? { fromUser: c.callbackUserId, toUser: to } : {}),
        },
      },
    ]);
    const after = must(await t.caseOf(c.id), 'the case just changed');
    return {
      caseId: c.id,
      at: after.nextContactAt,
      userId: after.callbackUserId,
      assignedTo: after.assignedTo,
    };
  }

  /**
   * The caller's shift so far in the project: calls recorded, contacts, completed interviews
   * and time on the phone since `since` (the start of their day; at most two days back).
   */
  async shift(t: CatiTx, ctx: AuthContext, projectId: string, since: Date) {
    const floor = Date.now() - 2 * 86_400_000;
    return t.shift(projectId, ctx.userId, new Date(Math.max(since.getTime(), floor)));
  }

  async callbacks(t: CatiTx, ctx: AuthContext, projectId: string) {
    const settings = await this.cases.settings(t, projectId);
    const tz = await this.projectTimezone(t, projectId);
    const pool = settings.assignmentMode === 'pool';
    const now = new Date();
    const rows = await t.callbacks(projectId, ctx.userId, pool);
    const options = { me: ctx.userId, now, settings: settings.cati, pool, projectTimezone: tz };
    return rows.map(({ c, forUserName, booking: b, phone, otherMode }) => {
      const reason = !phone
        ? 'no_phone'
        : otherMode || c.checkedOutDevice
          ? 'other_mode'
          : ineligible(this.earlyAllowed(this.queueCase(c), now), options);
      return {
        caseId: c.id,
        externalId: c.externalId,
        at: c.nextContactAt,
        due: !!c.nextContactAt && c.nextContactAt <= now,
        mine: c.callbackUserId === ctx.userId,
        pinned: c.queuePinUserId === ctx.userId,
        forUserName,
        timezone: caseTimezone((c.sample as Record<string, unknown>).timezone, tz),
        kind: b?.outcome === 'appointment' ? 'appointment' : 'callback',
        bookedBy: b?.by ?? null,
        note: b?.note ?? null,
        attempts: c.attempts,
        callableNow: !reason,
        reason,
      };
    });
  }
}
