import ts from 'typescript';
import { kindOfSqlType } from './mssql/schema-file.js';

/**
 * Reads every raw `sql<Row>` query of the API with the TypeScript compiler and checks each field
 * of `Row` named like a column of a table the query reads against what `schema.ts` says of that
 * column (sql-rows.test.ts). `schema.ts` is itself checked against the database
 * (mssql/schema-file.test.ts), so a field that passes here is what the driver returns.
 */

export interface RowField {
  /** `file:line` of the query. */
  where: string;
  field: string;
  /** The tables of MssqlSchema the query names (FROM, JOIN, INTO, UPDATE, MERGE). */
  tables: string[];
  problem: string;
}

/** What a field of a row type says the driver returns. */
export interface FieldShape {
  /** string, number, boolean, Date or Buffer; anything else is not checked at run time. */
  kinds: string[];
  nullable: boolean;
  /** Compared without a database (a column of schema.ts, or a type the SQL states). */
  static?: boolean;
}

/** A raw query: where it is (lines of the whole expression, up to `.execute(…)`) and its row. */
export interface QueryShape {
  file: string;
  /** The line of the `sql` tag (the query's name in reports). */
  start: number;
  /** The first line of the whole expression (`await this.read(sql<…>…)` starts above the tag). */
  from: number;
  end: number;
  fields: Record<string, FieldShape>;
}

export interface SqlRowsReport {
  /** Raw queries with a row type. */
  queries: number;
  /** Raw expressions with a single value's type (`sql<Date>\`SYSDATETIMEOFFSET()\``), not rows. */
  scalars: number;
  /**
   * Raw expressions selected as a column of a builder query (`sql<number>\`COUNT(*)\`.as('n')`):
   * the only single values whose type reaches a result row. Writes (`.set`, `.values`) are
   * checked by the compiler against schema.ts; conditions are never read back.
   */
  selected: number;
  /** Fields compared with a column of schema.ts. */
  checked: number;
  /** Computed fields whose type the SQL states (COUNT, COUNT_BIG, CAST, CONVERT), compared. */
  inferred: number;
  /** Fields with no column of that name and no stated type (other expressions, procedures). */
  computed: number;
  problems: RowField[];
  /** The fields not compared, as `file:line field`, for a look. */
  unchecked: string[];
  /** Every raw query with a row type, for the run-time check (mssql/row-check.ts). */
  shapes: QueryShape[];
}

const kindOf = (checker: ts.TypeChecker, t: ts.Type): string => {
  if (t.flags & ts.TypeFlags.StringLike) return 'string';
  if (t.flags & ts.TypeFlags.NumberLike) return 'number';
  if (t.flags & ts.TypeFlags.BooleanLike) return 'boolean';
  const name = t.getSymbol()?.getName();
  if (name === 'Date' || name === 'Buffer') return name;
  return checker.typeToString(t);
};

/** Kind set and nullability of a type, reading the select side of Kysely's ColumnType. */
function describe(checker: ts.TypeChecker, t: ts.Type) {
  const parts = (t.isUnion() ? t.types : [t]).flatMap((part) => {
    const select = part.getProperty('__select__');
    if (!select) return [part];
    const s = checker.getTypeOfSymbol(select);
    return s.isUnion() ? s.types : [s];
  });
  const nonNull = parts.filter((p) => !(p.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
  return {
    kinds: new Set(nonNull.map((p) => kindOf(checker, p))),
    nullable: nonNull.length < parts.length,
    text: parts.map((p) => checker.typeToString(p)).join(' | '),
  };
}

const TABLE_REF =
  /\b(?:FROM|JOIN|INTO|UPDATE|MERGE(?:\s+INTO)?|APPLY)\s+(?:dbo\.)?\[?([A-Za-z_][A-Za-z0-9_]*)\]?/gi;

/**
 * The SQL of a template, with the text of what it embeds where that is SQL too: nested `sql`
 * fragments and constants made with `sql.raw('…')`.
 */
function sqlText(checker: ts.TypeChecker, template: ts.TemplateLiteral): string {
  if (ts.isNoSubstitutionTemplateLiteral(template)) return template.text;
  const embedded = (expr: ts.Expression): string => {
    const found: string[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isTaggedTemplateExpression(n)) {
        found.push(sqlText(checker, n.template));
        return;
      }
      if (ts.isIdentifier(n)) {
        const decl = checker.getSymbolAtLocation(n)?.valueDeclaration;
        const init = decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
        if (
          init &&
          ts.isCallExpression(init) &&
          ts.isPropertyAccessExpression(init.expression) &&
          init.expression.name.text === 'raw'
        ) {
          const [literal] = init.arguments;
          if (literal && ts.isStringLiteralLike(literal)) found.push(literal.text);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(expr);
    return found.join(' ');
  };
  return [
    template.head.text,
    ...template.templateSpans.map((s) => `${embedded(s.expression)} ? ${s.literal.text}`),
  ].join(' ');
}

/**
 * The kind of `<expression> AS field` when the expression states it: COUNT gives an int, COUNT_BIG
 * a bigint (a string from the driver), CAST and CONVERT their target type.
 */
export function statedKind(text: string, field: string): string | null {
  const as = new RegExp(`\\)\\s+AS\\s+\\[?${field}\\]?(?![\\w])`, 'gi');
  for (const m of text.matchAll(as)) {
    // Walk back from the closing parenthesis to its opening one.
    let depth = 0;
    let i = m.index;
    for (; i >= 0; i--) {
      const c = text[i];
      if (c === ')') depth++;
      else if (c === '(' && --depth === 0) break;
    }
    if (i < 0) continue;
    const fn = /([A-Za-z_]+)\s*$/.exec(text.slice(0, i))?.[1]?.toUpperCase();
    const inner = text.slice(i + 1, m.index);
    if (fn === 'COUNT') return 'number';
    if (fn === 'COUNT_BIG') return 'string';
    const target =
      fn === 'CAST'
        ? /\bAS\s+(\w+)[^()]*(?:\([^()]*\))?\s*$/i.exec(inner)?.[1]
        : fn === 'TRY_CAST'
          ? /\bAS\s+(\w+)[^()]*(?:\([^()]*\))?\s*$/i.exec(inner)?.[1]
          : fn === 'CONVERT' || fn === 'TRY_CONVERT'
            ? /^\s*(\w+)/.exec(inner)?.[1]
            : undefined;
    if (target) return kindOfSqlType(target.toLowerCase());
    return null;
  }
  return null;
}

/** The field's declaration carries a comment (the reason a row narrows a nullable column). */
function explained(prop: ts.Symbol): boolean {
  const decl = prop.declarations?.[0];
  if (!decl) return false;
  const source = decl.getSourceFile().text;
  return (ts.getLeadingCommentRanges(source, decl.getFullStart()) ?? []).length > 0;
}

export function checkSqlRows(tsconfig: string, schemaFile: string): SqlRowsReport {
  const config = ts.getParsedCommandLineOfConfigFile(
    tsconfig,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      },
    },
  );
  if (!config) throw new Error(`Cannot read ${tsconfig}`);
  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const schemaSource = program.getSourceFile(schemaFile);
  const root = schemaSource?.statements.find(
    (s): s is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(s) && s.name.text === 'MssqlSchema',
  );
  if (!root) throw new Error(`No MssqlSchema in ${schemaFile}`);
  const schema = new Map<string, Map<string, ts.Type>>();
  for (const table of checker.getTypeAtLocation(root).getProperties()) {
    const cols = new Map<string, ts.Type>();
    for (const c of checker.getTypeOfSymbol(table).getProperties())
      cols.set(c.getName(), checker.getTypeOfSymbol(c));
    schema.set(table.getName(), cols);
  }

  const report: SqlRowsReport = {
    queries: 0,
    scalars: 0,
    selected: 0,
    checked: 0,
    inferred: 0,
    computed: 0,
    problems: [],
    unchecked: [],
    shapes: [],
  };
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile || !file.fileName.includes('/src/')) continue;
    // Builder queries selecting raw expressions, by the statement that holds them.
    const builderShapes = new Map<ts.Node, QueryShape>();
    const visit = (node: ts.Node): void => {
      selectedRaw(node);
      if (
        ts.isTaggedTemplateExpression(node) &&
        node.typeArguments?.length === 1 &&
        ts.isIdentifier(node.tag) &&
        /^k?sql$/.test(node.tag.text)
      ) {
        const [arg] = node.typeArguments;
        const row = arg ? checker.getTypeFromTypeNode(arg) : undefined;
        const isRow =
          row &&
          (row.isIntersection() || row.flags & ts.TypeFlags.Object) &&
          !['Date', 'Buffer'].includes(row.getSymbol()?.getName() ?? '');
        if (!isRow) {
          report.scalars++;
          ts.forEachChild(node, visit);
          return;
        }
        report.queries++;
        // The whole expression the query is executed in: `await sql<…>\`…\`.execute(tx)`.
        let outer: ts.Node = node;
        while (
          ts.isPropertyAccessExpression(outer.parent) ||
          ts.isCallExpression(outer.parent) ||
          ts.isAwaitExpression(outer.parent) ||
          ts.isParenthesizedExpression(outer.parent) ||
          ts.isAsExpression(outer.parent)
        )
          outer = outer.parent;
        // A query kept in a variable runs where the variable is executed: `q.execute(tx)`.
        let end = file.getLineAndCharacterOfPosition(outer.getEnd()).line + 1;
        const decl = outer.parent;
        if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name)) {
          const symbol = checker.getSymbolAtLocation(decl.name);
          const scope = ts.findAncestor(decl, ts.isFunctionLike) ?? file;
          const uses = (n: ts.Node): void => {
            if (
              ts.isIdentifier(n) &&
              checker.getSymbolAtLocation(n) === symbol &&
              ts.isPropertyAccessExpression(n.parent) &&
              n.parent.name.text === 'execute'
            )
              end = Math.max(end, file.getLineAndCharacterOfPosition(n.getEnd()).line + 1);
            ts.forEachChild(n, uses);
          };
          uses(scope);
        }
        const fields: Record<string, FieldShape> = {};
        for (const prop of row.getProperties()) {
          const d = describe(checker, checker.getTypeOfSymbol(prop));
          fields[prop.getName()] = { kinds: [...d.kinds].sort(), nullable: d.nullable };
        }
        report.shapes.push({
          file: file.fileName,
          start: file.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          from: file.getLineAndCharacterOfPosition(outer.getStart()).line + 1,
          end,
          fields,
        });
        const text = sqlText(checker, node.template);
        const tables = [...new Set([...text.matchAll(TABLE_REF)].map((m) => m[1] ?? ''))].filter(
          (t) => schema.has(t),
        );
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        const where = `${file.fileName.replace(/^.*\/apps\/api\//, '')}:${line + 1}`;
        for (const prop of row.getProperties()) {
          const field = prop.getName();
          const candidates = tables.flatMap((t) => {
            const c = schema.get(t)?.get(field);
            return c ? [{ table: t, type: c }] : [];
          });
          // An expression given the column's own name (`CONVERT(…) AS day`) is computed.
          const aliased = new RegExp(`\\bAS\\s+\\[?${field}\\]?(?![\\w])`, 'i').test(text);
          // `[t.]column AS field`: the field is that column, under another name.
          const source = aliased
            ? new RegExp(
                `(?:^|[\\s,(])(?:\\w+\\.)?\\[?(\\w+)\\]?\\s+AS\\s+\\[?${field}\\]?(?![\\w])`,
                'i',
              ).exec(text)?.[1]
            : undefined;
          const renamed = source
            ? tables.flatMap((t) => {
                const c = schema.get(t)?.get(source);
                return c ? [{ table: t, type: c }] : [];
              })
            : [];
          if (renamed.length) candidates.splice(0, candidates.length, ...renamed);
          else if (aliased) {
            const stated = statedKind(text, field);
            if (stated) {
              report.inferred++;
              const shape = fields[field];
              if (shape) shape.static = true;
              const mine = describe(checker, checker.getTypeOfSymbol(prop));
              if (mine.kinds.size !== 1 || !mine.kinds.has(stated))
                report.problems.push({
                  where,
                  field,
                  tables,
                  problem: `the row says ${mine.text}; the SQL gives ${stated}`,
                });
              continue;
            }
          }
          if (!candidates.length || (aliased && !renamed.length)) {
            report.computed++;
            report.unchecked.push(`${where} ${field}${tables.length ? '' : ' (no table)'}`);
            continue;
          }
          report.checked++;
          const shape = fields[field];
          if (shape) shape.static = true;
          const mine = describe(checker, checker.getTypeOfSymbol(prop));
          // The query drops the nulls, or the row says why the value cannot be null.
          const notNull =
            new RegExp(`(?:^|[^\\w])${source ?? field}\\]?\\s+IS\\s+NOT\\s+NULL`, 'i').test(text) ||
            explained(prop);
          const fits = candidates.some(({ type }) => {
            const col = describe(checker, type);
            const sameKinds =
              mine.kinds.size === col.kinds.size && [...mine.kinds].every((k) => col.kinds.has(k));
            // A wider row (nullable where the column is not) is safe; a narrower one is not.
            return sameKinds && (mine.nullable || !col.nullable || notNull);
          });
          if (!fits)
            report.problems.push({
              where,
              field,
              tables,
              problem: `the row says ${mine.text}; schema.ts says ${candidates
                .map(
                  ({ table, type }) =>
                    `${table}.${source ?? field}: ${describe(checker, type).text}`,
                )
                .join(', ')}`,
            });
        }
      }
      ts.forEachChild(node, visit);
    };
    /** `<raw builder>.as('alias')`: a column of the query, of the builder's type. */
    const selectedRaw = (node: ts.Node) => {
      if (
        !ts.isCallExpression(node) ||
        !ts.isPropertyAccessExpression(node.expression) ||
        node.expression.name.text !== 'as'
      )
        return;
      const [alias] = node.arguments;
      if (!alias || !ts.isStringLiteralLike(alias)) return;
      const object = node.expression.expression;
      const type = checker.getTypeAtLocation(object);
      if (type.getSymbol()?.getName() !== 'RawBuilder') return;
      const [value] = checker.getTypeArguments(type as ts.TypeReference);
      if (!value) return;
      const statement = ts.findAncestor(
        node,
        (n) => ts.isExpressionStatement(n) || ts.isVariableStatement(n) || ts.isReturnStatement(n),
      );
      if (!statement) return;
      report.selected++;
      const d = describe(checker, value);
      const field: FieldShape = { kinds: [...d.kinds].sort(), nullable: d.nullable };
      // A raw template written in place may state its type (COUNT, CAST…): compare it here too.
      if (ts.isTaggedTemplateExpression(object)) {
        const stated = statedKind(
          `${sqlText(checker, object.template).trim()} AS ${alias.text}`,
          alias.text,
        );
        if (stated) {
          field.static = true;
          report.inferred++;
          if (d.kinds.size !== 1 || !d.kinds.has(stated)) {
            const { line } = file.getLineAndCharacterOfPosition(node.getStart());
            report.problems.push({
              where: `${file.fileName.replace(/^.*\/apps\/api\//, '')}:${line + 1}`,
              field: alias.text,
              tables: [],
              problem: `the expression says ${d.text}; the SQL gives ${stated}`,
            });
          }
        }
      }
      let shape = builderShapes.get(statement);
      if (!shape) {
        // A query kept in a variable (`let q = tx.selectFrom(…)`) runs where it is last used.
        let end = file.getLineAndCharacterOfPosition(statement.getEnd()).line + 1;
        const declared = ts.isVariableStatement(statement)
          ? statement.declarationList.declarations[0]?.name
          : undefined;
        if (declared && ts.isIdentifier(declared)) {
          const symbol = checker.getSymbolAtLocation(declared);
          const scope = ts.findAncestor(statement, ts.isFunctionLike) ?? file;
          const uses = (n: ts.Node): void => {
            if (ts.isIdentifier(n) && n !== declared && checker.getSymbolAtLocation(n) === symbol)
              end = Math.max(end, file.getLineAndCharacterOfPosition(n.getEnd()).line + 1);
            ts.forEachChild(n, uses);
          };
          uses(scope);
        }
        shape = {
          file: file.fileName,
          start: file.getLineAndCharacterOfPosition(statement.getStart()).line + 1,
          from: file.getLineAndCharacterOfPosition(statement.getStart()).line + 1,
          end,
          fields: {},
        };
        builderShapes.set(statement, shape);
      }
      shape.fields[alias.text] = field;
    };
    visit(file);
    report.shapes.push(...builderShapes.values());
  }
  return report;
}
