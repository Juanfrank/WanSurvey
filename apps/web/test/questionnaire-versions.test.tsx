import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VersionsPanel } from '../src/designer/page/VersionsPanel.js';
import { ConfirmHost } from '../src/ui/confirm.js';

const v1 = { id: 'Q', title: { es: 'Hogar' }, modes: ['CAPI'], sections: [] };

function mockFetch() {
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
      let body: unknown = {};
      if (path === '/projects/p/questionnaires/q/versions')
        body = [
          {
            version: 1,
            status: 'published',
            publishedAt: '2026-12-01T00:00:00Z',
            publishedBy: null,
            hasMapping: false,
          },
        ];
      else if (path === '/projects/p/questionnaires/q/versions/1') body = { definition: v1 };
      else if (path === '/projects/p/questionnaires' && method === 'POST') body = { id: 'q2' };
      else if (path === '/projects/p/questionnaires') body = [{ id: 'q', state: 'active' }];
      return new Response(JSON.stringify(body), { status: method === 'POST' ? 201 : 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

function renderPanel(onRestore: (d: unknown, v: number) => void) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <VersionsPanel
            projectId="p"
            qid="q"
            name="Hogar"
            canPublish
            canEdit
            draft={null}
            onRestore={onRestore}
          />
          <ConfirmHost />
        </>
      ),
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

describe('published versions', () => {
  it('restores the draft from a version once confirmed', async () => {
    const user = userEvent.setup();
    mockFetch();
    const onRestore = vi.fn();
    renderPanel(onRestore);
    await user.click((await screen.findAllByRole('button', { name: 'Actions for version 1' }))[0]!);
    await user.click(
      screen.getByRole('menuitem', { name: 'Restore the draft from this version…' }),
    );
    const ask = await screen.findByRole('dialog', { name: 'Restore the draft from version 1?' });
    expect(ask.textContent).toMatch(/edits not yet published are replaced/);
    expect(onRestore).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Restore the draft' }));
    await waitFor(() => expect(onRestore).toHaveBeenCalledWith(v1, 1));
  });

  it('duplicates a version as a new questionnaire, in its modes', async () => {
    const user = userEvent.setup();
    const calls = mockFetch();
    renderPanel(() => {});
    await user.click((await screen.findAllByRole('button', { name: 'Actions for version 1' }))[0]!);
    await user.click(screen.getByRole('menuitem', { name: 'Duplicate as a new questionnaire…' }));
    await screen.findByRole('dialog', { name: 'Duplicate version 1?' });
    await user.click(screen.getByRole('button', { name: 'Duplicate' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
        name: 'Hogar (copy of v1)',
        modes: ['CAPI'],
        source: { kind: 'version', questionnaireId: 'q', version: 1 },
      }),
    );
  });
});
