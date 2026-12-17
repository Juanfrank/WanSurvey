import { act, render, screen, within } from '@testing-library/react';
import i18next from 'i18next';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { allTypes, household } from '@wansurvey/fixtures';
import { compile, createInterview, type InterviewSession } from '@wansurvey/logic';
import type { AnswerValue, Mode } from '@wansurvey/schema';
import { PaperForm } from '../src/PaperForm.js';
import { QuestionView } from '../src/QuestionView.js';
import { expectNoAxeViolations } from './axe.js';

const compiled = compile(allTypes);

/** Every path item of the all-types sample, rendered at once, wired to a real session. */
function AllQuestions({ session, mode }: { session: InterviewSession; mode: Mode }) {
  const [, setRev] = useState(0);
  const bump = () => setRev((r) => r + 1);
  return (
    <div>
      {session.path().map((entry) => (
        <QuestionView
          key={entry.key}
          session={session}
          entry={entry}
          mode={mode}
          lang="en"
          showAllErrors={false}
          onAnswer={(k: string, v: AnswerValue) => {
            session.setAnswer(k, v);
            bump();
          }}
          onSpecial={(k, kind) => {
            if (kind) session.setSpecial(k, kind);
            else session.clearAnswer(k);
            bump();
          }}
          onConfirm={(k, r, on = true) => {
            if (on) session.confirmWarning(k, r);
            else session.unconfirmWarning(k, r);
            bump();
          }}
        />
      ))}
    </div>
  );
}

function setup(mode: Mode) {
  const session = createInterview(compiled, { mode, now: () => new Date('2026-10-12T00:00:00Z') });
  const user = userEvent.setup();
  const utils = render(<AllQuestions session={session} mode={mode} />);
  const q = (key: string) => within(document.querySelector(`[data-qkey="${key}"]`) as HTMLElement);
  return { session, user, q, ...utils };
}

describe('answer controls', () => {
  it.each(['CATI', 'CAPI', 'CAWI'] as const)(
    'every question type renders without axe violations in %s',
    async (mode) => {
      const { container } = setup(mode);
      await expectNoAxeViolations(container);
    },
  );

  it('single choice: radios, dropdown, and buttons for respondents', async () => {
    const { user, q, session } = setup('CAWI');
    await user.click(q('Q_SINGLE').getByLabelText('Mango'));
    expect(session.getAnswer('Q_SINGLE')).toBe(3);
    // The dropdown searches as you type (accents ignored); Enter picks the highlighted option.
    await user.type(q('Q_DROPDOWN').getByRole('combobox'), 'chi');
    expect(
      q('Q_DROPDOWN')
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Chile']);
    await user.keyboard('{Enter}');
    expect(session.getAnswer('Q_DROPDOWN')).toBe(2);
    expect(q('Q_DROPDOWN').getByTestId('chosen-option').textContent).toMatch(/Chile/);
  });

  it('multi choice handles exclusive options and other-specify', async () => {
    const { user, q, session } = setup('CAPI');
    await user.click(q('Q_MULTI').getByLabelText(/Bus$/));
    await user.click(q('Q_MULTI').getByLabelText(/Otro$/));
    expect(session.getAnswer('Q_MULTI')).toEqual([1, 4]);
    await user.type(q('Q_MULTI').getByLabelText('Please specify'), 'Boat');
    expect(session.getAnswer('Q_MULTI_OTHER')).toBe('Boat');
    await user.click(q('Q_MULTI').getByLabelText(/Ninguno$/));
    expect(session.getAnswer('Q_MULTI')).toEqual([99]);
    expect(session.getAnswer('Q_MULTI_OTHER')).toBeNull(); // cleared with the "other" option
  });

  it('numeric, text, date and time inputs', async () => {
    const { user, q, session } = setup('CAPI');
    await user.type(q('Q_NUMBER').getByRole('textbox'), '7,5');
    expect(session.getAnswer('Q_NUMBER')).toBe(7.5);
    await user.clear(q('Q_NUMBER').getByRole('textbox'));
    await user.type(q('Q_NUMBER').getByRole('textbox'), 'abc');
    expect(q('Q_NUMBER').getByText('Enter a number')).toBeTruthy();
    await user.type(q('Q_CITY').getByRole('textbox'), 'Cusco');
    expect(session.getAnswer('Q_CITY')).toBe('Cusco');
    const date = document.querySelector('[data-qkey="Q_DATE"] input') as HTMLInputElement;
    await user.type(date, '1990-05-04');
    expect(session.getAnswer('Q_DATE')).toBe('1990-05-04');
  });

  it('a time is typed in hours and minutes, with a step of one minute (no seconds)', async () => {
    const { user, session } = setup('CAPI');
    const time = document.querySelector('[data-qkey="Q_TIME"] input') as HTMLInputElement;
    expect(time.type).toBe('time');
    expect(time.step).toBe('60');
    await user.type(time, '14:30');
    expect(session.getAnswer('Q_TIME')).toBe('14:30');
    // Dates keep their own control, with no step.
    const date = document.querySelector('[data-qkey="Q_DATE"] input') as HTMLInputElement;
    expect(date.hasAttribute('step')).toBe(false);
  });

  it('soft checks show a confirmation', async () => {
    const { user, q, session } = setup('CAPI');
    await user.type(q('Q_NUMBER').getByRole('textbox'), '2');
    await user.click(q('Q_NUMBER').getByLabelText(/I have checked this answer/));
    expect(session.validate('Q_NUMBER').canProceed).toBe(true);
    // The confirmation can be taken back.
    await user.click(q('Q_NUMBER').getByLabelText(/I have checked this answer/));
    expect(session.validate('Q_NUMBER').canProceed).toBe(false);
  });

  it('scales, grid and ranking', async () => {
    const { user, q, session } = setup('CATI');
    await user.click(q('Q_NPS').getByLabelText('10 – Muy probable'));
    expect(session.getAnswer('Q_NPS')).toBe(10);
    await user.click(q('Q_GRID').getAllByLabelText(/Bueno$/)[0]!);
    await user.click(q('Q_GRID').getAllByLabelText(/Malo$/)[1]!);
    expect(session.getAnswer('Q_GRID')).toEqual({ water: 3, power: 1 });
    await user.click(q('Q_RANK').getByRole('button', { name: 'Move Empleo up' }));
    expect(session.getAnswer('Q_RANK')).toEqual([1, 3, 2]);
  });

  it('a scale of more than 7 points wraps on a narrow question; up to 7 stay in a row', () => {
    const { q } = setup('CAWI');
    // 0–10: one row from 34rem of question width, two rows of 6 from 18.375rem, else a list
    // with the ends' words beside their points (container queries, which jsdom does not apply).
    const nps = document.querySelector<HTMLElement>('[data-qkey="Q_NPS"] [data-scale]')!;
    expect(nps.dataset.layout).toBe('responsive');
    expect(nps.className).toContain('grid-cols-1');
    expect(nps.className).toContain('@min-[18.375rem]:grid-cols-(--scale-two-rows)');
    expect(nps.className).toContain('@min-[34rem]:grid-cols-(--scale-row)');
    expect(nps.style.getPropertyValue('--scale-two-rows')).toBe('repeat(6, minmax(0, 1fr))');
    expect(nps.style.getPropertyValue('--scale-row')).toBe('repeat(11, minmax(0, 1fr))');
    const zero = q('Q_NPS').getByLabelText('0 – Nada probable').closest('label')!;
    expect(zero.textContent).toBe('0Nada probable');
    const likert = document.querySelector<HTMLElement>('[data-qkey="Q_LIKERT"] [data-scale]')!;
    expect(likert.dataset.layout).toBe('row');
    expect(likert.style.gridTemplateColumns).toBe('repeat(5, minmax(0, 1fr))');
    expect(
      q('Q_LIKERT').getByLabelText('1 – Muy en desacuerdo').closest('label')!.textContent,
    ).toBe('1');
  });

  it('ranking keeps the focus on the moved option and announces its new rank', async () => {
    const { user, q } = setup('CAWI');
    const up = () => q('Q_RANK').getByRole('button', { name: 'Move Empleo up' });
    await user.click(up());
    expect(document.activeElement).toBe(up());
    expect(q('Q_RANK').getByTestId('rank-announce').textContent).toMatch(/Empleo.*2.*3/);
    // At the top its up arrow is disabled, so the focus moves to its down arrow.
    await user.click(up());
    expect(document.activeElement).toBe(
      q('Q_RANK').getByRole('button', { name: 'Move Empleo down' }),
    );
    expect(q('Q_RANK').getByTestId('rank-announce').textContent).toMatch(/Empleo.*1.*3/);
  });

  it('fields with an error carry aria-invalid, warnings do not', async () => {
    const { user, q } = setup('CAWI');
    const age = q('Q_NUMBER').getByRole('textbox');
    await user.type(age, 'abc');
    expect(age.getAttribute('aria-invalid')).toBe('true');
    await user.clear(age);
    expect(age.getAttribute('aria-invalid')).toBeNull();
  });

  it('special codes are offered to interviewers only', () => {
    expect(
      setup('CATI')
        .q('Q_SINGLE')
        .getByRole('button', { name: /Refused/ }),
    ).toBeTruthy();
  });

  it('respondents see no special-code buttons', () => {
    expect(
      setup('CAWI')
        .q('Q_SINGLE')
        .queryByRole('button', { name: /Refused/ }),
    ).toBeNull();
  });

  it('shows the interviewer instruction only in interviewer modes', () => {
    expect(setup('CATI').q('Q_SINGLE').getByRole('note').textContent).toBe('LEA LAS OPCIONES');
  });
});

describe('PaperForm (PAPI)', () => {
  it('numbers questions, prints codes and routing instructions', async () => {
    const { container } = render(<PaperForm compiled={compile(household)} lang="en" />);
    const q = (n: string) =>
      within(container.querySelector(`[data-paper-q="${n}"]`) as HTMLElement);
    expect(q('Q1').getByText('¿Acepta participar?')).toBeTruthy();
    expect(
      q('Q1').getByText('If Q1 is “No” (2) or Q1 is Refused → end the interview (refusal)'),
    ).toBeTruthy();
    expect(
      q('Q4').getByText(
        "If Q4 is not “Casado/a” (1) or Q4 is Don't know or Q4 is Refused → go to Q6",
      ),
    ).toBeTruthy();
    expect(q('Q5').getByText('¿Cómo se llama [su esposa / su esposo]?')).toBeTruthy();
    expect(q('Q2').getByText('-8')).toBeTruthy(); // DK code printed
    expect(screen.getByText('Repeat for each row (up to 10)')).toBeTruthy();
    expect(q('Q20').getByText('Ask only if Q19 is one of “Pozo” (2), “Río” (3)')).toBeTruthy();
    expect(q('Q11').getByText('If Q11 < 5 → go to the next person')).toBeTruthy();
    // Machine-readable: circles to fill, one box per character for the phone, grids in an annex.
    expect(q('Q1').getAllByRole('img', { name: /^\d+ / }).length).toBeGreaterThan(1);
    const phone = container.querySelector('[data-paper-q] .paper-boxes[aria-label="Write in"]');
    expect(phone?.children.length).toBe(10);
    const annex = screen.getByTestId('paper-annex');
    expect(within(annex).getByText(/Table 1/)).toBeTruthy();
    expect(container.querySelector('[data-annex-ref="1"]')?.textContent).toMatch(/table 1/);
    await expectNoAxeViolations(container);
  });

  it('prints outcomes by name and "pase al final" in Spanish', async () => {
    await act(() => i18next.changeLanguage('es'));
    const { container } = render(<PaperForm compiled={compile(household)} lang="es" />);
    const text = container.textContent ?? '';
    expect(text).toContain('→ termine la entrevista (rechazo)');
    expect(text).toContain('→ pase al final');
    expect(text).not.toMatch(/REFUSAL|SCREENED_OUT|a el final/);
  });

  it('prints dates in day, month and year boxes, with 00 allowed when approximate', () => {
    const def = structuredClone(household);
    const d4 = def.sections
      .flatMap((s) => s.items as { name?: string; approximateDate?: boolean }[])
      .find((i) => i.name === 'D4_LASTVISIT')!;
    d4.approximateDate = true;
    render(<PaperForm compiled={compile(def)} lang="en" />);
    expect(screen.getAllByRole('img', { name: 'Year' }).length).toBeGreaterThan(0);
    expect(screen.getByText(/Write 00 for an unknown day or month/)).toBeTruthy();
  });
});

describe('autofill of the respondent’s own data (WCAG 1.3.5)', () => {
  const ask = (id: string, text: string, format?: 'email' | 'phone') => ({
    kind: 'question',
    id,
    name: id,
    type: 'text',
    ...(format ? { format } : {}),
    text: { en: text },
  });
  const contact = compile({
    id: 'CONTACT',
    title: { en: 'Contact' },
    defaultLanguage: 'en',
    languages: ['en'],
    sections: [
      {
        id: 'S',
        title: { en: 'S' },
        items: [
          ask('MAIL', 'Your e-mail', 'email'),
          ask('TEL', 'Your phone', 'phone'),
          ask('CITY', 'Your city'),
        ],
      },
    ],
  } as never);
  const autofill = (mode: Mode) => {
    const session = createInterview(contact, { mode, now: () => new Date('2026-10-12T00:00:00Z') });
    const { unmount, container } = render(<AllQuestions session={session} mode={mode} />);
    const out = ['MAIL', 'TEL', 'CITY'].map((k) =>
      container.querySelector(`[data-qkey="${k}"] input`)!.getAttribute('autocomplete'),
    );
    unmount();
    return out;
  };

  it('lets the browser fill in e-mail and phone on the respondent’s own device', () => {
    expect(autofill('CAWI')).toEqual(['email', 'tel', 'off']);
  });

  it.each(['CAPI', 'CATI'] as const)('keeps it off on the interviewer’s device (%s)', (mode) => {
    expect(autofill(mode)).toEqual(['off', 'off', 'off']);
  });
});
