import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivacyRequestsPage } from '../src/admin/PrivacyRequestsPage.js';

const meWith = (role: string) => ({
  user: { id: 'u1', email: 'a@x', name: 'A', firstName: 'A', totpEnabled: true },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role, projectId: null }],
  permissions: [],
  access: { state: 'ok', message: null },
});

function mockFetch(role: string) {
  const calls: { path: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = url.replace('/api/v1', '');
      calls.push({
        path,
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      let body: unknown = {};
      if (path === '/auth/me') body = meWith(role);
      else if (path === '/privacy/subject-request')
        body = {
          cases: [
            {
              projectId: 'p1',
              projectName: 'Hogares 2026',
              caseId: 'c1',
              case: { externalId: 'H-7', status: 'finalised', anonymisedAt: null },
            },
          ],
          noContact: [{}],
          participations: [],
          suppressions: [],
        };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

function renderPage() {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: PrivacyRequestsPage,
  });
  const project = createRoute({
    getParentRoute: () => root,
    path: '/projects/$projectId',
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, project]),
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

describe('privacy requests in Administration', () => {
  it('searches the organisation by phone or e-mail and links each case found', async () => {
    const user = userEvent.setup();
    const calls = mockFetch('owner');
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    renderPage();
    await user.type(await screen.findByLabelText('Phone or e-mail'), 'ana@example.org');
    await user.type(screen.getByLabelText(/^Request reference/), 'ARCO 12');
    await user.click(screen.getByRole('button', { name: 'Search and download' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/privacy/subject-request')?.body).toEqual({
        value: 'ana@example.org',
        note: 'ARCO 12',
      }),
    );
    expect(await screen.findByRole('heading', { name: '1 case found' })).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Case H-7 in Hogares 2026' });
    expect(link.getAttribute('href')).toBe('/projects/p1?tab=cases&case=c1');
  });

  it('says whom to ask when the person may not search the whole organisation', async () => {
    mockFetch('supervisor');
    renderPage();
    expect((await screen.findByTestId('privacy-not-allowed')).textContent).toMatch(
      /Ask an administrator/,
    );
    expect(screen.queryByRole('button', { name: 'Search and download' })).toBeNull();
  });
});
