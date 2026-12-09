import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useSaveMutation } from '../src/queries.js';

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper, invalidate };
}

describe('useSaveMutation', () => {
  it('passes a failure to setNote, then to the caller onError', async () => {
    const { wrapper } = setup();
    const calls: string[] = [];
    const boom = new Error('boom');
    const setNote = vi.fn(() => calls.push('note'));
    const onError = vi.fn(() => {
      calls.push('onError');
    });
    const { result } = renderHook(
      () =>
        useSaveMutation({
          mutationFn: () => Promise.reject(boom),
          setNote,
          onError,
        }),
      { wrapper },
    );
    result.current.mutate();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(setNote).toHaveBeenCalledWith({ error: boom });
    expect(calls).toEqual(['note', 'onError']);
  });

  it('leaves the error to the caller without setNote: onError alone, or mutation.error', async () => {
    const { wrapper } = setup();
    const boom = new Error('boom');
    const onError = vi.fn();
    const { result } = renderHook(
      () => useSaveMutation({ mutationFn: () => Promise.reject(boom), onError }),
      { wrapper },
    );
    result.current.mutate();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe(boom);

    const plain = renderHook(() => useSaveMutation({ mutationFn: () => Promise.reject(boom) }), {
      wrapper,
    });
    plain.result.current.mutate();
    await waitFor(() => expect(plain.result.current.error).toBe(boom));
  });

  it('runs onSuccess first, then invalidates, and stays pending until the queries are fresh', async () => {
    const { wrapper, invalidate } = setup();
    const order: string[] = [];
    const releases: (() => void)[] = [];
    invalidate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          order.push('invalidate');
          releases.push(resolve);
        }),
    );
    const { result } = renderHook(
      () =>
        useSaveMutation({
          mutationFn: () => Promise.resolve('ok'),
          onSuccess: () => {
            order.push('onSuccess');
          },
          invalidate: [['things'], ['other', 1]],
        }),
      { wrapper },
    );
    result.current.mutate();
    await waitFor(() => expect(order).toEqual(['onSuccess', 'invalidate', 'invalidate']));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['things'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['other', 1] });
    expect(result.current.isSuccess).toBe(false);
    releases.forEach((release) => release());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('does not invalidate after a failure', async () => {
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(
      () =>
        useSaveMutation({
          mutationFn: () => Promise.reject(new Error('no')),
          invalidate: [['things']],
        }),
      { wrapper },
    );
    result.current.mutate();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(invalidate).not.toHaveBeenCalled();
  });
});
