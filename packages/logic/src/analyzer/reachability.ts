import { must } from '@wansurvey/schema';
import { SKIP_END, SKIP_END_ROW } from '@wansurvey/schema/constants';
import type { Node } from '../ast.js';
import { walkAst } from '../astWalk.js';
import { type Scope, evaluate } from '../evaluator.js';
import { type CompiledExpr, type Model, isAncestor } from '../model.js';
import { own, truthy } from '../values.js';
import { byCode } from '../compare.js';
import type { Diagnostic } from './types.js';
import { nodeAt } from './shared.js';

// --- unreachable items -------------------------------------------------------

export const NO_SCOPE: Scope = {
  get: () => undefined,
  namespace: () => undefined,
  rowIndex: () => null,
  rowScope: () => null,
  label: () => null,
  mode: null,
  today: '1970-01-01',
};

export function hasDynamicParts(node: Node): boolean {
  let dynamic = false;
  walkAst(node, (n) => {
    if (dynamic) return false;
    if (n.type === 'var' || n.type === 'member' || n.type === 'index') dynamic = true;
    else if (n.type === 'call' && n.name === 'today') dynamic = true;
    return !dynamic;
  });
  return dynamic;
}

/** Constant-folds an expression; returns undefined when it depends on answers or context. */
export function constantTruth(expr: CompiledExpr | undefined): boolean | undefined {
  if (!expr?.ast || hasDynamicParts(expr.ast)) return undefined;
  return truthy(evaluate(expr.ast, NO_SCOPE));
}

export function checkUnreachable(model: Model, add: (d: Diagnostic) => void) {
  const unreachable = new Set<number>();
  const markRange = (from: number, toExclusive: number, chain: string) => {
    for (let i = from; i < toExclusive; i++) {
      const nodeChain = nodeAt(model, i).rosterChain.join('.');
      if (nodeChain === chain || nodeChain.startsWith(chain + '.') || chain === '') {
        unreachable.add(i);
      }
    }
  };
  for (const node of model.nodes) {
    if (constantTruth(node.showIf) === false) {
      for (let i = node.index; i <= node.end; i++) unreachable.add(i);
    }
    const chain = node.rosterChain.join('.');
    const scopeEnd = (() => {
      if (node.rosterChain.length === 0) return model.nodes.length;
      // end of the innermost enclosing roster
      let p = node.parent;
      while (p !== null && nodeAt(model, p).kind !== 'roster') p = nodeAt(model, p).parent;
      return p === null ? model.nodes.length : nodeAt(model, p).end + 1;
    })();
    for (const e of node.endIf) {
      if (constantTruth(e.expr) === true) markRange(node.end + 1, model.nodes.length, '');
    }
    for (const s of node.skips) {
      if (constantTruth(s.expr) !== true || s.target === null) continue;
      if (s.target === SKIP_END) markRange(node.end + 1, model.nodes.length, '');
      else if (s.target === SKIP_END_ROW) markRange(node.end + 1, scopeEnd, chain);
      else {
        for (let i = node.end + 1; i < s.target; i++) {
          if (!isAncestor(model.nodes, i, s.target)) unreachable.add(i);
        }
      }
      break;
    }
  }
  // Report only the topmost unreachable node of each subtree.
  for (const i of [...unreachable].sort((a, b) => a - b)) {
    const n = nodeAt(model, i);
    if (n.parent !== null && unreachable.has(n.parent)) continue;
    add({
      severity: 'error',
      code: 'unreachable',
      message: `${n.id} can never be reached`,
      msg: { id: 'unreachable', params: { name: n.id } },
      itemId: n.id,
    });
  }
}

export function checkComputedCycles(model: Model, add: (d: Diagnostic) => void) {
  const computed = model.nodes.filter((n) => n.kind === 'computed');
  const edges = new Map<string, string[]>();
  for (const c of computed) {
    edges.set(
      must(c.name, 'the name of a computed node'),
      (c.formula?.refs ?? []).filter((r) => own(model.vars, r)?.kind === 'computed'),
    );
  }
  const state = new Map<string, 1 | 2>();
  const reported = new Set<string>();
  const dfs = (name: string, stack: string[]) => {
    state.set(name, 1);
    for (const dep of edges.get(name) ?? []) {
      if (dep === name) continue; // self-reference reported as computed_cycle by forward-ref check
      if (state.get(dep) === 1) {
        const cycle = [...stack.slice(stack.indexOf(dep)), dep];
        const key = [...cycle].sort(byCode).join(',');
        if (!reported.has(key)) {
          reported.add(key);
          add({
            severity: 'error',
            code: 'computed_cycle',
            message: `Computed variables form a cycle: ${cycle.join(' → ')}`,
            msg: { id: 'computed_cycle', params: { cycle: cycle.join(' → ') } },
            itemId: nodeAt(model, must(own(model.vars, dep), `variable ${dep}`).node).id,
          });
        }
      } else if (!state.has(dep)) dfs(dep, [...stack, dep]);
    }
    state.set(name, 2);
  };
  for (const c of computed) {
    const name = must(c.name, 'the name of a computed node');
    if (!state.has(name)) dfs(name, [name]);
  }
}
