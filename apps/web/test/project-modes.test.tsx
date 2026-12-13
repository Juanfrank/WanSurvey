import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { ProjectSettings } from '@wansurvey/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsTab } from '../src/cases/SettingsTab.js';
import { DashboardTab, type LiveSnapshot } from '../src/analysis/DashboardTab.js';
import { RetentionNotice } from '../src/analysis/RetentionNotice.js';
import { CawiTab } from '../src/cawi/CawiTab.js';

/** A project as the API returns it, with the modes and languages under test. */
const projectOf = (modesEnabled: string[], languages = ['es']) => ({
  id: 'p',
  name: 'P',
  code: 'P',
  status: 'active',
  languages,
  modesEnabled,
  settings: ProjectSettings.parse({}),
});

const meAs = (role: string) => ({
  user: { id: 'u1', email: 'u@x', name: 'U', firstName: 'U', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role, projectId: null }],
  permissions: [],
  access: { state: 'ok', message: null },
});

function mockFetch(role: string, project: ReturnType<typeof projectOf>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api/v1', '');
      let body: unknown = [];
      if (path === '/auth/me') body = meAs(role);
      else if (path === '/projects/p') body = project;
      else if (path.startsWith('/projects/p/live/risks'))
        body = { interviewers: [], expiringSoon: 0, soonHours: 24 };
      else if (path === '/projects/p/questionnaires')
        body = [{ id: 'q1', name: 'Q', publishedVersions: 1 }];
      else if (path.startsWith('/projects/p/open-link')) body = null;
      else if (path.startsWith('/projects/p/privacy/retention-preview'))
        body = { due: 0, more: false };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

/** The live stream: one snapshot as soon as the dashboard listens. */
function mockStream(snap: LiveSnapshot) {
  class FakeSource {
    static CLOSED = 2;
    readyState = 1;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
      if (type === 'snapshot')
        setTimeout(() => fn(new MessageEvent('snapshot', { data: JSON.stringify(snap) })), 0);
    }
    close() {}
  }
  vi.stubGlobal('EventSource', FakeSource);
}

afterEach(() => vi.unstubAllGlobals());

function renderIn(ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const snapshot: LiveSnapshot = {
  at: '2026-12-13T10:00:00Z',
  target: 100,
  completes: 10,
  byMode: { CAWI: 10 },
  byDay: [],
  plan: { today: '2026-12-13', startsOn: null, endsOn: null },
  quotas: [],
  field: { cases: 20, byStatus: { fresh: 10 }, byDisposition: {}, callbacksDue: 0 },
  funnel: null,
  active: null,
};

describe('settings of the modes a project does not run', () => {
  it('lists only the topics and legal bases of its modes, and names the others', async () => {
    const user = userEvent.setup();
    const project = projectOf(['CAPI', 'CAWI']);
    mockFetch('project_manager', project);
    renderIn(<SettingsTab project={project} />);
    const topics = await screen.findByRole('group', { name: 'Settings topics' });
    await within(topics).findByRole('tab', { name: 'Face to face' });
    expect(within(topics).getByRole('tab', { name: 'Web' })).toBeTruthy();
    expect(within(topics).queryByRole('tab', { name: 'Phone' })).toBeNull();
    expect(within(topics).queryByRole('tab', { name: 'Paper' })).toBeNull();
    expect(screen.getByTestId('settings-unused-modes').textContent).toMatch(
      /does not use: Phone, Paper\./,
    );

    await user.click(within(topics).getByRole('tab', { name: 'Privacy' }));
    const basis = screen.getByTestId('basis-settings');
    expect(within(basis).queryByLabelText(/^Telephone calls/)).toBeNull();
    expect(within(basis).getByLabelText(/^Face-to-face visits/)).toBeTruthy();
    expect(within(basis).getByLabelText(/^Web invitations/)).toBeTruthy();
    // The web basis missing is said too: without it no invitation goes out.
    expect(
      within(basis)
        .getAllByRole('alert')
        .map((a) => a.textContent),
    ).toEqual([
      'No basis is declared for this channel: the interviewers cannot start. Choose one above.',
      'No basis is declared for this channel: no invitations can be sent by e-mail or SMS. Choose one above.',
    ]);
  });

  it('asks a paper-only project for no contact basis', async () => {
    const user = userEvent.setup();
    const project = projectOf(['PAPI']);
    mockFetch('project_manager', project);
    renderIn(<SettingsTab project={project} topic="privacy" />);
    await user.click(await screen.findByRole('tab', { name: 'Privacy' }));
    const basis = screen.getByTestId('basis-settings');
    expect(within(basis).getByTestId('basis-not-needed')).toBeTruthy();
    expect(within(basis).queryAllByRole('combobox')).toHaveLength(0);
    expect(within(basis).queryAllByRole('alert')).toHaveLength(0);
  });

  it("asks for the early-exit reasons in the project's languages only", async () => {
    const project = projectOf(['CATI'], ['es']);
    mockFetch('project_manager', project);
    renderIn(<SettingsTab project={project} topic="phone" />);
    const reasons = await screen.findByTestId('exit-reasons');
    expect(within(reasons).getByLabelText('Reason 1 (ES)')).toBeTruthy();
    expect(within(reasons).queryByLabelText('Reason 1 (EN)')).toBeNull();
  });
});

describe('the overview of a web-only project', () => {
  it('shows its manager no callbacks or devices', async () => {
    mockStream(snapshot);
    mockFetch('project_manager', projectOf(['CAWI']));
    renderIn(<DashboardTab projectId="p" />);
    await screen.findByTestId('completes');
    // Until the project is read every mode counts; then the phone and device figures go.
    await waitFor(() => expect(screen.queryByText(/Callbacks due now/)).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Cases on devices' })).toBeNull();
  });

  it('does not ask a client to set the fieldwork dates', async () => {
    mockStream(snapshot);
    mockFetch('client_viewer', projectOf(['CATI']));
    renderIn(<DashboardTab projectId="p" />);
    await screen.findByTestId('completes');
    await screen.findByText(/Callbacks due now/);
    expect(screen.queryByText(/fieldwork dates/)).toBeNull();
  });

  it('shows the callbacks of a phone project and leads its manager to the dates', async () => {
    mockStream(snapshot);
    mockFetch('project_manager', projectOf(['CATI']));
    renderIn(<DashboardTab projectId="p" />);
    expect((await screen.findByTestId('callbacks-due')).textContent).toBe('Callbacks due now: 0');
    const plan = await screen.findByTestId('no-plan');
    expect(within(plan).getByRole('link', { name: 'Project settings → Goals' })).toBeTruthy();
  });

  it('tells a client that data is kept with no period, without asking them to set one', async () => {
    mockFetch('client_viewer', projectOf(['CAWI']));
    renderIn(<RetentionNotice projectId="p" />);
    const notice = await screen.findByTestId('retention-notice');
    expect(notice.textContent).toMatch(/keeps personal data with no time limit/);
    expect(notice.textContent).not.toMatch(/Set a period/);
    expect(notice.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('info');
    expect(within(notice).queryByRole('link')).toBeNull();
  });
});

describe('a new outreach', () => {
  it.each([
    [['CAWI'], 0],
    [['CATI', 'CAWI'], 1],
  ])('in a project of %j offers handing bounces to the phone %i times', async (modes, n) => {
    const user = userEvent.setup();
    mockFetch('project_manager', projectOf(modes));
    renderIn(<CawiTab projectId="p" questionnaireId="q1" />);
    await user.click(await screen.findByRole('button', { name: '+ New outreach' }));
    await screen.findByRole('button', { name: 'Create outreach' });
    // Every mode counts until the project is read.
    await waitFor(() =>
      expect(screen.queryAllByLabelText(/bounces to telephone interviewing/)).toHaveLength(n),
    );
  });
});

describe('home', () => {
  const homeFetch = (role: string, rows: { id: string; modesEnabled: string[] }[]) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const path = url.replace('/api/v1', '');
        let body: unknown = [];
        if (path === '/auth/me') body = meAs(role);
        else if (path === '/projects')
          body = rows.map((r) => ({ ...r, name: `Project ${r.id}`, code: r.id, status: 'active' }));
        else if (path === '/home')
          body = {
            projects: rows.map((r) => ({
              id: r.id,
              field: {
                completes: 1,
                cases: 40,
                unassigned: 5,
                callbacksDue: 7,
                activeNow: 0,
              },
              review: null,
              mine: { open: 2, callbacksDue: 7, nextCallbackAt: null, returned: 0 },
            })),
            dueCallbacks: [],
          };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );

  it('gives the interviewer of projects that do not call no callback figures', async () => {
    homeFetch('interviewer', [{ id: 'f2f', modesEnabled: ['CAPI'] }]);
    const { HomePage } = await import('../src/routes/HomePage.js');
    renderIn(<HomePage />);
    const day = await screen.findByTestId('home-day-project');
    expect(day.textContent).toMatch(/Cases to do: 2/);
    expect(day.textContent).not.toMatch(/Callbacks due/);
    expect(screen.getByRole('region', { name: 'My day' }).textContent).not.toMatch(/Callbacks/);
  });

  it('shows callbacks and unassigned cases only for the projects they apply to', async () => {
    homeFetch('project_manager', [
      { id: 'tel', modesEnabled: ['CATI'] },
      { id: 'web', modesEnabled: ['CAWI'] },
    ]);
    const { HomePage } = await import('../src/routes/HomePage.js');
    renderIn(<HomePage />);
    const table = await screen.findByTestId('home-portfolio');
    const row = async (name: string) =>
      (await within(table).findByRole('row', { name: new RegExp(name) })).textContent ?? '';
    expect(await row('Project tel')).toMatch(/5.*7/);
    expect(await row('Project web')).not.toMatch(/[57]/);
  });
});

describe('the data filters', () => {
  it("offer the project's modes, and keep one already chosen", async () => {
    mockFetch('project_manager', projectOf(['CAPI', 'CAWI']));
    const { DataFilterFields } = await import('../src/analysis/ResultsTab.js');
    renderIn(<DataFilterFields projectId="p" value={{ mode: 'PAPI' }} onChange={() => {}} />);
    const mode = await screen.findByRole('combobox', { name: 'Mode' });
    await waitFor(() =>
      expect([...mode.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
        'All modes',
        'Face to face',
        'Web',
        'Paper',
      ]),
    );
  });
});
