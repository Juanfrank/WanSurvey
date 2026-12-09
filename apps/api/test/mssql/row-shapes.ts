import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FieldShape } from '../sql-rows.js';

/** The test database's name, so runs against different databases at once keep apart. */
function databaseName(): string {
  let name = '';
  try {
    name = decodeURIComponent(new URL(process.env['MSSQL_URL'] ?? '').pathname.slice(1));
  } catch {
    // No or unreadable URL: the tests do not run, or fail on the connection with a clearer message.
  }
  return name.replace(/[^A-Za-z0-9_-]/g, '') || 'default';
}

/**
 * Where the raw-row check (row-check.ts, global-setup.ts) keeps the rows read and what it saw:
 * one folder per database, since global setup empties it at the start of each run.
 */
export const ROW_CHECK_DIR = join(tmpdir(), 'wansurvey-sql-rows', databaseName());
export const SHAPES_FILE = join(ROW_CHECK_DIR, 'shapes.json');

/** What the run saw of one query: fields with a value, fields seen null, and the disagreements. */
export interface Observation {
  /** `file:start`. */
  query: string;
  runs: number;
  valued: string[];
  nulled: string[];
  problems: string[];
}

export function kindOfValue(value: unknown): string {
  if (value instanceof Date) return 'Date';
  if (Buffer.isBuffer(value)) return 'Buffer';
  return typeof value;
}

const CHECKED_KINDS = new Set(['string', 'number', 'boolean', 'Date', 'Buffer']);

/** The disagreements of one returned row with its shape. */
export function rowProblems(row: Record<string, unknown>, fields: Record<string, FieldShape>) {
  const problems: string[] = [];
  for (const [name, shape] of Object.entries(fields)) {
    if (!shape.kinds.every((k) => CHECKED_KINDS.has(k))) continue;
    if (!(name in row)) {
      problems.push(`${name}: declared, but the query does not return it`);
      continue;
    }
    const value = row[name];
    if (value === null) {
      if (!shape.nullable)
        problems.push(`${name}: null, but the row says ${shape.kinds.join(' | ')}`);
    } else if (!shape.kinds.includes(kindOfValue(value)))
      problems.push(
        `${name}: the driver gave a ${kindOfValue(value)}, the row says ${shape.kinds.join(' | ')}`,
      );
  }
  return problems;
}
