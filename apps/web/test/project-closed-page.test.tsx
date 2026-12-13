import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectPage } from '../src/designer/ProjectPages.js';

afterEach(() => vi.unstubAllGlobals());

describe('a project the person can no longer open', () => {
  it('says the project was closed and leads back to Projects, instead of an empty page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const path = url.replace('/api/v1', '');
        if (path === '/auth/me')
          return new Response(
            JSON.stringify({
              user: { id: 'u1', email: 'r@x', name: 'Rev', firstName: 'Rev', totpEnabled: false },
              tenantId: 't1',
              tenants: [],
              mfaState: 'ok',
              // The session no longer lists the closed project for a field role.
              memberships: [],
              permissions: [],
              access: { state: 'ok', message: null },
            }),
            { status: 200 },
          );
        if (path === '/projects/p')
          return new Response(
            JSON.stringify({ code: 'PROJECT_CLOSED', message: 'This project is closed' }),
            { status: 403 },
          );
        return new Response('[]', { status: 200 });
      }),
    );
    const root = createRootRoute({ component: () => <Outlet /> });
    const app = createRoute({ getParentRoute: () => root, id: 'app', component: () => <Outlet /> });
    const routes = [
      createRoute({
        getParentRoute: () => app,
        path: '/projects/$projectId',
        component: () => <ProjectPage />,
        validateSearch: (s: Record<string, unknown>): { tab?: string } =>
          typeof s.tab === 'string' ? { tab: s.tab } : {},
      }),
      createRoute({ getParentRoute: () => app, path: '/projects', component: () => null }),
    ];
    const router = createRouter({
      routeTree: root.addChildren([app.addChildren(routes)]),
      history: createMemoryHistory({ initialEntries: ['/projects/p?tab=review'] }),
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const note = await screen.findByTestId('project-unavailable');
    expect(note.textContent).toMatch(/This project was closed: field roles .* no longer see it/);
    expect(within(note).getByRole('link', { name: 'Back to Projects' }).getAttribute('href')).toBe(
      '/projects',
    );
  });
});
