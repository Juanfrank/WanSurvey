import { compile } from '@wansurvey/logic';
import { must, Questionnaire } from '@wansurvey/schema';
import { describe, expect, it } from 'vitest';
import { buildTables, type ExportInterview } from '../src/index.js';

const es = (text: string) => ({ es: text });
const compiled = compile(
  Questionnaire.parse({
    id: 'HOGAR',
    title: es('Hogar'),
    defaultLanguage: 'es',
    languages: ['es'],
    sections: [
      {
        id: 'S',
        title: es('S'),
        items: [
          {
            kind: 'question',
            id: 'SEX',
            name: 'SEX',
            type: 'single',
            text: es('¿Sexo?'),
            options: [
              { code: 1, label: es('Hombre') },
              { code: 2, label: es('Mujer') },
              { code: 9, label: es('Otro'), otherSpecify: true },
            ],
          },
          {
            kind: 'question',
            id: 'MEDIA',
            name: 'MEDIA',
            type: 'multi',
            text: es('¿Qué medios usa?'),
            options: [
              { code: 1, label: es('Radio') },
              { code: 2, label: es('TV') },
            ],
          },
          {
            kind: 'question',
            id: 'SAT',
            name: 'SAT',
            type: 'grid',
            text: es('Satisfacción'),
            options: [
              { code: 1, label: es('Mala') },
              { code: 2, label: es('Buena') },
            ],
            rows: [
              { code: 'a', label: es('Agua') },
              { code: 'b', label: es('Luz') },
            ],
          },
          {
            kind: 'roster',
            id: 'HH',
            name: 'HH',
            title: es('Personas'),
            count: { type: 'open', max: 10 },
            items: [
              { kind: 'question', id: 'NAME', name: 'NAME', type: 'text', text: es('Nombre') },
              {
                kind: 'question',
                id: 'AGE',
                name: 'AGE',
                type: 'numeric',
                text: es('Edad de {{roster.NAME}}'),
              },
            ],
          },
        ],
      },
    ],
  }),
);

const base = {
  status: 'approved',
  disposition: 'COMPLETE',
  interviewer: 'Ana',
  startedAt: '2026-10-13T10:00:00Z',
  submittedAt: '2026-10-13T10:20:00Z',
  activeMs: 600_000,
  version: 1,
  language: 'es',
};
const interviews: ExportInterview[] = [
  {
    ...base,
    id: 'i1',
    caseId: 'HH0001',
    mode: 'CATI',
    answers: {
      SEX: 9,
      SEX_OTHER: 'No binario',
      MEDIA: [2],
      SAT: { a: 1, b: { $special: 'DK' } },
      HH: [
        { NAME: 'Rosa', AGE: 40 },
        { NAME: 'Luis', AGE: 12 },
      ],
      SEX_CODE: 3,
    },
  },
  {
    ...base,
    id: 'i2',
    caseId: 'HH0002',
    mode: 'CAWI',
    answers: { SEX: { $special: 'RF' }, MEDIA: [1, 2], HH: [{ NAME: 'Eva', AGE: 30 }] },
    paradata: { backMoves: 2, notes: 0, pauses: 1, warnings: 0 },
    flags: { speeding: 900 },
  },
];

describe('export dataset', () => {
  it('the order a block showed its items in is a text column', () => {
    const ordered = compile(
      Questionnaire.parse({
        id: 'ORD',
        title: es('Orden'),
        defaultLanguage: 'es',
        languages: ['es'],
        sections: [
          {
            id: 'S',
            title: es('S'),
            items: [
              {
                kind: 'block',
                id: 'ROT',
                itemOrder: { type: 'rotate', variable: 'ROT_ORDER' },
                items: [
                  { kind: 'question', id: 'A', name: 'A', type: 'text', text: es('A') },
                  { kind: 'question', id: 'B', name: 'B', type: 'text', text: es('B') },
                ],
              },
            ],
          },
        ],
      }),
    );
    const { main } = buildTables(
      ordered,
      [{ ...base, id: 'i1', caseId: null, mode: 'CAPI', answers: { ROT_ORDER: 'B,A', A: 'x' } }],
      { rosters: 'wide', paradata: false },
    );
    const at = main.columns.findIndex((c) => c.name === 'ROT_ORDER');
    expect(at).toBeGreaterThan(-1);
    expect(main.columns[at]).toMatchObject({ type: 'string' });
    expect(at).toBeLessThan(main.columns.findIndex((c) => c.name === 'A'));
    expect(main.rows[0]![at]).toBe('B,A');
  });

  it('one column per variable in order, the same for every mode; rosters wide', () => {
    const { main, rosters } = buildTables(compiled, interviews, {
      rosters: 'wide',
      paradata: true,
    });
    expect(rosters).toEqual([]);
    const names = main.columns.map((c) => c.name);
    expect(names.slice(0, 4)).toEqual(['interview_id', 'case_id', 'case_code', 'mode']);
    expect(names.slice(13, 17)).toEqual([
      'selection_role',
      'stratum',
      'inclusion_prob',
      'base_weight',
    ]);
    expect(names.slice(17)).toEqual([
      'SEX',
      'SEX_OTHER',
      'MEDIA_1',
      'MEDIA_2',
      'SAT_a',
      'SAT_b',
      'SEX_CODE',
      'NAME_1',
      'AGE_1',
      'NAME_2',
      'AGE_2',
      'back_moves',
      'notes',
      'pauses',
      'warnings_confirmed',
      'flags',
    ]);
    const get = (row: number, name: string) => main.rows[row]![names.indexOf(name)];
    expect(get(0, 'mode')).toBe('CATI');
    expect(get(1, 'mode')).toBe('CAWI');
    expect(get(0, 'SEX')).toBe(9);
    expect(get(0, 'SEX_OTHER')).toBe('No binario');
    expect([get(0, 'MEDIA_1'), get(0, 'MEDIA_2')]).toEqual([0, 1]);
    expect([get(0, 'SAT_a'), get(0, 'SAT_b')]).toEqual([1, -8]);
    expect(get(1, 'SEX')).toBe(-9);
    expect([get(0, 'NAME_2'), get(0, 'AGE_2')]).toEqual(['Luis', 12]);
    expect([get(1, 'NAME_2'), get(1, 'AGE_2')]).toEqual([null, null]);
    expect(get(1, 'flags')).toBe('speeding');
    const sex = main.columns.find((c) => c.name === 'SEX')!;
    expect(sex.label).toBe('¿Sexo?');
    expect(sex.valueLabels?.get(2)).toBe('Mujer');
    expect(sex.valueLabels?.get(-8)).toBe('No sabe');
    expect(sex.missing).toEqual(expect.arrayContaining([-8, -9]));
    expect(main.columns.find((c) => c.name === 'AGE_2')!.label).toBe('Edad de … [2]');
  });

  it('rosters long: a table per roster with row numbers', () => {
    const { main, rosters } = buildTables(compiled, interviews, {
      rosters: 'long',
      paradata: false,
    });
    expect(main.columns.some((c) => c.name.startsWith('NAME'))).toBe(false);
    expect(rosters).toHaveLength(1);
    expect(rosters[0]!.columns.map((c) => c.name)).toEqual([
      'interview_id',
      'case_id',
      'HH_row',
      'NAME',
      'AGE',
    ]);
    expect(rosters[0]!.rows).toEqual([
      ['i1', 'HH0001', 1, 'Rosa', 40],
      ['i1', 'HH0001', 2, 'Luis', 12],
      ['i2', 'HH0002', 1, 'Eva', 30],
    ]);
  });
});

describe('personal answers', () => {
  const withPhone = compile(
    Questionnaire.parse({
      id: 'P',
      title: es('P'),
      defaultLanguage: 'es',
      languages: ['es'],
      sections: [
        {
          id: 'S',
          title: es('S'),
          items: [
            { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: es('¿Edad?') },
            {
              kind: 'question',
              id: 'PHONE',
              name: 'PHONE',
              type: 'text',
              personal: true,
              text: es('¿Teléfono?'),
            },
          ],
        },
      ],
    }),
  );
  const one: ExportInterview = {
    id: 'i1',
    caseId: null,
    mode: 'CAWI',
    status: 'submitted',
    disposition: 'COMPLETE',
    interviewer: null,
    startedAt: '2026-01-01T00:00:00Z',
    submittedAt: '2026-01-01T00:10:00Z',
    activeMs: 600_000,
    version: 1,
    language: 'es',
    answers: { AGE: 30, PHONE: '987654321' },
  };
  const names = (personal?: boolean) =>
    buildTables(withPhone, [one], {
      rosters: 'wide',
      paradata: false,
      ...(personal === undefined ? {} : { personal }),
    }).main.columns.map((c) => c.name);

  it('are left out for people without access to personal data', () => {
    expect(names()).toContain('PHONE');
    expect(names(false)).not.toContain('PHONE');
    expect(names(false)).toContain('AGE');
  });
});

describe('label language', () => {
  // Publishing now refuses a missing translation, but versions published before that rule are
  // still exported: the option's English label is taken out of the stored (JSON) compiled form.
  const compiled = compile(
    Questionnaire.parse({
      id: 'L',
      title: { es: 'L', en: 'L', pt: 'L' },
      defaultLanguage: 'es',
      languages: ['es', 'en', 'pt'],
      sections: [
        {
          id: 'S',
          title: { es: 'S', en: 'S', pt: 'S' },
          items: [
            {
              kind: 'question',
              id: 'A',
              name: 'A',
              type: 'single',
              text: { es: 'Texto', en: 'Text', pt: 'Texto pt' },
              options: [{ code: 1, label: { pt: 'Sim', es: 'Sí', en: 'Yes' } }],
            },
          ],
        },
      ],
    }),
  );
  const two = JSON.parse(JSON.stringify(compiled), (key, value: unknown) =>
    key === 'label' && (value as { en?: string } | null)?.en === 'Yes'
      ? { pt: 'Sim', es: 'Sí' }
      : value,
  ) as typeof compiled;
  const column = (language: string) =>
    buildTables(two, [], { rosters: 'wide', paradata: false, language }).main.columns.find(
      (c) => c.name === 'A',
    );

  it('uses the language asked for', () => {
    expect(column('en')?.label).toBe('Text');
  });

  it('falls back to the default language as the interview does, not to the first translation', () => {
    // No English option label: the interview shows Spanish (the default), though Portuguese is listed first.
    expect(column('en')?.valueLabels?.get(1)).toBe('Sí');
    expect(column('pt')?.label).toBe('Texto pt');
  });
});

describe('not applicable', () => {
  const routed = compile(
    Questionnaire.parse({
      id: 'EMPLEO',
      title: es('Empleo'),
      defaultLanguage: 'es',
      languages: ['es'],
      sections: [
        {
          id: 'S',
          title: es('S'),
          items: [
            {
              kind: 'question',
              id: 'WORKS',
              name: 'WORKS',
              type: 'single',
              text: es('¿Trabaja?'),
              options: [
                { code: 1, label: es('Sí') },
                { code: 2, label: es('No') },
              ],
            },
            {
              kind: 'question',
              id: 'HOURS',
              name: 'HOURS',
              type: 'numeric',
              text: es('¿Cuántas horas?'),
              showIf: 'WORKS == 1',
            },
            {
              kind: 'question',
              id: 'JOB',
              name: 'JOB',
              type: 'text',
              text: es('¿En qué trabaja?'),
              showIf: 'WORKS == 1',
            },
            {
              kind: 'question',
              id: 'MEDIA',
              name: 'MEDIA',
              type: 'multi',
              text: es('¿Qué medios usa?'),
              showIf: 'case.region == 1',
              options: [
                { code: 1, label: es('Radio') },
                { code: 2, label: es('TV') },
              ],
            },
            {
              kind: 'roster',
              id: 'HH',
              name: 'HH',
              title: es('Personas'),
              count: { type: 'open', max: 10 },
              items: [
                { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: es('Edad') },
                {
                  kind: 'question',
                  id: 'VOTE',
                  name: 'VOTE',
                  type: 'yesno',
                  text: es('¿Votó?'),
                  showIf: 'AGE >= 18',
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  const people: ExportInterview[] = [
    {
      ...base,
      id: 'n1',
      caseId: null,
      mode: 'CAPI',
      // Works, but left the hours and the job unanswered.
      answers: { WORKS: 1, HH: [{ AGE: 40, VOTE: 1 }, { AGE: 12 }] },
      context: { case: { region: 1 } },
    },
    {
      ...base,
      id: 'n2',
      caseId: null,
      mode: 'CAPI',
      // Does not work (hours and job skipped); region 2 is not asked about media.
      answers: { WORKS: 2, HH: [{ AGE: 30 }] },
      context: { case: { region: 2 } },
    },
  ];
  const pick = (t: { columns: { name: string }[]; rows: unknown[][] }, names: string[]) =>
    t.rows.map((r) => names.map((n) => r[t.columns.findIndex((c) => c.name === n)]));

  it('writes the NA code where routing skipped a question, and leaves unanswered ones empty', () => {
    const { main } = buildTables(routed, people, { rosters: 'wide', paradata: false });
    expect(
      pick(main, ['HOURS', 'JOB', 'MEDIA_1', 'MEDIA_2', 'AGE_1', 'VOTE_1', 'VOTE_2', 'AGE_2']),
    ).toEqual([
      [null, null, null, null, 40, 1, -7, 12],
      [-7, '-7', -7, -7, 30, null, null, null],
    ]);
    // Declared missing and labelled, like don't know and refused.
    const hours = must(
      main.columns.find((c) => c.name === 'HOURS'),
      'HOURS',
    );
    expect(hours.missing).toContain(-7);
    expect(hours.valueLabels?.get(-7)).toBe('No aplica');
    // Stata: .d don't know, .r refused, .n not applicable.
    expect([...(hours.extendedMissing ?? [])]).toEqual([
      [-8, 'd'],
      [-9, 'r'],
      [-7, 'n'],
    ]);
  });

  it('does the same in long roster tables, row by row', () => {
    const { rosters } = buildTables(routed, people, { rosters: 'long', paradata: false });
    expect(
      pick(must(rosters[0], 'the roster table'), ['interview_id', 'HH_row', 'AGE', 'VOTE']),
    ).toEqual([
      ['n1', 1, 40, 1],
      ['n1', 2, 12, -7],
      ['n2', 1, 30, null],
    ]);
  });

  it('can be turned off (analysis tables keep skipped questions empty)', () => {
    const { main } = buildTables(routed, people, {
      rosters: 'wide',
      paradata: false,
      notApplicable: false,
    });
    expect(pick(main, ['HOURS', 'JOB'])).toEqual([
      [null, null],
      [null, null],
    ]);
  });
});
