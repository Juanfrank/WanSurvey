import { describe, expect, it } from 'vitest';
import { parse } from '../src/parser.js';
import { childNodes, collectIdentifiers, walkAst } from '../src/astWalk.js';
import { matchesTextFormat } from '../src/textFormats.js';
import type { Node } from '../src/ast.js';

/** The node types met, in visiting order. */
const types = (src: string) => {
  const out: string[] = [];
  walkAst(parse(src), (n) => {
    out.push(n.type);
  });
  return out;
};

describe('walkAst', () => {
  it('visits every node type before its children, in source order', () => {
    expect(types('1')).toEqual(['num']);
    expect(types('"a"')).toEqual(['str']);
    expect(types('true')).toEqual(['bool']);
    expect(types('null')).toEqual(['null']);
    expect(types('A')).toEqual(['var']);
    expect(types('case.region')).toEqual(['member', 'var']);
    expect(types('H[A]')).toEqual(['index', 'var', 'var']);
    expect(types('f(A, 2)')).toEqual(['call', 'var', 'num']);
    expect(types('-A')).toEqual(['unary', 'var']);
    expect(types('not A')).toEqual(['unary', 'var']);
    expect(types('A + 1')).toEqual(['binary', 'var', 'num']);
    expect(types('A in (1, B)')).toEqual(['in', 'var', 'num', 'var']);
    expect(types('A between B and 3')).toEqual(['between', 'var', 'var', 'num']);
  });

  it('gives the parent, and null for the root', () => {
    const pairs: [string, string | null][] = [];
    walkAst(parse('A + f(B)'), (n, parent) => {
      pairs.push([n.type, parent?.type ?? null]);
    });
    expect(pairs).toEqual([
      ['binary', null],
      ['var', 'binary'],
      ['call', 'binary'],
      ['var', 'call'],
    ]);
  });

  it('skips the children of a node when visit returns false', () => {
    const seen: string[] = [];
    walkAst(parse('f(A + B) + C'), (n) => {
      if (n.type === 'var') seen.push(n.name);
      return n.type !== 'call';
    });
    expect(seen).toEqual(['C']);
  });

  it('lists the children of every node type', () => {
    const count = (src: string) => childNodes(parse(src)).length;
    expect(count('1')).toBe(0);
    expect(count('A')).toBe(0);
    expect(count('A.b')).toBe(1);
    expect(count('A[1]')).toBe(2);
    expect(count('f(1, 2, 3)')).toBe(3);
    expect(count('-A')).toBe(1);
    expect(count('A and B')).toBe(2);
    expect(count('A in (1, 2)')).toBe(3);
    expect(count('A between 1 and 2')).toBe(3);
  });
});

describe('collectIdentifiers', () => {
  it('gives every variable name once, namespaces included, in order of appearance', () => {
    const node: Node = parse(
      'A + case.region + f(B, A) + H[C] + (D between E and F) + (G in (H, 1))',
    );
    expect([...collectIdentifiers(node)]).toEqual(['A', 'case', 'B', 'H', 'C', 'D', 'E', 'F', 'G']);
  });
});

describe('matchesTextFormat', () => {
  it('checks e-mail addresses and telephone numbers', () => {
    expect(matchesTextFormat('email', 'name@example.com')).toBe(true);
    expect(matchesTextFormat('email', 'name@example')).toBe(false);
    expect(matchesTextFormat('email', 'a b@example.com')).toBe(false);
    expect(matchesTextFormat('phone', '+51 (1) 234-5678')).toBe(true);
    expect(matchesTextFormat('phone', '12345')).toBe(false);
    expect(matchesTextFormat('phone', 'abc123456')).toBe(false);
    expect(matchesTextFormat('phone', '809-555-1234')).toBe(true);
    expect(matchesTextFormat('phone', '809.555.1234')).toBe(true);
    expect(matchesTextFormat('phone', '809/555 1234')).toBe(true);
    expect(matchesTextFormat('phone', ' 8095551234 ')).toBe(true);
    // Separators alone, or more digits than any number has, are no phone number.
    expect(matchesTextFormat('phone', '------')).toBe(false);
    expect(matchesTextFormat('phone', '(  ) - . ')).toBe(false);
    expect(matchesTextFormat('phone', '1234567890123456')).toBe(false);
  });
});
