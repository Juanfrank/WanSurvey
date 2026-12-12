import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  concat,
  crc32,
  csvEncoder,
  dtaEncoder,
  savEncoder,
  shortNames,
  statsOf,
  ZipStream,
  stataNames,
  writeCsv,
  writeDta,
  writeSav,
  writeZip,
  type Table,
} from '../src/index.js';

const table: Table = {
  name: 'PRUEBA',
  columns: [
    { name: 'interview_id', label: 'Id', type: 'string' },
    {
      name: 'SEXO_DEL_ENCUESTADO',
      label: 'Sexo del encuestado',
      type: 'numeric',
      valueLabels: new Map([
        [1, 'Hombre'],
        [2, 'Mujer'],
        [-8, 'No sabe'],
        [-9, 'No responde'],
      ]),
      missing: [-8, -9],
      extendedMissing: new Map([
        [-8, 'd'],
        [-9, 'r'],
      ]),
      measure: 'nominal',
    },
    { name: 'EDAD', label: '¿Cuántos años tiene?', type: 'numeric', measure: 'scale' },
    { name: 'INGRESO', label: 'Ingreso mensual', type: 'numeric', measure: 'scale' },
    { name: 'NOMBRE', label: 'Nombre', type: 'string' },
  ],
  rows: [
    ['a1', 1, 34, 1500.5, 'José Peña'],
    ['a2', 2, null, 980, 'Ana María Quispe Huamán de la Cruz'],
    ['a3', -8, 51, null, null],
  ],
};

const py = (() => {
  try {
    execFileSync('python3', ['-c', 'import pyreadstat, pandas'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
/** CI installs pyreadstat and sets this, so the round trip never silently skips there. */
const required = process.env.REQUIRE_PYREADSTAT === '1';

function readBack(bytes: Uint8Array, ext: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ws-export-'));
  const file = join(dir, `data.${ext}`);
  writeFileSync(file, bytes);
  return JSON.parse(
    execFileSync('python3', [join(import.meta.dirname, 'read.py'), file], { encoding: 'utf8' }),
  ) as {
    columns: string[];
    rows: unknown[][];
    labels: Record<string, string>;
    value_labels: Record<string, Record<string, string>>;
    missing?: Record<string, number[]>;
    measure?: Record<string, string>;
  };
}

describe('export writers', () => {
  it('makes unique short names for SPSS and valid names for Stata', () => {
    expect(shortNames(['HOUSEHOLD_SIZE', 'HOUSEHOLD_INCOME', '1st', 'a.b'])).toEqual([
      'HOUSEHOL',
      'HOUSEHO1',
      'V1ST',
      'A_B',
    ]);
    expect(stataNames(['in', 'x'.repeat(40), 'x'.repeat(40), 'año'])).toEqual([
      'in_',
      'x'.repeat(32),
      `${'x'.repeat(30)}_1`,
      'a_o',
    ]);
  });

  it('writes CSV in UTF-8 with a BOM, codes or labels', () => {
    const csv = writeCsv(table);
    expect(csv.startsWith('﻿interview_id,SEXO_DEL_ENCUESTADO')).toBe(true);
    expect(csv).toContain('a1,1,34,1500.5,José Peña');
    expect(writeCsv(table, { labels: true })).toContain('a2,Mujer,,980');
  });

  it('keeps answers that look like formulas as text in CSV', () => {
    const t = {
      name: 't',
      columns: [
        { name: 'id', label: 'id', type: 'string' as const },
        { name: 'n', label: 'n', type: 'numeric' as const },
      ],
      rows: [
        ['=HYPERLINK("http://x","y")', -8],
        ['@SUM(A1)', 2],
        ['+1', 3],
        ['ok', 4],
      ],
    };
    const lines = writeCsv(t).trim().split('\r\n').slice(1);
    expect(lines).toEqual([`"'=HYPERLINK(""http://x"",""y"")",-8`, "'@SUM(A1),2", "'+1,3", 'ok,4']);
  });

  it('writes a valid ZIP (stored files, CRC-32)', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const zip = writeZip([{ name: 'a.csv', data: new TextEncoder().encode('x') }]);
    expect([...zip.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    if (py) {
      const dir = mkdtempSync(join(tmpdir(), 'ws-zip-'));
      writeFileSync(join(dir, 'a.zip'), zip);
      const names = execFileSync(
        'python3',
        [
          '-c',
          `import zipfile;z=zipfile.ZipFile('${join(dir, 'a.zip')}');print(z.namelist(),z.read('a.csv').decode())`,
        ],
        { encoding: 'utf8' },
      );
      expect(names.trim()).toBe("['a.csv'] x");
    }
  });

  it('streams a ZIP whose sizes follow each file (data descriptors)', () => {
    const zip = new ZipStream(new Date('2026-10-13T08:00:00'));
    const big = new Uint8Array(70_000).map((_, i) => i % 251);
    const parts = [zip.open('uno.csv')];
    for (let k = 0; k < big.length; k += 16_384) parts.push(zip.data(big.slice(k, k + 16_384)));
    parts.push(zip.close(), zip.open('dos ñ.csv'), zip.data(new TextEncoder().encode('x')));
    parts.push(zip.close(), zip.finish());
    const file = concat(parts);
    if (py) {
      const dir = mkdtempSync(join(tmpdir(), 'ws-zip-'));
      writeFileSync(join(dir, 'a.zip'), file);
      const out = execFileSync(
        'python3',
        [
          '-c',
          `import zipfile,hashlib;z=zipfile.ZipFile('${join(dir, 'a.zip')}');print(z.testzip(),z.namelist(),len(z.read('uno.csv')),z.read('dos ñ.csv').decode())`,
        ],
        { encoding: 'utf8' },
      );
      expect(out.trim()).toBe("None ['uno.csv', 'dos ñ.csv'] 70000 x");
    }
  });

  it('writes the same file in batches as all at once (CSV, SPSS, Stata)', () => {
    const now = new Date('2026-10-13T08:00:00Z');
    const stats = statsOf(table);
    for (const enc of [
      () => csvEncoder(table.columns, { labels: true }),
      () => savEncoder(table.columns, stats, { name: table.name, now }),
      () => dtaEncoder(table.columns, stats, { name: table.name, now }),
    ]) {
      const whole = enc();
      const all = concat([whole.head(), whole.rows(table.rows), whole.tail()]);
      const one = enc();
      const parts = [one.head(), ...table.rows.map((r) => one.rows([r])), one.tail()];
      expect(Buffer.from(concat(parts)).equals(Buffer.from(all))).toBe(true);
    }
    expect(Buffer.from(writeSav(table, { now })).length).toBeGreaterThan(0);
  });

  it.skipIf(!py && !required)(
    'SPSS .sav reads back with labels, value labels and missing values',
    () => {
      const out = readBack(writeSav(table, { now: new Date('2026-10-13T08:00:00Z') }), 'sav');
      expect(out.columns).toEqual([
        'interview_id',
        'SEXO_DEL_ENCUESTADO',
        'EDAD',
        'INGRESO',
        'NOMBRE',
      ]);
      expect(out.rows).toEqual([
        ['a1', 1, 34, 1500.5, 'José Peña'],
        ['a2', 2, null, 980, 'Ana María Quispe Huamán de la Cruz'],
        ['a3', -8, 51, null, ''],
      ]);
      expect(out.labels.EDAD).toBe('¿Cuántos años tiene?');
      expect(out.value_labels.SEXO_DEL_ENCUESTADO).toEqual({
        '1': 'Hombre',
        '2': 'Mujer',
        '-8': 'No sabe',
        '-9': 'No responde',
      });
      expect(out.missing?.SEXO_DEL_ENCUESTADO).toEqual([-8, -9]);
      expect(out.measure?.EDAD).toBe('scale');
    },
  );

  it.skipIf(!py && !required)('Stata .dta reads back with labels and value labels', () => {
    const out = readBack(writeDta(table, { now: new Date('2026-10-13T08:00:00Z') }), 'dta');
    expect(out.columns).toEqual([
      'interview_id',
      'SEXO_DEL_ENCUESTADO',
      'EDAD',
      'INGRESO',
      'NOMBRE',
    ]);
    // Don't know is Stata's .d (labelled there), not -8: it never enters a mean.
    expect(out.rows).toEqual([
      ['a1', 1, 34, 1500.5, 'José Peña'],
      ['a2', 2, null, 980, 'Ana María Quispe Huamán de la Cruz'],
      ['a3', '.d', 51, null, ''],
    ]);
    expect(out.labels.EDAD).toBe('¿Cuántos años tiene?');
    expect(out.value_labels.SEXO_DEL_ENCUESTADO).toEqual({
      '1': 'Hombre',
      '2': 'Mujer',
      '.d': 'No sabe',
      '.r': 'No responde',
    });
  });

  it('writes special codes to Stata as extended missing values (.d, .r, .n)', () => {
    const t: Table = {
      name: 't',
      columns: [
        {
          name: 'x',
          label: 'x',
          type: 'numeric',
          valueLabels: new Map([
            [1, 'Uno'],
            [-7, 'No aplica'],
          ]),
          missing: [-8, -9, -7],
          extendedMissing: new Map([
            [-8, 'd'],
            [-9, 'r'],
            [-7, 'n'],
          ]),
        },
      ],
      rows: [[1], [-8], [-9], [-7], [null]],
    };
    const file = Buffer.from(writeDta(t, { now: new Date('2026-10-13T08:00:00Z') }));
    const at = file.indexOf('<data>') + '<data>'.length;
    const cells = [0, 1, 2, 3, 4].map((k) => file.readBigUInt64LE(at + 8 * k).toString(16));
    // The double 1, then .d, .r and .n (the letter's place in the sixth byte), then `.`.
    expect(cells).toEqual([
      '3ff0000000000000',
      '7fe0040000000000',
      '7fe0120000000000',
      '7fe00e0000000000',
      '7fe0000000000000',
    ]);
    // The label of -7 is kept on .n (2,147,483,621 + 14 in the value-label table).
    const lbl = file.indexOf('<lbl>');
    const n = file.readInt32LE(lbl + 5 + 4 + 129 + 3);
    const values = [0, 1].map((k) => file.readInt32LE(lbl + 5 + 4 + 132 + 8 + 4 * n + 4 * k));
    expect(values).toEqual([1, 2_147_483_635]);
  });
});
