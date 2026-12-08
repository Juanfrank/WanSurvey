import { describe, expect, it } from 'vitest';
import { compareSchema, type DbColumn, type FileColumn } from './mssql/schema-file.js';

/** The comparison of schema.ts with the database (mssql/schema-file.test.ts), on made-up input. */

const col = (over: Partial<FileColumn> = {}): FileColumn => ({
  text: 'string',
  nullable: false,
  kinds: ['string'],
  insertOptional: false,
  ...over,
});
const dbCol = (table: string, column: string, over: Partial<DbColumn> = {}): DbColumn => ({
  table,
  column,
  type: 'nvarchar',
  nullable: false,
  json: false,
  filled: false,
  ...over,
});
const file = (tables: Record<string, Record<string, FileColumn>>) =>
  new Map(Object.entries(tables).map(([t, cols]) => [t, new Map(Object.entries(cols))]));

describe('compareSchema', () => {
  it('agrees when the file matches the database', () => {
    const result = compareSchema(file({ a: { id: col(), note: col({ nullable: true }) } }), [
      dbCol('a', 'id'),
      dbCol('a', 'note', { nullable: true }),
    ]);
    expect(result.mismatches).toEqual([]);
  });

  it('flags a column an insert may leave out that the database requires', () => {
    const f = file({ a: { at: col({ insertOptional: true, kinds: ['Date'], text: 'Date' }) } });
    const required = [dbCol('a', 'at', { type: 'datetimeoffset' })];
    expect(compareSchema(f, required).mismatches).toEqual([
      'a.at: an insert may leave it out (Date), but the database column is datetimeoffset NOT NULL with no default',
    ]);
    const defaulted = [dbCol('a', 'at', { type: 'datetimeoffset', filled: true })];
    expect(compareSchema(f, defaulted).mismatches).toEqual([]);
  });

  it('flags a table of the database the file leaves out, unless listed with a reason', () => {
    const f = file({ a: { id: col() } });
    const db = [dbCol('a', 'id'), dbCol('b', 'id'), dbCol('bi_x', 'id')];
    expect(compareSchema(f, db).mismatches).toEqual([
      'b: a table of the database not in the file',
      'bi_x: a table of the database not in the file',
    ]);
    expect(compareSchema(f, db, {}, { b: 'why', 'bi_*': 'why' }).mismatches).toEqual([]);
  });

  it('flags a stale entry of the undescribed list', () => {
    const f = file({ a: { id: col() } });
    expect(compareSchema(f, [dbCol('a', 'id')], {}, { a: 'why', gone: 'why' }).mismatches).toEqual([
      'a: listed as undescribed, but the file describes it',
      'gone: listed as undescribed, but no such table',
    ]);
  });
});
