import { describe, expect, it } from 'vitest';
import { csvCell, safeCell, toCsv } from '../src/csv.js';

describe('CSV files made in the browser', () => {
  it('neutralises formulas as the API exports do', () => {
    for (const v of ['=HYPERLINK("http://x")', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1'])
      expect(safeCell(v), JSON.stringify(v)).toBe(`'${v}`);
    for (const v of ['ana', '1=1', 'a-b', '', ' =1']) expect(safeCell(v)).toBe(v);
  });

  it('quotes every cell and keeps numbers as numbers', () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=1+1')).toBe(`"'=1+1"`);
    expect(csvCell(-1.5)).toBe('"-1.5"');
    expect(csvCell(null)).toBe('""');
    expect(
      toCsv([
        ['case', 'url'],
        ['=cmd|"/c calc"!A1', 'https://x/s/1'],
      ]),
    ).toBe(`"case","url"\n"'=cmd|""/c calc""!A1","https://x/s/1"`);
    expect(toCsv([['a'], ['b']], '\r\n')).toBe('"a"\r\n"b"');
  });
});
