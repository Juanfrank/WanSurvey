import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CawiTab } from '../src/cawi/CawiTab.js';
import { ConfirmHost } from '../src/ui/confirm.js';

const wave = {
  id: 'w1',
  name: 'Ola 1',
  status: 'draft',
  questionnaireId: 'q1',
  reminderDays: [3, 7],
  filter: null,
  createdAt: '2026-12-01T00:00:00Z',
  funnel: {},
  channel: 'email',
  linksExpireAt: null,
};

function mockFetch() {
  const calls: { path: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = url.replace('/api/v1', '');
      calls.push({ path, method });
      let body: unknown = [];
      if (path === '/projects/p/waves') body = [wave];
      else if (path === '/projects/p/questionnaires')
        body = [{ id: 'q1', name: 'Q', publishedVersions: 1 }];
      else if (path === '/projects/p/waves/w1/preview')
        body = {
          channel: 'email',
          recipients: 38,
          skipped: { noEmail: 1, optedOut: 2, suppressed: 0 },
          reminders: 2,
        };
      else if (path === '/projects/p/waves/w1/send')
        body = { queued: 38, skipped: { noEmail: 1, optedOut: 2, suppressed: 0 } };
      else if (path.startsWith('/projects/p/open-link')) body = null;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

function renderTab() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CawiTab projectId="p" questionnaireId="q1" />
      <ConfirmHost />
    </QueryClientProvider>,
  );
}

describe('sending an e-mail outreach', () => {
  it('says whom it reaches, who is left out and the reminders, and sends only once confirmed', async () => {
    const user = userEvent.setup();
    const calls = mockFetch();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Send Ola 1' }));
    const ask = await screen.findByRole('dialog', { name: 'Send “Ola 1”' });
    expect(ask.textContent).toMatch(/“Ola 1” will be e-mailed now to 38 people\./);
    expect(ask.textContent).toMatch(
      /3 cases are left out: 1 without e-mail, 2 opted out, 0 on the do-not-e-mail list\./,
    );
    expect(ask.textContent).toMatch(/Whoever does not answer gets 2 reminders\./);
    expect(ask.textContent).toMatch(/cannot be taken back/);
    // Cancelled: nothing is sent.
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.path.endsWith('/send'))).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Send Ola 1' }));
    const again = await screen.findByRole('dialog', { name: 'Send “Ola 1”' });
    await user.click(within(again).getByRole('button', { name: 'Send now' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/w1/send'))).toBe(true),
    );
    expect((await screen.findByTestId('waves-message')).textContent).toMatch(
      /38 invitations queued/,
    );
  });
});
