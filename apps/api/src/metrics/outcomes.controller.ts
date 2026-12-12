import { Controller, Get, Header, Inject, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth, type AuthContext, PERM, RequirePermission } from '../common/auth-context.js';
import { METRICS_REPO, type MetricsRepo } from './metrics-repo.js';
import { OutcomesService } from './outcomes.service.js';

/**
 * The project's AAPOR outcome rates and its table of final dispositions (`OutcomesService`), for
 * whoever follows the team's metrics.
 */
@ApiTags('metrics')
@Controller('projects/:projectId/metrics')
export class OutcomesController {
  constructor(
    @Inject(METRICS_REPO) private readonly repo: MetricsRepo,
    private readonly outcomes: OutcomesService,
  ) {}

  @Get('outcomes')
  @RequirePermission('metrics.team', PERM)
  report(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.outcomes.report(t, projectId));
  }

  @Get('dispositions.csv')
  @RequirePermission('metrics.team', PERM)
  @Header('content-type', 'text/csv; charset=utf-8')
  @Header('content-disposition', 'attachment; filename="dispositions.csv"')
  csv(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.outcomes.csv(t, projectId));
  }
}
