import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useOneTab } from '../src/interview/one-tab.js';

type Cb = (lock: { name: string } | null) => unknown;

/** Web Locks as the browser grants them, for exclusive locks: one holder, the rest queued. */
function fakeLocks() {
  const held = new Set<string>();
  const queue: { name: string; cb: Cb; ok: (v: unknown) => void; no: (e: unknown) => void }[] = [];
  const grant = (name: string, cb: Cb, ok: (v: unknown) => void, no: (e: unknown) => void) => {
    held.add(name);
    void Promise.resolve(cb({ name }))
      .then(ok, no)
      .finally(() => {
        held.delete(name);
        const i = queue.findIndex((q) => q.name === name);
        if (i >= 0) {
          const [next] = queue.splice(i, 1);
          grant(next!.name, next!.cb, next!.ok, next!.no);
        }
      });
  };
  return {
    held,
    request(name: string, opts: Cb | { ifAvailable?: boolean; signal?: AbortSignal }, cb?: Cb) {
      const o = typeof opts === 'function' ? {} : opts;
      const fn = typeof opts === 'function' ? opts : cb!;
      return new Promise((ok, no) => {
        if (!held.has(name)) return grant(name, fn, ok, no);
        if (o.ifAvailable) return void Promise.resolve(fn(null)).then(ok, no);
        const entry = { name, cb: fn, ok, no };
        queue.push(entry);
        o.signal?.addEventListener('abort', () => {
          const i = queue.indexOf(entry);
          if (i >= 0) queue.splice(i, 1);
          no(new DOMException('aborted', 'AbortError'));
        });
      });
    },
  };
}

function Tab({ name, id }: { name: string; id: string }) {
  return <p data-testid={id}>{useOneTab(name)}</p>;
}

const tick = () => act(() => new Promise((ok) => setTimeout(ok, 0)));

describe('one tab at a time on an interview (I6)', () => {
  const nav = navigator as unknown as { locks?: unknown };
  afterEach(() => {
    delete nav.locks;
  });

  it('goes ahead without Web Locks', async () => {
    render(<Tab name="interview:1" id="a" />);
    await tick();
    expect(screen.getByTestId('a').textContent).toBe('held');
  });

  it('a second tab waits, and takes over when the first one closes', async () => {
    const locks = fakeLocks();
    nav.locks = locks;
    const first = render(<Tab name="interview:1" id="a" />);
    await tick();
    expect(screen.getByTestId('a').textContent).toBe('held');
    render(<Tab name="interview:1" id="b" />);
    // Another interview is not held up.
    render(<Tab name="interview:2" id="c" />);
    await tick();
    expect(screen.getByTestId('b').textContent).toBe('waiting');
    expect(screen.getByTestId('c').textContent).toBe('held');
    first.unmount();
    await tick();
    await tick();
    expect(screen.getByTestId('b').textContent).toBe('held');
    expect(locks.held.has('ws:tab:interview:1')).toBe(true);
  });

  it('moving to an interview held elsewhere never shows it as held', async () => {
    nav.locks = fakeLocks();
    render(<Tab name="interview:2" id="other" />);
    await tick();
    const seen: string[] = [];
    function Watch({ name }: { name: string }) {
      seen.push(`${name}=${useOneTab(name)}`);
      return null;
    }
    const page = render(<Watch name="interview:1" />);
    await tick();
    page.rerender(<Watch name="interview:2" />);
    await tick();
    expect(seen).toContain('interview:1=held');
    expect(seen).not.toContain('interview:2=held');
    expect(seen.at(-1)).toBe('interview:2=waiting');
  });

  it('a waiting tab that leaves stops waiting', async () => {
    const locks = fakeLocks();
    nav.locks = locks;
    const first = render(<Tab name="interview:1" id="a" />);
    await tick();
    const second = render(<Tab name="interview:1" id="b" />);
    await tick();
    second.unmount();
    first.unmount();
    await tick();
    await tick();
    expect(locks.held.size).toBe(0);
  });
});
