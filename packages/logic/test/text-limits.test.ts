import { describe, expect, it, vi } from 'vitest';
import { MAX_TEXT_ANSWER, type ContainerItem } from '@wansurvey/schema';
import { compile } from '../src/compile.js';
import { createInterview } from '../src/engine.js';
import { q, en } from './builders.js';

// Counts the matcher's runs, still matching as it does.
const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock('../src/safeRegex.js', async (orig) => {
  const real = await orig<typeof import('../src/safeRegex.js')>();
  return {
    ...real,
    matchesPattern: (p: string, s: string) => {
      calls.n++;
      return real.matchesPattern(p, s);
    },
  };
});

const text = (extra: Record<string, unknown>) =>
  ({
    kind: 'question',
    id: 'T',
    name: 'T',
    type: 'text',
    text: en('t'),
    ...extra,
  }) as ContainerItem;

/**
 * The question's errors for `value`, as kept in a snapshot (a text over the longest kept cannot be
 * set any more, but a stored or sent snapshot may still hold one).
 */
function errors(item: ContainerItem, value: string) {
  const s = createInterview(compile(q([item])), {
    mode: 'CAWI',
    seed: 'x',
    state: { answers: { T: value } },
  });
  calls.n = 0;
  const ids = s.validate('T').errors.map((e) => e.ruleId);
  return { ids, matched: calls.n };
}

describe('text answer limits (L14)', () => {
  it('runs the pattern on a text within the question’s maximum', () => {
    const r = errors(text({ maxLength: 5, pattern: '[A-Z]+' }), 'abc');
    expect(r.ids).toEqual(['pattern']);
    expect(r.matched).toBeGreaterThan(0);
  });

  it('reports a text over maxLength as too long, without running the pattern', () => {
    const r = errors(text({ maxLength: 5, pattern: '[A-Z]+' }), 'abcdefgh');
    expect(r.ids).toEqual(['max_length']);
    expect(r.matched).toBe(0);
  });

  it('caps a text without maxLength at the longest answer kept, without running the pattern', () => {
    const ok = errors(text({ pattern: 'a+' }), 'a'.repeat(MAX_TEXT_ANSWER));
    expect(ok.ids).toEqual([]);
    expect(ok.matched).toBeGreaterThan(0);
    const long = errors(text({ pattern: 'a+' }), 'a'.repeat(MAX_TEXT_ANSWER + 1));
    expect(long.ids).toEqual(['max_length']);
    expect(long.matched).toBe(0);
  });

  it('never allows more than the longest answer kept, whatever maxLength says', () => {
    const long = 'x'.repeat(MAX_TEXT_ANSWER + 1);
    const s = createInterview(compile(q([text({ maxLength: 50_000 })])), {
      mode: 'CAWI',
      seed: 'x',
      state: { answers: { T: long } },
    });
    const e = s.validate('T').errors;
    expect(e.map((x) => x.ruleId)).toEqual(['max_length']);
    expect(e[0]!.message).toContain(String(MAX_TEXT_ANSWER));
  });

  it('refuses to set a text longer than the longest kept, so no such change is sent', () => {
    const s = createInterview(compile(q([text({})])), { mode: 'CAWI', seed: 'x' });
    expect(s.setAnswer('T', 'x'.repeat(MAX_TEXT_ANSWER + 1)).ok).toBe(false);
    expect(s.drainEvents()).toEqual([]);
    expect(s.setAnswer('T', 'x'.repeat(MAX_TEXT_ANSWER)).ok).toBe(true);
  });
  it('cuts a text the engine writes itself (a formula) to the longest kept', () => {
    const both = {
      kind: 'computed',
      id: 'BOTH',
      name: 'BOTH',
      formula: 'T + U',
      valueType: 'string',
    } as ContainerItem;
    const u = { ...text({}), id: 'U', name: 'U' } as ContainerItem;
    const s = createInterview(compile(q([text({}), u, both])), { mode: 'CAWI', seed: 'x' });
    s.setAnswer('T', 'a'.repeat(MAX_TEXT_ANSWER));
    s.next();
    s.setAnswer('U', 'b'.repeat(MAX_TEXT_ANSWER));
    const made = s.drainEvents().filter((e) => e.key === 'BOTH');
    expect(made.length).toBeGreaterThan(0);
    for (const e of made)
      expect(String(e.newValue ?? '').length).toBeLessThanOrEqual(MAX_TEXT_ANSWER);
    expect(String(s.getAnswer('BOTH')).length).toBe(MAX_TEXT_ANSWER);
  });
});
