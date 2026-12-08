import { type Block, type Section, must } from '@wansurvey/schema';
import { type CompiledNode, type Model, nodeExpressions } from '../model.js';
import { hasPipes, parseTemplate, templateExpressions } from '../piping.js';
import { own } from '../values.js';
import type { Diagnostic } from './types.js';
import { nodeAt } from './shared.js';
import { collectExprRefs, nodeTexts } from './texts.js';

// --- item order (rotation and randomisation) ----------------------------------

/** Variables a node reads, in its expressions and in its texts' insertions. */
export function nodeReads(model: Model, node: CompiledNode): string[] {
  const refs = new Set<string>();
  for (const { expr } of nodeExpressions(node)) for (const r of expr.refs) refs.add(r);
  for (const { text } of nodeTexts(model, node))
    for (const src of Object.values(text)) {
      if (!hasPipes(src)) continue;
      try {
        for (const e of templateExpressions(parseTemplate(src))) collectExprRefs(e.node, refs);
      } catch {
        // a malformed insertion is reported as pipe_syntax
      }
    }
  return [...refs];
}

/**
 * Items of a section or block whose order changes per interview cannot depend on each other:
 * one may read an answer, or jump into a sibling, that has not been asked yet.
 */
export function checkItemOrders(model: Model, add: (d: Diagnostic) => void) {
  for (const c of model.nodes) {
    if (c.kind !== 'section' && c.kind !== 'block') continue;
    const order = (c.def as Section | Block).itemOrder;
    if (!order) continue;
    const childIds = c.children.map((i) => nodeAt(model, i).id);
    const fixed = new Set(order.fixed ?? []);
    for (const id of fixed)
      if (!childIds.includes(id))
        add({
          severity: 'error',
          code: 'unknown_order_item',
          message: `${c.id} keeps ${id} in place, but ${id} is not one of its items`,
          msg: { id: 'unknown_order_item', params: { name: c.id, item: id } },
          itemId: c.id,
          field: 'itemOrder',
        });
    if (childIds.filter((id) => !fixed.has(id)).length < 2)
      add({
        severity: 'warning',
        code: 'order_nothing_to_move',
        message: `${c.id} changes the order of its items, but fewer than two can move`,
        msg: { id: 'order_nothing_to_move', params: { name: c.id } },
        itemId: c.id,
        field: 'itemOrder',
      });
    /** The child of the container that holds node `i`, if any. */
    const childOf = (i: number) =>
      c.children.find((k) => i >= k && i <= nodeAt(model, k).end) ?? null;
    const isFixed = (k: number) => fixed.has(nodeAt(model, k).id);
    /** Fixed children with only fixed children before them: shown first, in every order. */
    const leading = new Set<number>();
    for (const k of c.children) {
      if (!isFixed(k)) break;
      leading.add(k);
    }
    /** Fixed children keep their place: `a` always comes before `b`. */
    const keptBefore = (a: number, b: number) =>
      a < b && isFixed(a) && (isFixed(b) || leading.has(a));
    for (let i = c.index + 1; i <= c.end; i++) {
      const node = nodeAt(model, i);
      const from = must(childOf(i), `the child of ${c.id} holding ${node.id}`);
      for (const ref of nodeReads(model, node)) {
        const v = own(model.vars, ref);
        if (!v || v.node <= c.index || v.node > c.end) continue;
        const other = childOf(v.node);
        if (other === null || other === from || keptBefore(other, from)) continue;
        add({
          severity: 'error',
          code: 'order_dependency',
          message: `${node.id} reads ${ref}, which may be asked after it because ${c.id} changes the order of its items`,
          msg: { id: 'order_dependency', params: { name: node.id, ref, container: c.id } },
          itemId: node.id,
        });
      }
    }
    // A skip may leave a moving item (what follows in the order shown is skipped), but not
    // land on or inside another one: what it passes over would depend on the order.
    for (const node of model.nodes) {
      node.skips.forEach((skip, k) => {
        if (typeof skip.target !== 'number') return;
        const to = childOf(skip.target);
        const from = childOf(node.index);
        if (to === null || to === from) return;
        // What comes before a leading fixed item is the same in every order.
        if (leading.has(to) && (from === null || leading.has(from))) return;
        add({
          severity: 'error',
          code: 'order_skip',
          message: `Skip to ${skip.to} lands inside ${c.id}, whose items change order`,
          msg: { id: 'order_skip', params: { target: skip.to, container: c.id } },
          itemId: node.id,
          field: `skips[${k}]`,
        });
      });
    }
  }
}
