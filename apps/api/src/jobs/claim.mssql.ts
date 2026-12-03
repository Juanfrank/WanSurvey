import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { MssqlTx } from '../db/mssql/database.js';
import { instant } from '../db/mssql/instant.js';
import { LostClaim } from './claims.js';

/** Tables of background jobs that are queued, run, and retried when a worker is lost. */
export type JobTable = 'exports' | 'papi_scan_batches';

/**
 * SQL: a running job's worker was lost, as seen at `stuck` (the instant `STUCK_AFTER_MS` ago):
 * its heartbeat (the moment it was taken, for a claim taken before heartbeats) is older.
 */
export const staleSince = (stuck: Date) =>
  sql<boolean>`COALESCE(heartbeat_at, started_at) < ${instant(stuck)}`;

/**
 * Takes a job once: a queued one, or one whose worker was lost (its heartbeat stale), that
 * still has attempts left. The conditional update is the claim: two workers racing for the same
 * job cannot both get it (the second finds it running). Returns the new claim's token (null: not
 * taken); every later write of this worker names it (`holdsClaim`), so a worker whose job was
 * taken again can no longer write.
 */
export async function claimJob(
  tx: MssqlTx,
  table: JobTable,
  id: string,
  opts: { maxAttempts: number; stuckMs: number; now?: Date },
): Promise<string | null> {
  const now = opts.now ?? new Date();
  const token = randomUUID();
  const res = await sql<{ id: string }>`
    UPDATE ${sql.raw(`${table}`)}
    SET status = 'running', started_at = ${instant(now)}, heartbeat_at = ${instant(now)},
      attempts = attempts + 1, claim_token = ${token}
    OUTPUT inserted.id
    WHERE id = ${id} AND attempts < ${opts.maxAttempts}
      AND (status = 'queued'
        OR (status = 'running' AND ${staleSince(new Date(now.getTime() - opts.stuckMs))}))`.execute(
    tx,
  );
  return res.rows.length ? token : null;
}

/**
 * Renews the claim (its heartbeat) if this worker still holds it: the job is running under its
 * token. Also the fence of a worker's writes: run in the transaction that writes, it locks the
 * job's row until the commit, so the job cannot be taken again in between.
 */
export async function holdsClaim(
  tx: MssqlTx,
  table: JobTable,
  id: string,
  token: string,
): Promise<boolean> {
  const res = await sql<{ id: string }>`
    UPDATE ${sql.raw(`${table}`)} SET heartbeat_at = SYSDATETIMEOFFSET()
    OUTPUT inserted.id
    WHERE id = ${id} AND claim_token = ${token} AND status = 'running'`.execute(tx);
  return res.rows.length > 0;
}

/** As `holdsClaim`, throwing `LostClaim` when the job was taken by another worker. */
export async function fenceClaim(
  tx: MssqlTx,
  table: JobTable,
  id: string,
  token: string,
): Promise<void> {
  if (!(await holdsClaim(tx, table, id, token)))
    throw new LostClaim(table === 'exports' ? `Export ${id}` : `Scanned batch ${id}`);
}
