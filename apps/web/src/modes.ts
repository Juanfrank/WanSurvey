import { MODES, type Mode } from '@wansurvey/schema';
import { useProject } from './queries.js';

/**
 * The modes a project runs (`modesEnabled`). A project created before modes were chosen has none
 * stored and counts as running them all, as the API's setup checks read it.
 */
export const projectModes = (modesEnabled: readonly string[] | undefined): Mode[] =>
  modesEnabled?.length ? MODES.filter((m) => modesEnabled.includes(m)) : [...MODES];

/** Whether a project runs a mode: what it does not run gets no settings, warnings or figures. */
export const usesMode = (modesEnabled: readonly string[] | undefined, mode: Mode) =>
  projectModes(modesEnabled).includes(mode);

/**
 * Whether interviewers hold the project's cases (telephone or face to face): web and paper cases
 * are never assigned, so "unassigned" says nothing about them.
 */
export const assignsCases = (modesEnabled: readonly string[] | undefined) =>
  usesMode(modesEnabled, 'CATI') || usesMode(modesEnabled, 'CAPI');

/**
 * The modes to offer in a filter of a project's data: the project's own, and one already chosen
 * even if the project no longer runs it, so a filter in force stays visible.
 */
export function useModeChoices(projectId: string, chosen?: string | null): Mode[] {
  const modes = projectModes(useProject(projectId).data?.modesEnabled);
  return MODES.filter((m) => modes.includes(m) || m === chosen);
}
