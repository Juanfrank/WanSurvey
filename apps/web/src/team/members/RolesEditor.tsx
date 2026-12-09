import { useQuery } from '@tanstack/react-query';
import { externalAccessOpened, ROLES, type Role, must } from '@wansurvey/schema';
import { Link } from '@tanstack/react-router';
import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { type RolesView } from '../../admin/permissions.js';
import { inputCls } from '../../ui/fields.js';
import { useMe } from '../../routes/AppLayout.js';
import { InfoTip } from '../../cases/samplingControls.js';
import { Button } from '../../routes/ui.js';
import { RoleGuide } from '../RoleGuide.js';
import { redundantRows } from '../roles.js';
import type { Grant, ProjectRow } from './model.js';
/** One row per role: which role, and for the whole organisation or one project. */
export function RolesEditor({
  value,
  onChange,
  grantable,
  projects,
}: {
  value: Grant[];
  onChange(v: Grant[]): void;
  grantable: readonly Role[];
  projects: ProjectRow[];
}) {
  const { t } = useTranslation();
  const id = useId();
  const me = useMe();
  const canSeeMatrix = !!me.data?.permissions.includes('tenant.manage');
  // What each role may do here (an organisation can change it): a row whose permissions
  // another row already gives where it applies adds nothing.
  const view = useQuery({
    queryKey: ['tenant-roles', me.data?.tenantId],
    queryFn: () => api<RolesView>('/tenant/roles'),
    enabled: !!me.data,
    staleTime: 60_000,
  });
  const permissions = useMemo(
    () =>
      view.data
        ? Object.fromEntries(view.data.roles.map((r) => [r.role, r.permissions]))
        : undefined,
    [view.data],
  );
  // For each row, the row that already gives everything it gives, or null.
  const redundant = redundantRows(value, permissions).map((by) =>
    by === null ? null : must(value[by], `role row ${by}`),
  );
  const scopeName = (p: string | null) =>
    p === null ? t('team.wholeOrg') : (projects.find((x) => x.id === p)?.name ?? '…');
  const set = (i: number, g: Partial<Grant>) =>
    onChange(value.map((x, j) => (j === i ? { ...x, ...g } : x)));
  return (
    <fieldset
      className="flex flex-col gap-2"
      // Named by the title alone, not by the (i) button beside it.
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-help`}
    >
      <legend className="flex items-center text-sm font-medium text-slate-700">
        <span id={`${id}-title`}>{t('team.roles.title')}</span>
        {/* How the rows work is general help: behind the (i), not a paragraph in the form. */}
        <InfoTip
          id="team-roles-help"
          term={t('team.roles.title')}
          text={`${t('team.roles.help')} ${t('team.roles.rankNote')}`}
          align="start"
        />
      </legend>
      <p id={`${id}-help`} className="sr-only">
        {t('team.roles.help')} {t('team.roles.rankNote')}
      </p>
      <RoleGuide roles={grantable} />
      {canSeeMatrix ? (
        <Link
          to="/admin/roles"
          target="_blank"
          // A link on its own: 44 px tall on a touch screen (R8).
          className="self-start text-sm font-medium text-indigo-ink-700 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          {t('team.roles.allPermissions')}
        </Link>
      ) : null}
      {value.map((g, i) => (
        <div
          key={i}
          className="flex flex-wrap items-end gap-x-2 gap-y-1 rounded-md border border-slate-200 px-3 py-2"
          data-testid="role-row"
        >
          {/* A short label above each field; what the role does goes under the whole row. */}
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('team.roles.roleLabel')}</span>
            <select
              className={inputCls}
              value={g.role}
              aria-label={t('team.roles.role', { n: i + 1 })}
              aria-describedby={`${id}-hint-${i}`}
              onChange={(e) => set(i, { role: e.target.value as Role })}
            >
              {/* A role the person already has stays listed even above one's own rank. */}
              {ROLES.filter((r) => grantable.includes(r) || r === g.role).map((r) => (
                <option key={r} value={r} disabled={!grantable.includes(r)}>
                  {t(`team.roleNames.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('team.roles.scopeLabel')}</span>
            <select
              className={inputCls}
              value={g.projectId ?? ''}
              aria-label={t('team.roles.scope', { n: i + 1 })}
              onChange={(e) => set(i, { projectId: e.target.value || null })}
            >
              <option value="">{t('team.wholeOrg')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:border-red-600"
            aria-label={t('team.roles.remove', { n: i + 1 })}
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            ✕
          </button>
          <p id={`${id}-hint-${i}`} className="basis-full text-xs text-slate-600">
            {t(`team.roleHints.${g.role}`)}
          </p>
          {redundant[i] ? (
            <p className="basis-full text-sm text-amber-ink-800" data-testid="redundant-row">
              {t('team.roles.redundant', {
                role: t(`team.roleNames.${redundant[i].role}`),
                scope: scopeName(redundant[i].projectId),
              })}
            </p>
          ) : null}
        </div>
      ))}
      {!value.length ? (
        <p className="text-sm text-amber-ink-800">{t('team.roles.noneWarning')}</p>
      ) : null}
      <div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            const role = grantable.includes('interviewer') ? 'interviewer' : grantable[0];
            // Nobody without a role to grant edits roles; nothing to add then.
            if (role) onChange([...value, { role, projectId: null }]);
          }}
        >
          {t('team.roles.add')}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * What the new roles open to someone of the client organisation (interviews, recordings,
 * personal data), by this organisation's permissions: the server asks for a reason then.
 */
export function useExternalOpens(before: readonly Grant[], after: readonly Grant[]): string[] {
  const me = useMe();
  const view = useQuery({
    queryKey: ['tenant-roles', me.data?.tenantId],
    queryFn: () => api<RolesView>('/tenant/roles'),
    enabled: !!me.data,
    staleTime: 60_000,
  });
  if (!view.data) return [];
  const matrix = Object.fromEntries(view.data.roles.map((r) => [r.role, r.permissions]));
  return externalAccessOpened(before, after, matrix);
}
