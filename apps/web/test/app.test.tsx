import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, nextRouteFor, ssoStartUrl } from '../src/api.js';
import { useMe } from '../src/routes/AppLayout.js';
import { router as appRouter } from '../src/router.js';

function mockFetch(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const hit = routes[url.replace('/api/v1', '')] ?? {
        status: 404,
        body: { message: 'not found' },
      };
      return new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 });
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
    </QueryClientProvider>,
  );
  return router;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'ws_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
});

const me = (access: 'ok' | 'no_role', mfaState = 'ok') => ({
  user: { id: 'u', email: 'ana@agency.org', name: 'Ana', firstName: 'Ana', totpEnabled: false },
  tenantId: 't1',
  tenants: [
    { id: 't1', slug: 'demo', name: 'Demo Research' },
    { id: 't2', slug: 'demo2', name: 'Second Agency' },
  ],
  mfaState,
  memberships: access === 'ok' ? [{ role: 'interviewer', projectId: null }] : [],
  permissions: [],
  access:
    access === 'ok'
      ? { state: 'ok', message: null }
      : {
          state: 'no_role',
          message:
            'Your account is active, but no role has been assigned to you in Demo Research yet.',
        },
});

describe('api client', () => {
  it('sends the CSRF token on writes only, with cookies', async () => {
    document.cookie = 'ws_csrf=abc%2B1';
    const calls = mockFetch({ '/x': { body: { ok: true } } });
    await api('/x');
    await api('/x', { method: 'POST', body: { a: 1 } });
    expect((calls[0]!.init.headers as Record<string, string>)['x-csrf-token']).toBeUndefined();
    expect((calls[1]!.init.headers as Record<string, string>)['x-csrf-token']).toBe('abc+1');
    expect(calls[1]!.init.credentials).toBe('include');
  });

  it("takes production's __Host- CSRF cookie over a bare one left from before", async () => {
    const jar = vi
      .spyOn(document, 'cookie', 'get')
      .mockReturnValue('ws_csrf=old; __Host-ws_csrf=p%2B2');
    const calls = mockFetch({ '/x': { body: { ok: true } } });
    await api('/x', { method: 'POST', body: {} });
    expect((calls[0]!.init.headers as Record<string, string>)['x-csrf-token']).toBe('p+2');
    jar.mockRestore();
  });

  it('routes people according to their session', () => {
    expect(nextRouteFor({ mfaState: 'pending', access: { state: 'ok', message: null } })).toBe(
      '/login/2fa',
    );
    expect(nextRouteFor({ mfaState: 'enroll', access: { state: 'ok', message: null } })).toBe(
      '/login/2fa/setup',
    );
    expect(nextRouteFor({ mfaState: 'ok', access: { state: 'no_role', message: 'x' } })).toBe(
      '/waiting',
    );
    expect(nextRouteFor({ mfaState: 'ok', access: { state: 'ok', message: null } })).toBeNull();
    expect(ssoStartUrl('ana@agency.org')).toBe(
      '/api/v1/auth/sso/start?email=ana%40agency.org&returnTo=%2F',
    );
    expect(ssoStartUrl({ org: 'pj' })).toBe('/api/v1/auth/sso/start?org=pj&returnTo=%2F');
  });
});

describe('the signed-in person kept for working offline', () => {
  const ask = async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useMe(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    return result.current;
  };
  afterEach(() => localStorage.clear());

  it('is used without a connection', async () => {
    localStorage.setItem('wansurvey.me', JSON.stringify(me('ok')));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    expect((await ask()).data?.user.email).toBe('ana@agency.org');
    expect(localStorage.getItem('wansurvey.me')).not.toBeNull();
  });

  it('is forgotten when the server says the session has ended', async () => {
    localStorage.setItem('wansurvey.me', JSON.stringify(me('ok')));
    mockFetch({ '/auth/me': { status: 401, body: { statusCode: 401, message: 'Sign in' } } });
    expect((await ask()).error).toBeInstanceOf(ApiError);
    expect(localStorage.getItem('wansurvey.me')).toBeNull();
  });
});

describe('screens', () => {
  it('login explains a Microsoft sign-in failure', async () => {
    mockFetch({ '/auth/methods': { body: { password: false, microsoftNeedsEmail: true } } });
    renderAt('/login?sso_error=domain_not_allowed');
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Your e-mail domain is not allowed for this organisation.',
    );
    expect(await screen.findByRole('button', { name: 'Sign in with Microsoft' })).toBeTruthy();
  });

  it('sends someone without a role to the waiting page and says why in the interface language', async () => {
    mockFetch({ '/auth/me': { body: me('no_role') } });
    const router = renderAt('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/waiting'));
    expect(await screen.findByTestId('access-message')).toHaveProperty(
      'textContent',
      'Your account is active, but no role has been assigned to you in Demo Research yet. An administrator of Demo Research has been notified and needs to give you access before you can work here.',
    );
    expect(screen.getByRole('button', { name: 'Switch' })).toBeTruthy(); // other organisation offered
  });

  it('without passwords, an invitation is accepted by signing in to the organisation that sent it', async () => {
    mockFetch({ '/auth/methods': { body: { password: false, microsoftNeedsEmail: true } } });
    window.history.pushState({}, '', '/accept-invitation?org=pj');
    try {
      renderAt('/accept-invitation?org=pj');
      expect(
        await screen.findByText(
          'Sign in with your Microsoft work account to accept your invitation.',
        ),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Sign in with Microsoft' })).toBeTruthy();
      // The organisation comes from the link: no e-mail to find it, no password.
      expect(screen.queryByLabelText('E-mail')).toBeNull();
      expect(screen.queryByLabelText('Password')).toBeNull();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('shows the password form only when the server says password sign-in is on', async () => {
    mockFetch({ '/auth/methods': { body: { password: true, microsoftNeedsEmail: true } } });
    renderAt('/login');
    expect(await screen.findByLabelText('Password')).toBeTruthy();
  });

  it('with password sign-in off (the default), no password, reset or two-step offer anywhere', async () => {
    const admin = {
      ...me('ok'),
      memberships: [{ role: 'owner', projectId: null }],
      permissions: ['users.read', 'users.manage', 'tenant.manage'],
      authMethod: 'sso',
    };
    mockFetch({
      '/auth/methods': { body: { password: false, microsoftNeedsEmail: true } },
      '/auth/me': { body: admin },
      '/users': {
        body: [
          {
            id: 'u',
            email: 'ana@agency.org',
            name: 'Ana',
            firstName: 'Ana',
            totpEnabled: false,
            status: 'active',
            idCode: null,
            memberships: [{ role: 'owner', projectId: null }],
            awaitingRole: false,
            twoStepRequired: false,
            hasPassword: false,
            workload: [],
          },
        ],
      },
    });
    renderAt('/admin/users?twoStep=off');
    // The table is there (the row's roles), and nothing of the app's two-step sign-in.
    expect((await screen.findAllByText(/Whole organisation/)).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/Two-step sign-in/).length).toBe(0);
    expect(screen.queryByTestId('enable-2fa')).toBeNull();
    // The two-step pages lead home.
    const router = renderAt('/login/2fa/setup');
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/login/2fa/setup'));
  });

  it('sends signed-out visitors to the login page', async () => {
    mockFetch({ '/auth/me': { status: 401, body: { code: 'UNAUTHENTICATED' } } });
    const router = renderAt('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});
