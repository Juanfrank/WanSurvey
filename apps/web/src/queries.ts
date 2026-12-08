import { useQuery } from '@tanstack/react-query';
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
