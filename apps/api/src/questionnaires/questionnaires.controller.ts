import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Auth, type AuthContext, PERM, RequirePermission } from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import {
  ApprovalDecisionBody,
  ApprovalRequestBody,
  CheckBody,
  CreateBody,
  DraftBody,
  PublishBody,
  RenameBody,
  ScenarioBody,
  SimilarBody,
  StateBody,
} from './questionnaires.dto.js';
import { QuestionnairesService } from './questionnaires.service.js';

const BASE = 'projects/:projectId/questionnaires';

@ApiTags('questionnaires')
@Controller(BASE)
export class QuestionnairesController {
  constructor(private readonly questionnaires: QuestionnairesService) {}

  @Get()
  @RequirePermission('questionnaires.read', PERM)
  list(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.questionnaires.list(ctx, projectId);
  }

  @Post()
  @RequirePermission('questionnaires.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(CreateBody) as object })
  create(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(CreateBody)) body: z.infer<typeof CreateBody>,
  ) {
    return this.questionnaires.create(ctx, projectId, body);
  }

  @Get(':qid')
  @RequirePermission('questionnaires.read', PERM)
  get(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
  ) {
    return this.questionnaires.get(ctx, projectId, qid);
  }

  /** Renames a questionnaire (its draft and versions are unchanged). */
  @Patch(':qid')
  @RequirePermission('questionnaires.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(RenameBody) as object })
  rename(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Body(new ZodPipe(RenameBody)) body: z.infer<typeof RenameBody>,
  ) {
    return this.questionnaires.rename(ctx, projectId, qid, body);
  }

  /**
   * Deletes a questionnaire that was never fielded: no published version, web wave, invitation
   * or open link (409 IN_USE otherwise; retire its versions instead).
   */
  @Delete(':qid')
  @HttpCode(204)
  @RequirePermission('questionnaires.edit', PERM)
  remove(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
  ) {
    return this.questionnaires.remove(ctx, projectId, qid);
  }

  /**
   * Saves the draft if nobody else saved since `baseRevision` (optimistic locking). Invalid
   * drafts are saved too, so work in progress is never lost; diagnostics come back with it.
   */
  @Put(':qid/draft')
  @RequirePermission('questionnaires.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(DraftBody) as object })
  saveDraft(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Body(new ZodPipe(DraftBody)) body: z.infer<typeof DraftBody>,
  ) {
    return this.questionnaires.saveDraft(ctx, projectId, qid, body);
  }

  @Get(':qid/versions')
  @RequirePermission('questionnaires.read', PERM)
  versions(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
  ) {
    return this.questionnaires.versions(ctx, projectId, qid);
  }

  @Get(':qid/versions/:version')
  @RequirePermission('questionnaires.read', PERM)
  version(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.questionnaires.version(ctx, projectId, qid, version);
  }

  /** Dry run of publishing: what would block it, and which changes need a mapping. */
  @Post(':qid/publish-check')
  @HttpCode(200)
  @RequirePermission('questionnaires.publish', PERM)
  @ApiBody({ schema: z.toJSONSchema(CheckBody) as object })
  publishCheck(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Body(new ZodPipe(CheckBody)) body: z.infer<typeof CheckBody>,
  ) {
    return this.questionnaires.publishCheck(ctx, projectId, qid, body);
  }

  @Post(':qid/publish')
  @RequirePermission('questionnaires.publish', PERM)
  @ApiBody({ schema: z.toJSONSchema(PublishBody) as object })
  publish(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Body(new ZodPipe(PublishBody)) body: z.infer<typeof PublishBody>,
  ) {
    return this.questionnaires.publish(ctx, projectId, qid, body);
  }

  /**
   * Questions like this one in the organisation's other questionnaires and its library (only
   * where the caller may read the questionnaires), to avoid asking the same thing twice and to
   * reuse the wording already in use.
   */
  @Post('similar')
  @HttpCode(200)
  @RequirePermission('questionnaires.read', PERM)
  @ApiBody({ schema: z.toJSONSchema(SimilarBody) as object })
  similar(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(SimilarBody)) body: z.infer<typeof SimilarBody>,
  ) {
    return this.questionnaires.similar(ctx, body);
  }

  /** Whether the project asks for approval, and the requests of this questionnaire. */
  @Get(':qid/approval')
  @RequirePermission('questionnaires.read', PERM)
  approval(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
  ) {
    return this.questionnaires.approval(ctx, projectId, qid);
  }

  /** Asks for the draft, as it stands, to be approved for publishing. */
  @Post(':qid/approval/request')
  @HttpCode(200)
  @RequirePermission('questionnaires.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(ApprovalRequestBody) as object })
  requestApproval(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Body(new ZodPipe(ApprovalRequestBody)) body: z.infer<typeof ApprovalRequestBody>,
  ) {
    return this.questionnaires.requestApproval(ctx, projectId, qid, body);
  }

  /** Approves or rejects a request: someone other than who asked, and for the draft as it is. */
  @Post(':qid/approval/:id/decide')
  @HttpCode(200)
  @RequirePermission('questionnaires.approve', PERM)
  @ApiBody({ schema: z.toJSONSchema(ApprovalDecisionBody) as object })
  decideApproval(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ApprovalDecisionBody)) body: z.infer<typeof ApprovalDecisionBody>,
  ) {
    return this.questionnaires.decideApproval(ctx, projectId, qid, id, body);
  }

  @Post(':qid/versions/:version/retire')
  @HttpCode(200)
  @RequirePermission('questionnaires.publish', PERM)
  retire(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.questionnaires.retire(ctx, projectId, qid, version);
  }

  /**
   * What closing the questionnaire's fieldwork would close now, what it leaves open, and how
   * many cases an earlier closing closed and are still closed.
   */
  @Get(':qid/closing')
  @RequirePermission('questionnaires.publish', PERM)
  closing(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
  ) {
    return this.questionnaires.closing(ctx, projectId, qid);
  }

  /**
   * Disables a questionnaire (no new fills in any mode; what was started can still be sent),
   * enables it again, or completes it: no new fills, its pending cases close with the final
   * disposition of their history (FIELDWORK_CLOSED when nothing was recorded), and its web links
   * may continue in another questionnaire. Enabling a completed one with `reopenCases` reopens
   * the cases that closing closed.
   */
  @Post(':qid/state')
  @HttpCode(200)
  @RequirePermission('questionnaires.publish', PERM)
  @ApiBody({ schema: z.toJSONSchema(StateBody, { io: 'input' }) as object })
  setState(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Body(new ZodPipe(StateBody)) body: z.infer<typeof StateBody>,
  ) {
    return this.questionnaires.setState(ctx, projectId, qid, body);
  }

  @Get(':qid/scenarios')
  @RequirePermission('questionnaires.read', PERM)
  scenarios(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
  ) {
    return this.questionnaires.scenarios(ctx, projectId, qid);
  }

  /** Creates or replaces the scenario with this name. */
  @Put(':qid/scenarios')
  @RequirePermission('questionnaires.edit', PERM)
  @ApiBody({ schema: z.toJSONSchema(ScenarioBody) as object })
  saveScenario(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Body(new ZodPipe(ScenarioBody)) body: z.infer<typeof ScenarioBody>,
  ) {
    return this.questionnaires.saveScenario(ctx, projectId, qid, body);
  }

  @Delete(':qid/scenarios/:sid')
  @HttpCode(204)
  @RequirePermission('questionnaires.edit', PERM)
  deleteScenario(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('qid', ParseUUIDPipe) qid: string,
    @Param('sid', ParseUUIDPipe) sid: string,
  ) {
    return this.questionnaires.deleteScenario(ctx, projectId, qid, sid);
  }
}
