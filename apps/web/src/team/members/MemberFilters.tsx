import { ROLES } from '@wansurvey/schema';
import { useTranslation } from 'react-i18next';
import { inputCls } from '../../ui/fields.js';
import { FilterBar, type ActiveFilter } from '../../routes/ui.js';
import {
  STATUSES,
  TWO_STEP,
  statusOf,
  twoStepOf,
  type Member,
  type ProjectRow,
  type StatusFilter,
  type TwoStepFilter,
} from './model.js';
/** The search, the filters (status, two-step, role, project) and the chips of those that are on. */
export function MemberFilters({
  members,
  projects,
  projectName,
  count,
  passwords,
  query,
  setQuery,
  status,
  twoStep,
  roleFilter,
  projectFilter,
  setFilter,
  setRoleFilter,
  setProjectFilter,
}: {
  members: Member[] | undefined;
  projects: ProjectRow[] | undefined;
  projectName: Map<string, string>;
  /** How many people the filters leave. */
  count: number;
  passwords: boolean;
  query: string;
  setQuery: (v: string) => void;
  status: StatusFilter;
  twoStep: TwoStepFilter;
  roleFilter: string;
  projectFilter: string;
  setFilter: (k: 'status' | 'twoStep', v: string) => void;
  setRoleFilter: (v: string) => void;
  setProjectFilter: (v: string) => void;
}) {
  const { t } = useTranslation();
  const chips: ActiveFilter[] = [
    ...(status
      ? [
          {
            id: 'status',
            label: t('common.status'),
            value: t(`team.status.${status}`),
            onRemove: () => setFilter('status', ''),
          },
        ]
      : []),
    ...(twoStep
      ? [
          {
            id: 'twoStep',
            label: t('team.twoStepFilter'),
            value: t(`team.twoStep.${twoStep}`),
            onRemove: () => setFilter('twoStep', ''),
          },
        ]
      : []),
    ...(roleFilter
      ? [
          {
            id: 'role',
            label: t('team.roleFilter'),
            value: t(`team.roleNames.${roleFilter}`),
            onRemove: () => setRoleFilter(''),
          },
        ]
      : []),
    ...(projectFilter
      ? [
          {
            id: 'project',
            label: t('team.projectFilter'),
            value: projectName.get(projectFilter) ?? '…',
            onRemove: () => setProjectFilter(''),
          },
        ]
      : []),
  ];
  return (
    <FilterBar
      search={{ value: query, onChange: setQuery, label: t('team.search') }}
      active={chips}
      count={t('team.count', { count })}
    >
      <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
        <span className="font-medium text-slate-700">{t('common.status')}</span>
        <select
          className={inputCls}
          value={status}
          onChange={(e) => setFilter('status', e.target.value)}
        >
          <option value="">{t('team.allStatuses')}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`team.status.${s}`)} ({(members ?? []).filter((m) => statusOf(m) === s).length})
            </option>
          ))}
        </select>
      </label>
      {passwords ? (
        <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">{t('team.twoStepFilter')}</span>
          <select
            className={inputCls}
            value={twoStep}
            onChange={(e) => setFilter('twoStep', e.target.value)}
          >
            <option value="">{t('team.twoStep.any')}</option>
            {TWO_STEP.map((f) => (
              <option key={f} value={f}>
                {t(`team.twoStep.${f}`)} ({(members ?? []).filter((m) => twoStepOf(m, f)).length})
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
        <span className="font-medium text-slate-700">{t('team.roleFilter')}</span>
        <select
          className={inputCls}
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
        >
          <option value="">{t('team.allRoles')}</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`team.roleNames.${r}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
        <span className="font-medium text-slate-700">{t('team.projectFilter')}</span>
        <select
          className={inputCls}
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
        >
          <option value="">{t('team.allProjects')}</option>
          {(projects ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
    </FilterBar>
  );
}
