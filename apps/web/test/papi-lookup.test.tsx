import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaperTab } from '../src/papi/PaperTab.js';

afterEach(() => vi.unstubAllGlobals());

const me = {
  user: { id: 'iv', email: 'iv@x', name: 'Iv', firstName: 'Iv', totpEnabled: false },
  tenantId: 't1',
  tenants: [],
  mfaState: 'ok',
  memberships: [{ role: 'interviewer', projectId: 'p' }],
  permissions: [],
  access: { state: 'ok', message: null },
};

/** The Paper tab with the lookup answering `status` and `body`. */
async function lookUp(status: number, body: object) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api/v1', '').split('?')[0];
      if (path === '/auth/me') return new Response(JSON.stringify(me), { status: 200 });
      if (path === '/projects/p/questionnaires')
        return new Response(JSON.stringify([{ id: 'q', name: 'Q', publishedVersions: 1 }]), {
          status: 200,
        });
      if (path === '/projects/p/papi/lookup') return new Response(JSON.stringify(body), { status });
      return new Response('[]', { status: 200 });
    }),
  );
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <PaperTab projectId="p" /> }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const input = await screen.findByLabelText(/Case id on the form/);
  fireEvent.change(input, { target: { value: ' P0110 ' } });
  const start = screen.getByRole('button', { name: 'Key form' });
  await vi.waitFor(() => expect(start).toHaveProperty('disabled', false));
  fireEvent.click(start);
  await vi.waitFor(() => expect(screen.getByTestId('key-message').textContent).not.toBe(''));
  return screen.getByTestId('key-message').textContent;
}

describe('keying a paper form: why a case cannot be keyed', () => {
  it('a case held by someone else says whom to ask, not that it was not found', async () => {
    expect(
      await lookUp(403, { code: 'CASE_NOT_YOURS', message: 'This case is not yours to key' }),
    ).toBe(
      'This case is assigned to someone else, so you cannot key it. Ask your supervisor or the project manager to assign it to you.',
    );
  });

  it('a withdrawn case says it was withdrawn', async () => {
    expect(await lookUp(409, { code: 'CASE_WITHDRAWN', message: 'withdrawn' })).toMatch(
      /^This case was withdrawn from the sample/,
    );
  });

  it('an id not in the project names the id typed', async () => {
    expect(await lookUp(404, { code: 'NOT_FOUND', message: 'No case with this id' })).toBe(
      'There is no case with the id P0110 in this project. Check the id on the form.',
    );
  });
});
