import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { zonedToUtc } from '@wansurvey/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusCell } from '../src/cases/list/cells.js';
import { MoveCallback } from '../src/cases/list/MoveCallback.js';
import type { CaseRow } from '../src/cases/hooks.js';
import { QueuePeek } from '../src/cati/calls/QueuePeek.js';

afterEach(() => vi.unstubAllGlobals());

const withQuery = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );

const row: CaseRow = {
  id: 'c1',
  externalId: 'C1',
  sample: {},
  status: 'assigned',
  disposition: 'CALLBACK',
  priority: 0,
  modePreference: null,
  assignedTo: 'u1',
  assignedName: 'Ana',
  updatedAt: '2026-12-01T00:00:00Z',
  nextContactAt: '2026-12-14T15:00:00Z',
  timezone: 'America/Lima',
  callbackUserId: 'u1',
  callbackName: 'Ana',
  attempts: 2,
};

describe('a supervisor reads where phone work stands (K3)', () => {
  it('shows the callback in the respondent’s time, whom it is for, the attempts and last outcome', () => {
    render(<StatusCell r={row} own={false} />);
    // 15:00 UTC is 10:00 in Lima.
    expect(screen.getByTestId('call-next').textContent).toMatch(
      /^Callback .*10:00.*\(America\/Lima\) for Ana$/,
    );
    expect(screen.getByTestId('call-attempts').textContent).toMatch(/^2 attempts · last: /);
  });

  it('says a callback for anyone, on a free case too', () => {
    render(
      <StatusCell
        r={{ ...row, status: 'fresh', assignedTo: null, callbackUserId: null, callbackName: null }}
        own={false}
      />,
    );
    expect(screen.getByTestId('call-next').textContent).toMatch(/for whoever calls first$/);
  });

  it('out of calling hours, the queue says the hours and when calling can start', () => {
    render(
      <QueuePeek
        peek={{
          next: null,
          reason: 'outside_hours',
          nextAt: null,
          opensAt: '2026-12-14T14:00:00Z',
          hours: { from: '09:00', to: '20:00' },
        }}
        now={Date.parse('2026-12-14T05:00:00Z')}
        hideReason={false}
      />,
    );
    const text = screen.getByTestId('queue-peek').textContent;
    expect(text).toContain('Calling hours are 09:00 to 20:00, each respondent’s own time.');
    expect(text).toMatch(/Calling can start at .+\./);
  });
});

describe('moving a callback', () => {
  it('gives it to someone else without touching the time, or moves it in the respondent’s zone', async () => {
    const calls: { method?: string; url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          calls.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
          return new Response('{}', { status: 200 });
        }
        return new Response(
          JSON.stringify([
            { userId: 'u1', name: 'Ana', email: 'a@x', roles: ['interviewer'], workload: {} },
            { userId: 'u2', name: 'Beto', email: 'b@x', roles: ['interviewer'], workload: {} },
          ]),
          { status: 200 },
        );
      }),
    );
    const onDone = vi.fn(async () => {});
    withQuery(
      <MoveCallback
        projectId="p"
        caseId="c1"
        at="2026-12-14T15:00:00Z"
        tz="America/Lima"
        userId="u1"
        onDone={onDone}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move or reassign the callback' }));
    const who = screen.getByLabelText('For');
    await screen.findByRole('option', { name: 'Beto' });
    fireEvent.change(who, { target: { value: 'u2' } });
    expect(screen.getByLabelText('When (America/Lima time)')).toHaveProperty(
      'value',
      '2026-12-14T10:00',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls).toEqual([
      {
        url: expect.stringContaining('/projects/p/cati/callbacks/c1'),
        method: 'PATCH',
        body: { userId: 'u2' },
      },
    ]);
    expect(screen.getByRole('status').textContent).toBe('Callback updated.');

    fireEvent.click(screen.getByRole('button', { name: 'Move or reassign the callback' }));
    fireEvent.change(screen.getByLabelText('When (America/Lima time)'), {
      target: { value: '2026-12-15T09:30' },
    });
    fireEvent.change(screen.getByLabelText('For'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.body).toEqual({
      at: zonedToUtc('2026-12-15T09:30', 'America/Lima').toISOString(),
      userId: null,
    });
    expect(calls[1]!.body).toMatchObject({ at: '2026-12-15T14:30:00.000Z' });
  });
});
