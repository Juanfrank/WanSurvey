import {
  Body,
  Controller,
  Inject,
  BadRequestException,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Auth, type AuthContext, can, PERM, RequirePermission } from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { PRIVACY_REPO, type PrivacyRepo } from './privacy-repo.js';
import { PrivacyService } from './privacy.service.js';
import { parseContact } from '../registry/registry.service.js';

const EraseBody = z.object({
  /** Why: the request reference, kept in the audit log. */
  note: z.string().trim().min(3).max(500),
});

/** A data subject's requests: see what is held about them, or have it erased (H3). */
@ApiTags('privacy')
@Controller('projects/:projectId/cases/:caseId')
export class PrivacyController {
  constructor(
    @Inject(PRIVACY_REPO) private readonly repo: PrivacyRepo,
    private readonly privacy: PrivacyService,
  ) {}

  @Get('subject-data')
  @RequirePermission('pii.view', PERM)
  subjectData(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
  ) {
    if (!can(ctx.memberships, 'cases.read_all', projectId))
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may not do this' });
    return this.repo.inTenant(ctx.tenantId, (t) =>
      this.privacy.subjectData(t, ctx, projectId, caseId),
    );
  }

  @Post('erase')
  @HttpCode(200)
  @RequirePermission('cases.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(EraseBody) as object })
  erase(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Body(new ZodPipe(EraseBody)) body: z.infer<typeof EraseBody>,
  ) {
    if (!can(ctx.memberships, 'pii.view', projectId))
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may not do this' });
    return this.privacy.erase(ctx, projectId, caseId, body.note);
  }
}

const RetentionQuery = z.object({ days: z.coerce.number().int().min(1).max(3650) });

/** How a retention period would act on a project, before it is saved (H3). */
@ApiTags('privacy')
@Controller('projects/:projectId/privacy')
export class RetentionController {
  constructor(
    @Inject(PRIVACY_REPO) private readonly repo: PrivacyRepo,
    private readonly privacy: PrivacyService,
  ) {}

  /** Finished or withdrawn cases the next nightly run would anonymise with `days`. */
  @Get('retention-preview')
  @RequirePermission('projects.update', PERM)
  preview(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(RetentionQuery)) query: z.infer<typeof RetentionQuery>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) =>
      this.privacy.retentionPreview(t, projectId, query.days),
    );
  }
}

const SubjectRequestBody = z.strictObject({
  /** The person's phone or e-mail, as they gave it. */
  value: z.string().trim().min(3).max(450),
  /** For a phone given without one (as the registry's forms take it). */
  defaultCountryCode: z
    .string()
    .regex(/^\d{1,4}$/)
    .optional(),
  /** The request reference: only its fingerprint is kept in the audit log. */
  note: z.string().trim().min(3).max(500),
});

/**
 * A data subject's access request across the whole organisation (H3): every case, contact,
 * no-contact entry and participation held for one phone or e-mail. A POST, so the value travels in
 * the body and never in an address that logs and proxies keep.
 */
@ApiTags('privacy')
@Controller('privacy')
export class SubjectRequestController {
  constructor(
    @Inject(PRIVACY_REPO) private readonly repo: PrivacyRepo,
    private readonly privacy: PrivacyService,
  ) {}

  @Post('subject-request')
  @HttpCode(200)
  @RequirePermission('pii.view')
  @ApiBody({ schema: z.toJSONSchema(SubjectRequestBody) as object })
  subjectRequest(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(SubjectRequestBody)) body: z.infer<typeof SubjectRequestBody>,
  ) {
    // Every project and the registry are searched: only someone who may see all of them, in the
    // whole organisation, may ask.
    if (!can(ctx.memberships, 'cases.read_all') || !can(ctx.memberships, 'registry.read'))
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may not do this' });
    const contact = parseContact(body.value, body.defaultCountryCode);
    if (!contact)
      throw new BadRequestException({
        code: 'BAD_CONTACT',
        message: 'That is not a phone number (with its country code) or an e-mail',
      });
    return this.repo.inTenant(ctx.tenantId, (t) =>
      this.privacy.subjectRequest(t, ctx, contact, [contact.value, body.value], body.note),
    );
  }
}
