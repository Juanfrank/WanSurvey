import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleInit,
} from '@nestjs/common';
import { caseExpiryOf } from '@wansurvey/schema';
import { Engine } from '../db/engine.js';
import { JobsService, PROCESS_ROLE, type ProcessRole } from '../jobs/jobs.service.js';
import { CASES_REPO, type CasesRepo, type CasesTx } from './cases-repo.js';
import { CasesService } from './cases.service.js';

/**
 * Cases have a deadline (project setting `fieldwork.caseExpiry`, or the older
 * `caseExpiryHours` / `caseExpiryDays`), kept per case in `cases.due_at` (`due.ts`): when it
 * passes without a final result, the case closes as EXPIRED and leaves the work lists. Cases on
 * a device, being called or interviewed are left until that ends. Runs every hour, and once when
 * the worker starts, so cases written before the deadline was kept (migration 0037) or by
 * other means get theirs.
 */
@Injectable()
export class ExpiryService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger('Expiry');

  constructor(
    private readonly engine: Engine,
    @Inject(CASES_REPO) private readonly repo: CasesRepo,
    private readonly cases: CasesService,
    private readonly jobs: JobsService,
    @Inject(PROCESS_ROLE) private readonly role: ProcessRole,
  ) {}

  onModuleInit() {
    this.jobs.register('cases.expiry', () => this.expireAll());
    this.jobs.schedule('cases.expiry', { cron: '5 * * * *' });
  }

  async onApplicationBootstrap() {
    // Once when the worker starts: deadlines of cases written before they were kept.
    if (this.role === 'worker' && !this.jobs.inline)
      await this.jobs.offer('cases.expiry', {}, { delayMs: 5000 });
  }

  async expireAll(now = new Date()): Promise<number> {
    let n = 0;
    for (const tenantId of await this.engine.allTenantIds()) {
      try {
        n += await this.repo.inTenant(tenantId, async (t) => {
          let m = 0;
          for (const id of await t.projectIds()) m += await this.expireProject(t, id, now);
          return m;
        });
      } catch (e) {
        this.logger.error(`Expiry failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    return n;
  }

  /** Closes the project's overdue cases; returns how many. */
  async expireProject(t: CasesTx, projectId: string, now = new Date()) {
    const rule = caseExpiryOf((await this.cases.settings(t, projectId)).fieldwork);
    // Deadlines first: a change of rule, or cases written without one, count from now on.
    await t.refreshDue(projectId);
    if (!rule) return 0;
    const due = await t.expireDue(projectId, now);
    await t.events(
      due.map((c) => ({
        caseId: c.id,
        type: 'expired',
        details: {
          from: rule.from,
          amount: rule.amount,
          unit: rule.unit,
          // As before, for the deadlines that are plain hours from the assignment.
          ...(rule.from === 'assigned' && rule.unit === 'hours' ? { hours: rule.amount } : {}),
          dueAt: c.dueAt,
          assignedTo: c.assignedTo,
          assignedAt: c.assignedAt,
        },
      })),
    );
    return due.length;
  }
}
