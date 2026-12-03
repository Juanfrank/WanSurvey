import { Injectable } from '@nestjs/common';
import { sql as ksql } from 'kysely';
import { Engine } from '../db/engine.js';
import { instant } from '../db/mssql/instant.js';
import { staleSince } from './claim.mssql.js';
import { MAX_JOB_ATTEMPTS, STUCK_AFTER_MS } from './claims.js';

/** Queued work not taken in this long is offered again (its job was never queued, or lost). */
const WAITING_TOO_LONG_MS = 5 * 60_000;
/**
 * A job left behind is offered under a new job id in each window this long (every third pass):
 * BullMQ ignores an id it still keeps (a failed job's, for a week), so a fixed id could leave the
 * job never offered again, while a new id at every pass would pile copies up in a slow queue.
 */
export const SWEEP_OFFER_WINDOW_MS = 15 * 60_000;

/**
 * Scanned pages that belong to no form (no readable code, not aligned, a case or version that
 * could not be taken) are kept this long after their batch ends, to be looked at and scanned
 * again; then deleted. They are not reached by erasing a case, as nothing ties them to one.
 */
export const UNREAD_PAGES_DAYS = 30;

export interface SweepOffer {
  job: string;
  data: Record<string, unknown>;
  id: string;
}

/**
 * The database side of the sweeper, whichever engine runs: in one organisation, the jobs left
 * behind (to offer again) and the ones out of tries (marked failed).
 */
export interface SweepRepo {
  sweepTenant(
    tenantId: string,
    now: Date,
  ): Promise<{ offers: SweepOffer[]; failed: number; unreadPages: number }>;
}

const WORK = [
  { table: 'exports', job: 'exports.build', key: 'exportId', drop: '' },
  // A scanned batch given up on does not keep its PDF (the forms' answers).
  { table: 'papi_scan_batches', job: 'papi.scan', key: 'batchId', drop: ', pdf = NULL' },
] as const;

@Injectable()
export class MssqlSweepRepo implements SweepRepo {
  constructor(private readonly engine: Engine) {}

  sweepTenant(tenantId: string, now: Date) {
    const waited = instant(new Date(now.getTime() - WAITING_TOO_LONG_MS));
    const stale = staleSince(new Date(now.getTime() - STUCK_AFTER_MS));
    return this.engine.sql.withTenant(tenantId, async (tx) => {
      const offers: SweepOffer[] = [];
      let failed = 0;
      for (const w of WORK) {
        const table = ksql.raw(`${w.table}`);
        const due = await ksql<{ id: string; attempts: number }>`
          SELECT id, attempts FROM ${table}
          WHERE attempts < ${MAX_JOB_ATTEMPTS}
            AND ((status = 'queued' AND created_at < ${waited})
              OR (status = 'running' AND ${stale}))`.execute(tx);
        for (const r of due.rows) {
          const id = r.id.toLowerCase();
          offers.push({
            job: w.job,
            data: { tenantId, [w.key]: id },
            // Several offers of the same job are harmless: its claim is taken once.
            id: `${id}.sweep${r.attempts}.${Math.floor(now.getTime() / SWEEP_OFFER_WINDOW_MS)}`,
          });
        }
        const gaveUp = await ksql<{ id: string }>`
          UPDATE ${table}
          SET status = 'failed', error = ${`Stopped after ${MAX_JOB_ATTEMPTS} attempts`},
            finished_at = ${instant(now)}${ksql.raw(w.drop)}
          OUTPUT inserted.id
          WHERE attempts >= ${MAX_JOB_ATTEMPTS} AND status IN ('queued', 'running')
            AND (status = 'queued' OR ${stale})`.execute(tx);
        failed += gaveUp.rows.length;
      }
      const expired = await ksql<{ id: string }>`
        DELETE p OUTPUT deleted.id
        FROM papi_scan_pages p JOIN papi_scan_batches b ON b.id = p.batch_id
        WHERE p.form_id IS NULL AND b.status IN ('done', 'failed')
          AND b.finished_at < ${instant(new Date(now.getTime() - UNREAD_PAGES_DAYS * 86_400_000))}`.execute(
        tx,
      );
      return { offers, failed, unreadPages: expired.rows.length };
    });
  }
}

export const SWEEP_REPO = Symbol('SWEEP_REPO');
