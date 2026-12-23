/**
 * No button fails in silence: every `useMutation` / `useSaveMutation` of the web app says its error
 * somewhere. It passes with `setNote` or `onError` in its options, or when the file reads the
 * mutation's `.error` / `.isError`, or runs it with `mutateAsync` (whoever awaits it handles it).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const SRC = resolve(process.cwd(), 'src');

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => join(SRC, f));

/** The mutations of a source that never say why they failed, as `line name`. */
function silentMutations(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      /^use(Save)?Mutation$/.test(node.initializer.expression.getText())
    ) {
      const options = node.initializer.arguments[0];
      const said =
        !!options &&
        ts.isObjectLiteralExpression(options) &&
        options.properties.some((p) => /^(setNote|onError)$/.test(p.name?.getText() ?? ''));
      const id = node.name.text;
      const read = new RegExp(
        `\\b${id}\\.(error|isError|mutateAsync)\\b|mutateAsync[^}]*} = ${id}\\b`,
      );
      if (!said && !read.test(text))
        found.push(`${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${id}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

it('finds a mutation that fails in silence', () => {
  const call = (options: string) => `const save = useSaveMutation({ mutationFn: f${options} });`;
  expect(silentMutations('a.tsx', call(''))).toEqual(['1 save']);
  expect(silentMutations('a.tsx', call(', setNote'))).toEqual([]);
  expect(silentMutations('a.tsx', `${call('')} save.error;`)).toEqual([]);
});

it('every mutation of the application says its error', () => {
  const silent = files.flatMap((f) =>
    silentMutations(f, readFileSync(f, 'utf8')).map((m) => `${relative(SRC, f)}:${m}`),
  );
  expect(silent).toEqual([]);
});
