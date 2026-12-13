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
import { CaseDrawer } from '../src/cases/list/CaseDrawer.js';

const me = {
  user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role: 'project_manager', projectId: null }],
  permissions: [],
  access: { state: 'ok', message: null },
};

const theCase = {
  id: 'c1',
  externalId: 'HH1',
  sample: {},
  status: 'assigned',
  disposition: null,
  priority: 0,
  modePreference: null,
  assignedTo: 'i1',
  assignedName: 'Ines',
  updatedAt: '2026-12-01T00:00:00Z',
  contacts: [],
  history: [
    {
      type: 'withdrawn',
      details: { reason: 'Vivienda desocupada' },
      at: '2026-12-01T00:00:00Z',
      actor: 'PM',
    },
  ],
  pii: { masked: false, canReveal: false, auto: false },
  anonymisedAt: null,
  canClaim: false,
  canRelease: false,
  checkedOutAt: '2026-12-02T09:00:00Z',
};

function mockFetch(shown: Record<string, unknown> = theCase) {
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
      let body: unknown = [];
      if (path === '/auth/me') body = me;
      else if (path === '/projects/p/cases/c1')
        body = method === 'PATCH' ? { ...theCase, status: 'withdrawn' } : shown;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

function renderDrawer() {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <CaseDrawer projectId="p" caseId="c1" fields={[]} onClose={() => {}} />,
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

describe('withdrawing a case from its panel', () => {
  it('asks first, warns that it is on a device, and sends the optional reason', async () => {
    const user = userEvent.setup();
    const calls = mockFetch();
    renderDrawer();
    // The reason of an earlier withdrawal shows in the history.
    await screen.findByText(/«Vivienda desocupada»/);
    await user.click(await screen.findByRole('button', { name: 'Withdraw case' }));
    const ask = await screen.findByRole('dialog', { name: 'Withdraw case HH1' });
    expect(within(ask).getByTestId('withdraw-on-device').textContent).toMatch(
      /on an interviewer’s device since .*no longer taken/,
    );
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await user.type(within(ask).getByLabelText(/^Reason/), 'Duplicado de HH9');
    await user.click(within(ask).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
        status: 'withdrawn',
        reason: 'Duplicado de HH9',
      }),
    );
  });

  it('says that marking the wrong person cannot be undone', async () => {
    const user = userEvent.setup();
    mockFetch();
    renderDrawer();
    await user.click(await screen.findByRole('button', { name: 'Wrong person' }));
    expect((await screen.findByTestId('misidentified-final')).textContent).toMatch(
      /cannot be undone/,
    );
  });

  it('names the reopening after how the case closed: only an expired one is "expired"', async () => {
    const closed = { ...theCase, status: 'finalised', checkedOutAt: null, canReopen: true };
    mockFetch({ ...closed, closure: 'fieldwork_closed', disposition: 'FIELDWORK_CLOSED' });
    renderDrawer();
    expect(await screen.findByRole('button', { name: 'Reopen the case' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reopen the expired case' })).toBeNull();
  });

  it('calls an expired case expired when it offers to reopen it', async () => {
    mockFetch({
      ...theCase,
      status: 'finalised',
      checkedOutAt: null,
      canReopen: true,
      closure: 'expired',
      disposition: 'EXPIRED',
    });
    renderDrawer();
    expect(await screen.findByRole('button', { name: 'Reopen the expired case' })).toBeTruthy();
  });
});
