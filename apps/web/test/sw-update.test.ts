import { afterEach, describe, expect, it, vi } from 'vitest';

/** A fake service worker: its state changes are what the page listens to. */
class FakeWorker extends EventTarget {
  state = 'installing';
  postMessage = vi.fn();
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

/** A fake registration and container: `controller` is the version that controls the page. */
function container(controller: object | null) {
  const reg = Object.assign(new EventTarget(), {
    waiting: null as FakeWorker | null,
    installing: null as FakeWorker | null,
    update: vi.fn(async () => undefined),
  });
  const c = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn(async () => reg),
  });
  return { c: c as unknown as ServiceWorkerContainer & EventTarget, reg };
}

const load = async () => {
  vi.resetModules();
  return import('../src/sw-update.js');
};
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('updating the app', () => {
  afterEach(() => vi.restoreAllMocks());

  it('tells the page when a new version waits, and applies it only when asked', async () => {
    const m = await load();
    const { c, reg } = container({});
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ reload } as unknown as Location);
    m.registerServiceWorker(c);
    await settle();
    expect(m.updateWaiting()).toBe(false);
    const next = new FakeWorker();
    reg.installing = next;
    reg.dispatchEvent(new Event('updatefound'));
    next.become('installed');
    expect(m.updateWaiting()).toBe(true);
    // Nothing happens until the person chooses to update.
    expect(next.postMessage).not.toHaveBeenCalled();
    m.applyUpdate();
    expect(next.postMessage).toHaveBeenCalledWith({ type: 'wansurvey:skip-waiting' });
    c.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('offers nothing at the first install, and never reloads a page that did not ask', async () => {
    const m = await load();
    const { c, reg } = container(null);
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ reload } as unknown as Location);
    m.registerServiceWorker(c);
    await settle();
    const first = new FakeWorker();
    reg.installing = first;
    reg.dispatchEvent(new Event('updatefound'));
    first.become('installed');
    expect(m.updateWaiting()).toBe(false);
    // The first version takes control (clients.claim): the page stays as it is.
    c.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('finds a version already waiting when the page opens', async () => {
    const m = await load();
    const { c, reg } = container({});
    const waiting = new FakeWorker();
    waiting.state = 'installed';
    reg.waiting = waiting;
    m.registerServiceWorker(c);
    await settle();
    expect(m.updateWaiting()).toBe(true);
  });

  it('reloads once when a file of the app is gone, not in a loop', async () => {
    const m = await load();
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ reload } as unknown as Location);
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    m.reloadOnMissingFiles(storage);
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(reload).toHaveBeenCalledOnce();
  });
});
