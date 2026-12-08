import { describe, expect, it } from 'vitest';
import { isAnswered, isMissing, isSpecial, special } from '../src/values.js';

describe('isSpecial', () => {
  it('accepts special codes only', () => {
    expect(isSpecial(special('DK'))).toBe(true);
    expect(isSpecial({ $special: 'RF' })).toBe(true);
  });

  it('rejects arrays, other objects, null and plain values', () => {
    expect(isSpecial([{ $special: 'DK' }])).toBe(false);
    expect(isSpecial(Object.assign([], { $special: 'DK' }))).toBe(false);
    expect(isSpecial({ $special: 'DK', other: 1 })).toBe(false);
    expect(isSpecial({ $special: 1 })).toBe(false);
    expect(isSpecial({ a: 1 })).toBe(false);
    expect(isSpecial(null)).toBe(false);
    expect(isSpecial(undefined)).toBe(false);
    expect(isSpecial('DK')).toBe(false);
  });
});

describe('isAnswered', () => {
  it('counts values and special codes as answered', () => {
    for (const v of [0, 1, 'a', false, [1], { a: 1 }, special('RF')])
      expect(isAnswered(v)).toBe(true);
  });

  it('treats null, undefined, empty text, empty selections and NaN as unanswered', () => {
    for (const v of [null, undefined, '', [], Number.NaN]) expect(isAnswered(v)).toBe(false);
  });

  it('isMissing adds special codes', () => {
    expect(isMissing(special('DK'))).toBe(true);
    expect(isMissing(0)).toBe(false);
  });
});
