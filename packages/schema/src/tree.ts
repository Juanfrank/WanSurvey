import type { ContainerItem, Question } from './questionnaire.js';

/** Where an item sits: the container that holds it and how deep (0 = directly in a section). */
export interface ItemContext<T> {
  parent: T | null;
  depth: number;
}

/**
 * What a walk starts from: a list of items, a section (or block or roster) with `items`, or a
 * questionnaire (or anything) with `sections`. Also accepts the loose shapes stored as JSON.
 */
export type ItemsRoot =
  | readonly unknown[]
  | { sections?: readonly { items?: readonly unknown[] }[] }
  | { items?: readonly unknown[] };

/** `visit` returns `false` to skip the children of an item, or `'stop'` to end the whole walk. */
export type ItemVisitor<T> = (item: T, ctx: ItemContext<T>) => boolean | 'stop' | void;

function rootLists(root: ItemsRoot): readonly (readonly unknown[])[] {
  if (Array.isArray(root)) return [root];
  const r = root as { sections?: unknown; items?: unknown };
  if (Array.isArray(r.sections))
    return (r.sections as { items?: readonly unknown[] }[]).map((s): readonly unknown[] =>
      Array.isArray(s.items) ? (s.items as readonly unknown[]) : [],
    );
  return Array.isArray(r.items) ? [r.items] : [];
}

/**
 * Visits every item of a questionnaire tree before the items inside it, in questionnaire order.
 * Any item with an `items` list is a container (blocks and rosters today), so a new container
 * kind is walked without a change here. Returns whether the walk was stopped.
 */
export function walkItems<T = ContainerItem>(root: ItemsRoot, visit: ItemVisitor<T>): boolean {
  const go = (items: readonly unknown[], parent: T | null, depth: number): boolean => {
    for (const raw of items) {
      const item = raw as T & { items?: unknown };
      const r = visit(item, { parent, depth });
      if (r === 'stop') return true;
      if (r !== false && Array.isArray(item.items) && go(item.items, item, depth + 1)) return true;
    }
    return false;
  };
  for (const list of rootLists(root)) if (go(list, null, 0)) return true;
  return false;
}

/** Every item of the tree in questionnaire order, containers before their contents. */
export function flattenItems(root: ItemsRoot): ContainerItem[] {
  const out: ContainerItem[] = [];
  walkItems(root, (item) => {
    out.push(item);
  });
  return out;
}

/** Every question of the tree, in questionnaire order (also those in blocks and rosters). */
export function questionsIn(root: ItemsRoot): Question[] {
  return flattenItems(root).filter((i): i is Question => i.kind === 'question');
}
