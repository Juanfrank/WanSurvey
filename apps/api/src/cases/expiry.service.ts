import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleInit,
} from '@nestjs/common';
import { caseExpiryOf } from '@wansurvey/schema';
import { Engine } from '../db/engine.js';
import { INTERVIEWS_REPO, type InterviewsRepo } from '../interviews/interviews-repo.js';
import { InterviewsService } from '../interviews/interviews.service.js';
import { JobsService } from '../jobs/jobs.service.js';
import { CASES_REPO, type CasesRepo, type CasesTx } from './cases-repo.js';
import { CasesService } from './cases.service.js';
import { finalDispositions } from './final-disposition.js';

/**
 * A web interview left untouched this long when its case is past the deadline was abandoned:
 * it is classified (partial or break-off) and broken off, and the case closes. One being
 * answered right now keeps the case open until it goes quiet or is sent.
 */
export const WEB_IDLE_MS = 24 * 3600_000;

/**
 * Cases have a deadline (project setting `fieldwork.caseExpiry`, or the older
 * `caseExpiryHours` / `caseExpiryDays`), kept per case in `cases.due_at` (`due.ts`): when it
 * passes without a final result, the case closes and leaves the work lists, with the final
 * disposition of its history after the AAPOR hierarchy (`finalDisposition`: a refusal or a
 * no-answer is kept; EXPIRED, 3.90, only when nothing was recorded) and `closure` expired. Cases
 * on a device, being called or interviewed are left until that ends, except web interviews
 * abandoned (`WEB_IDLE_MS`), which are broken off as partial or break-off first. Runs every hour, and once when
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
    private readonly interviews: InterviewsService,
    @Inject(INTERVIEWS_REPO) private readonly interviewsRepo: InterviewsRepo,
  ) {}

  onModuleInit() {
    this.jobs.register('cases.expiry', () => this.expireAll());
    this.jobs.schedule('cases.expiry', { cron: '5 * * * *' });
  }

  async onApplicationBootstrap() {
    // Once when the background work starts (the worker, or the API without Redis): deadlines
    // of cases written before they were kept.
    await this.jobs.atStart('cases.expiry', 5000);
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
    const settings = await this.cases.settings(t, projectId);
    const rule = caseExpiryOf(settings.fieldwork);
    // Deadlines first: a change of rule, or cases written without one, count from now on.
    await t.refreshDue(projectId);
    if (!rule) return 0;
    const { caseIds, abandoned } = await t.expiryCandidates(
      projectId,
      now,
      new Date(now.getTime() - WEB_IDLE_MS),
    );
    if (!caseIds.length) return 0;
    const it = this.interviewsRepo.extend(t);
    for (const id of abandoned) await this.interviews.breakOff(it, id, now, settings);
    const due = await t.expireDue(
      projectId,
      now,
      await finalDispositions(t.connection().tx, caseIds, 'EXPIRED'),
    );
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
          disposition: c.disposition,
          assignedTo: c.assignedTo,
          assignedAt: c.assignedAt,
        },
      })),
    );
    return due.length;
  }
}
