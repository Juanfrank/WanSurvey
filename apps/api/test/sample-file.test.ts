import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeXlsx } from 'hucre/xlsx';
import { describe, expect, it } from 'vitest';
import { parseSampleFile, SampleFileError } from '../src/cases/sample-file.js';

const xlsx = async (sheets: { name: string; rows: unknown[][] }[]) =>
  Buffer.from(await writeXlsx({ sheets: sheets as never }));

describe('sample files in Excel', () => {
  it('reads text, numbers, booleans, dates and blanks as text', async () => {
    const buf = await xlsx([
      {
        name: 'Hoja 1',
        rows: [
          ['id', 'texto', 'num', 'fecha', 'bool', 'vacio'],
          ['A1', '  hola  ', 42, new Date(Date.UTC(2026, 9, 31)), true, null],
          ['A2', 'x', 3.5, new Date(Date.UTC(2020, 0, 5, 13, 30)), false, ''],
        ],
      },
      { name: 'Otra', rows: [['k', 'v']] },
    ]);
    const file = await parseSampleFile(buf, 'muestra.xlsx', { maxRows: 100 });
    expect(file.sheets).toEqual(['Hoja 1', 'Otra']);
    expect(file.headers).toEqual(['id', 'texto', 'num', 'fecha', 'bool', 'vacio']);
    expect(file.rows).toEqual([
      ['A1', 'hola', '42', '2026-10-31', 'true', ''],
      ['A2', 'x', '3.5', '2020-01-05', 'false', ''],
    ]);
  });

  it('leaves error cells empty and reads the sheet asked for', async () => {
    const buf = await xlsx([
      { name: 'Primera', rows: [['a']] },
      {
        name: 'Segunda',
        rows: [
          ['id', 'v'],
          ['1', { value: '#N/A', type: 'error' }],
        ],
      },
    ]);
    const file = await parseSampleFile(buf, 'm.xlsx', { sheet: 'Segunda', maxRows: 10 });
    expect(file.rows).toEqual([['1', '']]);
    await expect(parseSampleFile(buf, 'm.xlsx', { sheet: 'No', maxRows: 10 })).rejects.toThrow(
      /No worksheet No/,
    );
  });

  it('refuses a file that is not an .xlsx and one with too many rows', async () => {
    await expect(
      parseSampleFile(Buffer.from('esto no es un libro'), 'm.xlsx', { maxRows: 10 }),
    ).rejects.toBeInstanceOf(SampleFileError);
    const rows = [['id'], ...Array.from({ length: 6 }, (_, i) => [String(i)])];
    const buf = await xlsx([{ name: 'S', rows }]);
    await expect(parseSampleFile(buf, 'm.xlsx', { maxRows: 5 })).rejects.toThrow(/limit is 5/);
  });

  it('refuses a hostile workbook quickly and without building its box in memory', async () => {
    // 1.4 KB: one cell at A1 and one at XFD1200 (a 1,200 × 16,384 box); it used to take ~650 MB.
    const wide = readFileSync(join(import.meta.dirname, 'fixtures/hostile-wide.xlsx'));
    const before = process.memoryUsage().rss;
    await expect(parseSampleFile(wide, 'm.xlsx', { maxRows: 50_000 })).rejects.toThrow(
      /too large|columns/,
    );
    expect(process.memoryUsage().rss - before).toBeLessThan(150 * 1024 * 1024);
  });

  it('still reads a real large sample and lists every sheet while reading one', async () => {
    const header = Array.from({ length: 30 }, (_, i) => `col${i}`);
    const rows = [
      header,
      ...Array.from({ length: 5000 }, (_, r) => header.map((_, c) => `${r}-${c}`)),
    ];
    const buf = await xlsx([
      { name: 'Notas', rows: [['nada']] },
      { name: 'Muestra', rows },
    ]);
    const file = await parseSampleFile(buf, 'm.xlsx', { sheet: 'Muestra', maxRows: 5000 });
    expect(file.sheets).toEqual(['Notas', 'Muestra']);
    expect(file.rows).toHaveLength(5000);
    expect(file.headers).toHaveLength(30);
  });
});

describe('sample files in CSV', () => {
  const csv = (text: string) => Buffer.from(text, 'utf-8');

  it('reads a normal file: delimiter, encoding, trimmed cells, short rows filled', async () => {
    const file = await parseSampleFile(
      csv('id;nombre;edad\n1; Ana ;30\n2;"Luis; hijo"\n\n'),
      'm.csv',
      { maxRows: 10 },
    );
    expect(file).toEqual({
      headers: ['id', 'nombre', 'edad'],
      rows: [
        ['1', 'Ana', '30'],
        ['2', 'Luis; hijo', ''],
      ],
      encoding: 'utf-8',
      delimiter: ';',
    });
    const latin = await parseSampleFile(
      Buffer.from([0x69, 0x64, 0x0a, 0x4e, 0xfa, 0x6e]),
      'm.csv',
      {
        maxRows: 10,
      },
    );
    expect(latin).toMatchObject({ encoding: 'windows-1252', rows: [['Nún']] });
  });

  it('refuses a small hostile file quickly and without spreading it out in memory', async () => {
    // ~200 KB: a header of 100,000 commas over 50,000 lines of one letter. Filled to the header's
    // width, it used to take the process to ~700 MB.
    const hostile = csv(`${','.repeat(99_999)}\n${'a\n'.repeat(50_000)}`);
    const rss = process.memoryUsage().rss;
    const heap = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    await expect(parseSampleFile(hostile, 'm.csv', { maxRows: 200_000 })).rejects.toThrow(
      /more than 500 columns; the limit is 500/,
    );
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(process.memoryUsage().heapUsed - heap).toBeLessThan(100 * 1024 * 1024);
    expect(process.memoryUsage().rss - rss).toBeLessThan(100 * 1024 * 1024);
  });

  it('refuses a box beyond 2,000,000 cells, a wide row and an over-long record', async () => {
    // 500 columns: 4,000 rows fill the box (the header and the lines a file may have above it
    // are not part of it); 4,100 do not.
    const box = (rows: number) => csv(`h${','.repeat(499)}\n${'a\n'.repeat(rows)}`);
    expect((await parseSampleFile(box(4_000), 'm.csv', { maxRows: 200_000 })).rows).toHaveLength(
      4_000,
    );
    const wide = box(4_100);
    await expect(parseSampleFile(wide, 'm.csv', { maxRows: 200_000 })).rejects.toThrow(
      /too large to read \(at most 500 columns and 2,000,000 cells\)/,
    );
    // The header is narrow, a later row is not.
    const row = csv(`id,v\n1,2\n${'x,'.repeat(600)}\n`);
    await expect(parseSampleFile(row, 'm.csv', { maxRows: 10 })).rejects.toThrow(
      /columns; the limit is 500/,
    );
    const long = csv(`id,texto\n1,${'x'.repeat(70_000)}\n`);
    await expect(parseSampleFile(long, 'm.csv', { maxRows: 10 })).rejects.toThrow(
      /longer than 64 KB/,
    );
    const quoted = csv(`id,texto\n1,"${'y'.repeat(70_000)}"\n`);
    await expect(parseSampleFile(quoted, 'm.csv', { maxRows: 10 })).rejects.toThrow(
      /longer than 64 KB/,
    );
  });

  it('stops reading a long file at the row limit, but not for blank lines', async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => String(i)).join('\n');
    await expect(parseSampleFile(csv(`id\n${lines(6)}`), 'm.csv', { maxRows: 5 })).rejects.toThrow(
      /6 rows; the limit is 5/,
    );
    // Far past the limit: refused at the first row past it and the rows above the data.
    await expect(
      parseSampleFile(csv(`id\n${lines(100_000)}`), 'm.csv', { maxRows: 5 }),
    ).rejects.toThrow(/more than 5 rows; the limit is 5/);
    // Lines of bare delimiters after the data, as spreadsheets export, are not rows.
    const file = await parseSampleFile(
      csv(`id;v\n${'1;2\n'.repeat(5)}${';\n'.repeat(40)}`),
      'm.csv',
      { maxRows: 5 },
    );
    expect(file.rows).toHaveLength(5);
    // But a file of mostly blank lines is not read to its end either.
    await expect(
      parseSampleFile(csv(`id\n1\n${'\n'.repeat(1_000_000)}`), 'm.csv', { maxRows: 5 }),
    ).rejects.toThrow(/more than 5 rows; the limit is 5/);
  });

  it('still reads a real large file', async () => {
    const header = Array.from({ length: 10 }, (_, i) => `col${i}`);
    const body = Array.from({ length: 20_000 }, (_, r) => header.map((_, c) => `${r}-${c}`));
    const text = [header, ...body].map((r) => r.join(',')).join('\r\n');
    const file = await parseSampleFile(csv(text), 'm.csv', { maxRows: 20_000 });
    expect(file.headers).toEqual(header);
    expect(file.rows).toEqual(body);
  });
});

describe('a CSV that cannot be read says why and where', () => {
  const fail = async (text: string, name = 'm.csv') => {
    try {
      await parseSampleFile(Buffer.from(text, 'utf8'), name, { maxRows: 100 });
    } catch (e) {
      return e as SampleFileError;
    }
    throw new Error('expected the file to be refused');
  };

  it('names the line where a quote is left open, with the delimiter and encoding read', async () => {
    const e = await fail('id;nombre\n1;Ana\n2;"Luis\n3;Rosa\n4;Juan\n');
    expect(e.reason).toBe('quote_not_closed');
    expect(e.details).toEqual({ line: 3, delimiter: ';', encoding: 'utf-8' });
  });

  it('names a quote in the middle of a value', async () => {
    const e = await fail('id,nombre\n1,"Ana"x\n');
    expect(e.reason).toBe('bad_quote');
    expect(e.details.line).toBe(2);
  });

  it('says when the file is not a table at all', async () => {
    expect((await fail('x', 'm.pdf')).reason).toBe('not_a_table');
  });
});
