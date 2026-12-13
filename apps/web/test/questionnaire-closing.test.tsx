import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuestionnairesSection } from '../src/designer/ProjectPages.js';

const row = (state: string) => ({
  id: 'q1',
  name: 'Hogares',
  modes: ['CAPI'],
  draftRevision: 1,
  updatedAt: '2026-12-01T00:00:00Z',
  latestVersion: { version: 1, status: 'published', publishedAt: '2026-12-01T00:00:00Z' },
  publishedVersions: 1,
  state,
  successorId: null,
});

function mockFetch(state: string, closing: Record<string, number>) {
  const posts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = url.replace('/api/v1', '');
      let body: unknown = [];
      if (path === '/auth/me')
        body = {
          user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
          tenantId: 't1',
          tenants: [],
          mfaState: 'ok',
          memberships: [{ role: 'project_manager', projectId: null }],
          permissions: [],
          access: { state: 'ok', message: null },
        };
      else if (path === '/projects/p')
        body = {
          id: 'p',
          name: 'Household',
          status: 'active',
          modesEnabled: ['CAPI'],
          settings: {},
        };
      else if (path === '/projects/p/questionnaires') body = [row(state)];
      else if (path === '/projects/p/questionnaires/q1/closing') body = closing;
      else if (path === '/projects/p/questionnaires/q1/state' && method === 'POST') {
        const sent = JSON.parse(String(init?.body)) as { reopenCases?: boolean };
        posts.push(sent);
        body = { ...row('active'), casesClosed: 0, casesReopened: sent.reopenCases ? 5 : 0 };
      }
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return posts;
}

afterEach(() => vi.unstubAllGlobals());

function renderSection() {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QuestionnairesSection
          projectId="p"
          project={undefined}
          canWeb={false}
          canPaper={false}
          panel={null}
          onPanel={() => {}}
          onDistribution={() => {}}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const menu = async (user: ReturnType<typeof userEvent.setup>, item: string) => {
  const [button] = await screen.findAllByRole('button', { name: 'Actions for Hogares' });
  await user.click(button!);
  await user.click(await screen.findByRole('menuitem', { name: item }));
};

describe('closing and reopening a questionnaire’s fieldwork', () => {
  it('says how many cases close, how many stay open, and that reopening may bring them back', async () => {
    const user = userEvent.setup();
    mockFetch('active', { closable: 5, keptOpen: 2, closedCases: 0 });
    renderSection();
    await menu(user, 'Close fieldwork…');
    const dialog = await screen.findByRole('dialog', { name: 'Close fieldwork for “Hogares”' });
    const cases = await within(dialog).findByTestId('complete-cases');
    expect(cases.textContent).toMatch(/5 pending cases will close\./);
    expect(cases.textContent).toMatch(/2 cases stay open/);
    expect(cases.textContent).toMatch(/you can choose to reopen these cases too/);
  });

  it('offers to reopen the cases its closing closed, and sends the choice', async () => {
    const user = userEvent.setup();
    const posts = mockFetch('completed', { closable: 0, keptOpen: 0, closedCases: 5 });
    renderSection();
    await menu(user, 'Reopen');
    const dialog = await screen.findByRole('dialog', { name: 'Reopen fieldwork for “Hogares”' });
    const box = await within(dialog).findByRole('checkbox', {
      name: 'Also reopen the 5 cases the closing closed',
    });
    expect(box).toHaveProperty('checked', true);
    await user.click(within(dialog).getByRole('button', { name: 'Reopen' }));
    await waitFor(() =>
      expect(posts).toEqual([{ state: 'active', successorId: null, reopenCases: true }]),
    );
    expect(await screen.findByText('Hogares and 5 cases were reopened.')).toBeTruthy();
  });

  it('leaves the cases closed when asked to', async () => {
    const user = userEvent.setup();
    const posts = mockFetch('completed', { closable: 0, keptOpen: 0, closedCases: 5 });
    renderSection();
    await menu(user, 'Reopen');
    const dialog = await screen.findByRole('dialog', { name: 'Reopen fieldwork for “Hogares”' });
    await user.click(await within(dialog).findByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(posts).toEqual([{ state: 'active', successorId: null }]));
  });
});
