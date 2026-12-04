import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ROLES,
  roleHasPermission,
  type Permission,
  type SetupStatus,
  type SetupStep,
} from '@wansurvey/schema';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';

/** The query key of a project's setup status: invalidated after each step's save. */
export const setupKey = (projectId: string) => ['project-setup', projectId] as const;

/** `GET /projects/:id/setup` (ADR 0003): each step's state, whether fieldwork can open. */
export function useSetupStatus(projectId: string, enabled = true) {
  return useQuery({
    queryKey: setupKey(projectId),
    queryFn: () => api<SetupStatus>(`/projects/${projectId}/setup`),
    enabled,
    // The steps change on other screens (a questionnaire published, cases loaded), which do not
    // know this query: read it again whenever the wizard or the banner shows it.
    staleTime: 0,
  });
}

/** The required steps not done yet (the last step, opening, is what they lead to). */
export const stepsLeft = (status: SetupStatus | undefined) =>
  (status?.steps ?? []).filter((s) => s.required && s.state === 'todo' && s.step !== 'open');

/** The permission of the screen each step embeds: who cannot do it sees its state only. */
export const STEP_PERMISSION: Record<SetupStep, Permission> = {
  settings: 'projects.update',
  members: 'projects.update',
  questionnaire: 'questionnaires.edit',
  sample: 'cases.import',
  web: 'cawi.waves',
  calling: 'projects.update',
  assignment: 'projects.update',
  devices: 'projects.update',
  paper: 'projects.update',
  test: 'questionnaires.read',
  open: 'projects.update',
};

/** "It needs a person who can …, for example: Project manager, Administrator." */
export function whoCan(t: TFunction, permission: Permission) {
  const roles = ROLES.filter((r) => roleHasPermission(r, permission))
    .map((r) => t(`team.roleNames.${r}`))
    .join(', ');
  return t('wizard.noPermission', {
    who: t(`wizard.who.${permission.replace('.', '_')}`),
    roles,
  });
}

/** A missing item, as the API names it, in words (an unknown one as "something is missing"). */
export function missingText(t: TFunction, exists: (key: string) => boolean, key: string) {
  const k = `wizard.missing.${key}`;
  return exists(k) ? t(k) : t('wizard.missing.other');
}

/**
 * On the project page, while the project is a draft and not ready: how many steps are left,
 * with a link back to the wizard.
 */
export function SetupBanner({ projectId, status }: { projectId: string; status: string }) {
  const { t } = useTranslation();
  const draft = status === 'draft';
  const setup = useSetupStatus(projectId, draft);
  const left = stepsLeft(setup.data).length;
  if (!draft || !setup.data || setup.data.ready || !left) return null;
  return (
    <div
      role="status"
      data-testid="setup-banner"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-ink-900"
    >
      <span>{t('wizard.banner.text', { count: left })}</span>
      <Link
        to="/projects/$projectId/setup"
        params={{ projectId }}
        className="touch-link font-semibold text-indigo-ink-700 underline"
      >
        {t('wizard.banner.link')}
      </Link>
    </div>
  );
}
