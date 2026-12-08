import type { Node } from './ast.js';

/** The direct sub-expressions of a node, in source order (none for a literal or a variable). */
export function childNodes(node: Node): Node[] {
  switch (node.type) {
    case 'member':
      return [node.object];
    case 'index':
      return [node.object, node.index];
    case 'call':
      return node.args;
    case 'unary':
      return [node.arg];
    case 'binary':
      return [node.left, node.right];
    case 'in':
      return [node.value, ...node.list];
    case 'between':
      return [node.value, node.low, node.high];
    default:
      return [];
  }
}

/**
 * Visits a syntax tree before its children, in source order. `visit` returning `false` skips the
 * children of that node (the walk goes on with its siblings).
 */
export function walkAst(
  node: Node,
  visit: (node: Node, parent: Node | null) => boolean | void,
): void {
  const go = (n: Node, parent: Node | null): void => {
    if (visit(n, parent) === false) return;
    for (const c of childNodes(n)) go(c, n);
  };
  go(node, null);
}

/**
 * Every variable name an expression mentions, namespaces and reserved words included
 * (`case.region` gives `case`), in order of first appearance.
 */
export function collectIdentifiers(node: Node): Set<string> {
  const out = new Set<string>();
  walkAst(node, (n) => {
    if (n.type === 'var') out.add(n.name);
  });
  return out;
}
