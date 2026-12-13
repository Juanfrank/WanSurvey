import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { ProjectSettings } from '@wansurvey/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectStatusSection } from '../src/analysis/ProjectStatusSection.js';
import { ConfirmHost } from '../src/ui/confirm.js';

const project = (status: string) => ({
  id: 'p',
  name: 'Household 2027',
  code: 'HH27',
  status,
  languages: ['es'],
  modesEnabled: ['CAPI'],
  timezone: 'America/Lima',
  settings: ProjectSettings.parse({}),
});

const closeout = {
  openCases: 5,
  openInterviews: 0,
  pendingReview: 2,
  exportsDone: 1,
  lastExportAt: '2026-12-10T10:00:00Z',
  lastExportAvailableUntil: '2026-12-17T10:00:00Z',
  activeShareLinks: 0,
  projectMembers: 0,
  casesToClose: 4,
  casesKeptOpen: 1,
  casesClosedByClosing: 0,
};

function mockFetch(role: string, status: string, extra: Record<string, unknown> = {}) {
  const calls: { path: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = url.replace('/api/v1', '');
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      let out: unknown = [];
      if (path === '/auth/me')
        out = {
          user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
          tenantId: 't1',
          tenants: [],
          mfaState: 'ok',
          memberships: [{ role, projectId: null }],
          permissions: [],
          access: { state: 'ok', message: null },
        };
      else if (path === '/projects/p' && method === 'PATCH')
        out = { ...project(body.status), casesClosed: 4 };
      else if (path === '/projects/p') out = project(status);
      else if (path === '/projects/p/closeout') out = { ...closeout, status, ...extra };
      return new Response(JSON.stringify(out), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

function renderSection(status: string) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const app = createRoute({ getParentRoute: () => root, id: 'app', component: () => <Outlet /> });
  const routes = [
    createRoute({
      getParentRoute: () => app,
      path: '/settings',
      component: () => (
        <>
          <ProjectStatusSection project={project(status) as never} />
          <ConfirmHost />
        </>
      ),
    }),
    createRoute({
      getParentRoute: () => app,
      path: '/projects/$projectId',
      component: () => null,
      validateSearch: (s: Record<string, unknown>): { tab?: string } =>
        typeof s.tab === 'string' ? { tab: s.tab } : {},
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren([app.addChildren(routes)]),
    history: createMemoryHistory({ initialEntries: ['/settings'] }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const item = async (key: string) =>
  (await screen.findByTestId('closeout')).querySelector(`li[data-item="${key}"]`) as HTMLElement;

describe('closing a project', () => {
  it('says how many cases close and what becomes of pending reviews, then confirms it', async () => {
    const user = userEvent.setup();
    const calls = mockFetch('project_manager', 'active');
    renderSection('active');
    expect((await item('casesToClose')).textContent).toMatch(
      /On closing, 4 pending cases close .*as “Fieldwork closed”/,
    );
    expect((await item('casesKeptOpen')).textContent).toMatch(/1 case on a device .*stays open/);
    // Whoever runs the project does not review: told who can, without a link to a queue.
    const review = await item('pendingReview');
    expect(review.getAttribute('data-open')).toBe('true');
    expect(review.textContent).toMatch(/2 interviews waiting for review\. Finish them first/);
    expect(review.textContent).toMatch(/only an administrator can review them/);
    expect(within(review).queryByRole('link')).toBeNull();
    // An export whose file is deleted is not a final copy.
    const exports = await item('exports');
    expect(exports.getAttribute('data-open')).toBe('true');
    expect(exports.textContent).toMatch(/Its file is deleted on .*download it before then/);
    expect(within(exports).getByRole('link', { name: 'Go to Export' }).getAttribute('href')).toBe(
      '/projects/p?tab=exports',
    );

    await user.click(screen.getByRole('button', { name: 'Close the project' }));
    const ask = await screen.findByRole('dialog');
    expect(ask.textContent).toMatch(/4 pending cases close/);
    expect(ask.textContent).toMatch(/1 case on a device .*stays open/);
    expect(ask.textContent).toMatch(/2 interviews waiting for review/);
    await user.click(within(ask).getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'closed' }),
    );
    expect((await screen.findByTestId('lifecycle-message')).textContent).toMatch(
      /4 pending cases were closed/,
    );
  });

  it('links whoever reviews to the queue', async () => {
    mockFetch('admin', 'active');
    renderSection('active');
    const review = await item('pendingReview');
    expect(
      within(review).getByRole('link', { name: 'Open the review queue' }).getAttribute('href'),
    ).toBe('/projects/p?tab=review');
  });

  it('reminds to download the export before archiving', async () => {
    const user = userEvent.setup();
    mockFetch('project_manager', 'closed', { casesClosedByClosing: 4, casesToClose: 0 });
    renderSection('closed');
    expect((await item('casesClosedByClosing')).textContent).toMatch(
      /closed 4 pending cases; reopening gives them back/,
    );
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    const ask = await screen.findByRole('dialog');
    expect(ask.textContent).toMatch(/latest export’s file is deleted on .*before archiving/);
  });
});
