import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import {
  ProjectSettings,
  setupStepsFor,
  type SetupStatus,
  type SetupStep,
  type SetupStepStatus,
} from '@wansurvey/schema';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmHost } from '../src/ui/confirm.js';
import { ProjectStatusSection } from '../src/analysis/ProjectStatusSection.js';
import { ProjectStateBar } from '../src/analysis/ProjectStateBar.js';
import { ProjectSetupPage } from '../src/wizard/ProjectSetupPage.js';
import { SetupBanner } from '../src/wizard/hooks.js';

type Membership = { role: string; projectId: string | null; permissions?: string[] };

const meWith = (memberships: Membership[]) => ({
  user: { id: 'u1', email: 'pm@x', name: 'PM', firstName: 'PM', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships,
  permissions: [],
  access: { state: 'ok', message: null },
});

const project = (modesEnabled: string[], status = 'draft') => ({
  id: 'p',
  name: 'Household 2027',
  code: 'HH27',
  status,
  languages: ['es'],
  modesEnabled,
  timezone: 'America/Lima',
  settings: ProjectSettings.parse({}),
});

/** A status where the steps before `next` are done and the rest to do. */
function statusAt(modes: string[], next: SetupStep, extra: Partial<SetupStepStatus> = {}) {
  const steps = setupStepsFor(modes as never);
  const at = steps.indexOf(next);
  return {
    steps: steps.map((step, i): SetupStepStatus => ({
      step,
      state: i < at ? 'done' : 'todo',
      required: true,
      ...(step === next ? extra : {}),
    })),
    ready: false,
    next,
  } satisfies SetupStatus;
}

interface Fake {
  me?: ReturnType<typeof meWith>;
  project: ReturnType<typeof project>;
  setup: SetupStatus;
  after?: SetupStatus;
  closeout?: Record<string, unknown>;
  questionnaires?: unknown[];
  assignees?: unknown[];
}

function mockFetch(f: Fake) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      const path = url.replace('/api/v1', '');
      let body: unknown = [];
      if (path === '/auth/me')
        body = f.me ?? meWith([{ role: 'project_manager', projectId: null }]);
      else if (path === '/projects/p' && method === 'PATCH')
        body = { ...f.project, status: (calls.at(-1)?.body as { status: string }).status };
      else if (path === '/projects/p') body = f.project;
      else if (path === '/projects/p/setup') body = f.setup;
      else if (path.startsWith('/projects/p/setup/')) body = f.after ?? f.setup;
      else if (path.startsWith('/projects/p/closeout')) body = f.closeout ?? {};
      else if (path === '/projects/p/questionnaires') body = f.questionnaires ?? [];
      else if (path === '/projects/p/assignees') body = f.assignees ?? [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

/** The wizard and the project page (a stand-in) in a router of their own. */
function renderAt(path: string, ui: ReactNode = <ProjectSetupPage />) {
  const root = createRootRoute({ component: () => <Outlet /> });
  // The application's frame (`app`), so the routes have the ids the pages ask for.
  const app = createRoute({ getParentRoute: () => root, id: 'app', component: () => <Outlet /> });
  const routes = [
    createRoute({
      getParentRoute: () => app,
      path: '/projects/$projectId/setup',
      component: () => ui,
      validateSearch: (s: Record<string, unknown>): { step?: string } =>
        typeof s.step === 'string' ? { step: s.step } : {},
    }),
    createRoute({
      getParentRoute: () => app,
      path: '/projects/$projectId',
      component: () => <p>project page</p>,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren([app.addChildren(routes)]),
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

const stepButtons = async () => {
  const nav = await screen.findByRole('navigation', { name: 'Setup steps' });
  return within(nav)
    .getAllByRole('button')
    .filter((b) => b.dataset.step);
};

describe('project setup wizard', () => {
  it('lists the steps of the project’s modes and opens at the first one not done', async () => {
    mockFetch({ project: project(['CATI']), setup: statusAt(['CATI'], 'calling') });
    const router = renderAt('/projects/p/setup');
    await screen.findByRole('heading', { level: 2, name: 'Calling rules' });
    const steps = await stepButtons();
    expect(steps.map((b) => b.dataset.step)).toEqual([
      'settings',
      'members',
      'questionnaire',
      'sample',
      'calling',
      'assignment',
      'test',
      'open',
    ]);
    const current = steps.find((b) => b.getAttribute('aria-current') === 'step');
    expect(current?.dataset.step).toBe('calling');
    expect(current?.textContent).toMatch(/Calling rules.*To do/);
    expect(steps[0]!.textContent).toMatch(/Done/);
    expect(screen.getByTestId('setup-step-of').textContent).toMatch(/Step 5 of 8/);
    // The open step is kept in the address.
    await waitFor(() => expect(router.state.location.search).toEqual({ step: 'calling' }));
  });

  it('once open, the fixed basics name the languages and modes in words, not codes', async () => {
    mockFetch({
      project: project(['CATI', 'CAPI'], 'active'),
      setup: statusAt(['CATI', 'CAPI'], 'settings'),
    });
    renderAt('/projects/p/setup?step=settings');
    const fixed = await screen.findByTestId('setup-basics-fixed');
    expect(fixed.textContent).toContain('languages Spanish');
    expect(fixed.textContent).toContain('modes Phone, Face to face');
    expect(fixed.textContent).not.toMatch(/CATI|CAPI/);
  });

  it('a web and paper project has their steps, in the order web, phone, face to face, paper', async () => {
    mockFetch({ project: project(['PAPI', 'CAWI']), setup: statusAt(['PAPI', 'CAWI'], 'paper') });
    renderAt('/projects/p/setup');
    await screen.findByRole('heading', { level: 2, name: 'Paper' });
    expect((await stepButtons()).map((b) => b.dataset.step)).toEqual([
      'settings',
      'members',
      'questionnaire',
      'sample',
      'web',
      'paper',
      'test',
      'open',
    ]);
  });

  it('confirms a step, moves on to the next one and puts the focus on its heading', async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      project: project(['CATI']),
      setup: statusAt(['CATI'], 'calling'),
      after: statusAt(['CATI'], 'assignment'),
    });
    renderAt('/projects/p/setup');
    await screen.findByRole('heading', { level: 2, name: 'Calling rules' });
    // Beside it, a Continue that says it leaves the step unconfirmed.
    expect(screen.getByRole('button', { name: /Continue without confirming/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Confirm and continue' }));
    const heading = await screen.findByRole('heading', { level: 2, name: 'Assignment' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/setup/calling/confirm'))).toBe(
      true,
    );
    expect(screen.getByText('“Calling rules” is confirmed.')).toBeTruthy();
  });

  it('shares the free cases out from the assignment step', async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      project: project(['CAPI']),
      setup: statusAt(['CAPI'], 'assignment'),
      questionnaires: [{ id: 'q1', name: 'Hogar', createdAt: '2026-01-01T00:00:00Z' }],
      assignees: [
        { userId: 'i1', name: 'Ines', email: 'i@x', roles: ['interviewer'], workload: {} },
        {
          userId: 'k1',
          name: 'Kati',
          email: 'k@x',
          roles: ['interviewer'],
          interviews: false,
          workload: {},
        },
      ],
    });
    renderAt('/projects/p/setup?step=assignment');
    await screen.findByRole('heading', { level: 2, name: 'Assignment' });
    await user.click(await screen.findByRole('button', { name: 'Share out the free cases…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Share out at random' });
    expect(
      (within(dialog).getByRole('checkbox', { name: 'Ines (Interviewer)' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    await waitFor(() => {
      const last = calls.filter((c) => c.url.endsWith('/cases/distribute/preview')).at(-1);
      expect(last?.body).toMatchObject({ userIds: ['i1'], questionnaireId: 'q1' });
    });
  });

  it('skips an optional step and undoes a confirmation', async () => {
    const user = userEvent.setup();
    const setup = statusAt(['CATI'], 'assignment', { required: false });
    const calls = mockFetch({ project: project(['CATI']), setup });
    renderAt('/projects/p/setup');
    await screen.findByRole('heading', { level: 2, name: 'Assignment' });
    await user.click(screen.getByRole('button', { name: 'Skip this step' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/assignment/skip'))).toBe(
        true,
      ),
    );
    // Calling rules, confirmed before: its confirmation can be taken back.
    await user.click((await stepButtons()).find((b) => b.dataset.step === 'calling')!);
    await screen.findByRole('heading', { level: 2, name: 'Calling rules' });
    await user.click(screen.getByRole('button', { name: 'Undo the confirmation' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/calling/confirm'))).toBe(
        true,
      ),
    );
  });

  it('opens at the step in the address, and Back and Continue move between steps', async () => {
    const user = userEvent.setup();
    mockFetch({ project: project(['CATI']), setup: statusAt(['CATI'], 'calling') });
    renderAt('/projects/p/setup?step=test');
    await screen.findByRole('heading', { level: 2, name: 'Test' });
    await user.click(screen.getByRole('button', { name: /Continue/ }));
    await screen.findByRole('heading', { level: 2, name: 'Open fieldwork' });
    // Not ready: the button says what is missing and stays disabled.
    expect(screen.getByTestId('setup-open-missing').textContent).toMatch(/Calling rules/);
    expect(screen.getByRole('button', { name: 'Open fieldwork' })).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: /Back/ }));
    await screen.findByRole('heading', { level: 2, name: 'Test' });
  });

  it('opens fieldwork when every required step is done, once confirmed, and says what comes next', async () => {
    const user = userEvent.setup();
    const setup = {
      ...statusAt(['CATI', 'CAWI'], 'open'),
      ready: true,
      pending: { unassigned: 4, unsentWaves: 1 },
    };
    const draft = project(['CATI', 'CAWI']);
    draft.settings.fieldwork.startsOn = '2999-12-20';
    const calls = mockFetch({ project: draft, setup });
    renderAt(
      '/projects/p/setup',
      <>
        <ProjectSetupPage />
        <ConfirmHost />
      </>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Open fieldwork' });
    await user.click(screen.getByRole('button', { name: 'Open fieldwork' }));
    // What starts, what stays, and what is still to do without stopping it.
    const ask = await screen.findByRole('dialog', { name: 'Open fieldwork of Household 2027?' });
    expect(ask.textContent).toMatch(/the call queue serves cases/);
    expect(ask.textContent).toMatch(/web links and the open link open the survey/);
    expect(ask.textContent).not.toMatch(/devices download/);
    expect(ask.textContent).toMatch(
      /time zone America\/Lima, languages es and modes Phone.*, Web.*the setup no longer changes them/,
    );
    expect(ask.textContent).toMatch(/4 cases not assigned/);
    expect(ask.textContent).toMatch(/1 outreach not sent/);
    expect(ask.textContent).toMatch(/start fieldwork on December 20, 2999/);
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Open fieldwork' }));
    const again = await screen.findByRole('dialog', { name: 'Open fieldwork of Household 2027?' });
    await user.click(within(again).getByRole('button', { name: 'Open fieldwork' }));
    await screen.findByText('Fieldwork is open: the project is active.');
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'active' });
    // Next: send the outreach, assign the cases (both steps of the wizard), follow fieldwork.
    const next = await screen.findByTestId('setup-next-steps');
    expect(
      within(next).getByRole('button', { name: 'Send the outreach (1 not sent)' }),
    ).toBeTruthy();
    await user.click(within(next).getByRole('button', { name: 'Assign the 4 cases not assigned' }));
    await screen.findByRole('heading', { level: 2, name: 'Assignment' });
  });

  it('shows a step the person cannot do with its state and who can do it', async () => {
    mockFetch({
      me: meWith([
        {
          role: 'project_manager',
          projectId: null,
          permissions: ['projects.update', 'questionnaires.read'],
        },
      ]),
      project: project(['CATI']),
      setup: statusAt(['CATI'], 'questionnaire'),
    });
    renderAt('/projects/p/setup');
    await screen.findByRole('heading', { level: 2, name: 'Questionnaire' });
    expect(
      screen.getByText(/You cannot do this step. It needs a person who can design questionnaires/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /New questionnaire/ })).toBeNull();
  });

  it('sends who cannot edit the project to its page', async () => {
    mockFetch({
      me: meWith([{ role: 'supervisor', projectId: null }]),
      project: project(['CATI']),
      setup: statusAt(['CATI'], 'calling'),
    });
    const router = renderAt('/projects/p/setup');
    await screen.findByText('project page');
    expect(router.state.location.pathname).toBe('/projects/p');
  });
});

describe('setup on the project page', () => {
  it('a draft not ready shows how many steps are left, with a link to the wizard', async () => {
    const setup = statusAt(['CATI'], 'calling');
    mockFetch({ project: project(['CATI']), setup });
    renderAt('/projects/p/setup', <SetupBanner projectId="p" status="draft" />);
    const banner = await screen.findByTestId('setup-banner');
    // Calling rules, assignment and test (opening is where they lead).
    expect(banner.textContent).toMatch(/Setup: 3 steps left/);
    expect(within(banner).getByRole('link').getAttribute('href')).toBe('/projects/p/setup');
  });

  it('a draft with every step done says fieldwork still has to be opened, with a link to it', async () => {
    const steps = setupStepsFor(['CATI'] as never).map((step): SetupStepStatus => ({
      step,
      state: step === 'open' ? 'todo' : 'done',
      required: true,
    }));
    mockFetch({ project: project(['CATI']), setup: { steps, ready: true, next: 'open' } });
    renderAt('/projects/p/setup', <SetupBanner projectId="p" status="draft" />);
    const banner = await screen.findByTestId('setup-banner');
    expect(banner.textContent).toMatch(/All set: fieldwork still has to be opened/);
    const link = within(banner).getByRole('link', { name: 'Go to open fieldwork' });
    expect(link.getAttribute('href')).toBe('/projects/p/setup?step=open');
  });

  it("the project's state is said on its page, with where to change it", async () => {
    mockFetch({ project: project(['CATI']), setup: statusAt(['CATI'], 'calling') });
    renderAt(
      '/projects/p/setup',
      <>
        <ProjectStateBar project={project(['CATI']) as never} manage />
        <ProjectStateBar
          project={{ ...project(['CATI'], 'closed'), closedAt: '2026-12-13T15:00:00Z' } as never}
          manage
        />
        <ProjectStateBar project={project(['CATI'], 'active') as never} manage={false} />
      </>,
    );
    const [draft, closed, active] = await screen.findAllByTestId('project-state');
    expect(draft!.textContent).toMatch(/^DraftFieldwork is not open yet/);
    expect(within(draft!).queryByRole('link')).toBeNull();
    expect(closed!.textContent).toMatch(/^ClosedClosed on .*13.*: no more interviews/);
    expect(
      within(closed!).getByRole('link', { name: 'Reopen or archive' }).getAttribute('href'),
    ).toBe('/projects/p?tab=settings&topic=status');
    expect(active!.textContent).toMatch(/^In the fieldFieldwork is open/);
    expect(within(active!).queryByRole('link')).toBeNull();
  });

  it('no banner once the project is active', async () => {
    const calls = mockFetch({ project: project(['CATI']), setup: statusAt(['CATI'], 'calling') });
    renderAt('/projects/p/setup', <SetupBanner projectId="p" status="active" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('setup-banner')).toBeNull();
    expect(calls.some((c) => c.url.endsWith('/setup'))).toBe(false);
  });

  it('activating a draft with steps missing names them, asks, and forces', async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ project: project(['CATI']), setup: statusAt(['CATI'], 'test') });
    renderAt(
      '/projects/p/setup',
      <>
        <ProjectStatusSection project={project(['CATI']) as never} />
        <ConfirmHost />
      </>,
    );
    const left = await screen.findByTestId('setup-left');
    expect(left.textContent).toMatch(/Test/);
    await user.click(screen.getByRole('button', { name: 'Activate' }));
    const ask = await screen.findByRole('dialog');
    expect(within(ask).getByText(/not done: Test\./)).toBeTruthy();
    await user.click(within(ask).getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
        status: 'active',
        force: true,
      }),
    );
  });

  it('going back to draft says what stops and what waits, and only goes on when confirmed', async () => {
    const user = userEvent.setup();
    const active = project(['CATI', 'CAPI', 'CAWI'], 'active');
    const calls = mockFetch({
      project: active,
      setup: statusAt(['CATI'], 'open'),
      closeout: { openInterviews: 3, casesOnDevices: 2, openCases: 10 },
    });
    renderAt(
      '/projects/p/setup',
      <>
        <ProjectStatusSection project={active as never} />
        <ConfirmHost />
      </>,
    );
    await screen.findByTestId('closeout');
    await user.click(screen.getByRole('button', { name: 'Back to draft' }));
    const ask = await screen.findByRole('dialog', { name: 'Take Household 2027 back to draft?' });
    expect(ask.textContent).toMatch(/Fieldwork stops at once/);
    expect(ask.textContent).toMatch(/the open link answer that the survey is not open yet/);
    expect(ask.textContent).toMatch(/3 interviews are started or returned now/);
    expect(ask.textContent).toMatch(/2 cases are on interviewers’ devices/);
    expect(ask.textContent).toMatch(/Interviews already received are kept/);
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Back to draft' }));
    const again = await screen.findByRole('dialog', { name: 'Take Household 2027 back to draft?' });
    await user.click(within(again).getByRole('button', { name: 'Back to draft' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'draft' }),
    );
  });
});
