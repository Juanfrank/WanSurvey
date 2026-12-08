import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DefaultQueryExecutor, type QueryResult } from 'kysely';
import { afterAll } from 'vitest';
import type { QueryShape } from '../sql-rows.js';
import { ROW_CHECK_DIR, rowProblems, SHAPES_FILE, type Observation } from './row-shapes.js';

/**
 * The run-time half of the raw-row check (setup file of the SQL Server tests). Every raw query
 * with a row type (`sql<Row>`) is matched, by the line that runs it, to its row as the compiler
 * reads it (sql-rows.ts, written by global-setup.ts); each value the driver returns must be of a
 * kind the row allows, null only where the row allows null, and present. A disagreement fails the
 * test file; what was seen goes to the summary global-setup.ts prints at the end.
 */

const shapes: QueryShape[] = (() => {
  try {
    return JSON.parse(readFileSync(SHAPES_FILE, 'utf8')) as QueryShape[];
  } catch {
    return [];
  }
})();

if (shapes.length) {
  const byFile = new Map<string, QueryShape[]>();
  for (const s of shapes) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s]);
  const seen = new Map<string, Observation>();

  /** The raw query a stack is running: the first frame inside one of the queries read. */
  const queryOf = (stack: string): QueryShape | undefined => {
    for (const m of stack.matchAll(/(\/[^\s():]+\.ts):(\d+):\d+/g)) {
      const [, file, line] = m;
      const n = Number(line);
      // The narrowest query around the line: a query kept in a variable spans the lines up to
      // its execution, which may hold another query.
      const found = byFile
        .get(file ?? '')
        ?.filter((s) => s.from <= n && n <= s.end)
        .sort((a, b) => a.end - a.from - (b.end - b.from))[0];
      if (found) return found;
    }
    return undefined;
  };

  const original = DefaultQueryExecutor.prototype.executeQuery;
  const watched = async function (
    this: DefaultQueryExecutor,
    ...args: Parameters<DefaultQueryExecutor['executeQuery']>
  ): Promise<QueryResult<unknown>> {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 50;
    const stack = new Error().stack ?? '';
    Error.stackTraceLimit = limit;
    const query = queryOf(stack);
    const res: QueryResult<unknown> = await original.apply(this, args);
    if (query) {
      const key = `${query.file}:${query.start}`;
      const o =
        seen.get(key) ??
        ({ query: key, runs: 0, valued: [], nulled: [], problems: [] } satisfies Observation);
      seen.set(key, o);
      o.runs++;
      for (const row of res.rows as Record<string, unknown>[]) {
        for (const p of rowProblems(row, query.fields))
          if (!o.problems.includes(p)) o.problems.push(p);
        for (const name of Object.keys(query.fields)) {
          const list = row[name] === null ? o.nulled : row[name] === undefined ? null : o.valued;
          if (list && !list.includes(name)) list.push(name);
        }
      }
    }
    return res;
  };
  // The executor's method is generic in the row; the wrapper hands back the same result.
  DefaultQueryExecutor.prototype.executeQuery = watched as DefaultQueryExecutor['executeQuery'];

  afterAll(() => {
    DefaultQueryExecutor.prototype.executeQuery = original;
    mkdirSync(ROW_CHECK_DIR, { recursive: true });
    writeFileSync(
      join(ROW_CHECK_DIR, `seen-${randomUUID()}.json`),
      JSON.stringify([...seen.values()]),
    );
    const problems = [...seen.values()].flatMap((o) => o.problems.map((p) => `${o.query} ${p}`));
    if (problems.length)
      throw new Error(
        `Raw rows that disagree with what the driver returned:\n  ${problems.join('\n  ')}`,
      );
  });
}
