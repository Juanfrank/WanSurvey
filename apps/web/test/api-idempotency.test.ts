import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, newIdempotencyKey } from '../src/api';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'retry-after': '0', ...headers },
  });

/** The Idempotency-Key header of each call the mock received. */
const keysSent = (f: ReturnType<typeof vi.fn>) =>
  f.mock.calls.map(
    ([, init]) =>
      (init as RequestInit & { headers: Record<string, string> }).headers['idempotency-key'],
  );

describe('Idempotency-Key on creation requests (audit I9)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('makes a UUID', () => {
    expect(newIdempotencyKey()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });

  it('sends one key per call and reuses it when the connection fails, when busy and while in flight', async () => {
    const f = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json(503, { code: 'BUSY' }))
      .mockResolvedValueOnce(json(409, { code: 'IDEMPOTENCY_KEY_IN_FLIGHT' }))
      .mockResolvedValueOnce(json(201, { id: 'w1' }));
    vi.stubGlobal('fetch', f);
    await expect(
      api('/projects/p/waves', { method: 'POST', body: { name: 'A' }, idempotent: true }),
    ).resolves.toEqual({ id: 'w1' });
    const keys = keysSent(f);
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBeTruthy();

    // The next action has a key of its own.
    f.mockResolvedValueOnce(json(201, { id: 'w2' }));
    await api('/projects/p/waves', { method: 'POST', body: { name: 'A' }, idempotent: true });
    expect(keysSent(f)[4]).not.toBe(keys[0]);
  });

  it('leaves other writes as they were: no key, no retry', async () => {
    const f = vi.fn().mockResolvedValue(json(503, { code: 'BUSY' }));
    vi.stubGlobal('fetch', f);
    await expect(api('/x', { method: 'POST', body: {} })).rejects.toBeInstanceOf(ApiError);
    expect(f).toHaveBeenCalledTimes(1);
    expect(keysSent(f)).toEqual([undefined]);
    // A conflict that is not the key's own is the caller's to show.
    const g = vi.fn().mockResolvedValue(json(409, { code: 'CONFLICT' }));
    vi.stubGlobal('fetch', g);
    await expect(api('/x', { method: 'POST', body: {}, idempotent: true })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(g).toHaveBeenCalledTimes(1);
  });
});
