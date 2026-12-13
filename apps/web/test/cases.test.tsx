import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { ProjectSettings } from '@wansurvey/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CasesTab, caseKpis, myGoal } from '../src/cases/CasesTab.js';
import { CaseMap } from '../src/cases/CaseMap.js';
import { DistributeDialog } from '../src/cases/DistributeDialog.js';
import { SettingsTab } from '../src/cases/SettingsTab.js';

const me = {
  user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role: 'project_manager', projectId: null }],
  permissions: [],
  access: { state: 'ok', message: null },
};
const rows = Array.from({ length: 5 }, (_, i) => ({
  id: `c${i}`,
  externalId: `HH${i}`,
  sample: { first_name: '•••', region: (i % 3) + 1 },
  status: 'fresh',
  disposition: null,
  priority: 0,
  modePreference: null,
  assignedTo: null,
  assignedName: null,
  updatedAt: '2026-10-12T00:00:00Z',
}));

function mockFetch() {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const path = url.replace('/api/v1', '');
      let body: unknown = {};
      if (path === '/auth/me') body = me;
      else if (path.startsWith('/projects/p/cases/assign')) body = { changed: 2, skipped: 0 };
      else if (path === '/projects/p/cases/c2')
        body = {
          ...rows[2],
          contacts: [],
          history: [],
          pii: { masked: true, canReveal: false, auto: false },
          anonymisedAt: null,
          canClaim: false,
          canRelease: false,
        };
      else if (/\/projects\/p\/cases\/c2\//.test(path)) body = [];
      else if (path.startsWith('/projects/p/cases'))
        body = {
          total: 5,
          page: 1,
          limit: 25,
          counts: { fresh: 5 },
          fields: [
            { name: 'first_name', label: null, type: 'text', pii: true },
            { name: 'region', label: null, type: 'number', pii: false },
          ],
          piiMasked: true,
          canReveal: true,
          rows,
        };
      else if (path.endsWith('/goals') || path.endsWith('/questionnaires')) body = [];
      else if (path === '/projects/p/assignees')
        body = [{ userId: 'i1', name: 'Ines', email: 'i@x', roles: ['interviewer'], workload: {} }];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

/** A page in a router of its own, as the case list keeps the open case in the address. */
function inRouter(ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return { router, ui: <RouterProvider router={router} /> };
}

describe('cases grid', () => {
  it('shows masked personal fields, selects ranges with Shift and assigns', async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    const page = inRouter(<CasesTab projectId="p" />);
    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {page.ui}
      </QueryClientProvider>,
    );
    const table = await screen.findByTestId('cases-table');
    // Hidden personal values read as such, not as a "•••" menu.
    await waitFor(() => expect(within(table).getAllByText('hidden')).toHaveLength(5));
    expect(screen.getByText(/Personal fields are hidden/)).toBeTruthy();

    await user.click(screen.getByLabelText('Select case HH1'));
    await user.keyboard('{Shift>}');
    await user.click(screen.getByLabelText('Select case HH3'));
    await user.keyboard('{/Shift}');
    expect(screen.getByText('3 selected')).toBeTruthy();

    await waitFor(() =>
      expect(screen.getAllByRole('option', { name: 'Ines' }).length).toBeGreaterThan(0),
    );
    await user.selectOptions(screen.getByLabelText('Assign selected to'), 'i1');
    await user.click(screen.getByRole('button', { name: 'Assign' }));
    await screen.findByText('2 cases assigned.');
    const post = calls.find((c) => c.url.endsWith('/cases/assign'))!;
    expect(JSON.parse(String(post.init!.body))).toEqual({
      caseIds: ['c1', 'c2', 'c3'],
      userId: 'i1',
    });

    const result = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);

    // A case opens with its own address, and closing it takes it out.
    await user.click(screen.getByRole('button', { name: 'Open case HH2' }));
    await waitFor(() => expect(page.router.state.location.search).toEqual({ case: 'c2' }));
    // (The ✕ beside the title, also named "Close", is for phones only: jsdom has no CSS.)
    const closers = await screen.findAllByRole('button', { name: 'Close' });
    await user.click(closers.find((b) => !b.hasAttribute('data-dialog-close'))!);
    await waitFor(() => expect(page.router.state.location.search).toEqual({}));
  });
});

describe('case figures', () => {
  it('give one card per status that adds up to the total, and filter the list', async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {inRouter(<CasesTab projectId="p" />).ui}
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('kpi-total').textContent).toBe('5'));
    const fresh = screen.getByRole('button', { name: /^Fresh\s*5/ });
    await user.click(fresh);
    expect(fresh.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(calls.some((c) => c.url.includes('status=fresh'))).toBe(true));
  });

  it('show interviewers their own work, not management figures', () => {
    const data = {
      counts: { fresh: 4, assigned: 3, in_progress: 2, finalised: 5 },
      completed: 4,
      returned: 1,
      due: 2,
    } as never;
    expect(caseKpis(data, true, false).map((k) => [k.key, k.n])).toEqual([
      ['todo', 5],
      ['due', 2],
      ['returned', 1],
      ['finalised', 5],
    ]);
    expect(caseKpis(data, true, true).at(-1)).toMatchObject({ key: 'available', n: 4 });
    const managers = caseKpis(data, false, false);
    expect(managers.map((k) => k.key)).toEqual([
      'fresh',
      'assigned',
      'in_progress',
      'finalised',
      'withdrawn',
    ]);
    expect(managers.find((k) => k.key === 'finalised')?.sub).toBe(4);
  });
});

describe('quick filters and goals', () => {
  it('filter cases not tried yet; the deadline ones need a case deadline', async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {inRouter(<CasesTab projectId="p" />).ui}
      </QueryClientProvider>,
    );
    // The filters are in a panel behind the Filters button.
    await user.click(await screen.findByRole('button', { name: /^Filters/ }));
    const untried = await screen.findByRole('button', { name: 'Not tried yet' });
    // The mocked project sets no deadline.
    expect(screen.queryByRole('button', { name: 'Overdue' })).toBeNull();
    await user.click(untried);
    expect(untried.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(calls.some((c) => c.url.includes('quick=no_attempt'))).toBe(true));
    // What is on shows as a chip, with a button to take it off.
    await user.click(
      screen.getByRole('button', { name: 'Remove filter: Quick filter Not tried yet' }),
    );
    expect(untried.getAttribute('aria-pressed')).toBe('false');
  });

  it("pick the interviewer's own goal in force, a weekly one first", () => {
    const g = (
      userId: string | null,
      frequency: string,
      state = 'on_track',
      endsOn = '2099-01-01',
    ) => ({ userId, frequency, target: 10, completes: 3, state, endsOn }) as never;
    expect(myGoal([g(null, 'weekly'), g('u1', 'daily'), g('u1', 'weekly')], 'u1')).toMatchObject({
      frequency: 'weekly',
      userId: 'u1',
    });
    expect(myGoal([g('u1', 'weekly', 'upcoming'), g('u2', 'weekly')], 'u1')).toBeUndefined();
    expect(myGoal([g('u1', 'monthly')], undefined)).toBeUndefined();
    // A goal met in a period already over is not the one in force.
    expect(
      myGoal([g('u1', 'weekly', 'met', '2026-01-31'), g('u1', 'monthly')], 'u1', '2026-11-27'),
    ).toMatchObject({ frequency: 'monthly' });
  });
});

describe('share out at random', () => {
  it('chooses the interviewers by default, leaves other roles and clerks apart and picks a team', async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    const team = { id: 'tn', name: 'Cuadrilla Norte' };
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DistributeDialog
          projectId="p"
          questionnaireId={null}
          caseIds={[]}
          people={[
            {
              userId: 'i1',
              name: 'Ines',
              email: 'i@x',
              roles: ['interviewer'],
              teams: [team],
              workload: {},
            },
            { userId: 'i2', name: 'Juan', email: 'j@x', roles: ['interviewer'], workload: {} },
            { userId: 'o1', name: 'Olga', email: 'o@x', roles: ['owner'], workload: {} },
            // A role that only keys paper forms (the organisation's matrix): not to the field.
            {
              userId: 'k1',
              name: 'Kati',
              email: 'k@x',
              roles: ['interviewer'],
              interviews: false,
              teams: [team],
              workload: {},
            },
          ]}
          onClose={() => {}}
          onDone={() => {}}
        />
      </QueryClientProvider>,
    );
    const everyone = screen.getByRole('checkbox', { name: 'All interviewers' });
    expect((everyone as HTMLInputElement).checked).toBe(true);
    // Everyone's roles are shown.
    expect(
      (screen.getByRole('checkbox', { name: 'Juan (Interviewer)' }) as HTMLInputElement).checked,
    ).toBe(true);
    const clerk = screen.getByRole('checkbox', {
      name: 'Kati (Interviewer; keys paper forms only)',
    }) as HTMLInputElement;
    expect(clerk.checked).toBe(false);
    const owner = screen.getByRole('checkbox', { name: /Olga/ }) as HTMLInputElement;
    expect(owner.checked).toBe(false);
    expect(screen.getByText('Other roles (2 people)')).toBeTruthy();
    expect(screen.getByText(/\(Owner\)/)).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Team'), 'tn');
    expect(
      (screen.getByRole('checkbox', { name: 'Juan (Interviewer)' }) as HTMLInputElement).checked,
    ).toBe(false);
    // The team's members who interview: not its clerk.
    expect(clerk.checked).toBe(false);
    await waitFor(() => {
      const last = calls.filter((c) => c.url.endsWith('/cases/distribute/preview')).at(-1);
      expect(JSON.parse(String(last?.init?.body)).userIds).toEqual(['i1']);
    });
  });
});

describe('project settings', () => {
  it('saves the personal data and assignment mode switches', async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    const project = {
      id: 'p',
      name: 'P',
      code: 'P',
      status: 'active',
      languages: ['en'],
      modesEnabled: [],
      settings: { ...ProjectSettings.parse({}), revealToInterviewers: true },
    };
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsTab project={project} />
      </QueryClientProvider>,
    );
    const reveal = await screen.findByRole('checkbox', {
      name: /Show interviewers the personal data/,
    });
    expect(reveal).toHaveProperty('checked', true);
    await user.click(reveal);
    await user.click(screen.getByRole('radio', { name: /Open pool/ }));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Settings saved.');
    const patch = calls.find((c) => c.init?.method === 'PATCH')!;
    expect(patch.url).toMatch(/\/projects\/p$/);
    // The setup wizard's progress is left out: the API keeps what it has.
    const { setup: _setup, ...defaults } = ProjectSettings.parse({});
    expect(JSON.parse(String(patch.init!.body))).toEqual({
      settings: { ...defaults, revealToInterviewers: false, assignmentMode: 'pool' },
    });
    const result = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});

describe('case map', () => {
  it('lists the points as a table and starts geocoding', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        const path = url.replace('/api/v1', '');
        let body: unknown = {};
        if (path === '/auth/me') body = me;
        else if (path.endsWith('/cases-map'))
          body = [
            {
              caseId: 'c1',
              externalId: 'HH1',
              status: 'fresh',
              lat: -12.05,
              lng: -77.04,
              quality: 'house',
            },
          ];
        else if (path.endsWith('/geocode/status'))
          body = {
            enabled: true,
            job: { running: false, total: 3, done: 3, found: 2, notFound: 1, failed: 0 },
          };
        else if (path.endsWith('/geocode')) body = { running: true, total: 3 };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    const user = userEvent.setup();
    const opened: string[] = [];
    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <CaseMap projectId="p" onOpen={(id) => opened.push(id)} />
      </QueryClientProvider>,
    );
    await screen.findByText('Addresses: 2 found, 1 not found, 0 failed.');
    expect(screen.getByText(/sent to OpenStreetMap Nominatim/)).toBeTruthy();
    await user.click(screen.getByText('1 point as a table'));
    await user.click(screen.getByRole('button', { name: 'HH1' }));
    expect(opened).toEqual(['c1']);
    expect(screen.getByText('-12.05000, -77.04000')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Find addresses on the map' })).toBeTruthy(),
    );
    await user.click(screen.getByRole('button', { name: 'Find addresses on the map' }));
    expect(calls.some((c) => c.url.endsWith('/geocode') && c.init?.method === 'POST')).toBe(true);
    const result = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
