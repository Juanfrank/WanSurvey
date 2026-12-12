import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DISPOSITIONS } from '@wansurvey/schema';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('../mssql/', import.meta.url));

describe('the AAPOR codes of the analysis model', () => {
  it('are those of DISPOSITIONS, for every disposition', () => {
    // The latest migration that defines the case dimension's source holds the list.
    const file = readdirSync(dir)
      .filter((f) => /^\d{4}_.*\.sql$/.test(f))
      .sort()
      .reverse()
      .find((f) => /VIEW bi\.fuente_dim_caso/.test(readFileSync(dir + f, 'utf8')));
    const text = readFileSync(dir + file, 'utf8');
    const listed = Object.fromEntries(
      [...text.matchAll(/\(N'([A-Z_]+)', '([\d.]+)', '([a-z_]+)'\)/g)].map((m) => [
        m[1],
        { aapor: m[2], group: m[3] },
      ]),
    );
    expect(listed).toEqual(
      Object.fromEntries(
        Object.entries(DISPOSITIONS).map(([k, d]) => [k, { aapor: d.aapor, group: d.group }]),
      ),
    );
  });
});
