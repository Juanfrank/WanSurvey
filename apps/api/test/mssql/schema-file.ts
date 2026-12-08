import ts from 'typescript';

/**
 * What `src/db/mssql/schema.ts` says of each column, read with the TypeScript compiler, and its
 * comparison with the columns of the migrated database (schema-file.test.ts).
 */

/** How a column comes back from the driver, coarsely. `json` is text the file calls JSON (`JsonText`, `JsonGiven`). */
export type Kind = 'string' | 'number' | 'boolean' | 'Date' | 'Buffer' | 'json';

export interface FileColumn {
  /** The type as read (Kysely's select type), for messages. */
  text: string;
  nullable: boolean;
  /** The distinct kinds of the non-null part of the read type; anything else by its name. */
  kinds: string[];
  /** An insert through Kysely may leave the column out (Generated, Instant, or nullable). */
  insertOptional: boolean;
}

export interface DbColumn {
  table: string;
  column: string;
  /** The system type's name (nvarchar, datetimeoffset…). */
  type: string;
  nullable: boolean;
  /** A CHECK constraint on the table calls ISJSON on the column. */
  json: boolean;
  /** The database fills the column when an insert leaves it out: a default, identity or computed. */
  filled: boolean;
}

/** The tables of `MssqlSchema` in the file, and their columns. */
export function readSchemaFile(path: string): Map<string, Map<string, FileColumn>> {
  const program = ts.createProgram([path], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    types: ['node'],
  });
  const checker = program.getTypeChecker();
  const file = program.getSourceFile(path);
  if (!file) throw new Error(`Cannot read ${path}`);
  const errors = ts.getPreEmitDiagnostics(program, file);
  if (errors.length)
    throw new Error(ts.flattenDiagnosticMessageText(errors[0]?.messageText ?? '', '\n'));
  const root = file.statements.find(
    (s): s is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(s) && s.name.text === 'MssqlSchema',
  );
  if (!root) throw new Error(`No MssqlSchema in ${path}`);
  // The file's own alias for JSON text: a column of exactly that type is JSON.
  const jsonAlias = file.statements.find(
    (s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === 'JsonText',
  );
  const jsonGivenAlias = file.statements.find(
    (s): s is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(s) && s.name.text === 'JsonGiven',
  );
  const jsonTypes = [jsonAlias, jsonGivenAlias].flatMap((alias) =>
    alias ? [checker.getTypeAtLocation(alias.name)] : [],
  );

  /** Kysely's read type of a column: the select side of a ColumnType, union by union. */
  const selectParts = (t: ts.Type): ts.Type[] =>
    (t.isUnion() ? t.types : [t]).flatMap((part) => {
      const select = part.getProperty('__select__');
      if (!select) return [part];
      const s = checker.getTypeOfSymbol(select);
      return s.isUnion() ? s.types : [s];
    });
  /** Kysely's insert type: the insert side of a ColumnType, or the plain type. */
  const insertParts = (t: ts.Type): ts.Type[] =>
    (t.isUnion() ? t.types : [t]).flatMap((part) => {
      const insert = part.getProperty('__insert__');
      if (!insert) return [part];
      const i = checker.getTypeOfSymbol(insert);
      return i.isUnion() ? i.types : [i];
    });
  const kindOf = (t: ts.Type): string => {
    if (t.flags & ts.TypeFlags.StringLike) return 'string';
    if (t.flags & ts.TypeFlags.NumberLike) return 'number';
    if (t.flags & ts.TypeFlags.BooleanLike) return 'boolean';
    const name = t.getSymbol()?.getName();
    if (name === 'Date' || name === 'Buffer') return name;
    return checker.typeToString(t);
  };

  const tables = new Map<string, Map<string, FileColumn>>();
  for (const table of checker.getTypeAtLocation(root).getProperties()) {
    const columns = new Map<string, FileColumn>();
    for (const column of checker.getTypeOfSymbol(table).getProperties()) {
      const t = checker.getTypeOfSymbol(column);
      const parts = selectParts(t);
      const nonNull = parts.filter((p) => !(p.flags & ts.TypeFlags.Null));
      const kinds = jsonTypes.includes(t) ? ['json'] : [...new Set(nonNull.map(kindOf))].sort();
      columns.set(column.getName(), {
        text: parts.map((p) => checker.typeToString(p)).join(' | '),
        nullable: nonNull.length < parts.length,
        kinds,
        insertOptional: insertParts(t).some(
          (p) => (p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0,
        ),
      });
    }
    tables.set(table.getName(), columns);
  }
  return tables;
}

/** The kind the driver (tedious) returns for a SQL Server type; null for a type not mapped here. */
export function kindOfSqlType(type: string): Exclude<Kind, 'json'> | null {
  switch (type) {
    case 'nvarchar':
    case 'varchar':
    case 'nchar':
    case 'char':
    case 'uniqueidentifier':
    case 'bigint': // tedious returns a bigint as a string
      return 'string';
    case 'int':
    case 'smallint':
    case 'tinyint':
    case 'decimal':
    case 'numeric':
    case 'float':
    case 'real':
      return 'number';
    case 'bit':
      return 'boolean';
    case 'datetimeoffset':
    case 'datetime2':
    case 'datetime':
    case 'date':
      return 'Date';
    case 'varbinary':
    case 'binary':
      return 'Buffer';
    default:
      return null;
  }
}

export interface Comparison {
  /** Every disagreement, one line each, `table.column: …`. */
  mismatches: string[];
  /** Columns of described tables the file does not mention (information only). */
  unmentioned: string[];
}

/**
 * Compares the file with the database. `known` lists `table.column` disagreements accepted for
 * now (each with its reason); an entry that no longer disagrees is itself a mismatch.
 */
export function compareSchema(
  file: Map<string, Map<string, FileColumn>>,
  db: DbColumn[],
  known: Record<string, string> = {},
  /**
   * Database tables the file need not describe, and why: a name, or a prefix ending in `*`.
   * Any other table of the database missing from the file is a mismatch.
   */
  undescribed: Record<string, string> = {},
): Comparison {
  const dbTables = new Map<string, Map<string, DbColumn>>();
  for (const c of db) {
    let cols = dbTables.get(c.table);
    if (!cols) dbTables.set(c.table, (cols = new Map()));
    cols.set(c.column, c);
  }
  const found = new Map<string, string[]>();
  const add = (key: string, problem: string) =>
    found.set(key, [...(found.get(key) ?? []), problem]);

  for (const [table, columns] of file) {
    const actual = dbTables.get(table);
    if (!actual) {
      add(table, 'no such table in the database');
      continue;
    }
    for (const [name, col] of columns) {
      const key = `${table}.${name}`;
      const real = actual.get(name);
      if (!real) {
        add(key, 'no such column in the database');
        continue;
      }
      const sqlType = `${real.type} ${real.nullable ? 'NULL' : 'NOT NULL'}${real.json ? ' (ISJSON)' : ''}`;
      if (col.insertOptional && !real.nullable && !real.filled)
        add(
          key,
          `an insert may leave it out (${col.text}), but the database column is ${sqlType} with no default`,
        );
      if (col.nullable !== real.nullable)
        add(key, `the file reads ${col.text}, the database column is ${sqlType}`);
      const expected = kindOfSqlType(real.type);
      if (!expected) {
        add(key, `the SQL type ${real.type} is not mapped to a kind in this test`);
        continue;
      }
      const [kind, ...more] = col.kinds;
      if (more.length || !kind)
        add(key, `the file reads ${col.text}, the database gives ${expected} (${sqlType})`);
      else if (kind === 'json') {
        if (expected !== 'string' || !real.json)
          add(key, `the file says JSON text, the database column is ${sqlType} without ISJSON`);
      } else if (kind !== expected)
        add(key, `the file reads ${col.text}, the database gives ${expected} (${sqlType})`);
    }
  }

  const mismatches: string[] = [];
  for (const [key, problems] of found)
    if (!(key in known)) mismatches.push(...problems.map((p) => `${key}: ${p}`));
  for (const key of Object.keys(known))
    if (!found.has(key)) mismatches.push(`${key}: listed as a known exception, but it now agrees`);
  for (const name of Object.keys(undescribed)) {
    const matches = [...dbTables.keys()].filter((table) =>
      name.endsWith('*') ? table.startsWith(name.slice(0, -1)) : table === name,
    );
    if (!matches.length) mismatches.push(`${name}: listed as undescribed, but no such table`);
    else if (matches.some((table) => file.has(table)))
      mismatches.push(`${name}: listed as undescribed, but the file describes it`);
  }

  const excused = (table: string) =>
    Object.keys(undescribed).some((name) =>
      name.endsWith('*') ? table.startsWith(name.slice(0, -1)) : table === name,
    );
  const unmentioned: string[] = [];
  for (const [table, columns] of dbTables) {
    const described = file.get(table);
    if (!described) {
      if (!excused(table)) mismatches.push(`${table}: a table of the database not in the file`);
    } else
      for (const name of columns.keys())
        if (!described.has(name)) unmentioned.push(`${table}.${name}`);
  }
  return { mismatches: mismatches.sort(), unmentioned: unmentioned.sort() };
}
