import { finalDisposition, type Disposition } from '@wansurvey/schema';
import { sql } from 'kysely';
import { chunks } from '../common/chunks.js';
import { low } from '../common/text.js';
import type { MssqlTx } from '../db/mssql/database.js';

/** Cases read per round trip. */
const BATCH = 1000;

/**
 * What is recorded about each case, for its final disposition (`finalDisposition`): the
 * dispositions of its calls, of its interviews (a rejected one aside: review refused its data)
 * and the case's own current one. Interviews still in progress have none yet: whoever closes
 * the case classifies and breaks them off first (`InterviewsService.outcomeOf`).
 */
export async function dispositionHistory(
  tx: MssqlTx,
  caseIds: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(caseIds.map((id) => [low(id), []]));
  for (const ids of chunks(caseIds, BATCH)) {
    const res = await sql<{ case_id: string; disposition: string | null }>`
      SELECT j.id AS case_id, h.disposition
      FROM OPENJSON(${JSON.stringify(ids)}) WITH (id uniqueidentifier '$') j
      CROSS APPLY (
        SELECT c.disposition FROM cases c WHERE c.id = j.id
        UNION ALL
        SELECT a.disposition FROM call_attempts a WHERE a.case_id = j.id AND a.disposition IS NOT NULL
        UNION ALL
        SELECT i.disposition FROM interviews i
        WHERE i.case_id = j.id AND i.disposition IS NOT NULL AND i.status <> 'rejected'
      ) h
      WHERE h.disposition IS NOT NULL`.execute(tx);
    for (const r of res.rows) out.get(low(r.case_id))?.push(r.disposition as string);
  }
  return out;
}

/** The final disposition of each case from its history; `fallback` when nothing is known. */
export async function finalDispositions(
  tx: MssqlTx,
  caseIds: string[],
  fallback: Disposition,
): Promise<Map<string, Disposition>> {
  const history = await dispositionHistory(tx, caseIds);
  return new Map([...history].map(([id, h]) => [id, finalDisposition(h, fallback)]));
}

/** The decisions as JSON for `OPENJSON(...) WITH (id uniqueidentifier, d nvarchar(64))`. */
export const decisionsJson = (finals: Map<string, string>) =>
  JSON.stringify([...finals].map(([id, d]) => ({ id, d })));
