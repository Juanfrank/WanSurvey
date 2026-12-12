import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NAVIGATION_TIMEOUT_MS, SKIP_WAITING, source } from '../service-worker.js';

type Handler = (event: Record<string, unknown>) => void;

/** The generated worker, run with a fake `self`, Cache Storage and network. */
function worker(opts: { caches?: string[]; fetch?: (req: unknown) => Promise<unknown> } = {}) {
  const handlers = new Map<string, Handler>();
  const names = [...(opts.caches ?? [])];
  const stored = new Map<string, Map<string, unknown>>();
  const skipWaiting = vi.fn();
  const claim = vi.fn(async () => undefined);
  const caches = {
    keys: async () => [...names],
    delete: async (k: string) => {
      names.splice(names.indexOf(k), 1);
      return true;
    },
    open: async (k: string) => {
      if (!names.includes(k)) names.push(k);
      const m = stored.get(k) ?? new Map<string, unknown>();
      stored.set(k, m);
      return {
        addAll: async (urls: string[]) => urls.forEach((u) => m.set(u, `cached ${u}`)),
        put: async (req: { url: string }, res: unknown) => m.set(req.url, res),
      };
    },
    match: async (req: string | { url: string }) => {
      const key = typeof req === 'string' ? req : new URL(req.url).pathname;
      for (const k of names) if (stored.get(k)?.has(key)) return stored.get(k)?.get(key);
      return undefined;
    },
  };
  const self = {
    location: { origin: 'https://app.example' },
    addEventListener: (type: string, h: Handler) => handlers.set(type, h),
    skipWaiting,
    clients: { claim },
  };
  runInNewContext(source(['/', '/index.html', '/assets/a.js'], 'v2'), {
    self,
    caches,
    fetch: opts.fetch ?? (async () => 'from network'),
    URL,
    setTimeout,
    clearTimeout,
    Promise,
  });
  /** Runs a handler and waits for what it handed to `waitUntil` / `respondWith`. */
  const fire = async (type: string, extra: Record<string, unknown> = {}) => {
    let pending: Promise<unknown> | undefined;
    const event = {
      ...extra,
      waitUntil: (p: Promise<unknown>) => (pending = p),
      respondWith: (p: Promise<unknown>) => (pending = p),
    };
    handlers.get(type)?.(event);
    return pending;
  };
  return { fire, names, skipWaiting, claim };
}

describe('the service worker', () => {
  afterEach(() => vi.useRealTimers());

  it('installs the new version and waits: it takes over only when the page asks', async () => {
    const w = worker();
    await w.fire('install');
    expect(w.names).toEqual(['wansurvey-v2']);
    expect(w.skipWaiting).not.toHaveBeenCalled();
    await w.fire('message', { data: { type: 'something else' } });
    expect(w.skipWaiting).not.toHaveBeenCalled();
    await w.fire('message', { data: { type: SKIP_WAITING } });
    expect(w.skipWaiting).toHaveBeenCalledOnce();
  });

  it('keeps the previous version’s cache for pages still open, and drops older ones', async () => {
    const w = worker({ caches: ['wansurvey-v0', 'other-cache', 'wansurvey-v1', 'wansurvey-v2'] });
    await w.fire('activate');
    expect(w.names).toEqual(['other-cache', 'wansurvey-v1', 'wansurvey-v2']);
    expect(w.claim).toHaveBeenCalledOnce();
  });

  it('answers a page load from the cached shell when the network is slow or down', async () => {
    vi.useFakeTimers();
    const slow = worker({ fetch: () => new Promise(() => undefined) });
    await slow.fire('install');
    const request = { method: 'GET', mode: 'navigate', url: 'https://app.example/projects/1' };
    const answer = slow.fire('fetch', { request });
    await vi.advanceTimersByTimeAsync(NAVIGATION_TIMEOUT_MS);
    expect(await answer).toBe('cached /index.html');

    const down = worker({ fetch: () => Promise.reject(new Error('offline')) });
    await down.fire('install');
    expect(await down.fire('fetch', { request })).toBe('cached /index.html');

    const fast = worker();
    await fast.fire('install');
    expect(await fast.fire('fetch', { request })).toBe('from network');
  });
});
