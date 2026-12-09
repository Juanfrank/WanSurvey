import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseMutationOptions,
} from '@tanstack/react-query';
import { api } from './api.js';
import type { Goal } from './types/goal.js';
import type { Project } from './types/project.js';

/** The React Query keys of data several pages share, so a write and a read name one entry. */
export const queryKeys = {
  project: (projectId: string) => ['project', projectId] as const,
  goals: (projectId: string) => ['goals', projectId] as const,
};

/** Query options of a project, for `useQuery` and `useQueries`. */
export const projectQuery = (projectId: string) => ({
  queryKey: queryKeys.project(projectId),
  queryFn: () => api<Project>(`/projects/${projectId}`),
});

/** Query options of a project's goals, for `useQuery` and `useQueries`. */
export const goalsQuery = (projectId: string) => ({
  queryKey: queryKeys.goals(projectId),
  queryFn: () => api<Goal[]>(`/projects/${projectId}/goals`),
});

export function useProject(projectId: string, opts: { enabled?: boolean; retry?: boolean } = {}) {
  return useQuery({ ...projectQuery(projectId), ...opts });
}

export function useGoals(projectId: string, opts: { enabled?: boolean } = {}) {
  return useQuery({ ...goalsQuery(projectId), ...opts });
}

/**
 * `useMutation` with the handling every save shares: a failure goes to the page's message
 * (`setNote`, the setter of a `useNote`, which writes it in the language of the interface), and
 * the queries named in `invalidate` are refreshed once the write has gone through (after
 * `onSuccess`, and the mutation stays pending until they are).
 *
 *   const [error, setError] = useNote();
 *   const remove = useSaveMutation({
 *     mutationFn: (id: string) => api(`/things/${id}`, { method: 'DELETE' }),
 *     invalidate: [['things']],
 *     setNote: setError,
 *   });
 *
 * `onError` and `onSuccess` still run, for what is particular to one mutation. Leave `setNote` out
 * when the page renders `mutation.error` itself or maps the error in its own `onError`: that
 * `onError` is then the only handler. Leave `invalidate` out when `onSuccess` does it all.
 */
export function useSaveMutation<TData = unknown, TVariables = void, TContext = unknown>({
  setNote,
  invalidate,
  onSuccess,
  onError,
  ...options
}: UseMutationOptions<TData, Error, TVariables, TContext> & {
  setNote?: (note: { error: unknown }) => void;
  invalidate?: readonly QueryKey[];
}) {
  const qc = useQueryClient();
  return useMutation<TData, Error, TVariables, TContext>({
    ...options,
    // Without `invalidate` (or `setNote`) the caller's handler runs as it is, so a mutation that
    // only needs the other options settles exactly as a plain `useMutation` does.
    onSuccess: invalidate?.length
      ? async (...args) => {
          await onSuccess?.(...args);
          await Promise.all(invalidate.map((queryKey) => qc.invalidateQueries({ queryKey })));
        }
      : onSuccess,
    onError: setNote
      ? async (...args) => {
          setNote({ error: args[0] });
          await onError?.(...args);
        }
      : onError,
  });
}
