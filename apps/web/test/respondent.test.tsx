import 'fake-indexeddb/auto';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { compile } from '@wansurvey/logic';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InterviewStore } from '../src/interview/store.js';
import { router as appRouter } from '../src/router.js';

const compiled = compile({
  id: 'WEB',
  title: { es: 'Web' },
  defaultLanguage: 'es',
  languages: ['es'],
  sections: [
    {
      id: 'S',
      title: { es: 'S' },
      items: [
        {
          kind: 'question',
          id: 'A',
          name: 'A',
          type: 'single',
          text: { es: '¿Trabaja?' },
          options: [
            { code: 1, label: { es: 'Sí' } },
            { code: 2, label: { es: 'No' } },
          ],
        },
      ],
    },
  ],
} as never);

const payload = {
  interview: {
    id: 'i-1',
    language: 'es',
    status: 'in_progress',
    startedAt: '2026-10-12T10:00:00.000Z',
    state: {},
    stateVersion: 0,
    ownState: false,
    activeMs: 0,
    totalMs: 0,
  },
  context: { case: {}, params: {} },
  compiled,
  lastSeq: 0,
  serverTime: '2026-10-12T10:00:00.000Z',
  completion: { message: '', redirectUrl: '' },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('respondent page', () => {
  it('goes on in memory when the device cannot keep the answers, and still sends them', async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        calls.push({ url, body });
        if (url.includes('/sync')) {
          const ops = (body as { ops: { seq: number }[] }).ops;
          return new Response(
            JSON.stringify({
              acks: { 'i-1': ops.at(-1)?.seq ?? 0 },
              errors: {},
              versions: { 'i-1': 1 },
              serverTime: '',
            }),
          );
        }
        return new Response(JSON.stringify(payload));
      }),
    );
    // Every write to the browser's storage fails (full, or blocked).
    vi.spyOn(InterviewStore.prototype, 'record').mockRejectedValue(new Error('QuotaExceeded'));
    const router = createRouter({
      routeTree: appRouter.routeTree,
      history: createMemoryHistory({ initialEntries: ['/s/tok-1234567890abcdef'] }),
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByLabelText('Sí'));
    // The survey is handed over to a device id kept in memory, and the answer is sent from it.
    await waitFor(() => expect(calls.some((c) => c.url.includes('/sync'))).toBe(true));
    const opens = calls.filter((c) => c.url.includes('?device='));
    expect(opens).toHaveLength(2);
    const memoryDevice = new URL(opens[1]!.url, 'http://x').searchParams.get('device');
    expect(memoryDevice).not.toBe(new URL(opens[0]!.url, 'http://x').searchParams.get('device'));
    const sync = calls.find((c) => c.url.includes('/sync'))!.body as {
      deviceId: string;
      ops: { variable?: string; newValue?: unknown }[];
      state: { answers: Record<string, unknown> };
    };
    expect(sync.deviceId).toBe(memoryDevice);
    expect(sync.ops).toContainEqual(expect.objectContaining({ variable: 'A', newValue: 1 }));
    expect(sync.state.answers).toMatchObject({ A: 1 });
    // A second answer goes the same way: the failure did not stop the writes after it.
    fireEvent.click(screen.getByLabelText('No'));
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url.includes('/sync')).at(-1)!.body as { state: unknown },
      ).toMatchObject({ state: { answers: { A: 2 } } }),
    );
  });
});

describe('respondent typing', () => {
  it('sends a text typed letter by letter as one change', async () => {
    const withText = compile({
      id: 'TXT',
      title: { es: 'Texto' },
      defaultLanguage: 'es',
      languages: ['es'],
      sections: [
        {
          id: 'S',
          title: { es: 'S' },
          items: [
            { kind: 'question', id: 'T', name: 'T', type: 'text', text: { es: '¿Comentario?' } },
          ],
        },
      ],
    } as never);
    const syncs: {
      ops: { kind: string; variable?: string; oldValue?: unknown; newValue?: unknown }[];
    }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        if (url.includes('/sync')) {
          syncs.push(body);
          const ops = (body as { ops: { seq: number }[] }).ops;
          return new Response(
            JSON.stringify({ acks: { 'i-2': ops.at(-1)?.seq ?? 0 }, errors: {}, serverTime: '' }),
          );
        }
        return new Response(
          JSON.stringify({
            ...payload,
            interview: { ...payload.interview, id: 'i-2' },
            compiled: withText,
          }),
        );
      }),
    );
    const router = createRouter({
      routeTree: appRouter.routeTree,
      history: createMemoryHistory({ initialEntries: ['/s/tok-typing-1234567890'] }),
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const box = await screen.findByRole('textbox');
    for (const v of ['H', 'Ho', 'Hol', 'Hola']) fireEvent.change(box, { target: { value: v } });
    // After a pause, one change from nothing to the whole text.
    await waitFor(() =>
      expect(syncs.flatMap((b) => b.ops).filter((o) => o.kind === 'answer')).toEqual([
        expect.objectContaining({ variable: 'T', oldValue: null, newValue: 'Hola' }),
      ]),
    );
  });
});

describe('open links kept in the browser', () => {
  const renderAt = (path: string) => {
    const router = createRouter({
      routeTree: appRouter.routeTree,
      history: createMemoryHistory({ initialEntries: [path] }),
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  };

  it('forgets the token once the interview is over, and says it was answered', async () => {
    localStorage.setItem('wansurvey.open.abc', 'tok-done-1234567890');
    localStorage.setItem('wansurvey.open.other', 'tok-other-1234567890');
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(
          JSON.stringify({ ...payload, interview: { ...payload.interview, status: 'completed' } }),
        );
      }),
    );
    renderAt('/s/tok-done-1234567890');
    await screen.findByTestId('completed');
    // The credential is gone; only "answered" is kept, and other links are left alone.
    expect(localStorage.getItem('wansurvey.open.abc')).toBe('completed');
    expect(localStorage.getItem('wansurvey.open.other')).toBe('tok-other-1234567890');
    cleanup();
    urls.length = 0;
    renderAt('/o/abc');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /already answered|ya respondió/i,
    );
    // No new interview is started from this browser.
    expect(urls.some((u) => u.includes('/start'))).toBe(false);
    localStorage.clear();
  });
  it('an open link that started all it takes today says so, kindly', async () => {
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 'OPEN_LINK_LIMIT', message: 'no more today' }), {
            status: 429,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    renderAt('/o/full-link');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /not accepting more answers today|no recibe más respuestas por hoy/i,
    );
    // Nothing kept: coming back tomorrow starts afresh.
    expect(localStorage.getItem('wansurvey.open.full-link')).toBeNull();
  });
});

describe('respondent in two tabs (I6)', () => {
  it('a second tab of the same survey waits and says why, without opening it', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify(payload)));
    vi.stubGlobal('fetch', fetch);
    // Another tab of this browser holds the survey; this one queues behind it.
    const nav = navigator as unknown as { locks?: unknown };
    nav.locks = {
      request: (_name: string, opts: { ifAvailable?: boolean }, cb: (l: null) => unknown) =>
        opts.ifAvailable ? Promise.resolve(cb(null)) : new Promise(() => {}),
    };
    try {
      const router = createRouter({
        routeTree: appRouter.routeTree,
        history: createMemoryHistory({ initialEntries: ['/s/tok-1234567890abcdef'] }),
      });
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
      expect(await screen.findByText(/open in another tab|abierta en otra pestaña/)).toBeTruthy();
      expect(fetch.mock.calls.some(([url]) => String(url).includes('/public/s/'))).toBe(false);
    } finally {
      delete nav.locks;
    }
  });
});

describe('respondent page hidden or closed', () => {
  it('sends what waits with keepalive, once, when the page is hidden and then closed', async () => {
    const syncs: { keepalive: boolean; ops: { variable?: string; newValue?: unknown }[] }[] = [];
    let reachable = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        if (url.includes('/sync')) {
          // The first answer is written on the device while the server cannot be reached.
          if (!reachable) throw new TypeError('Failed to fetch');
          syncs.push({ keepalive: init.keepalive === true, ops: body.ops });
          const ops = (body as { ops: { seq: number }[] }).ops;
          return new Response(
            JSON.stringify({ acks: { 'i-3': ops.at(-1)?.seq ?? 0 }, errors: {}, serverTime: '' }),
          );
        }
        return new Response(
          JSON.stringify({ ...payload, interview: { ...payload.interview, id: 'i-3' } }),
        );
      }),
    );
    const router = createRouter({
      routeTree: appRouter.routeTree,
      history: createMemoryHistory({ initialEntries: ['/s/tok-hidden-1234567890'] }),
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByLabelText('Sí'));
    await waitFor(() =>
      expect(screen.getByTestId('respondent-save').textContent).toMatch(/conexión|connection/i),
    );
    reachable = true;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
      await waitFor(() => expect(syncs).toHaveLength(1));
      expect(syncs[0]!.keepalive).toBe(true);
      expect(syncs[0]!.ops).toContainEqual(expect.objectContaining({ variable: 'A', newValue: 1 }));
      // Nothing is sent twice: the second event found the answer sent or on its way.
      await new Promise((ok) => setTimeout(ok, 200));
      expect(syncs).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
  });
});
