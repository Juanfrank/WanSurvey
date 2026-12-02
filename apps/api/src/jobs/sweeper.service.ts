import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Engine } from '../db/engine.js';
import { IMPORT_STAGING_HOURS, SAMPLE_REPO, type SampleRepo } from '../sampling/sampling-repo.js';
import { JobsService } from './jobs.service.js';
import { SWEEP_REPO, type SweepRepo } from './sweep-repo.js';

/**
 * Background work that outlives a lost job (M1): every few minutes, exports and scanned batches
 * still queued well after they were asked for, or running far longer than they take, are
 * queued again; after their last try they are marked failed, so nothing waits for ever. It
 * also deletes scanned pages that belong to no form once their batch is old
 * (`UNREAD_PAGES_DAYS`). Every night, sample imports left uncommitted are abandoned and their
 * staged rows dropped.
 */
@Injectable()
export class SweeperService implements OnModuleInit {
  private readonly logger = new Logger('Sweeper');

  constructor(
    @Inject(SWEEP_REPO) private readonly repo: SweepRepo,
    private readonly engine: Engine,
    private readonly jobs: JobsService,
    @Inject(SAMPLE_REPO) private readonly samples: SampleRepo,
  ) {}

  onModuleInit() {
    this.jobs.register('jobs.sweep', () => this.sweep());
    this.jobs.schedule('jobs.sweep', { cron: '*/5 * * * *' });
    this.jobs.register('imports.abandon', () => this.abandonImports());
    this.jobs.schedule('imports.abandon', { cron: '20 3 * * *' });
  }

  /**
   * The rows of an uploaded sample file wait in staging until the import is committed. One left
   * half-way keeps a raw copy of the file (names, numbers, addresses), and was only dropped when
   * someone uploaded again in that organisation: now every organisation's go every night. Closed
   * organisations too (single-tenant mode): leaving personal data behind protects nobody.
   */
  async abandonImports(now = new Date()): Promise<number> {
    const before = new Date(now.getTime() - IMPORT_STAGING_HOURS * 3600_000);
    let n = 0;
    for (const tenantId of await this.engine.allTenantIdsForRetention()) {
      try {
        n += await this.samples.inTenantForRetention(tenantId, (t) => t.abandonStale(before));
      } catch (e) {
        this.logger.error(`Abandoning imports failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    if (n) this.logger.log(`Abandoned ${n} sample imports never committed`);
    return n;
  }

  async sweep(now = new Date()): Promise<{ requeued: number; failed: number }> {
    let requeued = 0;
    let failed = 0;
    for (const tenantId of await this.engine.allTenantIds()) {
      try {
        const { offers: found, failed: gaveUp } = await this.repo.sweepTenant(tenantId, now);
        failed += gaveUp;
        for (const o of found)
          if (await this.jobs.offer(o.job, o.data, { jobId: o.id })) requeued++;
      } catch (e) {
        this.logger.error(`Sweep failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    if (requeued || failed) this.logger.log(`Requeued ${requeued}, gave up on ${failed}`);
    return { requeued, failed };
  }
}
