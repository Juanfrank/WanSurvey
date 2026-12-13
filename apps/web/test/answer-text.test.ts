import { compile, createInterview } from '@wansurvey/logic';
import { describe, expect, it } from 'vitest';
import { answerText } from '../src/answerText.js';

const es = (s: string) => ({ es: s });
const session = createInterview(
  compile({
    id: 'Q',
    title: es('Q'),
    defaultLanguage: 'es',
    languages: ['es'],
    sections: [
      {
        id: 'S',
        title: es('S'),
        items: [
          {
            kind: 'question',
            id: 'G',
            name: 'G',
            type: 'grid',
            text: es('¿Cómo califica…?'),
            rows: [
              { code: 'a', label: es('Tiempo de espera') },
              { code: 'b', label: es('Personal') },
            ],
            options: [
              { code: 4, label: es('Bueno') },
              { code: 5, label: es('Muy bueno') },
            ],
          },
          { kind: 'question', id: 'D', name: 'D', type: 'date', text: es('¿Fecha?') },
        ],
      },
    ],
  }),
  { mode: 'CAPI', language: 'es' },
);

/** Answers in review read as words: a grid as its rows, a date in the regional format. */
describe('answers as a person reads them', () => {
  it('shows a grid as its rows with the label of each answer, not as JSON', () => {
    expect(answerText({ a: 4, b: 5, c: 3 }, session, 'G')).toBe(
      'Tiempo de espera: Bueno (4) · Personal: Muy bueno (5) · c: 3',
    );
    expect(answerText({ a: { $special: 'DK' } }, session, 'G')).toMatch(/^Tiempo de espera: /);
    expect(answerText({}, session, 'G')).toBe('—');
  });

  it('writes a date in the regional format', () => {
    expect(answerText('1984-08-16', session, 'D')).toBe(
      new Date('1984-08-16T12:00:00Z').toLocaleDateString('en', { timeZone: 'UTC' }),
    );
  });
});
