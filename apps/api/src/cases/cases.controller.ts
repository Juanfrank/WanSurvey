import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { MANAGE_PROJECT } from '@wansurvey/schema';
import { z } from 'zod';
import {
  Auth,
  type AuthContext,
  FieldWork,
  PERM,
  RequirePermission,
} from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { CaseDistributionService } from './case-distribution.service.js';
import {
  AssignBody,
  CasePatch,
  DistributeBody,
  FieldPatch,
  ListQuery,
  READ,
  WithdrawBody,
} from './cases.dto.js';
import { CasesService } from './cases.service.js';

/** Cases of a project: list, detail, edits, bulk assignment and distribution, sample fields. */
@ApiTags('cases')
@Controller('projects/:projectId')
export class CasesController {
  constructor(
    private readonly cases: CasesService,
    private readonly distribution: CaseDistributionService,
  ) {}

  @Get('cases')
  @RequirePermission(READ, PERM)
  list(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    return this.cases.list(ctx, projectId, q);
  }

  @Get('cases/:caseId')
  @RequirePermission(READ, PERM)
  detail(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Query('reveal') reveal?: string,
  ) {
    return this.cases.detail(ctx, projectId, caseId, reveal);
  }

  @Post('cases/withdraw')
  @HttpCode(200)
  @RequirePermission('cases.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(WithdrawBody) as object })
  withdraw(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(WithdrawBody)) body: z.infer<typeof WithdrawBody>,
  ) {
    return this.cases.withdraw(ctx, projectId, body);
  }

  @Patch('cases/:caseId')
  @RequirePermission('cases.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(CasePatch) as object })
  update(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Body(new ZodPipe(CasePatch)) body: z.infer<typeof CasePatch>,
  ) {
    return this.cases.update(ctx, projectId, caseId, body);
  }

  @Post('cases/:caseId/reopen-attempts')
  @FieldWork({ inDraft: true })
  @HttpCode(200)
  @RequirePermission(MANAGE_PROJECT, PERM)
  reopenAttempts(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
  ) {
    return this.cases.reopenAttempts(ctx, projectId, caseId);
  }

  @Post('cases/:caseId/claim')
  @FieldWork()
  @HttpCode(200)
  @RequirePermission('cases.read_assigned', PERM)
  claim(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
  ) {
    return this.cases.claimCase(ctx, projectId, caseId);
  }

  @Post('cases/:caseId/release')
  @HttpCode(200)
  @RequirePermission(['cases.read_assigned', 'cases.assign'], PERM)
  release(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('caseId', ParseUUIDPipe) caseId: string,
  ) {
    return this.cases.releaseCase(ctx, projectId, caseId);
  }

  @Post('cases/assign')
  // Handing cases out is part of setting a draft up (ADR 0003).
  @FieldWork({ inDraft: true })
  @HttpCode(200)
  @RequirePermission('cases.assign', PERM)
  @ApiBody({ schema: z.toJSONSchema(AssignBody) as object })
  assign(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(AssignBody)) body: z.infer<typeof AssignBody>,
  ) {
    return this.cases.assignMany(ctx, projectId, body);
  }

  @Post('cases/distribute/preview')
  @HttpCode(200)
  @RequirePermission('cases.assign', PERM)
  @ApiBody({ schema: z.toJSONSchema(DistributeBody, { io: 'input' }) as object })
  distributePreview(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(DistributeBody)) body: z.infer<typeof DistributeBody>,
  ) {
    return this.distribution.preview(ctx, projectId, body);
  }

  @Post('cases/distribute')
  // Handing cases out is part of setting a draft up (ADR 0003).
  @FieldWork({ inDraft: true })
  @HttpCode(200)
  @RequirePermission('cases.assign', PERM)
  @ApiBody({ schema: z.toJSONSchema(DistributeBody, { io: 'input' }) as object })
  distribute(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(DistributeBody)) body: z.infer<typeof DistributeBody>,
  ) {
    return this.distribution.distribute(ctx, projectId, body);
  }

  @Get('assignees')
  @RequirePermission('cases.assign', PERM)
  assignees(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.cases.assigneesWithLoad(ctx, projectId);
  }

  @Get('sample-fields')
  @RequirePermission(['cases.read_all', 'cases.read_assigned', 'questionnaires.read'], PERM)
  sampleFields(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.cases.sampleFields(ctx, projectId);
  }

  @Put('sample-fields/:name')
  @RequirePermission('cases.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(FieldPatch) as object })
  updateField(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('name') name: string,
    @Body(new ZodPipe(FieldPatch)) body: z.infer<typeof FieldPatch>,
  ) {
    return this.cases.updateField(ctx, projectId, name, body);
  }
}
