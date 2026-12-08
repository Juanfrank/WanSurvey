import { describe, expect, it } from 'vitest';
import { must } from '../src/must.js';

describe('must', () => {
  it('returns a value that is there, falsy ones included', () => {
    expect(must(0, 'a count')).toBe(0);
    expect(must('', 'a text')).toBe('');
    expect(must(false, 'a flag')).toBe(false);
  });

  it('stops at null or undefined, naming what was expected', () => {
    expect(() => must(undefined, 'the first row')).toThrow('Expected the first row');
    expect(() => must(null, 'a project')).toThrow('Expected a project');
  });
});
