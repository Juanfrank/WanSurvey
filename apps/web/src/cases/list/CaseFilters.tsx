import { useTranslation } from 'react-i18next';
import type { SampleField } from '../../designer/vars.js';
import { controlCls, smallBtn } from '../../ui/fields.js';
import { FilterBar, MoreMenu, type ActiveFilter, type MenuEntry } from '../../routes/ui.js';
import { STATUSES, type Assignee, type CaseList } from '../hooks.js';
import { MAX_FIELD_COLUMNS, QUICK, SHOW_LATER, type Quick } from './helpers.js';

/** The search, the filters and the tools above the list, with the chips of the filters that are on. */
export function CaseFilters({
  data,
  people,
  teams,
  fields,
  shownNames,
  setCols,
  canReadAll,
  canAssign,
  canEditCases,
  pool,
  search,
  setSearch,
  status,
  setStatus,
  assignedTo,
  setAssignedTo,
  team,
  setTeam,
  quick,
  setQuick,
  byRules,
  setLabelsOpen,
  setRulesOpen,
  setDistributing,
}: {
  data: CaseList | undefined;
  people: Assignee[] | undefined;
  teams: { id: string; name: string }[];
  fields: SampleField[];
  shownNames: string[];
  setCols: (cols: string[]) => void;
  canReadAll: boolean;
  canAssign: boolean;
  canEditCases: boolean;
  pool: boolean;
  search: string;
  setSearch: (v: string) => void;
  status: string;
  setStatus: (v: string) => void;
  assignedTo: string;
  setAssignedTo: (v: string) => void;
  team: string;
  setTeam: (v: string) => void;
  quick: '' | Quick;
  setQuick: (v: '' | Quick) => void;
  byRules: { mutate: (caseIds: string[]) => void; isPending: boolean };
  setLabelsOpen: (open: boolean) => void;
  setRulesOpen: (open: boolean) => void;
  setDistributing: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  // The filters that are on, as chips under the search.
  const assignedLabel = (v: string) =>
    v === 'none'
      ? t(canReadAll ? 'cases.list.nobody' : 'cases.list.available')
      : v === 'me'
        ? t(canReadAll ? 'cases.list.me' : 'cases.list.onlyMine')
        : (people?.find((p) => p.userId === v)?.name ?? v);
  const chips: ActiveFilter[] = [
    ...(status
      ? [
          {
            id: 'status',
            label: t('common.status'),
            value: t(`cases.status.${status}`),
            onRemove: () => setStatus(''),
          },
        ]
      : []),
    ...(assignedTo
      ? [
          {
            id: 'assignedTo',
            label: t(canReadAll ? 'cases.list.assignedTo' : 'cases.list.show'),
            value: assignedLabel(assignedTo),
            onRemove: () => setAssignedTo(''),
          },
        ]
      : []),
    ...(team
      ? [
          {
            id: 'team',
            label: t('cases.list.team'),
            value: teams.find((tm) => tm.id === team)?.name ?? team,
            onRemove: () => setTeam(''),
          },
        ]
      : []),
    ...(quick
      ? [
          {
            id: 'quick',
            label: t('cases.list.quickChip'),
            value: t(`cases.list.quick.${quick}`),
            onRemove: () => setQuick(''),
          },
        ]
      : []),
  ];
  // Tools used now and then, behind "⋯ More".
  const tools: MenuEntry[] = [
    ...(canEditCases && fields.length
      ? [
          {
            type: 'item' as const,
            id: 'labels',
            label: t('cases.labels.title'),
            onSelect: () => setLabelsOpen(true),
          },
        ]
      : []),
    ...(canAssign
      ? [
          {
            type: 'item' as const,
            id: 'rules-all',
            label: t('cases.list.byRulesAll'),
            disabled: byRules.isPending,
            onSelect: () => byRules.mutate([]),
          },
          {
            type: 'item' as const,
            id: 'random-all',
            label: `${t('cases.list.randomAll')}…`,
            onSelect: () => setDistributing([]),
          },
        ]
      : []),
  ];
  return (
    <FilterBar
      search={{ value: search, onChange: setSearch, label: t('cases.list.search') }}
      active={chips}
      actions={
        <>
          {canAssign ? (
            <button
              type="button"
              className={`${smallBtn} inline-flex h-8 items-center gap-1 whitespace-nowrap`}
              aria-label={t('cases.list.rules')}
              title={t('cases.list.rules')}
              onClick={() => setRulesOpen(true)}
            >
              <span aria-hidden="true">⚙</span>
              <span aria-hidden="true">{t('cases.list.rulesShort')}</span>
            </button>
          ) : null}
          <MoreMenu label={t('cases.list.moreTools')} entries={tools} className="h-8">
            <span aria-hidden="true">⋯</span>
            {t('ui.more')}
          </MoreMenu>
        </>
      }
    >
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{t('common.status')}</span>
        <select
          className={`${controlCls} w-auto`}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{t('cases.list.anyStatus')}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`cases.status.${s}`)} ({data?.counts[s] ?? 0})
            </option>
          ))}
        </select>
      </label>
      {!canReadAll && pool ? (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('cases.list.show')}</span>
          <select
            className={`${controlCls} w-auto`}
            value={assignedTo}
            onChange={(e) => setAssignedTo(e.target.value)}
          >
            <option value="">{t('cases.list.mineAndAvailable')}</option>
            <option value="me">{t('cases.list.onlyMine')}</option>
            <option value="none">{t('cases.list.available')}</option>
          </select>
        </label>
      ) : null}
      {canReadAll ? (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('cases.list.assignedTo')}</span>
          <select
            className={`${controlCls} w-auto`}
            value={assignedTo}
            onChange={(e) => setAssignedTo(e.target.value)}
          >
            <option value="">{t('cases.list.anyone')}</option>
            <option value="none">{t('cases.list.nobody')}</option>
            <option value="me">{t('cases.list.me')}</option>
            {(people ?? []).map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {canReadAll && teams.length ? (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('cases.list.team')}</span>
          <select
            className={`${controlCls} w-auto`}
            value={team}
            onChange={(e) => setTeam(e.target.value)}
          >
            <option value="">{t('cases.list.anyTeam')}</option>
            {teams.map((tm) => (
              <option key={tm.id} value={tm.id}>
                {tm.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div
        role="group"
        aria-label={t('cases.list.quick.label')}
        className="flex flex-col gap-1 text-sm"
      >
        <span className="font-medium" aria-hidden="true">
          {t('cases.list.quick.label')}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {QUICK.filter((k) => k === 'no_attempt' || data?.caseExpiry).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={quick === k}
              title={t(`cases.list.quick.hint.${k}`)}
              data-quick={k}
              className={`${smallBtn} h-9 whitespace-nowrap aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-ink-700`}
              onClick={() => setQuick(quick === k ? '' : k)}
            >
              {t(`cases.list.quick.${k}`)}
            </button>
          ))}
        </div>
      </div>
      {SHOW_LATER && fields.length > MAX_FIELD_COLUMNS ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">{t('cases.list.columns')}</summary>
          <div className="mt-1 flex flex-col gap-1 rounded-md border border-slate-200 bg-white p-2">
            {fields.map((f) => (
              <label key={f.name} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={shownNames.includes(f.name)}
                  onChange={(e) =>
                    setCols(
                      e.target.checked
                        ? [...shownNames, f.name]
                        : shownNames.filter((n) => n !== f.name),
                    )
                  }
                />
                {f.label ?? f.name}
              </label>
            ))}
          </div>
        </details>
      ) : null}
    </FilterBar>
  );
}
