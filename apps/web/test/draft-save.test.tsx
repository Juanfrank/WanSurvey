import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft } from '../src/designer/tree.js';

const calls: { method: string; body?: { definition: Draft; baseRevision: number } }[] = [];
let answerPut: (() => void) | null = null;
let revision = 1;

vi.mock('../src/api.js', async (orig) => {
  const real = await orig<typeof import('../src/api.js')>();
  return {
    ...real,
    api: vi.fn((_url: string, init?: { method?: string; body?: unknown }) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, body: init?.body as never });
      if (method === 'PUT')
        // Answered by the test, when it chooses.
        return new Promise((resolve) => {
          answerPut = () => resolve({ draftRevision: ++revision, updatedAt: 'now' });
        });
      return Promise.resolve({
        id: 'q',
        projectId: 'p',
        name: 'Q',
        draft: draftWith('first'),
        draftRevision: revision,
        updatedAt: 'then',
        updatedBy: null,
        latestVersion: null,
      });
    }),
  };
});

const { useDraft } = await import('../src/designer/useDraft.js');

function draftWith(title: string): Draft {
  return {
    id: 'Q',
    version: 1,
    languages: ['es'],
    defaultLanguage: 'es',
    modes: ['CAWI'],
    title: { es: title },
    sections: [],
  } as unknown as Draft;
}

function setup() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useDraft('p', 'q'), { wrapper });
}

const titleOf = (d: Draft | undefined) => (d as unknown as { title: { es: string } }).title.es;

describe('useDraft saving before publishing', () => {
  beforeEach(() => {
    calls.length = 0;
    answerPut = null;
    revision = 1;
  });

  it('an edit made while a save is answered is saved before publishing', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    act(() => result.current.change(draftWith('second')));
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.save();
    });
    // A third edit and the answer to the save of the second, before the page draws again.
    await act(async () => {
      result.current.change(draftWith('third'));
      answerPut?.();
      await saving;
    });
    let published: number | null = null;
    const flushing = act(async () => {
      published = await result.current.flush();
    });
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    answerPut?.();
    await flushing;
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(titleOf(puts.at(-1)?.body?.definition)).toBe('third');
    expect(published).toBe(3);
    expect(result.current.status).toBe('saved');
  });

  it('publishing right after an edit saves it, even with the status drawn before it', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    // The flush of a dialog opened before the edit (its closure says "saved").
    const staleFlush = result.current.flush;
    act(() => result.current.change(draftWith('second')));
    let published: number | null = null;
    const flushing = act(async () => {
      published = await staleFlush();
    });
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    answerPut?.();
    await flushing;
    expect(titleOf(calls.find((c) => c.method === 'PUT')?.body?.definition)).toBe('second');
    expect(published).toBe(2);
  });

  it('an edit made during a save is saved by itself afterwards', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    act(() => result.current.change(draftWith('second')));
    // The autosave of "second" goes out; "third" is typed while it is on its way, and the
    // autosave timer of "third" runs out before the answer comes.
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1), {
      timeout: 3000,
    });
    act(() => result.current.change(draftWith('third')));
    await new Promise((r) => setTimeout(r, 1700));
    await act(async () => {
      answerPut?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2), {
      timeout: 3000,
    });
    expect(titleOf(calls.filter((c) => c.method === 'PUT')[1]?.body?.definition)).toBe('third');
  }, 10_000);
});
