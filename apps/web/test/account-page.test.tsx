import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router as appRouter } from '../src/router.js';
import { ConfirmHost } from '../src/ui/confirm.js';

const me = {
  user: { id: 'u', email: 'ana@agency.org', name: 'Ana', firstName: 'Ana', totpEnabled: false },
  tenantId: 't1',
  tenants: [{ id: 't1', slug: 'demo', name: 'Demo Research' }],
  singleTenant: true,
  mfaState: 'ok',
  authMethod: 'password',
  memberships: [{ role: 'interviewer', projectId: null }],
  permissions: [],
  access: { state: 'ok', message: null },
  terms: { version: 1, acceptedVersion: 1, accepted: true },
};
const session = (id: string, current: boolean, device: [string | null, string | null]) => ({
  id,
  createdAt: '2026-12-12T08:00:00Z',
  lastSeenAt: '2026-12-12T09:30:00Z',
  method: 'password',
  device: { browser: device[0], os: device[1] },
  current,
});

/** The API as the account page talks to it; `calls` keeps the writes it received. */
function mockApi(sessions: ReturnType<typeof session>[]) {
  const calls: string[] = [];
  let list = sessions;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      const ok = (body: unknown, status = 200) =>
        new Response(body === null ? null : JSON.stringify(body), { status });
      if (method !== 'GET') calls.push(`${method} ${path}`);
      if (path === '/auth/me') return ok(me);
      if (path === '/auth/methods') return ok({ password: true, singleTenant: true });
      if (path === '/auth/sessions') return ok(list);
      if (path === '/auth/sessions/revoke-others') {
        const n = list.filter((s) => !s.current).length;
        list = list.filter((s) => s.current);
        return ok({ revoked: n });
      }
      const one = /^\/auth\/sessions\/(.+)$/.exec(path);
      if (one && method === 'DELETE') {
        list = list.filter((s) => s.id !== one[1]);
        return ok(null, 204);
      }
      return ok({ message: 'not found' }, 404);
    }),
  );
  return calls;
}

function renderAt(path: string) {
  const router = createRouter({
    routeTree: appRouter.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
      <ConfirmHost />
    </QueryClientProvider>,
  );
  return router;
}

afterEach(() => vi.unstubAllGlobals());

describe('the account page: where the person is signed in', () => {
  it('lists the sessions with their devices, this one marked', async () => {
    mockApi([
      session('s1', true, ['Chrome', 'Windows']),
      session('s2', false, ['Safari', 'iOS']),
      session('s3', false, [null, null]),
    ]);
    renderAt('/account');
    const list = await screen.findByTestId('own-sessions');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('p')?.textContent)).toEqual([
      'Chrome on WindowsThis session',
      'Safari on iOS',
      'Unknown browser on unknown system',
    ]);
    expect(items[0]!.textContent).toContain('With a password');
  });

  it('signs one session out after asking, and says so', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      session('s1', true, ['Chrome', 'Windows']),
      session('s2', false, ['Safari', 'iOS']),
    ]);
    renderAt('/account');
    await user.click(
      await screen.findByRole('button', { name: 'Sign out the session of Safari on iOS' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Sign out the session of Safari on iOS',
    });
    // Cancelled first: nothing happens.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(calls).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Sign out the session of Safari on iOS' }));
    const again = await screen.findByRole('dialog');
    await user.click(within(again).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Session ended.')).toBeTruthy();
    expect(calls).toEqual(['DELETE /auth/sessions/s2']);
    await waitFor(() =>
      expect(within(screen.getByTestId('own-sessions')).getAllByRole('listitem')).toHaveLength(1),
    );
    expect(screen.getByText('No other sessions.')).toBeTruthy();
  });

  it('signs out everywhere else after asking, in a dialog of the page', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      session('s1', true, ['Chrome', 'Windows']),
      session('s2', false, ['Safari', 'iOS']),
      session('s3', false, ['Edge', 'Windows']),
    ]);
    renderAt('/account');
    await screen.findByTestId('own-sessions');
    await user.click(screen.getByRole('button', { name: 'Sign out everywhere else' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sign out everywhere else?' });
    expect(dialog.textContent).toContain('This one stays signed in.');
    await user.click(within(dialog).getByRole('button', { name: 'Sign out everywhere else' }));
    expect(await screen.findByText('2 other sessions ended.')).toBeTruthy();
    expect(calls).toEqual(['POST /auth/sessions/revoke-others']);
    // Nothing left to sign out elsewhere.
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Sign out everywhere else' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
  });

  it('signing this session out goes to the sign-in page', async () => {
    const user = userEvent.setup();
    mockApi([session('s1', true, ['Chrome', 'Windows'])]);
    const router = renderAt('/account');
    await user.click(
      await screen.findByRole('button', { name: 'Sign out the session of Chrome on Windows' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('This is the session you are using');
    await user.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});
