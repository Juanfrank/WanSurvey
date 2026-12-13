import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  AfterClose,
  Auth,
  type AuthContext,
  FieldWork,
  PERM,
  RequirePermission,
} from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { INTERVIEWS_REPO, type InterviewsRepo } from '../interviews/interviews-repo.js';
import {
  CapiService,
  CheckinBody,
  CheckoutBody,
  DeviceBody,
  RefreshBody,
  VisitsBody,
} from './capi.service.js';

/** Devices for face-to-face interviewing: download cases, give them back. */
@ApiTags('capi')
@Controller()
export class CapiController {
  constructor(
    @Inject(INTERVIEWS_REPO) private readonly repo: InterviewsRepo,
    private readonly capi: CapiService,
  ) {}

  /** Downloads cases to this device for offline work. Cases that cannot be taken are listed. */
  @Post('projects/:projectId/capi/checkout')
  @FieldWork()
  @HttpCode(200)
  @RequirePermission('interviews.conduct', PERM)
  @ApiBody({ schema: z.toJSONSchema(CheckoutBody) as object })
  checkout(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(CheckoutBody)) body: CheckoutBody,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.capi.checkout(t, ctx, projectId, body));
  }

  /**
   * Moves the cases this device holds and has not started to the version in use of their
   * questionnaire (asked on each sync), so new interviews there use it.
   */
  @Post('projects/:projectId/capi/refresh')
  @FieldWork()
  @HttpCode(200)
  @RequirePermission('interviews.conduct', PERM)
  @ApiBody({ schema: z.toJSONSchema(RefreshBody) as object })
  refresh(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(RefreshBody)) body: RefreshBody,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.capi.refresh(t, ctx, projectId, body));
  }

  /** Gives cases back from this device. */
  @Post('projects/:projectId/capi/checkin')
  @AfterClose()
  @HttpCode(200)
  @RequirePermission('interviews.conduct', PERM)
  @ApiBody({ schema: z.toJSONSchema(CheckinBody) as object })
  checkin(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(CheckinBody)) body: z.infer<typeof CheckinBody>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) =>
      this.capi.checkin(t, ctx, projectId, body.deviceId, body.caseIds),
    );
  }

  /**
   * Visits without an interview made on this device (nobody at home, a refusal at the door, an
   * appointment), sent when it syncs; each is taken or refused on its own.
   */
  @Post('projects/:projectId/capi/visits')
  @AfterClose()
  @HttpCode(200)
  @RequirePermission('interviews.conduct', PERM)
  @ApiBody({ schema: z.toJSONSchema(VisitsBody, { io: 'input' }) as object })
  visits(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(VisitsBody)) body: VisitsBody,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.capi.visits(t, ctx, projectId, body));
  }

  /** Cases on devices and the last synchronisation, per interviewer (those who follow the team). */
  @Get('projects/:projectId/capi/devices')
  @RequirePermission('metrics.team', PERM)
  devices(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.capi.devices(t, projectId));
  }

  /** Each device seen in the project, by person, and whether it was marked lost (M10). */
  @Get('projects/:projectId/capi/devices/list')
  @RequirePermission('cases.assign', PERM)
  deviceList(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.capi.deviceList(t, projectId));
  }

  /**
   * Marks a device lost or revoked (M10): it deletes what it keeps the next time it reaches the
   * server, and its cases are freed. Those who assign the project's cases. Audited.
   */
  @Post('projects/:projectId/capi/devices/revoke')
  @AfterClose()
  @HttpCode(200)
  @RequirePermission('cases.assign', PERM)
  @ApiBody({ schema: z.toJSONSchema(DeviceBody) as object })
  revoke(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(DeviceBody)) body: z.infer<typeof DeviceBody>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) =>
      this.capi.revokeDevice(t, ctx, projectId, body.deviceId),
    );
  }

  /**
   * Whether this device was marked lost, and how long it may open offline (M10). Asked by the
   * device at start and on each sync, for whoever is signed in on it: no role needed.
   */
  @Post('devices/status')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(DeviceBody) as object })
  deviceStatus(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(DeviceBody)) body: z.infer<typeof DeviceBody>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.capi.deviceStatus(t, body.deviceId));
  }

  /** A revoked device says it deleted its data (M10). Audited. */
  @Post('devices/wiped')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(DeviceBody) as object })
  deviceWiped(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(DeviceBody)) body: z.infer<typeof DeviceBody>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.capi.deviceWiped(t, ctx, body.deviceId));
  }

  /** Frees a case from a device that is lost or broken (supervisors). */
  @Post('projects/:projectId/cases/:caseId/force-release')
  @HttpCode(200)
  @RequirePermission('cases.assign', PERM)
  forceRelease(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) =>
      this.capi.forceRelease(t, ctx, projectId, caseId),
    );
  }
}
