import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AfterClose, Auth, RequirePermission, type AuthContext } from '../common/auth-context.js';
import { uploadLimits } from '../common/body-limits.js';
import { ZodPipe } from '../common/zod.js';
import { sendLogo } from '../tenants/org-logo.js';
import { ProjectBody, ProjectPatch } from './projects.dto.js';
import { LOGO_MAX, ProjectsService } from './projects.service.js';

@ApiTags('projects')
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  /**
   * Tenant-wide members see every project; project-scoped members see only theirs. Field roles
   * no longer see a closed project (`withoutClosedProjects`).
   */
  @Get()
  // Someone whose projects are all closed gets an empty list, not a refusal.
  @AfterClose()
  @RequirePermission('projects.read', { anyProject: true })
  list(@Auth() ctx: AuthContext) {
    return this.projects.list(ctx);
  }

  @Post()
  @RequirePermission('projects.create')
  @ApiBody({ schema: z.toJSONSchema(ProjectBody) as object })
  create(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(ProjectBody)) body: z.infer<typeof ProjectBody>,
  ) {
    return this.projects.create(ctx, body);
  }

  @Get(':id')
  @RequirePermission('projects.read', { projectParam: 'id' })
  get(@Auth() ctx: AuthContext, @Param('id') id: string) {
    return this.projects.get(ctx, id);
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
    return this.projects.update(ctx, id, body, sent);
  }

  /**
   * What is still open before the project is closed or archived: cases, interviews to submit
   * or review, the final export, client links and the people with access to this project.
   */
  @Get(':id/closeout')
  @RequirePermission('projects.update', { projectParam: 'id' })
  closeout(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.closeout(ctx, id);
  }

  /**
   * The setup wizard (ADR 0003): each step with its state, whether the project is ready to open
   * and the step the wizard opens at.
   */
  @Get(':id/setup')
  @RequirePermission('projects.read', { projectParam: 'id' })
  setupStatus(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.setupStatus(ctx, id);
  }

  /** Confirms a step whose values all have defaults (or the assignment). */
  @Post(':id/setup/:step/confirm')
  @HttpCode(200)
  @RequirePermission('projects.update', { projectParam: 'id' })
  confirmStep(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('step') step: string,
  ) {
    return this.projects.markStep(ctx, id, step, 'confirm', true);
  }

  @Delete(':id/setup/:step/confirm')
  @RequirePermission('projects.update', { projectParam: 'id' })
  unconfirmStep(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('step') step: string,
  ) {
    return this.projects.markStep(ctx, id, step, 'confirm', false);
  }

  /** Skips an optional step (the sample of a web survey by open link, the assignment). */
  @Post(':id/setup/:step/skip')
  @HttpCode(200)
  @RequirePermission('projects.update', { projectParam: 'id' })
  skipStep(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('step') step: string,
  ) {
    return this.projects.markStep(ctx, id, step, 'skip', true);
  }

  @Delete(':id/setup/:step/skip')
  @RequirePermission('projects.update', { projectParam: 'id' })
  unskipStep(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('step') step: string,
  ) {
    return this.projects.markStep(ctx, id, step, 'skip', false);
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
    return this.projects.uploadLogo(ctx, id, file);
  }

  @Get(':id/logo')
  @RequirePermission('projects.read', { projectParam: 'id' })
  async logo(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const logo = await this.projects.logo(ctx, id);
    sendLogo(res, logo, 'private');
  }

  @Delete(':id/logo')
  @RequirePermission('projects.update', { projectParam: 'id' })
  removeLogo(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.removeLogo(ctx, id);
  }
}
