import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOwnerDb } from '../../src/db/mssql/owner-schema.js';
import { runMssqlMigrations } from '../../src/db/mssql/migrate.js';

/**
 * The busiest indexes of the tables under row-level security hold tenant_id (0051), so the
 * security predicate is answered from the index instead of a lookup in the table for every row.
 * Runs only where a SQL Server is given.
 */
const ADMIN = process.env.MSSQL_ADMIN_URL;
const APP = process.env.MSSQL_URL;

const HOT = [
  'cases.cases_status_idx',
  'cases.cases_questionnaire_idx',
  'cases.cases_assigned_idx',
  'cases.cases_expiry_idx',
  'cases.cases_next_contact_idx',
  'cases.cases_due_idx',
  'cases.cases_external_uq',
  'cases.cases_pool_idx',
  'interviews.interviews_case_idx',
  'interviews.interviews_project_submitted_id_idx',
  'interview_answer_events.interview_answer_events_at_idx',
  'case_events.case_events_case_idx',
  'call_attempts.call_attempts_case_idx',
  'contacts.contacts_case_idx',
  'assignments.assignments_project_idx',
  'frame_units.frame_units_reserve_idx',
];

describe.skipIf(!ADMIN || !APP)(
  'SQL Server: indexes of the tables under row-level security',
  () => {
    const db = createOwnerDb<Record<string, never>>(ADMIN ?? 'mssql://x@localhost/x', { max: 1 });
    beforeAll(async () => {
      await runMssqlMigrations(ADMIN!, APP!);
    });
    afterAll(async () => {
      await db.destroy();
    });

    it('carry tenant_id, and keep their keys, uniqueness and filters', async () => {
      const r = await sql<{
        ix: string;
        keys: string;
        included: string | null;
        is_unique: boolean;
        filter: string | null;
      }>`SELECT t.name + '.' + i.name AS ix,
        (SELECT STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal)
          FROM sys.index_columns ic
          JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
          WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id
            AND ic.is_included_column = 0) AS keys,
        (SELECT STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY c.name)
          FROM sys.index_columns ic
          JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
          WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id
            AND ic.is_included_column = 1) AS included,
        i.is_unique, i.filter_definition AS filter
      FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id
      WHERE i.name IS NOT NULL`.execute(db);
      const byName = new Map(r.rows.map((x) => [x.ix, x]));
      for (const name of HOT) {
        const ix = byName.get(name);
        expect(ix, name).toBeDefined();
        expect(ix!.included?.split(','), name).toContain('tenant_id');
      }
      expect(byName.get('cases.cases_pool_idx')).toMatchObject({
        keys: 'project_id,priority,id',
        included: 'questionnaire_id,tenant_id',
        filter: "([status]='fresh' AND [assigned_to] IS NULL)",
      });
      expect(byName.get('cases.cases_external_uq')).toMatchObject({
        keys: 'project_id,questionnaire_id,external_id',
        is_unique: true,
      });
      expect(byName.get('cases.cases_due_idx')!.included).toBe('status,tenant_id');
    });
  },
);
