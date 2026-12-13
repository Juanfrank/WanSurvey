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
import { compile } from '@wansurvey/logic';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewPage } from '../src/review/ReviewPage.js';

const compiled = compile({
  id: 'R',
  title: { en: 'R' },
  defaultLanguage: 'en',
  languages: ['en'],
  sections: [
    {
      id: 'S',
      title: { en: 'S' },
      items: [{ kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: { en: 'Age?' } }],
    },
  ],
} as never);

const me = {
  user: { id: 'u1', email: 'sup@x', name: 'Sup', firstName: 'Sup', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role: 'supervisor', projectId: null }],
  permissions: [],
  access: { state: 'ok', message: null },
};

function detail(status: string, extra: Record<string, unknown> = {}) {
  return {
    interview: {
      id: 'i1',
      externalId: 'HH1',
      interviewer: 'Ana',
      mode: 'CAPI',
      language: 'en',
      status,
      disposition: null,
      startedAt: '2026-12-01T10:00:00Z',
      submittedAt: '2026-12-01T10:10:00Z',
      activeMs: 600_000,
      flags: {},
      sampled: false,
      submissions: 1,
      state: { answers: { AGE: 30 } },
    },
    context: { case: {} },
    compiled,
    timings: {},
    notes: [],
    warnings: [],
    paper: null,
    history: [],
    comments: [],
    allowed: status === 'submitted' ? ['in_review', 'returned', 'approved', 'rejected'] : [],
    canCorrect: false,
    canComment: true,
    rejectReopensCase: true,
    undoUntil: null,
    ...extra,
  };
}

/** The API: the interview moves to whatever status is posted (an approval can be undone). */
function mockFetch(extra: Record<string, unknown> = {}) {
  let status = 'submitted';
  const posts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace('/api/v1', '');
      let body: unknown = [];
      if (path === '/auth/me') body = me;
      else if (path === '/projects/p') body = { id: 'p', name: 'Household', settings: {} };
      else if (path === '/review/interviews/i1/transition') {
        const sent = JSON.parse(String(init?.body)) as { to: string };
        posts.push(sent);
        status = sent.to;
        body = { status };
      } else if (path === '/review/interviews/i1')
        body = detail(status, {
          ...extra,
          undoUntil: status === 'approved' ? new Date(Date.now() + 60_000).toISOString() : null,
        });
      else if (path.startsWith('/projects/p/review/queue'))
        body = { total: 2, rows: [{ id: 'i1' }, { id: 'i2' }] };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return posts;
}

afterEach(() => vi.unstubAllGlobals());

function renderPage() {
  const root = createRootRoute({ component: () => <Outlet /> });
  const app = createRoute({ getParentRoute: () => root, id: 'app', component: () => <Outlet /> });
  const routes = [
    createRoute({
      getParentRoute: () => app,
      path: '/projects/$projectId/review/$interviewId',
      component: () => <ReviewPage />,
    }),
    createRoute({ getParentRoute: () => app, path: '/projects', component: () => null }),
    createRoute({ getParentRoute: () => app, path: '/projects/$projectId', component: () => null }),
  ];
  const router = createRouter({
    routeTree: root.addChildren([app.addChildren(routes)]),
    history: createMemoryHistory({ initialEntries: ['/projects/p/review/i1'] }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('review decisions', () => {
  it('rejecting says it is final and what happens to the case, and needs a reason', async () => {
    const user = userEvent.setup();
    const posts = mockFetch();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject for good' });
    expect(within(dialog).getByTestId('reject-final').textContent).toMatch(
      /cannot be undone.*goes back to the field/,
    );
    const go = within(dialog).getByRole('button', { name: 'Reject for good' });
    expect(go).toHaveProperty('disabled', true);
    await user.type(within(dialog).getByLabelText('Comment'), 'Invented');
    await user.click(go);
    await waitFor(() => expect(posts).toEqual([{ to: 'rejected', comment: 'Invented' }]));
  });

  it('shows the keys on the buttons, returns with R and approves with A, then offers undo and the next one', async () => {
    const user = userEvent.setup();
    const posts = mockFetch();
    renderPage();
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve.getAttribute('aria-keyshortcuts')).toBe('A');
    expect(approve.textContent).toMatch(/A$/);
    const back = screen.getByRole('button', { name: 'Return to interviewer' });
    expect(back.getAttribute('aria-keyshortcuts')).toBe('R');
    expect(screen.getByRole('button', { name: 'Reject' }).getAttribute('aria-keyshortcuts')).toBe(
      null,
    );
    await user.keyboard('r');
    expect(await screen.findByRole('dialog', { name: 'Return to the interviewer' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('a');
    await waitFor(() => expect(posts).toEqual([{ to: 'approved' }]));
    // Approved: taken back with one click for a short while, and the next in the queue.
    const next = await screen.findByTestId('review-next');
    expect(next.getAttribute('href')).toBe('/projects/p/review/i2');
    await user.click(await screen.findByRole('button', { name: 'Undo the approval' }));
    await waitFor(() => expect(posts.at(-1)).toEqual({ to: 'in_review' }));
    expect((await screen.findByTestId('review-message')).textContent).toMatch(/Approval undone/);
  });

  it('always shows the original value of a corrected answer, even as its only change', async () => {
    mockFetch({
      history: [
        {
          variable: 'AGE',
          oldValue: 77,
          newValue: 30,
          at: '2026-12-02T09:00:00Z',
          source: 'reviewer',
          reason: 'correction',
          by: 'Demo supervisor',
        },
      ],
    });
    renderPage();
    const line = await screen.findByTestId('answer-correction');
    expect(line.textContent).toMatch(/^Answer corrected: was 77, now 30 · Demo supervisor, /);
  });
});
