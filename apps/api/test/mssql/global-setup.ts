import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { createMssqlDb } from '../../src/db/mssql/connection.js';
import { checkSqlRows } from '../sql-rows.js';
import { ROW_CHECK_DIR, SHAPES_FILE, type Observation } from './row-shapes.js';

const api = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

/**
 * The test database, made through `master` when the server does not have it yet; and the rows of
 * the raw queries for the run-time check (row-check.ts), whose summary the teardown prints.
 */
export default async function setup(): Promise<(() => void) | undefined> {
  const adminUrl = process.env.MSSQL_ADMIN_URL;
  if (!adminUrl || !process.env.MSSQL_URL) return undefined;
  const url = new URL(adminUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  url.pathname = '/master';
  const master = createMssqlDb<Record<string, never>>(url.toString(), { max: 1 });
  try {
    await sql
      .raw(
        `IF DB_ID(N'${name.replace(/'/g, "''")}') IS NULL CREATE DATABASE [${name.replace(/]/g, ']]')}]`,
      )
      .execute(master);
  } finally {
    await master.destroy();
  }

  rmSync(ROW_CHECK_DIR, { recursive: true, force: true });
  mkdirSync(ROW_CHECK_DIR, { recursive: true });
  const { shapes, uses } = checkSqlRows(api('tsconfig.json'), api('src/db/mssql/schema.ts'));
  writeFileSync(SHAPES_FILE, JSON.stringify(shapes));
  // Every typed raw expression of the API and what checks it (sql-rows.ts, UseKind).
  writeFileSync(join(ROW_CHECK_DIR, 'ledger.json'), JSON.stringify(uses, null, 2));
  return () => summarise(shapes.length);
}

/** How much of the raw rows the run saw, written next to the observations and printed. */
function summarise(queries: number): void {
  const merged = new Map<
    string,
    { valued: Set<string>; nulled: Set<string>; problems: string[] }
  >();
  for (const name of readdirSync(ROW_CHECK_DIR).filter((n) => n.startsWith('seen-'))) {
    const seen = JSON.parse(readFileSync(join(ROW_CHECK_DIR, name), 'utf8')) as Observation[];
    for (const o of seen) {
      const m = merged.get(o.query) ?? { valued: new Set(), nulled: new Set(), problems: [] };
      merged.set(o.query, m);
      o.valued.forEach((f) => m.valued.add(f));
      o.nulled.forEach((f) => m.nulled.add(f));
      m.problems.push(...o.problems);
    }
  }
  const shapes = JSON.parse(readFileSync(SHAPES_FILE, 'utf8')) as {
    file: string;
    start: number;
    fields: Record<string, { static?: boolean }>;
  }[];
  let fields = 0;
  let valued = 0;
  const unseen: string[] = [];
  // Fields with no proof: not compared without a database, and never seen with a value.
  const unproven: string[] = [];
  // Fields the driver returned only as null (present, and the row allows null).
  let onlyNull = 0;
  // Fields of queries that never returned a row: checked statically only.
  const neverReturned: string[] = [];
  for (const s of shapes) {
    const key = `${s.file}:${s.start}`;
    const m = merged.get(key);
    if (!m) unseen.push(key.replace(/^.*\/apps\/api\//, ''));
    for (const [f, shape] of Object.entries(s.fields)) {
      fields++;
      const where = `${key.replace(/^.*\/apps\/api\//, '')} ${f}`;
      if (m?.valued.has(f)) valued++;
      else if (m?.nulled.has(f)) onlyNull++;
      else neverReturned.push(where);
      if (!m?.valued.has(f) && !shape.static) unproven.push(where);
    }
  }
  const summary = {
    queries,
    queriesRun: merged.size,
    fields,
    fieldsSeenWithValue: valued,
    fieldsSeenOnlyNull: onlyNull,
    fieldsNeverReturned: neverReturned.sort(),
    problems: [...merged.values()].flatMap((m) => m.problems),
    notRun: unseen.sort(),
    unproven: unproven.sort(),
  };
  writeFileSync(join(ROW_CHECK_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
  console.info(
    `Raw rows checked against the driver: ${summary.queriesRun} of ${queries} queries run, ` +
      `${valued} of ${fields} fields seen with a value, ${onlyNull} only as null, ` +
      `${neverReturned.length} never returned, ${unproven.length} fields checked neither ` +
      `statically nor at run time, ${summary.problems.length} disagreements ` +
      `(${join(ROW_CHECK_DIR, 'summary.json')}).`,
  );
}
