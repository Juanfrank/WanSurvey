import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectPeople } from '../src/team/ProjectPeople.js';
import { InviteForm } from '../src/team/members/InviteForm.js';

const me = {
  user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role: 'project_manager', projectId: 'p1' }],
  permissions: ['projects.update'],
  access: { state: 'ok', message: null },
};

function mockFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api/v1', '');
      let body: unknown = {};
      if (path === '/auth/me') body = me;
      else if (path === '/projects/p1/people')
        body = {
          members: [],
          candidates: [{ id: 'u2', name: 'Bea', email: 'bea@x' }],
          grantable: ['interviewer', 'supervisor'],
          sensitive: {},
          canManage: true,
          inviters: [{ name: 'Ada Admin', email: 'ada@x' }],
        };
      else if (path === '/tenant/roles') body = { roles: [], overrides: {} };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

function show(ui: ReactNode) {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: '/', component: () => ui });
  const users = createRoute({
    getParentRoute: () => root,
    path: '/admin/users',
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, users]),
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

describe('adding people to a project', () => {
  it('tells who cannot invite which administrators can, with a way to write to them', async () => {
    mockFetch();
    const user = userEvent.setup();
    show(<ProjectPeople projectId="p1" />);
    await user.click(await screen.findByRole('button', { name: /Add a user/ }));
    await user.type(screen.getByLabelText('User'), 'zoe');
    expect(screen.getByText(/Nobody matches/)).toBeTruthy();
    const ask = screen.getByTestId('ask-to-invite');
    expect(ask.textContent).toMatch(/Only an administrator of the organisation/);
    const write = screen.getByRole('link', { name: 'Write to Ada Admin' });
    expect(write.getAttribute('href')).toMatch(/^mailto:ada@x\?subject=/);
  });
});

describe('an invitation started from a project', () => {
  it('gives its first role in that project, not the whole organisation', async () => {
    mockFetch();
    show(
      <InviteForm
        passwords
        grantable={['interviewer']}
        projects={[
          { id: 'p0', name: 'Otro' },
          { id: 'p1', name: 'Hogares' },
        ]}
        projectId="p1"
        onCancel={() => {}}
        onInvited={async () => {}}
        errorText={() => ''}
      />,
    );
    const scope = await screen.findByLabelText('Where 1');
    expect((scope as HTMLSelectElement).value).toBe('p1');
  });
});
