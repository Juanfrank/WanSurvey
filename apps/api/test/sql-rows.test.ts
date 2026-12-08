import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { rowProblems } from './mssql/row-shapes.js';
import { checkSqlRows, statedKind } from './sql-rows.js';

const api = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

describe('raw sql<Row> types', () => {
  it('agree with schema.ts wherever a field is a column or the SQL states its type', () => {
    const report = checkSqlRows(api('tsconfig.json'), api('src/db/mssql/schema.ts'));
    expect(report.problems.map((p) => `${p.where} ${p.field}: ${p.problem}`).join('\n')).toBe('');
    // Every typed raw expression is accounted for: a row checked here and at run time, a column
    // of a builder query (likewise), a value written (checked by the compiler against
    // schema.ts), a condition, or a part of a larger raw query.
    expect(
      report.uses.filter((u) => !u.kinds.length).map((u) => `${u.where} sql<${u.type}>`),
    ).toEqual([]);
    expect(report.uses.length).toBe(report.queries + report.scalars);
    // A guard against the check silently reading nothing.
    expect(report.queries).toBeGreaterThan(150);
    expect(report.checked).toBeGreaterThan(800);
    // Raw expressions selected as columns of builder queries (`sql<number>`COUNT(*)`.as('n')`).
    expect(report.selected).toBeGreaterThan(25);
  }, 120_000);
});

describe('statedKind', () => {
  it('reads the type an expression states', () => {
    expect(statedKind('SELECT COUNT(*) AS n FROM t', 'n')).toBe('number');
    expect(statedKind('SELECT COUNT_BIG(*) AS n FROM t', 'n')).toBe('string');
    expect(statedKind('SELECT CAST(CASE WHEN x THEN 1 ELSE 0 END AS bit) AS ok', 'ok')).toBe(
      'boolean',
    );
    expect(statedKind('SELECT CONVERT(varchar(10), d, 23) AS day', 'day')).toBe('string');
    expect(statedKind('SELECT SUM(x) AS total', 'total')).toBeNull();
  });
});

describe('rowProblems', () => {
  const fields = {
    id: { kinds: ['string'], nullable: false },
    at: { kinds: ['Date'], nullable: true },
  };
  it('accepts what the row allows', () => {
    expect(rowProblems({ id: 'x', at: null }, fields)).toEqual([]);
    expect(rowProblems({ id: 'x', at: new Date() }, fields)).toEqual([]);
  });
  it('flags a wrong kind, an unexpected null and a missing field', () => {
    expect(rowProblems({ id: null, at: '2026-01-01' }, fields)).toEqual([
      'id: null, but the row says string',
      'at: the driver gave a string, the row says Date',
    ]);
    expect(rowProblems({ id: 'x' }, fields)).toEqual([
      'at: declared, but the query does not return it',
    ]);
  });
});
