import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Questionnaire } from '@wansurvey/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublishDialog } from '../src/designer/PublishDialog.js';

const draft = Questionnaire.parse({
  id: 'T',
  title: { en: 'T' },
  defaultLanguage: 'en',
  languages: ['en', 'es'],
  sections: [{ id: 'S1', title: { en: 'One', es: 'Uno' }, items: [] }],
});

const check = {
  ok: false,
  schemaIssues: [],
  diagnostics: [
    {
      severity: 'error',
      code: 'missing_translation',
      message: 'Missing es translation',
      msg: { id: 'missing_translation', params: { langs: 'es' } },
      itemId: 'A1',
      field: 'options[1].label',
    },
    {
      severity: 'error',
      code: 'missing_translation',
      message: 'Missing es translation',
      msg: { id: 'missing_translation', params: { langs: 'es' } },
      field: 'title',
    },
  ],
  scenarios: [],
  breaking: [],
  mappingProblems: [],
  unchanged: false,
  previousVersion: null,
  draftRevision: 3,
};

afterEach(() => vi.unstubAllGlobals());

describe('the publish dialog', () => {
  it('names where each problem is, with the way there', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        // The versions and the project's questionnaires (what publishing does to fieldwork).
        const body = url.endsWith('/publish-check')
          ? check
          : url.endsWith('/versions') || url.endsWith('/questionnaires')
            ? []
            : url.endsWith('/auth/me')
              ? { user: { id: 'u1' }, tenantId: 't1', memberships: [], permissions: [] }
              : { required: false, draftRevision: 3, current: null, requests: [] };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    const onGoTo = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PublishDialog
          projectId="p"
          qid="q"
          draft={draft}
          flush={async () => 3}
          onClose={() => {}}
          onPublished={() => {}}
          onGoTo={onGoTo}
        />
      </QueryClientProvider>,
    );
    expect(
      (await screen.findByText(/Missing translation: es \(in option 2\)/)).textContent,
    ).toMatch(/^Go to A1 /);
    expect(
      screen.getByText(/Missing translation: es \(in the questionnaire’s title\)/),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Go to A1' }));
    expect(onGoTo).toHaveBeenLastCalledWith('A1');
    await user.click(screen.getByRole('button', { name: 'Go to the questionnaire settings' }));
    expect(onGoTo).toHaveBeenLastCalledWith(null);
  });
});
