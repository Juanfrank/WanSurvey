import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { AnswerOption, ContainerItemSchema, LanguageCode } from '@wansurvey/schema';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Auth, can, RequirePermission, type AuthContext } from '../common/auth-context.js';
import { DisplayName, ZodPipe } from '../common/zod.js';
import {
  QUESTIONNAIRES_REPO,
  type QuestionnairesRepo,
  type QuestionnairesTx,
} from '../questionnaires/questionnaires-repo.js';
import { Idempotent } from '../common/idempotency.js';

const ANY = { anyProject: true } as const;

/** What a library entry holds: one item, block or roster, and the answer sets it uses. */
const Content = z.object({
  node: ContainerItemSchema,
  answerSets: z.record(z.string(), z.array(AnswerOption)).default({}),
});
const ItemBody = z.object({
  name: DisplayName,
  description: z.string().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  languages: z.array(LanguageCode).min(1),
  content: Content,
});
const ItemPatch = ItemBody.omit({ content: true, languages: true }).partial();
const ListQuery = z.object({
  q: z.string().max(200).optional(),
  tag: z.string().max(40).optional(),
});

/**
 * The organisation's question library: reusable items, blocks and rosters (demographics,
 * consent, …) with their answer sets and translations. Anyone who can read questionnaires
 * browses it; editors add to it. The library belongs to the whole organisation, so changing or
 * removing an entry takes questionnaire editing across the organisation (an editor of one
 * project changes only the entries they added themselves), and both are in the activity log.
 */
@ApiTags('library')
@Controller('library')
export class LibraryController {
  constructor(
    @Inject(QUESTIONNAIRES_REPO) private readonly repo: QuestionnairesRepo,
    private readonly audit: AuditService,
  ) {}

  /** The entry, if this person may change it (see the class). */
  private async editable(t: QuestionnairesTx, ctx: AuthContext, id: string) {
    const row = await t.libraryItem(id);
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Library item not found' });
    if (!can(ctx.memberships, 'questionnaires.edit') && row.createdBy !== ctx.userId)
      throw new ForbiddenException({
        code: 'LIBRARY_ORG_WIDE',
        message: 'Only editors of the whole organisation change entries others added',
      });
    return row;
  }

  @Get()
  @RequirePermission('questionnaires.read', ANY)
  list(@Auth() ctx: AuthContext, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.repo.inTenant(ctx.tenantId, (t) => t.libraryList({ text: q.q, tag: q.tag }));
  }

  @Post()
  @Idempotent()
  @RequirePermission('questionnaires.edit', ANY)
  @ApiBody({ schema: z.toJSONSchema(ItemBody, { io: 'input' }) as object })
  create(@Auth() ctx: AuthContext, @Body(new ZodPipe(ItemBody)) body: z.infer<typeof ItemBody>) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const row = await t.libraryCreate({
        name: body.name,
        description: body.description ?? null,
        tags: body.tags,
        languages: body.languages,
        content: body.content,
        userId: ctx.userId,
      });
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'library_item.created',
          targetType: 'library_item',
          targetId: row.id,
          details: { name: body.name, item: body.content.node.id },
        }),
      );
      return row;
    });
  }

  @Patch(':id')
  @RequirePermission('questionnaires.edit', ANY)
  @ApiBody({ schema: z.toJSONSchema(ItemPatch) as object })
  update(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ItemPatch)) body: z.infer<typeof ItemPatch>,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.editable(t, ctx, id);
      const row = await t.libraryUpdate(id, body);
      if (!row)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Library item not found' });
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'library_item.updated',
          targetType: 'library_item',
          targetId: id,
          details: { name: row.name, fields: Object.keys(body) },
        }),
      );
      return row;
    });
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('questionnaires.edit', ANY)
  async remove(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.editable(t, ctx, id);
      const row = await t.libraryDelete(id);
      if (!row)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Library item not found' });
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'library_item.deleted',
          targetType: 'library_item',
          targetId: id,
          details: { name: row.name },
        }),
      );
    });
  }
}
