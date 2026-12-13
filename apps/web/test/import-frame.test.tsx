import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CasesTab } from '../src/cases/CasesTab.js';
import { ImportTab } from '../src/cases/ImportTab.js';

const me = {
  user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role: 'project_manager', projectId: null }],
  permissions: [],
  access: { state: 'ok', message: null },
};

function mockFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      let body: unknown = [];
      if (path === '/auth/me') body = me;
      else if (path === '/projects/p/imports' && method === 'POST')
        body = {
          id: 'imp1',
          fileName: 'hogares.csv',
          headers: ['id_hogar', 'region'],
          rows: 4,
          preview: [['H1', '1']],
          suggested: {
            columns: [
              { kind: 'externalId' },
              { kind: 'sample', field: 'region', type: 'number', pii: false },
            ],
            existing: 'skip',
            skipInvalid: false,
          },
          duplicateOf: null,
        };
      else if (path === '/projects/p/imports/imp1/mapping')
        body = {
          total: 4,
          valid: 4,
          invalid: 0,
          empty: 0,
          existing: 0,
          toCreate: 4,
          toUpdate: 0,
          issues: [],
        };
      else if (path === '/projects/p/imports/imp1/commit')
        body = { created: 4, updated: 0, skipped: 0 };
      else if (path.startsWith('/projects/p/cases'))
        body = {
          total: 0,
          page: 1,
          limit: 25,
          counts: {},
          fields: [],
          piiMasked: false,
          canReveal: false,
          rows: [],
        };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

function show(ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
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

describe('loading a sample into the frame', () => {
  it('counts units, not cases, and says what comes next', async () => {
    mockFetch();
    const user = userEvent.setup();
    show(<ImportTab inPanel projectId="p" target="frame" onDone={() => {}} />);
    expect(await screen.findByRole('heading', { name: '1. Upload the file' })).toBeTruthy();
    expect(screen.getByText(/Loading them creates no cases/)).toBeTruthy();

    await user.upload(
      screen.getByLabelText('Sample file (.csv or .xlsx)'),
      new File(['id_hogar,region\nH1,1\n'], 'hogares.csv', { type: 'text/csv' }),
    );
    await user.click(screen.getByRole('button', { name: 'Upload and read' }));
    await user.click(await screen.findByRole('button', { name: 'Check the file' }));
    const report = await screen.findByTestId('import-report');
    expect(report.textContent).toContain('New units in the frame');
    expect(report.textContent).not.toContain('New cases');
    expect(screen.getByTestId('load-frame-help').textContent).toMatch(/does not create cases/);

    await user.click(screen.getByRole('button', { name: 'Load 4 units into the frame' }));
    expect((await screen.findByTestId('import-next')).textContent).toMatch(
      /select the sample\. Cases are created/,
    );
  });
});

describe('an empty case list', () => {
  it('offers who may load a sample the way to it', async () => {
    mockFetch();
    const user = userEvent.setup();
    const onImport = vi.fn();
    show(<CasesTab projectId="p" onImport={onImport} />);
    const none = await screen.findByTestId('cases-none');
    expect(none.textContent).toMatch(/Sampling selector/);
    await user.click(screen.getByRole('button', { name: 'Import sample' }));
    expect(onImport).toHaveBeenCalled();
  });
});
