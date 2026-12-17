import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { compile, createInterview } from '@wansurvey/logic';
import { beforeEach, describe, expect, it } from 'vitest';
import { AnswersPanel } from '../src/preview/panels.js';
import { readSavedRun, savedRunKey, usePreview, type Source } from '../src/preview/usePreview.js';

const en = (s: string) => ({ en: s });
const questionnaire = (title = 'Q') => ({
  id: 'PRV',
  title: en(title),
  defaultLanguage: 'en',
  languages: ['en'],
  modes: ['CATI', 'CAPI'],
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
        { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: en('Your age?') },
        { kind: 'question', id: 'CITY', name: 'CITY', type: 'text', text: en('Your city?') },
      ],
    },
  ],
});
const draft = (title?: string): Source => ({
  kind: 'draft',
  questionnaire: questionnaire(title),
  name: 'test',
});

/** Answers the first question as the runner does. */
function answerWorks(p: ReturnType<typeof usePreview>) {
  act(() => {
    p.session?.setAnswer('WORKS', 2);
    p.session?.next();
    p.onChange();
  });
}

describe('the preview keeps its run in the browser', () => {
  beforeEach(() => localStorage.clear());

  it('restores the answers and the position when it is opened again', () => {
    const first = renderHook(() => usePreview(draft(), 'CATI'));
    answerWorks(first.result.current);
    expect(first.result.current.session?.currentKey()).toBe('AGE');
    first.unmount();

    const again = renderHook(() => usePreview(draft(), 'CATI'));
    expect(again.result.current.session?.getAnswer('WORKS')).toBe(2);
    expect(again.result.current.session?.currentKey()).toBe('AGE');
    expect(again.result.current.steps).toEqual([{ answer: 'WORKS', value: 2 }]);
  });

  it('keeps one run per mode', () => {
    const first = renderHook(() => usePreview(draft(), 'CATI'));
    answerWorks(first.result.current);
    first.unmount();
    const capi = renderHook(() => usePreview(draft(), 'CAPI'));
    expect(capi.result.current.session?.getAnswer('WORKS')).toBeNull();
  });

  it('does not restore the run of a questionnaire that changed since', () => {
    const first = renderHook(() => usePreview(draft(), 'CATI'));
    answerWorks(first.result.current);
    first.unmount();
    const changed = renderHook(() => usePreview(draft('Q changed'), 'CATI'));
    expect(changed.result.current.session?.getAnswer('WORKS')).toBeNull();
    expect(changed.result.current.session?.currentKey()).toBe('WORKS');
  });

  it('«Restart interview» forgets the kept run', () => {
    const first = renderHook(() => usePreview(draft(), 'CATI'));
    answerWorks(first.result.current);
    const key = savedRunKey(compile(questionnaire() as never), 'CATI');
    expect(readSavedRun(key)).not.toBeNull();
    act(() => first.result.current.reset());
    expect(localStorage.getItem(key)).toBeNull();
    first.unmount();
    const again = renderHook(() => usePreview(draft(), 'CATI'));
    expect(again.result.current.session?.getAnswer('WORKS')).toBeNull();
  });

  it('ignores damaged or old kept data', () => {
    const key = savedRunKey(compile(questionnaire() as never), 'CATI');
    for (const bad of ['{not json', '{"v":0}', '{"v":1,"state":{"answers":[]}}']) {
      localStorage.setItem(key, bad);
      expect(readSavedRun(key)).toBeNull();
      const { result, unmount } = renderHook(() => usePreview(draft(), 'CATI'));
      expect(result.current.session?.currentKey()).toBe('WORKS');
      unmount();
    }
  });
});

describe('the preview’s answers tab', () => {
  it('shows a table of question, answer label and code; the JSON on request', () => {
    const compiled = compile(questionnaire() as never);
    const session = createInterview(compiled, { mode: 'CATI', language: 'en' });
    session.setAnswer('WORKS', 1);
    session.setAnswer('AGE', 40);
    session.setSpecial('CITY', 'DK');
    render(<AnswersPanel session={session} compiled={compiled} />);
    const table = screen.getByTestId('answers-table');
    const row = (key: string) =>
      within(table.querySelector(`[data-key="${key}"]`) as HTMLElement)
        .getAllByRole('cell')
        .map((c) => c.textContent);
    expect(table.querySelector('[data-key="WORKS"]')?.textContent).toContain('Do you work?');
    expect(row('WORKS')).toEqual(['Yes', '1']);
    expect(row('AGE')).toEqual(['40', '—']);
    expect(row('CITY')).toEqual(['No sabe', '-8']); // the default label of DK
    const json = screen.getByTestId('answers-json');
    expect(json.closest('details')?.open).toBe(false);
    fireEvent.click(screen.getByText('View as JSON'));
    expect(json.textContent).toContain('"WORKS": 1');
  });
});
