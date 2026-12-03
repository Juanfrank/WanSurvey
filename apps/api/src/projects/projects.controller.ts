import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  PayloadTooLargeException,
  Post,
  Put,
  Res,
  UnprocessableEntityException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  ASSIGNMENT_MODES,
  AudioSettingsInput,
  NoticeSettings,
  ContactBasisSettings,
  CapiSettings,
  CatiSettings,
  EarlyExitSettings,
  PublishApprovalSettings,
  ContactRules,
  CleaningSettings,
  CawiSettings,
  FieldworkSettings,
  Mode,
  PapiSettings,
  RetentionSettings,
  ReviewSettings,
  ShortcutSettings,
  projectSettings,
  roleMatrix,
  staysWhenClosed,
  type Role,
} from '@wansurvey/schema';
import { themeProblems } from '@wansurvey/schema/cawi-theme';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import {
  AfterClose,
  Auth,
  RequirePermission,
  can,
  type AuthContext,
} from '../common/auth-context.js';
import { DisplayName, ZodPipe } from '../common/zod.js';
import { ruleProblem } from '../cases/cleaning.js';
import { ORG_REPO, type OrgRepo } from './org-repo.js';
import { imageType } from '../common/image-type.js';
import { uploadLimits } from '../common/body-limits.js';

const LOGO_MAX = 512 * 1024;

const ProjectFields = z.object({
  name: DisplayName,
  code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  modesEnabled: z.array(Mode),
  timezone: z.string().min(1).max(64),
  languages: z.array(z.string().min(2).max(16)).min(1),
});
// Time zone and languages left out come from the organisation's defaults.
const ProjectBody = ProjectFields.extend({
  modesEnabled: ProjectFields.shape.modesEnabled.default([]),
  timezone: ProjectFields.shape.timezone.optional(),
  languages: ProjectFields.shape.languages.optional(),
});
// No defaults here: fields left out of a PATCH keep their value.
/** Days after which a new project removes the personal data of finished cases, until changed. */
export const DEFAULT_RETENTION_DAYS = 365;

const ProjectPatch = ProjectFields.partial().extend({
  status: z.enum(['draft', 'active', 'closed', 'archived']).optional(),
  /** Merged into the stored settings; keys left out keep their value. */
  settings: z
    .object({
      revealToInterviewers: z.boolean(),
      assignmentMode: z.enum(ASSIGNMENT_MODES),
      cati: CatiSettings,
      earlyExit: EarlyExitSettings,
      publishApproval: PublishApprovalSettings,
      contactRules: ContactRules,
      cleaning: CleaningSettings,
      capi: CapiSettings,
      audio: AudioSettingsInput,
      notice: NoticeSettings,
      contactBasis: ContactBasisSettings,
      cawi: CawiSettings,
      papi: PapiSettings,
      review: ReviewSettings,
      fieldwork: FieldworkSettings,
      retention: RetentionSettings,
      shortcuts: ShortcutSettings,
    })
    .partial()
    .strict()
    .optional(),
});

/** A project row with its settings' defaults filled in. */
const withSettings = <T extends { settings: unknown }>(p: T) => ({
  ...p,
  settings: projectSettings(p.settings),
});

@ApiTags('projects')
@Controller('projects')
export class ProjectsController {
  constructor(
    @Inject(ORG_REPO) private readonly repo: OrgRepo,
    private readonly audit: AuditService,
  ) {}

  /**
   * Tenant-wide members see every project; project-scoped members see only theirs. Field roles
   * no longer see a closed project (`withoutClosedProjects`).
   */
  @Get()
  // Someone whose projects are all closed gets an empty list, not a refusal.
  @AfterClose()
  @RequirePermission('projects.read', { anyProject: true })
  list(@Auth() ctx: AuthContext) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      if (can(ctx.memberships, 'projects.read'))
        return (await t.projects())
          .filter((p) => can(ctx.memberships, 'projects.read', p.id))
          .map(withSettings);
      const ids = ctx.memberships
        .filter((m) => m.projectId !== null && can([m], 'projects.read', m.projectId))
        .map((m) => m.projectId!);
      return (await t.projects(ids)).map(withSettings);
    });
  }

  @Post()
  @RequirePermission('projects.create')
  @ApiBody({ schema: z.toJSONSchema(ProjectBody) as object })
  create(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(ProjectBody)) body: z.infer<typeof ProjectBody>,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      if (await t.codeTaken(body.code))
        throw new ConflictException({
          code: 'PROJECT_CODE_TAKEN',
          message: 'A project with this code already exists',
        });
      const org = await t.tenant();
      const defaults = (org?.settings ?? {}) as {
        defaultLanguage?: string;
        defaultTimezone?: string;
      };
      const created = await t.createProject({
        name: body.name,
        code: body.code,
        modesEnabled: body.modesEnabled,
        timezone: body.timezone ?? defaults.defaultTimezone ?? 'UTC',
        languages: body.languages ?? [defaults.defaultLanguage ?? 'es'],
      });
      // A new project starts with a retention period (personal data of finished cases is removed
      // after a year); the organisation changes it, or clears it knowingly. Projects that
      // already exist are not touched: removing data is not something to start by itself.
      const project =
        (await t.updateProject(created.id, {
          settings: { retention: { anonymiseAfterDays: DEFAULT_RETENTION_DAYS } },
        })) ?? created;
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'project.created',
          targetType: 'project',
          targetId: project.id,
          details: body,
        }),
      );
      return withSettings(project);
    });
  }

  @Get(':id')
  @RequirePermission('projects.read', { projectParam: 'id' })
  get(@Auth() ctx: AuthContext, @Param('id') id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = await t.project(id);
      if (!project)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
      return withSettings(project);
    });
  }

  @Patch(':id')
  @RequirePermission('projects.update', { projectParam: 'id' })
  @ApiBody({ schema: z.toJSONSchema(ProjectPatch) as object })
  update(
    @Auth() ctx: AuthContext,
    @Param('id') id: string,
    @Body(new ZodPipe(ProjectPatch)) body: z.infer<typeof ProjectPatch>,
    /** The settings as sent, to tell the fields given from the defaults filled in. */
    @Body('settings') sent?: { fieldwork?: Record<string, unknown> },
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      // Each wording of the recording consent has its own version, kept with every answer.
      if (body.settings?.audio) {
        const current = await t.project(id);
        if (!current)
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
        const before = projectSettings(current.settings).audio;
        const next = body.settings.audio;
        if (next.consentText !== before.consentText && next.consentVersion <= before.consentVersion)
          body.settings.audio = { ...next, consentVersion: before.consentVersion + 1 };
      }
      // A web survey style respondents could not read is not saved (the same rule as the form).
      const theme = body.settings?.cawi?.theme;
      const problems = theme ? themeProblems(theme) : [];
      if (problems.length)
        throw new BadRequestException({
          code: 'THEME_CONTRAST',
          message: 'Those colours do not keep the web survey readable',
          problems,
        });
      // A cleaning rule is checked as it is saved: it must read, and its patterns be valid.
      for (const r of body.settings?.cleaning?.rules ?? []) {
        const problem = ruleProblem(r.expression);
        if (problem)
          throw new BadRequestException({
            code: 'CLEANING_RULE_INVALID',
            message: `${r.name}: ${problem}`,
            ruleId: r.id,
          });
      }
      // Fieldwork fields left out keep their value: a client that sends only the target does
      // not clear the planned dates.
      if (body.settings?.fieldwork && sent?.fieldwork) {
        const current = await t.project(id);
        if (!current)
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
        const given = body.settings.fieldwork;
        body.settings.fieldwork = {
          ...projectSettings(current.settings).fieldwork,
          ...Object.fromEntries(
            Object.entries(given).filter(([k]) => Object.hasOwn(sent.fieldwork!, k)),
          ),
        };
        // A client that only knows the older hours or days sets the deadline with them: the
        // newer rule, which would win over them, goes.
        const legacy = ['caseExpiryHours', 'caseExpiryDays'].some((k) =>
          Object.hasOwn(sent.fieldwork!, k),
        );
        if (legacy && !Object.hasOwn(sent.fieldwork, 'caseExpiry'))
          body.settings.fieldwork.caseExpiry = null;
        // And the other way: a client that sets the rule (or none) leaves no older hours or days
        // behind, which would count again once the rule is null.
        if (!legacy && Object.hasOwn(sent.fieldwork, 'caseExpiry')) {
          body.settings.fieldwork.caseExpiryHours = null;
          body.settings.fieldwork.caseExpiryDays = null;
        }
      }
      const field = body.settings?.fieldwork;
      if (field?.startsOn && field.endsOn && field.endsOn < field.startsOn)
        throw new BadRequestException({
          code: 'FIELDWORK_DATES',
          message: 'Fieldwork ends before it starts',
        });
      const project = await t.updateProject(id, body);
      if (!project)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
      // The deadline rule or the time zone may have changed: open cases are computed again.
      if (body.settings?.fieldwork || body.timezone) await t.refreshDue(id);
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'project.updated',
          targetType: 'project',
          targetId: id,
          details: body,
        }),
      );
      return withSettings(project);
    });
  }

  /**
   * What is still open before the project is closed or archived: cases, interviews to submit
   * or review, the final export, client links and the people with access to this project.
   */
  @Get(':id/closeout')
  @RequirePermission('projects.update', { projectParam: 'id' })
  closeout(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = await t.project(id);
      if (!project)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
      const { grants, ...open } = await t.closeout(id);
      // Who loses access when the project closes: people all of whose roles here are field
      // roles (`staysWhenClosed`). Their roles stay; reopening gives the access back.
      const matrix = roleMatrix((await t.tenant())?.rolePermissions);
      const byPerson = new Map<string, boolean>();
      for (const g of grants) {
        if (!(g.role in matrix)) continue;
        const stays = staysWhenClosed(matrix[g.role as Role]);
        byPerson.set(g.userId, (byPerson.get(g.userId) ?? false) || stays);
      }
      const fieldPeople = [...byPerson.values()].filter((stays) => !stays).length;
      return { status: project.status, closedAt: project.closedAt ?? null, ...open, fieldPeople };
    });
  }

  /** Uploads the project's logo (PNG, JPEG, WebP or GIF, up to 512 KB), replacing any other. */
  @Put(':id/logo')
  @RequirePermission('projects.update', { projectParam: 'id' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: uploadLimits(LOGO_MAX) }))
  uploadLogo(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: { buffer: Buffer; size: number } | undefined,
  ) {
    if (!file)
      throw new BadRequestException({ code: 'NO_FILE', message: 'Attach the image as "file"' });
    if (file.size > LOGO_MAX)
      throw new PayloadTooLargeException({ code: 'TOO_LARGE', message: 'Too large' });
    const contentType = imageType(file.buffer);
    if (!contentType)
      throw new UnprocessableEntityException({
        code: 'NOT_AN_IMAGE',
        message: 'Use a PNG, JPEG, WebP or GIF image',
      });
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = await t.setLogo(id, { contentType, image: file.buffer });
      if (!project)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'project.updated',
          targetType: 'project',
          targetId: id,
          details: { logo: contentType, size: file.size },
        }),
      );
      return withSettings(project);
    });
  }

  @Get(':id/logo')
  @RequirePermission('projects.read', { projectParam: 'id' })
  async logo(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const logo = await this.repo.inTenant(ctx.tenantId, (t) => t.logo(id));
    if (!logo) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No logo' });
    res.setHeader('Content-Type', logo.contentType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(logo.image);
  }

  @Delete(':id/logo')
  @RequirePermission('projects.update', { projectParam: 'id' })
  removeLogo(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = await t.removeLogo(id);
      if (!project)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'project.updated',
          targetType: 'project',
          targetId: id,
          details: { logo: null },
        }),
      );
      return withSettings(project);
    });
  }
}
