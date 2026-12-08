import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMssqlDb } from '../../src/db/mssql/connection.js';
import { runMssqlMigrations } from '../../src/db/mssql/migrate.js';
import { ADMIN_URL, APP_URL, configured } from './harness.js';
import { compareSchema, readSchemaFile, type DbColumn } from './schema-file.js';

const SCHEMA_FILE = fileURLToPath(new URL('../../src/db/mssql/schema.ts', import.meta.url));

/**
 * Columns where schema.ts knowingly disagrees with the database, and why (`table.column`). Keep
 * it empty: an entry is a fix left for later because it reaches too many callers.
 */
const KNOWN: Record<string, string> = {};

/**
 * Tables of the database schema.ts leaves out on purpose, and why. Every other table must be in
 * the file.
 */
const UNDESCRIBED: Record<string, string> = {
  'bi_*':
    'The Power BI model: filled by procedures (stats/bi-store.mssql.ts) and read by outside tools, never through Kysely.',
};

describe.skipIf(!configured)('SQL Server: schema.ts describes the migrated database', () => {
  let db: Kysely<Record<string, never>>;
  beforeAll(async () => {
    await runMssqlMigrations(ADMIN_URL!, APP_URL!);
    db = createMssqlDb(ADMIN_URL!, { max: 1 });
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('every table and column of MssqlSchema exists, with its nullability, kind and insert defaults', async () => {
    const file = readSchemaFile(SCHEMA_FILE);
    const { rows } = await sql<{
      table: string;
      column: string;
      type: string;
      nullable: boolean;
      json: boolean;
      filled: boolean;
    }>`
      SELECT o.name AS [table], c.name AS [column], t.name AS [type], c.is_nullable AS nullable,
             CAST(CASE WHEN EXISTS (
               SELECT 1 FROM sys.check_constraints k
               WHERE k.parent_object_id = c.object_id
                 AND CHARINDEX(N'isjson([' + c.name + N'])', k.definition) > 0
             ) THEN 1 ELSE 0 END AS bit) AS json,
             CAST(CASE WHEN c.default_object_id <> 0 OR c.is_identity = 1 OR c.is_computed = 1
               THEN 1 ELSE 0 END AS bit) AS filled
      FROM sys.columns c
      JOIN sys.objects o ON o.object_id = c.object_id AND o.type = 'U'
      JOIN sys.types t ON t.user_type_id = c.system_type_id
      WHERE SCHEMA_NAME(o.schema_id) = 'dbo' AND o.name <> '__migrations'`.execute(db);
    const columns: DbColumn[] = rows;
    const { mismatches, unmentioned } = compareSchema(file, columns, KNOWN, UNDESCRIBED);
    // Not an error: the code need not read every table or column through Kysely.
    if (unmentioned.length)
      console.info(
        `In the database, not in schema.ts (information):\n  ${unmentioned.join('\n  ')}`,
      );
    expect(mismatches.join('\n')).toBe('');
  });
});
