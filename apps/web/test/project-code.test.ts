import { describe, expect, it } from 'vitest';
import { suggestCode } from '../src/designer/projectCode.js';

describe('suggestCode', () => {
  it('takes the initials, numbers whole, and leaves out words such as "de"', () => {
    expect(suggestCode('Encuesta Nacional de Hogares 2027')).toBe('ENH2027');
    expect(suggestCode('Household Survey 2026')).toBe('HS2026');
    expect(suggestCode('Survey of the Labour Force')).toBe('SLF');
  });

  it('keeps a one-word name, without accents', () => {
    expect(suggestCode('Ómnibus')).toBe('OMNIBUS');
    expect(suggestCode('Ómnibus 2027')).toBe('OMNIBUS2027');
    expect(suggestCode('Telecomunicaciones')).toBe('TELECOMU');
  });

  it('gives nothing for a name with nothing to take', () => {
    expect(suggestCode('')).toBe('');
    expect(suggestCode('¿¡ !?')).toBe('');
    expect(suggestCode('De la')).toBe('DL');
  });

  it('avoids the codes the organisation has, without regard to case', () => {
    expect(suggestCode('Household Survey 2026', new Set(['hs2026']))).toBe('HS2026-2');
    expect(suggestCode('Household Survey 2026', new Set(['hs2026', 'hs2026-2']))).toBe('HS2026-3');
  });

  it('fits the 32 characters, suffix included', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Word${i}`).join(' ');
    const code = suggestCode(long, new Set([suggestCode(long).toLowerCase()]));
    expect(code.length).toBeLessThanOrEqual(32);
    expect(code.endsWith('-2')).toBe(true);
  });
});
