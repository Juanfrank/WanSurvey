import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import i18next from 'i18next';
import { ApiError } from '../src/api.js';
import { localiseDiagnostic, localiseError } from '../src/i18n-messages.js';
import { messagesEn, messagesEs } from '../src/messages-i18n.js';

const logic = (file: string) =>
  readFileSync(resolve(process.cwd(), '../../packages/logic/src', file), 'utf8');

const MSG_ID = /\bid: '([a-z_]+)'/g;
/** The analyzer's question checks use their code as the message id. */
const QUESTION_ERR = /\berr\('([a-z_]+)'/g;
/** So do the model's problems. */
const MODEL_CODE = /\bcode: '([a-z_]+)'/g;

/** Every message id the given source files can produce. */
function idsIn(files: string[], pattern = MSG_ID): string[] {
  const ids = new Set<string>();
  for (const f of files) for (const m of logic(f).matchAll(pattern)) ids.add(m[1]!);
  return [...ids].sort();
}

describe('message catalogues', () => {
  const groups = {
    diag: [
      ...idsIn(['typecheck.ts', 'analyzer.ts', 'lexer.ts', 'parser.ts']),
      ...idsIn(['analyzer.ts'], QUESTION_ERR),
      ...idsIn(['model.ts'], MODEL_CODE),
    ],
    scenarioCheck: idsIn(['scenario.ts']),
    mappingMsg: idsIn(['diff.ts']),
  } as const;

  for (const [group, ids] of Object.entries(groups) as [keyof typeof groups, string[]][]) {
    it(`has English and Spanish text for every ${group} id`, () => {
      expect(ids.length).toBeGreaterThan(3);
      const en = messagesEn[group] as Record<string, string>;
      const es = messagesEs[group] as Record<string, string>;
      // A message with a count has plural forms (id_one, id_other) instead of the id.
      const has = (c: Record<string, string>, id: string) => !!(c[id] ?? c[`${id}_other`]);
      expect(ids.filter((id) => !has(en, id))).toEqual([]);
      expect(ids.filter((id) => !has(es, id))).toEqual([]);
    });
  }

  it('has the same keys in both languages', () => {
    for (const group of ['diag', 'scenarioCheck', 'mappingMsg', 'apiError'] as const)
      expect(Object.keys(messagesEs[group]).sort()).toEqual(Object.keys(messagesEn[group]).sort());
  });

  it('says where an imported questionnaire file is incomplete or wrong', async () => {
    const t = i18next.t.bind(i18next);
    const missing = new ApiError(400, {
      code: 'QUESTIONNAIRE_FILE_MISSING',
      message: 'The file is not a complete questionnaire: sections[0].items[1].type is missing',
      path: 'sections[0].items[1].type',
      problem: 'Invalid option',
      issues: [],
    });
    expect(localiseError(t, missing)).toMatch(
      /^The file is not a complete questionnaire: “sections\[0\]\.items\[1\]\.type” is missing\. Import a file made with “Download JSON”/,
    );
    await i18next.changeLanguage('es');
    try {
      expect(localiseError(t, missing)).toMatch(
        /^El archivo no es un cuestionario completo: falta «sections\[0\]\.items\[1\]\.type»\./,
      );
    } finally {
      await i18next.changeLanguage('en');
    }
  });

  it('says why a sample file cannot be read, where, and how it was read', async () => {
    const t = i18next.t.bind(i18next);
    const quote = new ApiError(422, {
      code: 'UNREADABLE_FILE',
      message: 'A quote opened on line 5 is never closed',
      reason: 'quote_not_closed',
      line: 5,
      delimiter: ';',
      encoding: 'windows-1252',
    });
    expect(localiseError(t, quote)).toBe(
      'The file could not be read: a quote opened on line 5 is never closed. Check that line: a " may be missing at the end of a value. It was read with the semicolon (;) as the separator and the Windows-1252 encoding.',
    );
    await i18next.changeLanguage('es');
    try {
      expect(localiseError(t, quote)).toMatch(
        /^No se pudo leer el archivo: unas comillas que se abren en la línea 5 no se cierran\..* Se leyó con el punto y coma \(;\) como separador y la codificación Windows-1252\.$/,
      );
    } finally {
      await i18next.changeLanguage('en');
    }
    // Without a reason (an older server), the general message.
    expect(localiseError(t, new ApiError(422, { code: 'UNREADABLE_FILE', message: 'x' }))).toBe(
      'The file could not be read. Upload a .csv or .xlsx file.',
    );
  });
});

describe('analyzer messages in Spanish', () => {
  it('name value types in words, not as the engine calls them', async () => {
    const t = i18next.createInstance();
    await t.init({ lng: 'es', resources: { es: { translation: messagesEs } } });
    expect(
      localiseDiagnostic(t.t, {
        message: 'Cannot compare number with string',
        msg: { id: 'cannot_compare', params: { a: 'number', b: 'string' } },
      }),
    ).toBe('No se puede comparar un número con un texto');
    expect(
      localiseDiagnostic(t.t, {
        message: "Write 'and' instead of 'y'",
        msg: { id: 'syntax_word', params: { word: 'y', use: 'and', at: 8 } },
      }),
    ).toBe('Escriba «and» en lugar de «y»: la lógica usa and (y), or (o) y not (no)');
  });
});

describe('errors without a code', () => {
  it('are said in the interface language, not in the English of the framework', async () => {
    const t = i18next.t.bind(i18next);
    await i18next.changeLanguage('es');
    try {
      const crash = new ApiError(500, { statusCode: 500, message: 'Internal server error' });
      expect(localiseError(t, crash)).toBe('Algo salió mal. Intente de nuevo.');
      const route = new ApiError(404, { statusCode: 404, message: 'Cannot GET /api/v1/x' });
      expect(localiseError(t, route)).toMatch(/^No se encontró/);
      expect(localiseError(t, new TypeError('Failed to fetch'))).toMatch(
        /^No se pudo conectar con el servidor/,
      );
    } finally {
      await i18next.changeLanguage('en');
    }
  });
});
