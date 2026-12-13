import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CasesTab } from '../src/cases/CasesTab.js';

// The device's storage (IndexedDB): case c1 is downloaded here.
vi.mock('../src/interview/device.js', () => ({
  deviceState: async () => ({ cases: [{ caseId: 'c1' }], waiting: 0, closed: [], lastSync: null }),
}));

const me = {
  user: { id: 'iv', email: 'iv@x', name: 'Iv', firstName: 'Iv', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role: 'interviewer', projectId: 'p' }],
  permissions: [],
  access: { state: 'ok', message: null },
};
const row = (id: string, status: string) => ({
  id,
  externalId: id.toUpperCase(),
  sample: {},
  status,
  disposition: null,
  priority: 0,
  modePreference: null,
  assignedTo: 'iv',
  assignedName: 'Iv',
  updatedAt: '2026-12-01T00:00:00Z',
});

function mockFetch(offline: boolean) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api/v1', '').split('?')[0];
      if (path === '/auth/me') return new Response(JSON.stringify(me), { status: 200 });
      if (offline) throw new TypeError('Failed to fetch');
      const body =
        path === '/projects/p'
          ? { id: 'p', name: 'P', status: 'active', modesEnabled: ['CAPI'], languages: ['es'] }
          : path === '/projects/p/cases'
            ? {
                total: 2,
                page: 1,
                limit: 20,
                counts: { assigned: 2 },
                fields: [],
                assignmentMode: 'assigned',
                piiMasked: false,
                autoReveal: false,
                canReveal: false,
                rows: [row('c1', 'assigned'), row('c2', 'assigned')],
              }
            : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

function show() {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <CasesTab projectId="p" /> }),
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

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

describe("an interviewer's cases and this device", () => {
  it('marks which cases are on this device and which need a connection', async () => {
    mockFetch(false);
    show();
    await waitFor(() => expect(screen.getAllByTestId('device-badge')).toHaveLength(2));
    const here = document.querySelector('[data-case="C1"]')!;
    const there = document.querySelector('[data-case="C2"]')!;
    expect(within(here as HTMLElement).getByTestId('device-badge').textContent).toBe(
      'On this device',
    );
    expect(within(there as HTMLElement).getByTestId('device-badge').textContent).toBe(
      'Online only',
    );
    expect(screen.getByTestId('cases-device-line').textContent).toMatch(
      /1 of your cases is downloaded to this device\. Go to My device/,
    );
  });

  it('without a connection, says so and leads to My device instead of «0 cases»', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    mockFetch(true);
    show();
    const notice = await screen.findByTestId('cases-offline');
    expect(notice.textContent).toMatch(/No connection: the case list needs one/);
    expect(within(notice).getByRole('link', { name: 'Go to My device' }).getAttribute('href')).toBe(
      '/projects/p/device',
    );
    expect(screen.getByTestId('cases-count').textContent).toBe('');
  });
});
