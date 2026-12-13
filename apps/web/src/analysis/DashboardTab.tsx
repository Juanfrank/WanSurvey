import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { usesMode } from '../modes.js';
import { useCan } from '../ui/useCan.js';
import { DevicesCard } from '../device/DevicesCard.js';
import { Card } from '../routes/ui.js';
import { DataTable, type DataColumn } from '../routes/DataTable.js';
import { InfoTip } from '../cases/samplingControls.js';
import { BarTable, DayColumns, fmtNum, fmtPct, Progress } from './charts.js';
import {
  fieldPace,
  PACE_DAYS,
  paceInState,
  quotaProgress,
  quotaStatus,
  type PaceState,
  type QuotaState,
} from './pace.js';
import { dayMonth, locale } from '../format.js';
import { useGoals, useProject } from '../queries.js';

export interface LiveSnapshot {
  at: string;
  target: number | null;
  completes: number;
  byMode: Record<string, number>;
  byDay: { day: string; completes: number }[];
  /** Today in the project's time zone and the planned fieldwork dates. */
  plan?: { today: string; startsOn: string | null; endsOn: string | null };
  quotas: { id: string; name: string; max: number; target?: number | null; count: number }[];
  field: {
    cases: number;
    byStatus: Record<string, number>;
    byDisposition: Record<string, number>;
    callbacksDue: number;
  };
  funnel: Record<'total' | 'sent' | 'opened' | 'started' | 'completed' | 'bounced', number> | null;
  /** Who is interviewing now; `null` for viewers who do not follow the team (clients). */
  active:
    | {
        userId: string;
        name: string;
        mode: string;
        caseId: string | null;
        externalId: string | null;
        lastAt: string;
      }[]
    | null;
}

const MODES = ['CATI', 'CAPI', 'CAWI', 'PAPI'] as const;
const STATUSES = ['fresh', 'assigned', 'in_progress', 'finalised', 'withdrawn'] as const;
const FUNNEL = ['total', 'sent', 'opened', 'started', 'completed', 'bounced'] as const;

const PILL = 'rounded px-1.5 py-0.5 text-xs font-medium';
const PACE_CLS: Record<PaceState, string> = {
  upcoming: 'bg-slate-100 text-slate-800',
  on_track: 'bg-emerald-100 text-emerald-ink-900',
  met: 'bg-emerald-100 text-emerald-ink-900',
  behind: 'bg-amber-100 text-amber-ink-900',
  ended: 'bg-red-100 text-red-ink-900',
};
const QUOTA_CLS: Record<QuotaState, string> = {
  behind: 'bg-amber-100 text-amber-ink-900',
  near_full: 'bg-amber-100 text-amber-ink-900',
  on_track: 'bg-slate-100 text-slate-800',
  met: 'bg-emerald-100 text-emerald-ink-900',
  full: 'bg-red-100 text-red-ink-900',
};
const GOAL_CLS: Record<string, string> = {
  upcoming: 'bg-slate-100 text-slate-800',
  rest: 'bg-slate-100 text-slate-800',
  on_track: 'bg-emerald-100 text-emerald-ink-900',
  met: 'bg-emerald-100 text-emerald-ink-900',
  behind: 'bg-amber-100 text-amber-ink-900',
  missed: 'bg-red-100 text-red-ink-900',
};
const GOAL_ORDER: Record<string, number> = {
  behind: 0,
  missed: 1,
  on_track: 2,
  upcoming: 3,
  rest: 4,
  met: 5,
};
/** Goals shown on the dashboard; the rest are in Metrics. */
const GOALS_SHOWN = 5;

interface Risks {
  repeatedFlags: number;
  interviewers: {
    userId: string;
    name: string;
    pending: number;
    flagged: number;
    kinds: Record<string, number>;
  }[];
  expiringSoon: number | null;
  soonHours: number;
}

/**
 * After the stream is refused (an error answer, which EventSource does not retry): 30 s, doubled
 * on each refusal up to 10 minutes (a signed-out tab left open does not knock every 30 s).
 */
const RETRY_STREAM_MS = 30_000;
const RETRY_STREAM_MAX_MS = 10 * 60_000;

/**
 * The live dashboard (M2): Server-Sent Events, reconnecting on its own. `onGoals` opens where
 * the goals are set (the project settings), from the goals card. `status` is the project's:
 * the title says whether fieldwork is live, not open yet or over, and only open fieldwork is
 * measured against its pace (nothing is late in a draft, or after the project closed).
 */
export function DashboardTab({
  projectId,
  status = 'active',
  onGoals,
}: {
  projectId: string;
  status?: string;
  onGoals?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [snap, setSnap] = useState<LiveSnapshot | null>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wait = RETRY_STREAM_MS;
    const open = () => {
      const source = new EventSource(`/api/v1/projects/${projectId}/live`, {
        withCredentials: true,
      });
      es = source;
      source.onopen = () => {
        setLive(true);
        wait = RETRY_STREAM_MS;
      };
      source.onerror = () => {
        setLive(false);
        // EventSource reconnects by itself after a dropped stream, but not after an error answer
        // (429 TOO_MANY_STREAMS with too many dashboards open, a 503 while busy): try again later.
        if (source.readyState !== EventSource.CLOSED) return;
        retry = setTimeout(open, wait);
        wait = Math.min(wait * 2, RETRY_STREAM_MAX_MS);
      };
      source.addEventListener('snapshot', (e) => {
        setSnap(JSON.parse((e as MessageEvent<string>).data) as LiveSnapshot);
        setLive(true);
      });
    };
    open();
    return () => {
      clearTimeout(retry);
      es?.close();
    };
  }, [projectId]);

  // Goals and risks name interviewers: for those who follow the team, not for clients.
  const canTeam = useCan('metrics.team', projectId);
  const canReview = useCan('interviews.review', projectId);
  const canConfigure = useCan('projects.update', projectId);
  // Figures of a mode the project does not run (callbacks, devices) are left out: always zero,
  // they read as something to look after. The project page's own query: the same cache entry.
  const modes = useProject(projectId).data?.modesEnabled;
  const calls = usesMode(modes, 'CATI');
  const visits = usesMode(modes, 'CAPI');
  const goals = useGoals(projectId, { enabled: canTeam });
  // Re-read at most once a minute, following the snapshots.
  const risks = useQuery({
    queryKey: ['live-risks', projectId, snap?.at.slice(0, 16)],
    queryFn: () => api<Risks>(`/projects/${projectId}/live/risks`),
    enabled: canTeam && !!snap,
    placeholderData: (prev) => prev,
  });

  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString(locale(i18n.language), { hour: '2-digit', minute: '2-digit' });
  const day = dayMonth;
  const plan = snap?.plan;
  const funnel = snap?.funnel;
  const running = status === 'active';
  const pace = paceInState(
    snap && plan
      ? fieldPace({
          target: snap.target,
          completes: snap.completes,
          startsOn: plan.startsOn,
          endsOn: plan.endsOn,
          today: plan.today,
          byDay: snap.byDay,
        })
      : null,
    status,
  );
  const quotas = snap
    ? quotaStatus(
        snap.quotas.map((q) => ({ ...q, target: q.target ?? null })),
        quotaProgress(status, plan),
      )
    : [];
  const quotasBehind = quotas.filter((q) => q.state === 'behind').length;
  const quotaColumns: DataColumn<(typeof quotas)[number]>[] = [
    {
      id: 'cell',
      header: t('analysis.live.quotaCell'),
      sticky: 'start',
      maxWidth: '16rem',
      cell: (q) => q.name,
    },
    { id: 'count', header: t('analysis.live.quotaCount'), align: 'end', cell: (q) => q.count },
    {
      id: 'aim',
      header: t('analysis.live.quotaAim'),
      align: 'end',
      priority: 2,
      cell: (q) => q.aim,
    },
    {
      id: 'max',
      header: t('analysis.live.quotaMax'),
      align: 'end',
      priority: 3,
      cell: (q) => q.max,
    },
    {
      id: 'share',
      header: '%',
      align: 'end',
      cell: (q) => fmtPct(i18n.language, q.share),
    },
    {
      id: 'missing',
      header: t('analysis.live.quotaMissing'),
      align: 'end',
      priority: 2,
      cell: (q) => q.missing,
    },
    {
      id: 'state',
      header: t('analysis.live.quotaState'),
      card: 'status',
      // Room for the state and "N due by today" on two lines.
      className: 'min-w-36',
      title: (q) =>
        q.state === 'behind' && q.expected !== null
          ? t('analysis.live.quotaExpected', { count: q.expected })
          : undefined,
      cell: (q) => (
        <>
          <span className={`${PILL} whitespace-nowrap ${QUOTA_CLS[q.state]}`}>
            {t(`analysis.live.quotaStates.${q.state}`)}
          </span>
          {q.state === 'behind' && q.expected !== null ? (
            <span className="block text-xs text-slate-600">
              {t('analysis.live.quotaExpected', { count: q.expected })}
            </span>
          ) : null}
        </>
      ),
    },
    {
      id: 'bar',
      header: <span className="sr-only">{t('analysis.live.quotaBar')}</span>,
      className: 'w-1/4 min-w-24',
      // In the table at every width (a bar does not read as a folded value); the card draws
      // its own.
      card: 'hidden',
      cell: (q) => <Progress value={q.count} max={q.aim} label={q.name} />,
    },
  ];
  // Goals needing attention first (behind, missed), as the quota cells.
  const goalList = [...(goals.data ?? [])].sort(
    (a, b) => (GOAL_ORDER[a.state] ?? 9) - (GOAL_ORDER[b.state] ?? 9),
  );
  // A full load: the project page reads its tab from the address when it opens.
  const href = (tab: string) => `/projects/${projectId}?tab=${tab}`;
  const riskItems = risks.data
    ? [
        ...(pace?.state === 'behind' && pace.requiredPerDay
          ? [{ key: 'pace', text: t('analysis.live.behindPace', { count: pace.requiredPerDay }) }]
          : []),
        ...(quotasBehind
          ? [{ key: 'quotas', text: t('analysis.live.quotasBehind', { count: quotasBehind }) }]
          : []),
        ...(running && risks.data.expiringSoon
          ? [
              {
                key: 'expiring',
                text: t('analysis.live.expiring', {
                  count: risks.data.expiringSoon,
                  hours: risks.data.soonHours,
                }),
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="dashboard">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold" data-testid="dashboard-title">
          {t(
            running
              ? 'analysis.live.title'
              : status === 'draft'
                ? 'analysis.live.titleDraft'
                : 'analysis.live.titleEnded',
          )}
        </h2>
        {/* Whether the figures follow fieldwork as it happens: said only while it is open, where
            "live" is true (it read «Live» on drafts and closed projects too). */}
        {running ? (
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              live ? 'bg-emerald-100 text-emerald-ink-900' : 'bg-amber-100 text-amber-ink-900'
            }`}
            data-testid="live-status"
          >
            {live ? t('analysis.live.connected') : t('analysis.live.reconnecting')}
          </span>
        ) : null}
        {snap ? (
          <span className="text-slate-600" aria-live="polite">
            {t('analysis.live.updated', { time: time(snap.at) })}
          </span>
        ) : null}
      </div>
      {!snap ? (
        <p className="text-slate-600">…</p>
      ) : (
        // As many columns of 320 px or more as fit (one on a phone, two on a tablet), two from
        // 1024 px; a card never widens the grid (`min-w-0`), its tables scroll inside it.
        <div
          className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-4 lg:grid-cols-2 [&>*]:min-w-0"
          data-testid="dashboard-grid"
        >
          <Card className="flex flex-col gap-3">
            <h3 className="eyebrow">{t('analysis.live.completes')}</h3>
            <p className="flex flex-wrap items-baseline gap-2">
              <span className="text-4xl font-bold tabular-nums text-navy" data-testid="completes">
                {snap.completes}
              </span>
              <span className="text-slate-600">
                {snap.target
                  ? t('analysis.live.ofTarget', {
                      target: snap.target,
                      pct: fmtPct(i18n.language, snap.completes / snap.target),
                    })
                  : t('analysis.live.noTarget')}
              </span>
            </p>
            {snap.target ? (
              <Progress
                value={snap.completes}
                max={snap.target}
                label={t('analysis.live.completes')}
              />
            ) : null}
            {pace && plan?.startsOn && plan.endsOn ? (
              <div className="flex flex-col gap-2" data-testid="pace">
                <p className="flex flex-wrap items-center gap-2 text-slate-600">
                  <span>
                    {t('analysis.live.plan', { from: day(plan.startsOn), to: day(plan.endsOn) })}
                    {pace.day > 0 && plan.today <= plan.endsOn
                      ? ` · ${t('analysis.live.planDay', { day: pace.day, total: pace.totalDays })}`
                      : ''}
                  </span>
                  <span className={`${PILL} ${PACE_CLS[pace.state]}`} data-testid="pace-state">
                    {t(`analysis.live.paceStates.${pace.state}`)}
                  </span>
                </p>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                  <div>
                    <dt className="text-xs text-slate-600">{t('analysis.live.expected')}</dt>
                    <dd className="font-semibold tabular-nums" data-testid="pace-expected">
                      {pace.expected}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-600">{t('analysis.live.required')}</dt>
                    <dd className="font-semibold tabular-nums" data-testid="pace-required">
                      {pace.requiredPerDay ?? '–'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-600">
                      {t('analysis.live.current', {
                        count: Math.min(PACE_DAYS, Math.max(1, pace.day)),
                      })}
                    </dt>
                    <dd className="font-semibold tabular-nums">
                      {pace.currentPerDay === null
                        ? '–'
                        : t('analysis.live.perDay', {
                            n: fmtNum(i18n.language, pace.currentPerDay, 1),
                          })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-600">{t('analysis.live.forecast')}</dt>
                    <dd className="font-semibold tabular-nums" data-testid="pace-forecast">
                      {pace.forecast ? day(pace.forecast) : '–'}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : snap.target && canConfigure ? (
              // Only for who can set the dates: a client cannot act on it.
              <p className="text-slate-600" data-testid="no-plan">
                {t('analysis.live.noPlanLead')}{' '}
                <Link
                  to="/projects/$projectId"
                  params={{ projectId }}
                  search={{ tab: 'settings', topic: 'fieldwork' }}
                  className="touch-link font-medium text-indigo-ink-700 hover:underline"
                >
                  {t('analysis.live.noPlanLink')}
                </Link>
                .
              </p>
            ) : null}
            <BarTable
              caption={t('analysis.live.byMode')}
              rows={MODES.filter((m) => snap.byMode[m] !== undefined).map((m) => ({
                key: m,
                label: t(`analysis.modes.${m}`),
                value: snap.byMode[m] ?? 0,
                display: String(snap.byMode[m] ?? 0),
              }))}
            />
          </Card>
          <Card className="flex flex-col gap-2">
            <h3 className="font-medium">{t('analysis.live.byDay')}</h3>
            <DayColumns
              days={snap.byDay}
              goal={
                pace?.requiredPerDay && (pace.state === 'on_track' || pace.state === 'behind')
                  ? {
                      value: pace.requiredPerDay,
                      label: t('analysis.live.requiredLine', { n: pace.requiredPerDay }),
                    }
                  : null
              }
            />
          </Card>
          {quotas.length ? (
            <Card className="col-span-full flex flex-col gap-2">
              {/* How the target is read, behind an ⓘ beside the title (not a paragraph). */}
              <h3 className="flex items-center gap-1 font-medium">
                {t('analysis.live.quotas')}
                <InfoTip
                  id="live-quotas"
                  term={t('analysis.live.quotas')}
                  text={t('analysis.live.quotaHelp')}
                  align="start"
                />
              </h3>
              <DataTable
                label={t('analysis.live.quotas')}
                rows={quotas}
                rowKey={(q) => q.id}
                rowLabel={(q) => q.name}
                columns={quotaColumns}
                rowProps={(q) => ({ 'data-quota': q.id, 'data-state': q.state })}
                // On a phone, one line per cell: its state, its bar and its figures.
                card={(q) => (
                  <div className="flex flex-col gap-1">
                    <Progress value={q.count} max={q.aim} label={q.name} />
                    <p className="text-slate-700 tabular-nums">
                      {t('analysis.live.quotaLine', {
                        count: q.count,
                        aim: q.aim,
                        pct: fmtPct(i18n.language, q.share),
                        missing: q.missing,
                        max: q.max,
                      })}
                    </p>
                  </div>
                )}
                className=""
                data-testid="quotas"
              />
            </Card>
          ) : null}
          {canTeam && (goalList.length || onGoals) ? (
            <Card className="flex flex-col gap-2">
              <h3 className="font-medium">{t('analysis.live.goals')}</h3>
              {goals.isSuccess && !goalList.length ? (
                <p className="text-slate-600">{t('analysis.goals.none')}</p>
              ) : null}
              <ul className="divide-y divide-slate-100 empty:hidden" data-testid="dashboard-goals">
                {goalList.slice(0, GOALS_SHOWN).map((g) => (
                  <li
                    key={g.id}
                    data-goal={g.name ?? 'team'}
                    className="flex flex-wrap items-center justify-between gap-2 py-1"
                  >
                    <span className="font-medium">{g.name ?? t('analysis.goals.team')}</span>
                    <span className="flex items-center gap-2 text-slate-600">
                      <span className="tabular-nums">
                        {t('analysis.goals.count', { done: g.completes, target: g.target })}{' '}
                        {t(`analysis.goals.per.${g.frequency}`)}
                      </span>
                      <span className={`${PILL} ${GOAL_CLS[g.state] ?? ''}`}>
                        {t(`analysis.goals.states.${g.state}`)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="flex flex-wrap gap-x-4 gap-y-1">
                {goalList.length ? (
                  <a className="touch-link text-indigo-ink-700 underline" href={href('metrics')}>
                    {t('analysis.live.goalsSeeAll')}
                  </a>
                ) : null}
                {onGoals ? (
                  <button
                    type="button"
                    className="touch-link text-indigo-ink-700 underline"
                    onClick={onGoals}
                  >
                    {t('analysis.live.setGoals')}
                  </button>
                ) : null}
              </p>
            </Card>
          ) : null}
          {canTeam && risks.data ? (
            <Card className="flex flex-col gap-2">
              <h3 className="font-medium">{t('analysis.live.risks')}</h3>
              {riskItems.length || risks.data.interviewers.length ? (
                <ul className="flex flex-col gap-1" data-testid="risks">
                  {riskItems.map((r) => (
                    <li key={r.key} data-risk={r.key}>
                      {r.text}
                    </li>
                  ))}
                  {risks.data.interviewers.map((r) => (
                    <li key={r.userId} data-risk="interviewer">
                      <span className="font-medium">{r.name}</span>
                      {': '}
                      {t('analysis.live.flagged', { flagged: r.flagged, pending: r.pending })}
                      <span className="block text-xs text-slate-600">
                        {Object.entries(r.kinds)
                          .sort((a, b) => b[1] - a[1])
                          .map(([k, n]) => `${t(`review.flags.${k}`, { defaultValue: k })} (${n})`)
                          .join(' · ')}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-slate-600">{t('analysis.live.risksNone')}</p>
              )}
              {canReview && risks.data.interviewers.length ? (
                <a
                  className="touch-link self-start text-indigo-ink-700 underline"
                  href={href('review')}
                >
                  {t('analysis.live.reviewQueue')}
                </a>
              ) : null}
            </Card>
          ) : null}
          <Card className="flex flex-col gap-3">
            <h3 className="font-medium">
              {t('analysis.live.field')} · {snap.field.cases}
            </h3>
            <BarTable
              rows={STATUSES.map((s) => ({
                key: s,
                label: t(`analysis.live.statuses.${s}`),
                value: snap.field.byStatus[s] ?? 0,
                display: String(snap.field.byStatus[s] ?? 0),
              }))}
            />
            {calls ? (
              <p data-testid="callbacks-due">
                {t('analysis.live.callbacksDue')}:{' '}
                <strong className="tabular-nums">{snap.field.callbacksDue}</strong>
              </p>
            ) : null}
            {Object.keys(snap.field.byDisposition).length ? (
              <BarTable
                caption={t('analysis.live.dispositions')}
                rows={Object.entries(snap.field.byDisposition)
                  .sort((a, b) => b[1] - a[1])
                  .map(([d, n]) => ({
                    key: d,
                    label: t(`analysis.dispositionLabels.${d}`, { defaultValue: d }),
                    value: n,
                    display: String(n),
                  }))}
              />
            ) : null}
          </Card>
          {funnel ? (
            <Card className="flex flex-col gap-2">
              <h3 className="font-medium">{t('analysis.live.funnel')}</h3>
              <BarTable
                rows={FUNNEL.map((k) => ({
                  key: k,
                  label: t(`analysis.live.funnelSteps.${k}`),
                  value: funnel[k],
                  display: String(funnel[k]),
                  muted: k === 'bounced',
                }))}
              />
            </Card>
          ) : null}
          {/* As tall as its list, not as the case figures beside it. Only for the team: a client
              is not told who interviews, nor on which case. */}
          {snap.active ? (
            <Card className="flex flex-col gap-2 self-start">
              <h3 className="font-medium">{t('analysis.live.active')}</h3>
              {snap.active.length ? (
                <ul className="divide-y divide-slate-100" data-testid="active">
                  {snap.active.map((a) => (
                    <li key={a.userId} className="flex flex-wrap justify-between gap-2 py-1">
                      <span className="font-medium">{a.name}</span>
                      <span className="text-slate-600">
                        {t(`analysis.modes.${a.mode}`)}
                        {a.externalId
                          ? ` · ${t('analysis.live.activeCase', { id: a.externalId })}`
                          : ''}
                        {' · '}
                        {time(a.lastAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-slate-600">{t('analysis.live.noneActive')}</p>
              )}
            </Card>
          ) : null}
          {/* Who holds cases on a device and when it last synchronised (169). */}
          {canTeam && visits ? <DevicesCard projectId={projectId} at={snap.at} /> : null}
        </div>
      )}
    </div>
  );
}
