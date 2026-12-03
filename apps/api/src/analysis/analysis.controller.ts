import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Sse,
  StreamableFile,
  type ExecutionContext,
  type MessageEvent,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Observable } from 'rxjs';
import { z } from 'zod';
import { Auth, can, Public, RequirePermission, type AuthContext } from '../common/auth-context.js';
import { sha256Hex } from '../common/crypto.js';
import { sessionOrIp } from '../common/throttle.js';
import { ZodPipe } from '../common/zod.js';
import { loadConfig } from '../config.js';
import { Engine } from '../db/engine.js';
import { METRICS_REPO, type MetricsRepo } from '../metrics/metrics-repo.js';
import { ANALYSIS_REPO, type AnalysisRepo } from './analysis-repo.js';
import { forViewer, LiveService } from '../dashboard/live.service.js';
import { EXPORTS_REPO, type ExportsRepo } from '../exports/exports-repo.js';
import { ExportBody, ExportsService } from '../exports/exports.service.js';
import { MetricsQuery, MetricsService } from '../metrics/metrics.service.js';
import {
  AnalysisQuery,
  AnalysisService,
  CrosstabQuery,
  fieldProgress,
} from './analysis.service.js';
import { DatasetService } from './dataset.service.js';
import { ShareBody, ShareService } from './share.service.js';
import { Idempotent } from '../common/idempotency.js';

const PERM = { projectParam: 'projectId' } as const;

/**
 * Toplines, crosstabs and the summary may read a project's whole data: 30 a minute per
 * session and route (rate limiting runs before sign-in is read, so a session stands for its
 * user), against 600 for ordinary routes.
 */
const analysisLimit = { default: { limit: 30, ttl: 60_000 } };
/** Export requests per minute and session (`EXPORT_RATE_LIMIT`, read when asked). */
const exportLimit = { default: { limit: () => loadConfig().EXPORT_RATE_LIMIT, ttl: 60_000 } };

/** Metrics, the live dashboard, toplines, the summary, exports and share links (slice 12). */
@ApiTags('analysis')
@Controller('projects/:projectId')
export class AnalysisController {
  constructor(
    @Inject(EXPORTS_REPO) private readonly exportsRepo: ExportsRepo,
    @Inject(ANALYSIS_REPO) private readonly repo: AnalysisRepo,
    @Inject(METRICS_REPO) private readonly metricsRepo: MetricsRepo,
    private readonly metrics: MetricsService,
    private readonly live: LiveService,
    private readonly analysis: AnalysisService,
    private readonly datasets: DatasetService,
    private readonly exportsService: ExportsService,
    private readonly share: ShareService,
  ) {}

  @Get('metrics/interviewers')
  @RequirePermission(['metrics.team', 'metrics.own'], PERM)
  interviewers(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(MetricsQuery)) q: z.infer<typeof MetricsQuery>,
  ) {
    return this.metricsRepo.inTenant(ctx.tenantId, (t) =>
      this.metrics.interviewers(t, ctx, projectId, q),
    );
  }

  @Get('live/snapshot')
  @RequirePermission('dashboards.read', PERM)
  async snapshot(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    // Who is interviewing, and on which case, only for those who follow the team.
    const snap = await this.live.snapshotOf(ctx.tenantId, projectId);
    return forViewer(snap, can(ctx.memberships, 'metrics.team', projectId));
  }

  /** Quality and deadline risks for those who follow the team (names of interviewers). */
  @Get('live/risks')
  @RequirePermission('metrics.team', PERM)
  risks(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.live.risks(ctx.tenantId, projectId);
  }

  /**
   * Server-Sent Events: `snapshot` on change, `heartbeat` every 15 s (M2); 429 TOO_MANY_STREAMS
   * past the open streams allowed (`LiveService.stream`).
   */
  @Sse('live')
  @RequirePermission('dashboards.read', PERM)
  stream(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Observable<MessageEvent> {
    return this.live.stream(
      ctx.tenantId,
      projectId,
      can(ctx.memberships, 'metrics.team', projectId),
      ctx.userId,
    );
  }

  @Get('data/questionnaires')
  @RequirePermission(['dashboards.read', 'exports.run'], PERM)
  questionnaires(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.datasets.questionnaires(t, projectId));
  }

  @Get('topline')
  @Throttle(analysisLimit)
  @RequirePermission('dashboards.read', PERM)
  topline(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(AnalysisQuery)) q: z.infer<typeof AnalysisQuery>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.analysis.topline(t, projectId, q));
  }

  @Get('crosstab')
  @Throttle(analysisLimit)
  @RequirePermission('dashboards.read', PERM)
  crosstab(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(CrosstabQuery)) q: z.infer<typeof CrosstabQuery>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.analysis.crosstab(t, projectId, q));
  }

  /** The printable summary: the results, and how fieldwork is going (a progress report). */
  @Get('summary')
  @Throttle(analysisLimit)
  @RequirePermission('dashboards.read', PERM)
  async summary(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(AnalysisQuery)) q: z.infer<typeof AnalysisQuery>,
  ) {
    const s = await this.repo.inTenant(ctx.tenantId, (t) => this.analysis.summary(t, projectId, q));
    const snap = await this.live.snapshotOf(ctx.tenantId, projectId);
    return { ...s, field: fieldProgress(snap, !!q.approvedOnly) };
  }

  @Get('exports')
  @RequirePermission('exports.run', PERM)
  listExports(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.exportsRepo.inTenant(ctx.tenantId, (t) => this.exportsService.list(t, projectId));
  }

  /**
   * At most EXPORT_RATE_LIMIT a minute per session (429), and a limited number of exports
   * waiting to be built (429 TOO_MANY_EXPORTS, see `ExportsService.request`).
   */
  @Post('exports')
  @Idempotent()
  @Throttle(exportLimit)
  @RequirePermission('exports.run', PERM)
  @ApiBody({ schema: z.toJSONSchema(ExportBody, { io: 'input' }) as object })
  async requestExport(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(ExportBody)) body: z.infer<typeof ExportBody>,
  ) {
    const row = await this.exportsRepo.inTenant(ctx.tenantId, (t) =>
      this.exportsService.request(t, ctx, projectId, body),
    );
    // Queued once the row is committed, so the worker always finds it.
    await this.exportsService.queue(ctx.tenantId, row.id);
    return row;
  }

  @Get('exports/:id/file')
  @RequirePermission('exports.run', PERM)
  async download(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const f = await this.exportsRepo.inTenant(ctx.tenantId, (t) =>
      this.exportsService.file(t, ctx, projectId, id),
    );
    // Streamed from storage as it is read: a large file never sits in the API's memory.
    const { stream, size } = await f.open();
    return new StreamableFile(stream, {
      type: f.contentType,
      disposition: `attachment; filename="${f.fileName}"`,
      length: size,
    });
  }

  @Get('share-links')
  @RequirePermission('projects.update', PERM)
  links(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.share.list(t, projectId));
  }

  @Post('share-links')
  @Idempotent()
  @RequirePermission('projects.update', PERM)
  @ApiBody({ schema: z.toJSONSchema(ShareBody, { io: 'input' }) as object })
  createLink(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body(new ZodPipe(ShareBody)) body: z.infer<typeof ShareBody>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.share.create(t, ctx, projectId, body));
  }

  @Post('share-links/:id/revoke')
  @HttpCode(204)
  @RequirePermission('projects.update', PERM)
  async revokeLink(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.repo.inTenant(ctx.tenantId, (t) => this.share.revoke(t, ctx, projectId, id));
  }
}

const Token = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/);

/**
 * Who a share link's view counts against: the client address (as every public route) and the
 * link, so one client's colleagues on another link do not use up its allowance. Made-up tokens
 * answer 404 before reading anything.
 */
function shareTracker(req: Record<string, unknown>, context: ExecutionContext) {
  const token = String((req.params as Record<string, string> | undefined)?.token ?? '');
  return `${sessionOrIp(req, context)}|${sha256Hex(token).slice(0, 16)}`;
}

/** A client's read-only summary through a share link (M7): no account, nothing else. */
@ApiTags('analysis')
@Controller('public/share')
export class PublicShareController {
  constructor(
    private readonly engine: Engine,
    @Inject(ANALYSIS_REPO) private readonly repo: AnalysisRepo,
    private readonly analysis: AnalysisService,
    private readonly share: ShareService,
    private readonly live: LiveService,
  ) {}

  @Public()
  // Each view may read the project's data: 10 a minute per client address and link, and 60
  // over all links (made-up tokens included, which cost a lookup each).
  @Throttle({
    default: { limit: 10, ttl: 60_000, getTracker: shareTracker },
    ip: { limit: 60, ttl: 60_000 },
  })
  @Get(':token')
  async summary(
    @Param('token') token: string,
    @Query(new ZodPipe(AnalysisQuery.pick({ mode: true, lang: true })))
    q: z.infer<typeof AnalysisQuery>,
  ) {
    if (!Token.safeParse(token).success)
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
    const link = await this.engine.shareLinkByHash(sha256Hex(token));
    if (!link)
      throw new NotFoundException({ code: 'LINK_EXPIRED', message: 'This link is not valid' });
    const { projectId, approvedOnly, summary } = await this.repo.inTenant(
      link.tenantId,
      async (t) => {
        const l = await this.share.linkOf(t, link.id);
        // A link made for approved interviews only shows those, whatever the address asks.
        const query = { ...q, ...(l.approvedOnly ? { approvedOnly: true } : {}) };
        return {
          projectId: l.projectId,
          approvedOnly: !!query.approvedOnly,
          summary: await this.analysis.summary(t, l.projectId, query),
        };
      },
    );
    return {
      ...summary,
      field: fieldProgress(await this.live.snapshotOf(link.tenantId, projectId), approvedOnly),
    };
  }
}
