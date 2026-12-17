import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Questionnaire } from '@wansurvey/schema';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorColumn } from '../src/designer/page/EditorColumn.js';
import { type Draft, locate } from '../src/designer/tree.js';
import { diagnose, type DraftApi } from '../src/designer/useDraft.js';
import { ConfirmHost } from '../src/ui/confirm.js';

const draft = (): Draft =>
  Questionnaire.parse({
    id: 'T',
    title: { en: 'T' },
    defaultLanguage: 'en',
    languages: ['en'],
    sections: [
      {
        id: 'S1',
        title: { en: 'One' },
        items: [
          {
            kind: 'question',
            id: 'A',
            name: 'A',
            type: 'single',
            text: { en: 'A?' },
            options: [
              { code: 1, label: { en: 'Yes' } },
              { code: 2, label: { en: 'No' } },
              { code: 3, label: { en: 'Maybe' } },
            ],
            skips: [{ when: 'A == 2', to: 'C' }],
          },
          {
            kind: 'question',
            id: 'B',
            name: 'B',
            type: 'numeric',
            text: { en: 'B?' },
            showIf: 'A == 2',
          },
          { kind: 'question', id: 'C', name: 'C', type: 'text', text: { en: 'C?' } },
        ],
      },
    ],
  });

/** Version 1 was published before answer 3 was added. */
function mockFetch() {
  const published = draft();
  const a = locate(published, 'A')!.node as { options: { code: number }[] };
  a.options = a.options.filter((o) => o.code !== 3);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api/v1', '');
      let body: unknown = [];
      if (path === '/projects/p/questionnaires/q/versions')
        body = [{ version: 1, status: 'published' }];
      else if (path === '/projects/p/questionnaires/q/versions/1') body = { definition: published };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

function Harness({ onDraft }: { onDraft(d: Draft): void }) {
  const [d, setD] = useState(draft);
  const editorRef = useRef<HTMLElement>(null);
  const api = {
    diagnostics: diagnose(d).diagnostics,
    change: (next: Draft) => {
      setD(next);
      onDraft(next);
    },
  } as unknown as DraftApi;
  return (
    <EditorColumn
      d={api}
      quiet={false}
      draft={d}
      selected="A"
      setSelected={() => {}}
      canEdit
      canComment={false}
      sameItem={undefined}
      openOnItem={0}
      commentsLabel="Comments"
      commentsOpen={false}
      setCommentsOpen={() => {}}
      setSavingToLibrary={() => {}}
      lang="en"
      variables={[]}
      renameTick={0}
      editorRef={editorRef}
      projectId="p"
      qid="q"
      onGoSettings={() => {}}
    />
  );
}

function renderEditor() {
  mockFetch();
  const drafts: Draft[] = [];
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Harness onDraft={(d) => drafts.push(d)} />
      <ConfirmHost />
    </QueryClientProvider>,
  );
  const codes = () =>
    (locate(drafts.at(-1) ?? draft(), 'A')!.node as { options: { code: number }[] }).options.map(
      (o) => o.code,
    );
  return { drafts, codes };
}

describe('removing an answer option', () => {
  it('says which published versions have it and which rules use it, and keeps it on cancel', async () => {
    const user = userEvent.setup();
    const { drafts } = renderEditor();
    await user.click(screen.getByRole('button', { name: 'Remove option 2' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Remove answer 2 of A?')).toBeTruthy();
    const text = dialog.textContent ?? '';
    expect(text).toContain('Published version 1 has it');
    expect(text).toContain('These rules compare with it and would stop working:');
    expect(text).toContain('• A, skip 1');
    expect(text).toContain('• B, “Show only if”');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(drafts).toHaveLength(0);
  });

  it('removes it when confirmed; the problem then names the rule and goes to it', async () => {
    const user = userEvent.setup();
    const { codes } = renderEditor();
    await user.click(screen.getByRole('button', { name: 'Remove option 2' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove the answer' }));
    await waitFor(() => expect(codes()).toEqual([1, 3]));

    const problems = screen.getByTestId('item-problems');
    expect(problems.textContent).toContain('Code 2 is not an answer of A (in skip 1)');
    // The skip also has the warning that it lets "Don't know" through: the button of this problem.
    const go = within(problems)
      .getAllByRole('button', { name: 'Go to skip 1' })
      .find((b) => b.parentElement?.textContent?.includes('Code 2 is not an answer'));
    await user.click(go!);
    expect(screen.getByRole('tab', { name: 'Logic' }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-rule')).toBe('skips[0]'));
  });

  it('removes an answer no version and no rule has without asking', async () => {
    const user = userEvent.setup();
    const { codes } = renderEditor();
    await user.click(screen.getByRole('button', { name: 'Remove option 3' }));
    await waitFor(() => expect(codes()).toEqual([1, 2]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
