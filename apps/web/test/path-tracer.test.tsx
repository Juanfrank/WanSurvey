import { compile, createInterview } from '@wansurvey/logic';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PathTracer } from '../src/preview/panels.js';

const en = (s: string) => ({ en: s });
const session = createInterview(
  compile({
    id: 'Q',
    title: en('Q'),
    defaultLanguage: 'en',
    languages: ['en'],
    sections: [
      {
        id: 'S',
        title: en('S'),
        items: [
          {
            kind: 'question',
            id: 'WORKS',
            name: 'WORKS',
            type: 'single',
            text: en('Do you work?'),
            options: [
              { code: 1, label: en('Yes') },
              { code: 2, label: en('No') },
            ],
          },
          {
            kind: 'question',
            id: 'HOURS',
            name: 'HOURS',
            type: 'numeric',
            text: en('Hours?'),
            showIf: 'WORKS == 1',
          },
          {
            kind: 'question',
            id: 'WHY',
            name: 'WHY',
            type: 'text',
            text: en('Why not?'),
            variants: { CAPI: { visibleInMode: false } },
          },
        ],
      },
    ],
  }),
  { mode: 'CAPI', language: 'en' },
);
session.setAnswer('WORKS', 1);

/** The preview's tracer reads as words: conditions, answers and modes. */
describe('the path tracer', () => {
  it('says why in words, with the answer label and the mode name', () => {
    render(<PathTracer session={session} onJump={() => {}} />);
    const row = (key: string) =>
      screen.getByTestId('tracer').querySelector(`[data-key="${key}"]`)?.textContent ?? '';
    expect(row('WORKS')).toContain('1 · Yes');
    expect(row('HOURS')).toMatch(/Shown because this holds: .*Yes/);
    expect(row('HOURS')).not.toContain('WORKS == 1');
    expect(row('WHY')).toContain('Face to face');
    expect(row('WHY')).not.toContain('CAPI');
  });
});
