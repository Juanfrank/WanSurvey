import { compile } from '@wansurvey/logic';
import { describe, expect, it } from 'vitest';
import { personalVariables } from '../src/privacy/personal-variables.js';

const text = (name: string, extra: object = {}) => ({
  kind: 'question' as const,
  id: name,
  name,
  type: 'text' as const,
  text: { en: name },
  ...extra,
});

describe('personalVariables', () => {
  it('lists personal questions and their "Other, specify" text, and nothing else', () => {
    const compiled = compile({
      id: 'P',
      title: { en: 'P' },
      defaultLanguage: 'en',
      languages: ['en'],
      sections: [
        {
          id: 'S',
          title: { en: 'S' },
          items: [
            text('AGE'),
            text('NAME', { personal: true }),
            {
              kind: 'roster',
              name: 'HH',
              count: { type: 'fixed', n: 2 },
              id: 'R',
              items: [text('PHONE', { personal: true })],
            },
          ],
        },
      ],
    });
    expect([...personalVariables(compiled)].sort()).toEqual([
      'NAME',
      'NAME_OTHER',
      'PHONE',
      'PHONE_OTHER',
    ]);
  });
});
