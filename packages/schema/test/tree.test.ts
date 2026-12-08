import { describe, expect, it } from 'vitest';
import { flattenItems, questionsIn, walkItems, type ContainerItem } from '../src/index.js';

const text = (s: string) => ({ en: s });
const q = (id: string): ContainerItem => ({
  kind: 'question',
  id,
  name: id,
  type: 'text',
  text: text(id),
});
const st = (id: string): ContainerItem => ({ kind: 'static', id, text: text(id) });
const computed = (id: string): ContainerItem =>
  ({ kind: 'computed', id, name: id, formula: '1', valueType: 'number' }) as ContainerItem;
const pb = (id: string): ContainerItem => ({ kind: 'pagebreak', id });
const block = (id: string, items: ContainerItem[]): ContainerItem => ({
  kind: 'block',
  id,
  items,
});
const roster = (id: string, items: ContainerItem[]): ContainerItem => ({
  kind: 'roster',
  id,
  name: id,
  count: { type: 'fixed', n: 2 },
  items,
});

const tree = {
  sections: [
    { id: 's1', items: [q('a'), block('b1', [st('t'), roster('r', [q('c'), computed('x')])])] },
    { id: 's2', items: [pb('p'), block('b2', [q('d')])] },
  ],
};

const ids = (items: { id: string }[]) => items.map((i) => i.id);

describe('walkItems', () => {
  it('visits every kind of item, containers before their contents, in order', () => {
    expect(ids(flattenItems(tree))).toEqual(['a', 'b1', 't', 'r', 'c', 'x', 'p', 'b2', 'd']);
    expect(new Set(flattenItems(tree).map((i) => i.kind))).toEqual(
      new Set(['question', 'static', 'computed', 'pagebreak', 'block', 'roster']),
    );
  });

  it('accepts a list, a section or a container as the root', () => {
    const section = tree.sections[0];
    if (!section) throw new Error('fixture');
    expect(ids(flattenItems(section))).toEqual(['a', 'b1', 't', 'r', 'c', 'x']);
    expect(ids(flattenItems(section.items))).toEqual(['a', 'b1', 't', 'r', 'c', 'x']);
    expect(ids(flattenItems({ items: [block('z', [q('y')])] }))).toEqual(['z', 'y']);
    expect(flattenItems({})).toEqual([]);
  });

  it('tells the parent and the depth', () => {
    const seen: Record<string, [string | null, number]> = {};
    walkItems<{ id: string }>(tree, (item, { parent, depth }) => {
      seen[item.id] = [parent?.id ?? null, depth];
    });
    expect(seen['a']).toEqual([null, 0]);
    expect(seen['t']).toEqual(['b1', 1]);
    expect(seen['c']).toEqual(['r', 2]);
    expect(seen['d']).toEqual(['b2', 1]);
  });

  it('skips the children of an item when visit returns false', () => {
    const seen: string[] = [];
    walkItems(tree, (item) => {
      seen.push(item.id);
      return item.kind === 'roster' ? false : undefined;
    });
    expect(seen).toEqual(['a', 'b1', 't', 'r', 'p', 'b2', 'd']);
  });

  it('stops the whole walk when visit returns stop', () => {
    const seen: string[] = [];
    const stopped = walkItems(tree, (item) => {
      seen.push(item.id);
      if (item.id === 'c') return 'stop';
    });
    expect(stopped).toBe(true);
    expect(seen).toEqual(['a', 'b1', 't', 'r', 'c']);
    expect(walkItems(tree, () => {})).toBe(false);
  });
});

describe('questionsIn', () => {
  it('lists the questions, also inside blocks and rosters', () => {
    expect(ids(questionsIn(tree))).toEqual(['a', 'c', 'd']);
  });
});
