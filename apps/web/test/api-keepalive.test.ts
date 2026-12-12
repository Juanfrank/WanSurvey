import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, KEEPALIVE_MAX_BYTES } from '../src/api';

const ok = () =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** Whether each call the mock received asked for keepalive. */
const keptAlive = (f: ReturnType<typeof vi.fn>) =>
  f.mock.calls.map(([, init]) => (init as RequestInit).keepalive === true);

/** A body whose JSON is about `bytes` long in UTF-8. */
const bodyOf = (bytes: number, char = 'a') => ({
  text: char.repeat(Math.floor((bytes - 11) / new TextEncoder().encode(char).length)),
});

describe('keepalive within the browser budget (64 KiB)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for keepalive under the limit, and sends a larger body without it', async () => {
    const f = vi.fn(() => Promise.resolve(ok()));
    vi.stubGlobal('fetch', f);
    await api('/interviews/sync', { method: 'POST', body: bodyOf(1000), keepalive: true });
    await api('/interviews/sync', {
      method: 'POST',
      body: bodyOf(KEEPALIVE_MAX_BYTES + 100),
      keepalive: true,
    });
    expect(keptAlive(f)).toEqual([true, false]);
    // Still sent, with the whole body.
    expect(String((f.mock.calls[1] as unknown as [string, RequestInit])[1].body).length).toBe(
      KEEPALIVE_MAX_BYTES + 100,
    );
  });

  it('measures bytes as sent, not characters', async () => {
    const f = vi.fn(() => Promise.resolve(ok()));
    vi.stubGlobal('fetch', f);
    // 40 000 characters of two bytes each: 80 000 bytes, over the limit.
    await api('/interviews/sync', {
      method: 'POST',
      body: { text: 'é'.repeat(40_000) },
      keepalive: true,
    });
    expect(keptAlive(f)).toEqual([false]);
  });

  it('shares the budget among keepalive requests in flight, and frees it once answered', async () => {
    const answers: ((r: Response) => void)[] = [];
    const f = vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve)));
    vi.stubGlobal('fetch', f);
    const half = bodyOf(KEEPALIVE_MAX_BYTES / 2 + 1000);
    const first = api('/interviews/sync', { method: 'POST', body: half, keepalive: true });
    const second = api('/interviews/sync', { method: 'POST', body: half, keepalive: true });
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    // The second would pass 60 KB together with the first, still in flight.
    expect(keptAlive(f)).toEqual([true, false]);
    for (const answer of answers) answer(ok());
    await Promise.all([first, second]);
    f.mockImplementation(() => Promise.resolve(ok()));
    await api('/interviews/sync', { method: 'POST', body: half, keepalive: true });
    expect(keptAlive(f)).toEqual([true, false, true]);
  });

  it('frees the budget when the send fails', async () => {
    const f = vi.fn((): Promise<Response> => Promise.reject(new TypeError('Failed to fetch')));
    vi.stubGlobal('fetch', f);
    const big = bodyOf(KEEPALIVE_MAX_BYTES - 100);
    await expect(
      api('/interviews/sync', { method: 'POST', body: big, keepalive: true }),
    ).rejects.toThrow();
    f.mockImplementation(() => Promise.resolve(ok()));
    await api('/interviews/sync', { method: 'POST', body: big, keepalive: true });
    expect(keptAlive(f)).toEqual([true, true]);
  });
});
