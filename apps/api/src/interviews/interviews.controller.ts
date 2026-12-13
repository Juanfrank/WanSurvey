import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { z } from 'zod';
import { hide } from '../cases/case-logic.js';
import { CasesService } from '../cases/cases.service.js';
import {
  AfterClose,
  Auth,
  type AuthContext,
  can,
  FieldWork,
  isClosed,
  isDraft,
  lateUploadAllowed,
  PERM,
  RequirePermission,
} from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import {
  INTERVIEWS_REPO,
  type InterviewRow,
  type InterviewsRepo,
  type InterviewsTx,
} from './interviews-repo.js';
import { DeviceId, StartBody, SubmitBody, SyncBody } from './schemas.js';

const TakeoverBody = z.object({ deviceId: DeviceId });
/** The device asking: the change numbers are its own, and it learns whether another holds it. */
const GetQuery = z.object({ deviceId: DeviceId.optional() });
import { PAPI_REPO, type PapiRepo } from '../papi/papi-repo.js';
import { PapiService } from '../papi/papi.service.js';
import { personalVariables } from '../privacy/personal-variables.js';
import { EDITABLE, InterviewsService } from './interviews.service.js';
import { beforeBracket } from '../common/text.js';
import { refuseRevokedDevice } from '../capi/revoked.js';
import { notFound, orNotFound, projectClosed } from '../common/errors.js';

const CONDUCT = 'interviews.conduct';
/** PAPI data entry is done by clerks, who key paper forms rather than conduct interviews. */
const CONDUCT_OR_KEY = ['interviews.conduct', 'dataentry.key'] as const;

/**
 * The interview runtime for staff: start or resume an interview on a case, send changes in
 * batches, submit, and read a case's answer history. The logic is in `InterviewsService`.
 */
@ApiTags('interviews')
@Controller()
export class InterviewsController {
  constructor(
    @Inject(INTERVIEWS_REPO) private readonly repo: InterviewsRepo,
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    private readonly papi: PapiService,
    @Inject(PAPI_REPO) private readonly papiRepo: PapiRepo,
  ) {}

  /** Starts an interview on a case, or resumes the one in progress. Idempotent on `id`. */
  @Post('projects/:projectId/interviews')
  @FieldWork()
  @HttpCode(200)
  @RequirePermission(CONDUCT_OR_KEY, PERM)
  @ApiBody({ schema: z.toJSONSchema(StartBody) as object })
  start(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(StartBody)) body: StartBody,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      // A device marked lost takes no more work (M10).
      await refuseRevokedDevice(t, body.deviceId);
      // Clerks only key paper forms; interviewers conduct the other modes.
      const allowed =
        body.mode === 'PAPI'
          ? can(ctx.memberships, 'dataentry.key', projectId) ||
            can(ctx.memberships, CONDUCT, projectId)
          : can(ctx.memberships, CONDUCT, projectId);
      if (!allowed) throw notFound('Case not found');
      // Paper forms: the entry in progress continues, otherwise the next one (P3).
      let entryPass: number | undefined;
      if (body.mode === 'PAPI') {
        const open = await t.openInterview(body.caseId);
        entryPass =
          open?.entryPass ??
          (await this.papi.nextPass(this.papiRepo.extend(t), ctx, projectId, body.caseId));
      }
      const row = await this.runtime.start(t, ctx, projectId, body, { entryPass });
      return this.runtime.payload(t, row, body.deviceId);
    });
  }

  /**
   * Everything a device needs to resume an interview. A device that names itself gets its own
   * change numbers and, when the interview is held by another device, `heldElsewhere`: when
   * that one last reached the server, and why this one may not take it over (`refused`), if so.
   */
  @Get('interviews/:id')
  @AfterClose()
  @RequirePermission(CONDUCT_OR_KEY, { anyProject: true })
  get(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(GetQuery)) q: z.infer<typeof GetQuery>,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const row = await this.own(t, ctx, id);
      const device = q.deviceId ?? row.deviceId;
      const payload = await this.runtime.payload(t, row, device);
      const elsewhere =
        device !== row.deviceId && EDITABLE.has(row.status)
          ? {
              heldElsewhere: {
                lastSeenAt: (await t.deviceSeenAt(row.id, row.deviceId))?.toISOString() ?? null,
                refused: await this.takeoverRefusal(t, ctx, row, device),
              },
            }
          : {};
      // The interviewer's own last note on it, for the card shown when it is taken up (176).
      return { ...payload, ...elsewhere, lastNote: await t.lastNote(row.id) };
    });
  }

  /**
   * Receives changes in batches. Each change has a number per device; numbers already
   * acknowledged are skipped and nothing after a gap is taken, so sending a batch twice, or
   * out of order, is harmless. The answer is the last number acknowledged per interview.
   */
  @Post('interviews/sync')
  @AfterClose()
  @HttpCode(200)
  @RequirePermission(CONDUCT_OR_KEY, { anyProject: true })
  @ApiBody({ schema: z.toJSONSchema(SyncBody, { io: 'input' }) as object })
  sync(@Auth() ctx: AuthContext, @Body(new ZodPipe(SyncBody)) body: z.infer<typeof SyncBody>) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      // A device marked lost sends nothing more: it deletes its data instead (M10).
      await refuseRevokedDevice(t, body.deviceId);
      const createOffline = this.runtime.createOffline;
      const out = await this.runtime.sync(
        t,
        { tenantId: ctx.tenantId, userId: ctx.userId, ctx },
        body.deviceId,
        body.interviews,
        // As `own`: the caller's interview, in a project where they still conduct or key (or,
        // once it is closed, one they started before the close).
        (row) =>
          this.mayWrite(ctx, row)
            ? // A draft project is not worked (ADR 0003).
              isDraft(ctx, row.projectId)
              ? 'PROJECT_NOT_OPEN'
              : null
            : isClosed(ctx, row.projectId) && row.interviewerId === ctx.userId
              ? 'PROJECT_CLOSED'
              : 'NOT_FOUND',
        createOffline ? (item) => createOffline(t, ctx, body.deviceId, item) : undefined,
      );
      // A device's "Sync now" for a project: when it last reached the server (169).
      if (body.projectId && can(ctx.memberships, CONDUCT, body.projectId))
        await t.noteDeviceSync(body.projectId, ctx.userId, body.deviceId);
      // The projects the device asked about that are closed and where the caller worked: the
      // device then removes what it keeps of them, once nothing is left to send.
      const asked = [...new Set([body.projectId, ...(body.projectIds ?? [])])].filter(
        (p): p is string => !!p,
      );
      const held = ctx.heldGrants ?? ctx.memberships;
      const closedProjects = asked
        .filter((p) => isClosed(ctx, p) && CONDUCT_OR_KEY.some((perm) => can(held, perm, p)))
        .map((p) => p.toLowerCase());
      return { ...out, closedProjects };
    });
  }

  /**
   * Submits a finished interview. The server replays the stored answers with the same
   * questionnaire version and case data; a path that differs from the client's is refused.
   */
  @Post('interviews/:id/submit')
  @AfterClose()
  @HttpCode(200)
  @RequirePermission(CONDUCT_OR_KEY, { anyProject: true })
  @ApiBody({ schema: z.toJSONSchema(SubmitBody) as object })
  submit(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(SubmitBody)) body: SubmitBody,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await refuseRevokedDevice(t, body.deviceId);
      const row = await this.own(t, ctx, id, true);
      return this.runtime.submit(t, row, body, {
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        ctx,
      });
    });
  }

  /**
   * Continues one of the caller's interviews on this device (a returned interview, or one
   * open elsewhere): the device takes it over and the other one's unsent changes are refused.
   */
  @Post('interviews/:id/takeover')
  @HttpCode(200)
  @RequirePermission(CONDUCT_OR_KEY, { anyProject: true })
  @ApiBody({ schema: z.toJSONSchema(TakeoverBody) as object })
  takeover(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(TakeoverBody)) body: z.infer<typeof TakeoverBody>,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await refuseRevokedDevice(t, body.deviceId);
      const row = await this.own(t, ctx, id, true);
      if (isClosed(ctx, row.projectId)) throw projectClosed();
      if (!EDITABLE.has(row.status))
        throw new ConflictException({ code: 'SUBMITTED', message: 'Already submitted' });
      if (await this.takeoverRefusal(t, ctx, row, body.deviceId))
        throw new ConflictException({
          code: 'CHECKED_OUT_ELSEWHERE',
          message: 'This case is downloaded to another device',
        });
      const moved = await t.takeOver(id, { deviceId: body.deviceId, now: new Date() });
      await t.ensureDevice(id, body.deviceId);
      return this.runtime.payload(t, moved, body.deviceId);
    });
  }

  /** A case's interviews with their answer history, oldest change first. */
  @Get('projects/:projectId/cases/:caseId/interviews')
  @RequirePermission(['cases.read_all', 'cases.read_assigned'], PERM)
  history(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const c = await t.caseBrief(projectId, caseId);
      if (!c || (this.cases.restrictedToOwn(ctx, projectId) && c.assignedTo !== ctx.userId))
        throw notFound('Case not found');
      const rows = await t.caseInterviews(caseId);
      const events = await t.answerEventsOf(rows.map((r) => r.id));
      const canSee = this.cases.canSeePii(ctx, projectId);
      return rows.map(({ compiled, ...r }) => {
        // Answers to questions marked personal are masked without `pii.view`.
        const personal = canSee
          ? new Set<string>()
          : personalVariables(compiled as CompiledQuestionnaire);
        return {
          ...r,
          events: events
            .filter((e) => e.interviewId === r.id)
            .map(({ interviewId: _i, seq: _s, ...e }) =>
              personal.has(beforeBracket(e.variable))
                ? { ...e, oldValue: hide(e.oldValue), newValue: hide(e.newValue) }
                : e,
            ),
        };
      });
    });
  }

  // -------------------------------------------------------------------------------------------

  /**
   * Why a device may not take over one of the caller's interviews, or null. Moving an interview
   * is fieldwork: not in a closed project. Nor off a device the case is downloaded to: that one
   * works offline and its answers would be refused (D1); it gives the case back first.
   */
  private async takeoverRefusal(
    t: InterviewsTx,
    ctx: AuthContext,
    row: InterviewRow,
    deviceId: string,
  ): Promise<'PROJECT_CLOSED' | 'CHECKED_OUT_ELSEWHERE' | null> {
    if (isClosed(ctx, row.projectId)) return 'PROJECT_CLOSED';
    const held = row.caseId ? await t.caseDevice(row.caseId) : null;
    return held && held !== deviceId ? 'CHECKED_OUT_ELSEWHERE' : null;
  }

  private async own(t: InterviewsTx, ctx: AuthContext, id: string, lock = false) {
    const row = orNotFound(await t.interview(id, lock), 'Interview not found');
    if (!this.mayWrite(ctx, row)) {
      if (isClosed(ctx, row.projectId) && row.interviewerId === ctx.userId) throw projectClosed();
      throw notFound('Interview not found');
    }
    return row;
  }

  /**
   * The caller's interview, in a project where they conduct or key. Once the project is
   * closed, only one started before the close is still taken (by whoever held the role then),
   * so what a device did in the field is not lost; nothing newer is.
   */
  private mayWrite(
    ctx: AuthContext,
    row: Pick<InterviewRow, 'interviewerId' | 'projectId' | 'startedAt'>,
  ) {
    if (row.interviewerId !== ctx.userId) return false;
    if (isClosed(ctx, row.projectId))
      return lateUploadAllowed(ctx, row.projectId, row.startedAt, CONDUCT_OR_KEY);
    return (
      can(ctx.memberships, CONDUCT, row.projectId) ||
      can(ctx.memberships, 'dataentry.key', row.projectId)
    );
  }
}
