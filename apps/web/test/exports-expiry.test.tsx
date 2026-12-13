import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExportsTab } from '../src/analysis/ExportsTab.js';

afterEach(() => vi.unstubAllGlobals());

function renderTab(role: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api/v1', '');
      let body: unknown = [];
      if (path === '/auth/me')
        body = {
          user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
          tenantId: 't1',
          tenants: [],
          mfaState: 'ok',
          memberships: [{ role, projectId: null }],
          permissions: [],
          access: { state: 'ok', message: null },
        };
      else if (path === '/projects/p/exports')
        body = [
          {
            id: 'e1',
            options: { format: 'csv' },
            personal: false,
            status: 'done',
            fileName: 'data.csv',
            size: 2048,
            rows: 10,
            error: null,
            createdAt: '2026-12-10T10:00:00Z',
            availableUntil: '2026-12-17T10:00:00Z',
            downloads: { count: 0, last: null },
          },
        ];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ExportsTab projectId="p" /> }),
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

describe('the exports page', () => {
  it('says files are deleted and when, and links the final disposition of each case', async () => {
    renderTab('project_manager');
    expect((await screen.findByTestId('exports-expiry')).textContent).toMatch(
      /Each file is deleted a few days after it is made.*download it and keep it/,
    );
    expect(await screen.findByText(/^deleted on /)).toBeTruthy();
    const finals = screen.getByTestId('exports-dispositions');
    expect(
      within(finals)
        .getByRole('link', { name: 'Download the final disposition of each case (CSV)' })
        .getAttribute('href'),
    ).toBe('/api/v1/projects/p/metrics/dispositions.csv');
  });
});
