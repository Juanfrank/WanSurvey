import { useTranslation } from 'react-i18next';
import { MyQuality } from '../../review/ReturnedToMe.js';
import type { Goal } from '../../types/goal.js';
import type { CaseStatus } from '../hooks.js';

export interface Kpi {
  key: string;
  n: number;
  /** A second figure for the definition line (the completes among the finalised). */
  sub?: number;
  /** The status a click on the card filters the list by. */
  status?: CaseStatus;
}

/** Which window a goal's completes are counted over, for its card's title. */
const goalWindow = (f: string) =>
  f === 'weekly'
    ? 'weekly'
    : f === 'monthly'
      ? 'monthly'
      : f === 'daily' || f === 'business_days'
        ? 'daily'
        : 'period';

/** The figures above the list: one pill each, the ones with a status filter the list by it. */
export function CaseKpis({
  projectId,
  kpis,
  total,
  loaded,
  mine,
  showScope,
  canConductHere,
  goal,
  status,
  setStatus,
}: {
  projectId: string;
  kpis: Kpi[];
  total: number;
  /** The list has been fetched: until then the figures show an ellipsis. */
  loaded: boolean;
  mine: boolean;
  /** The list is of one questionnaire only. */
  showScope: boolean;
  canConductHere: boolean;
  goal: Goal | undefined;
  status: string;
  setStatus: (status: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="case-kpis" className="flex flex-col gap-2">
      {/* The interviewer's own quality signals, folded at the end of the title's line. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="case-kpis" className="text-sm font-semibold text-slate-700">
          {mine ? t('cases.list.kpi.mineTitle') : t('cases.list.kpi.title')} ·{' '}
          <span data-testid="kpi-total">{loaded ? total : '…'}</span>
          {!mine && showScope ? (
            <span className="ml-2 font-normal text-slate-600">{t('cases.list.kpi.scope')}</span>
          ) : null}
        </h2>
        {canConductHere ? <MyQuality projectId={projectId} /> : null}
      </div>
      {/* One strip of pills: the name and the figure; what it counts is in the tooltip. */}
      <ul aria-label={t('cases.list.kpi.label')} className="flex flex-wrap gap-2">
        {kpis.map((k) => {
          const def = t(`cases.list.kpi.def.${k.key}`, { count: k.sub ?? 0 });
          const kStatus = k.status;
          const body = (
            <>
              <span className="text-xs font-medium text-slate-600">
                {t(`cases.list.kpi.${k.key}`)}
              </span>
              <span className="text-lg font-bold leading-none tabular-nums" data-n="">
                {loaded ? k.n : '…'}
              </span>
            </>
          );
          // One height for the whole strip: 44 px on a touch screen, the figures that filter
          // (buttons) and the ones that only count alike.
          const pill =
            'inline-flex h-full items-baseline gap-2 whitespace-nowrap rounded-lg border bg-white px-3 py-1.5 text-left shadow-sm pointer-coarse:min-h-11 pointer-coarse:items-center';
          return (
            <li key={k.key} data-kpi={k.key}>
              {kStatus ? (
                <button
                  type="button"
                  aria-pressed={status === kStatus}
                  title={`${def}. ${t('cases.list.kpi.filterBy')}`}
                  className={`${pill} border-slate-200 hover:border-indigo-400 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50`}
                  onClick={() => setStatus(status === kStatus ? '' : kStatus)}
                >
                  {body}
                </button>
              ) : (
                <div className={`${pill} border-slate-200`} title={def}>
                  {body}
                  {/* The tooltip is out of reach without a mouse. */}
                  <span className="sr-only">{def}</span>
                </div>
              )}
            </li>
          );
        })}
        {goal ? (
          <li data-kpi="goal">
            <div
              title={t(`cases.list.kpi.goalState.${goal.state}`)}
              className={`inline-flex h-full items-baseline gap-2 whitespace-nowrap rounded-lg border px-3 py-1.5 text-left shadow-sm pointer-coarse:min-h-11 pointer-coarse:items-center ${goal.completes >= goal.target ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-white'}`}
            >
              <span className="text-xs font-medium text-slate-600">
                {t(`cases.list.kpi.goal.${goalWindow(goal.frequency)}`)}
              </span>
              <span className="text-lg font-bold leading-none tabular-nums" data-goal="">
                {goal.completes}
                <span className="text-sm font-semibold text-slate-600"> / {goal.target}</span>
              </span>
              <span className="sr-only">{t(`cases.list.kpi.goalState.${goal.state}`)}</span>
            </div>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
