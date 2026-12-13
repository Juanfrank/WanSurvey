import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { household } from '@wansurvey/fixtures';
import { Questionnaire } from '@wansurvey/schema';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublishDialog } from '../src/designer/PublishDialog.js';
import { VersionsPanel } from '../src/designer/page/VersionsPanel.js';
import { ConfirmHost } from '../src/ui/confirm.js';

const version = (n: number, status: string, openInterviews: number, onDevices = 0) => ({
  version: n,
  status,
  hash: `h${n}`,
  hasMapping: false,
  publishedAt: '2026-12-01T10:00:00Z',
  publishedBy: null,
  retiredAt: status === 'retired' ? '2026-12-02T10:00:00Z' : null,
  openInterviews,
  onDevices,
});

/** The API as these screens read it: the project, its questionnaires and their versions. */
function mockApi(projectStatus: string, questionnaireState: string, versions: object[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api/v1', '').split('?')[0];
      const body =
        path === '/auth/me'
          ? { user: { id: 'u1', name: 'PM' }, memberships: [], permissions: [] }
          : path === '/projects/p'
            ? { id: 'p', name: 'P', status: projectStatus, languages: ['es'], modesEnabled: [] }
            : path === '/projects/p/questionnaires'
              ? [{ id: 'q', state: questionnaireState }]
              : path === '/projects/p/questionnaires/q/versions'
                ? versions
                : path === '/projects/p/questionnaires/q/publish-check'
                  ? {
                      ok: true,
                      schemaIssues: [],
                      diagnostics: [],
                      scenarios: [],
                      breaking: [],
                      mappingProblems: [],
                      unchanged: false,
                      previousVersion: 3,
                      draftRevision: 7,
                    }
                  : path === '/projects/p/questionnaires/q/approval'
                    ? { required: false }
                    : { definition: household };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );

afterEach(() => vi.unstubAllGlobals());

const statusOf = (n: number) =>
  within(document.querySelector<HTMLElement>(`[data-version="${n}"]`)!).getByTestId(
    'version-status',
  ).textContent;

describe('published versions in the field', () => {
  const draft = Questionnaire.parse(household);

  it('says which version new interviews get, and what older ones are still used for', async () => {
    mockApi('active', 'active', [
      version(3, 'published', 0),
      version(2, 'published', 2),
      version(1, 'retired', 1),
    ]);
    wrap(
      <VersionsPanel
        projectId="p"
        qid="q"
        name="Household"
        canPublish={false}
        canEdit={false}
        draft={draft}
        onRestore={() => {}}
      />,
    );
    await screen.findByTestId('versions');
    expect(statusOf(3)).toBe('Current version: new interviews get it');
    expect(statusOf(2)).toBe('Earlier: 2 interviews in progress still on it');
    expect(statusOf(1)).toBe('Retired · 1 interview in progress still on it');
  });

  it('a closed questionnaire has no version that new interviews get', async () => {
    mockApi('active', 'completed', [version(2, 'published', 0), version(1, 'published', 0)]);
    wrap(
      <VersionsPanel
        projectId="p"
        qid="q"
        name="Household"
        canPublish={false}
        canEdit={false}
        draft={draft}
        onRestore={() => {}}
      />,
    );
    await screen.findByTestId('versions');
    await waitFor(() =>
      expect(statusOf(2)).toBe('Latest version published (takes no new interviews)'),
    );
    expect(statusOf(1)).toBe('Earlier: no interviews in progress on it');
  });

  it('publishing while in the field says what happens to the interviews under way', async () => {
    mockApi('active', 'active', [version(3, 'published', 1), version(2, 'published', 2)]);
    wrap(
      <PublishDialog
        projectId="p"
        qid="q"
        draft={draft}
        flush={async () => 7}
        onClose={() => undefined}
        onPublished={() => undefined}
      />,
    );
    const effect = await screen.findByTestId('publish-effect');
    await waitFor(() =>
      expect(effect.textContent).toBe(
        'Fieldwork is open: new interviews will use version 4; the 3 interviews in progress end on the version they started on.',
      ),
    );
  });

  it('publishing in a draft project says the version reaches nobody yet', async () => {
    mockApi('draft', 'active', []);
    wrap(
      <PublishDialog
        projectId="p"
        qid="q"
        draft={draft}
        flush={async () => 7}
        onClose={() => undefined}
        onPublished={() => undefined}
      />,
    );
    expect((await screen.findByTestId('publish-effect')).textContent).toBe(
      'The project is still a draft: version 4 reaches nobody until fieldwork opens.',
    );
  });

  /** What the retire confirmation says for version `n`, then it is cancelled. */
  async function retireText(n: number) {
    const user = userEvent.setup();
    wrap(
      <>
        <VersionsPanel
          projectId="p"
          qid="q"
          name="Household"
          canPublish
          canEdit={false}
          draft={draft}
          onRestore={() => {}}
        />
        <ConfirmHost />
      </>,
    );
    await screen.findByTestId('versions');
    await user.click(screen.getAllByRole('button', { name: `Actions for version ${n}` })[0]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Retire' }));
    const dialog = await screen.findByRole('dialog');
    const text = dialog.querySelector('p')!.textContent;
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    return text;
  }

  it('retiring the current version says new interviews go back to the one before', async () => {
    mockApi('active', 'active', [version(3, 'published', 2, 4), version(2, 'published', 0)]);
    expect(await retireText(3)).toBe(
      [
        'Retire version 3? New interviews will no longer use it; those made on it are kept.',
        'It is the current version: once it is retired, new interviews go back to version 2.',
        '2 interviews started on this version are still open: they are finished and sent on it.',
        '4 cases downloaded to tablets have this version and have not been started: they move to version 2 when each tablet syncs. Those started before, offline, are still received on this version.',
      ].join('\n\n'),
    );
  });

  it('retiring an older version keeps new interviews on the current one', async () => {
    mockApi('active', 'active', [version(3, 'published', 0), version(2, 'published', 0, 1)]);
    expect(await retireText(2)).toBe(
      [
        'Retire version 2? New interviews will no longer use it; those made on it are kept.',
        'New interviews keep using version 3.',
        '1 case downloaded to a tablet has this version and has not been started: it moves to version 3 when the tablet syncs. If it is started before, offline, the interview is still received on this version.',
      ].join('\n\n'),
    );
  });

  it('retiring the only published version says nobody can start the questionnaire', async () => {
    mockApi('active', 'active', [version(1, 'published', 0)]);
    expect(await retireText(1)).toBe(
      [
        'Retire version 1? New interviews will no longer use it; those made on it are kept.',
        'It is the only published version: once it is retired nobody can start this questionnaire until you publish another.',
      ].join('\n\n'),
    );
  });
});
