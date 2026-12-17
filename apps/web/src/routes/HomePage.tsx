import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  roleHasPermission,
  type Permission,
  type Role,
  grantReaches,
  type ProjectGrant,
  must,
} from '@wansurvey/schema';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectLogo } from './ProjectLogo.js';
import { api, type Me } from '../api.js';
import { dateTime, number, wordsLocale } from '../format.js';
import { useMe } from './AppLayout.js';
import { InfoTip } from '../cases/samplingControls.js';
import { usePasswordLogin } from '../auth-methods.js';
import { Card, QueryState, PageHeader } from './ui.js';
import { DataTable, type DataColumn } from './DataTable.js';
import { useMedia } from './SideDrawer.js';
import { goalsQuery } from '../queries.js';
import { assignsCases, usesMode } from '../modes.js';
import { type Goal } from '../types/goal.js';

interface ProjectRow {
  id: string;
  name: string;
  code: string;
  status: string;
  modesEnabled?: string[];
  settings?: {
    fieldwork?: {
      targetCompletes?: number | null;
      startsOn?: string | null;
      endsOn?: string | null;
    };
  };
}

/** `GET /home`: per project, only the parts the caller's roles allow. */
export interface HomeSummary {
  projects: {
    id: string;
    field: {
      completes: number;
      cases: number;
      unassigned: number;
      callbacksDue: number;
      activeNow: number;
      /** When an interview of the project last changed. */
      lastActivityAt?: string | null;
    } | null;
    review: { toReview: number; tooFast: number } | null;
    mine: {
      open: number;
      callbacksDue: number;
      nextCallbackAt: string | null;
      returned: number;
    } | null;
  }[];
  dueCallbacks: { projectId: string; caseId: string; externalId: string | null; at: string }[];
}

interface Member {
  status: 'active' | 'invited' | 'deactivated';
  totpEnabled: boolean;
  /** Signs in with a password, so must set up two-step verification (from the API). */
  twoStepRequired?: boolean;
  awaitingRole: boolean;
}

/** Whether a membership of the signed-in person allows something in a project. */
export function canIn(me: Me | undefined, permission: Permission, projectId: string) {
  return !!me?.memberships.some(
    (m) =>
      (m.permissions
        ? m.permissions.includes(permission)
        : roleHasPermission(m.role as Role, permission)) &&
      grantReaches(m as ProjectGrant, projectId),
  );
}

/** Whether any membership allows something, anywhere. */
const canAnywhere = (me: Me | undefined, permission: Permission) =>
  !!me?.memberships.some((m) =>
    m.permissions
      ? m.permissions.includes(permission)
      : roleHasPermission(m.role as Role, permission),
  );

/** The goal in force today: a running one, else the next to start, else the latest. */
export function currentGoal(goals: Goal[]): Goal | undefined {
  return (
    goals.find((g) => g.state === 'on_track' || g.state === 'behind' || g.state === 'rest') ??
    goals.find((g) => g.state === 'upcoming') ??
    goals.at(-1)
  );
}

/** Whether someone works cases in a project through a field role (not as owner or admin). */
function worksCases(me: Me | undefined, projectId: string) {
  return !!me?.memberships.some(
    (m) =>
      m.role !== 'owner' &&
      m.role !== 'admin' &&
      grantReaches(m as ProjectGrant, projectId) &&
      (['interviews.conduct', 'dataentry.key'] as const).some((p) =>
        m.permissions ? m.permissions.includes(p) : roleHasPermission(m.role as Role, p),
      ),
  );
}

const GOAL_CLS: Record<Goal['state'], string> = {
  upcoming: 'bg-slate-100 text-slate-800',
  rest: 'bg-slate-100 text-slate-800',
  on_track: 'bg-emerald-100 text-emerald-ink-900',
  met: 'bg-emerald-100 text-emerald-ink-900',
  behind: 'bg-amber-100 text-amber-ink-900',
  missed: 'bg-red-100 text-red-ink-900',
};

/**
 * Home, by role: what an administrator has pending (people without a role, invitations), the
 * interviewer's day (returned interviews, callbacks due, cases to do and their goal), and the
 * projects with their fieldwork, review queue and team pace for those who run them.
 */
export function HomePage() {
  const { t } = useTranslation();
  const me = useMe();
  const tenantId = me.data?.tenantId;
  const projects = useQuery({
    queryKey: ['projects', tenantId],
    queryFn: () => api<ProjectRow[]>('/projects'),
    enabled: !!me.data,
  });
  const summary = useQuery({
    queryKey: ['home', tenantId],
    queryFn: () => api<HomeSummary>('/home'),
    enabled: !!me.data,
    refetchInterval: 60_000,
  });
  const isAdmin = !!me.data?.permissions.includes('users.manage');
  const members = useQuery({
    // The users page's list, so both share it.
    queryKey: ['team', tenantId],
    queryFn: () => api<Member[]>('/users'),
    enabled: isAdmin,
  });
  const byId = new Map((summary.data?.projects ?? []).map((p) => [p.id, p]));
  const rows = projects.data ?? [];
  // Goals: one's own where one works cases, the team's where one follows the team.
  const goalProjects = rows.filter(
    (p) =>
      p.status === 'active' &&
      ((byId.get(p.id)?.mine && canIn(me.data, 'metrics.own', p.id)) ||
        (byId.get(p.id)?.field && canIn(me.data, 'metrics.team', p.id))),
  );
  const goalQueries = useQueries({
    queries: goalProjects.map((p) => goalsQuery(p.id)),
  });
  const goals = new Map(goalProjects.map((p, i) => [p.id, goalQueries[i]?.data ?? []]));
  const myId = me.data?.user.id;
  const myGoal = (id: string) =>
    currentGoal((goals.get(id) ?? []).filter((g) => g.userId === myId));
  const teamGoal = (id: string) =>
    currentGoal((goals.get(id) ?? []).filter((g) => g.userId === null));

  // The day of those who work cases; owners and admins (who may) only where they have some.
  const working = rows.filter((p) => {
    const m = byId.get(p.id)?.mine;
    if (!m || p.status === 'closed' || p.status === 'archived') return false;
    return worksCases(me.data, p.id) || m.open + m.callbacksDue + m.returned > 0;
  });
  const portfolio = rows.some((p) => byId.get(p.id)?.field || byId.get(p.id)?.review);
  // The preview is for those who write or review questionnaires, not for interviewers.
  const canPreview =
    canAnywhere(me.data, 'questionnaires.edit') || canAnywhere(me.data, 'questionnaires.comment');
  const name = me.data?.user.firstName || me.data?.user.name || '';

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('home.welcome', { name })} />
      {isAdmin && members.data ? <AdminPending members={members.data} /> : null}
      {working.length && summary.data ? (
        <MyDay
          projects={working}
          summary={summary.data}
          goal={myGoal}
          canCall={(id) => {
            const modes = rows.find((p) => p.id === id)?.modesEnabled ?? [];
            return canIn(me.data, 'interviews.conduct', id) && usesMode(modes, 'CATI');
          }}
        />
      ) : null}
      <Card>
        <h2 className="mb-2 text-lg font-semibold">{t('home.projects')}</h2>
        <QueryState query={projects} isEmpty={!rows.length} empty={t('home.noProjects')}>
          {portfolio ? (
            <Portfolio
              projects={rows}
              byId={byId}
              teamGoal={teamGoal}
              seesCases={(id) => canIn(me.data, 'cases.read_all', id)}
            />
          ) : (
            <ProjectList projects={rows} />
          )}
        </QueryState>
      </Card>
      {canPreview ? (
        <p className="text-sm">
          <Link
            to="/preview"
            className="inline-flex min-h-11 items-center font-medium text-indigo-ink-700 hover:underline"
          >
            {t('home.openPreview')}
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** A figure with its label as a pill (one line), linked to where it is worked on. */
function Tile({ label, value, children }: { label: string; value: number; children?: ReactNode }) {
  return (
    <div
      className={`inline-flex flex-wrap items-baseline gap-x-2 rounded-lg border px-3 py-1.5 pointer-coarse:min-h-11 pointer-coarse:items-center pointer-coarse:py-0 ${value ? 'border-indigo-200 bg-indigo-50' : 'border-slate-200 bg-white'}`}
    >
      <span className="text-lg font-bold leading-none tabular-nums">{number(value)}</span>
      <span className="text-sm text-slate-700">{label}</span>
      {children}
    </div>
  );
}

function AdminPending({ members }: { members: Member[] }) {
  const { t } = useTranslation();
  const awaiting = members.filter((m) => m.awaitingRole).length;
  const invited = members.filter((m) => m.status === 'invited').length;
  // Only where password sign-in is on, and only those who must set it up (who sign in with a
  // password): Microsoft sign-in has its directory's MFA.
  const passwords = usePasswordLogin();
  const noTwoFactor = passwords
    ? members.filter((m) => m.status === 'active' && m.twoStepRequired && !m.totpEnabled).length
    : 0;
  const link = (
    <Link
      to="/admin/users"
      className="touch-link text-sm font-medium text-indigo-ink-700 hover:underline"
    >
      {t('home.admin.open')}
    </Link>
  );
  return (
    <Card>
      <section aria-labelledby="home-admin">
        <h2 id="home-admin" className="mb-2 text-lg font-semibold">
          {t('home.admin.title')}
        </h2>
        {!awaiting && !invited && !noTwoFactor ? (
          <p className="mb-2 text-slate-600">{t('home.admin.none')}</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Tile label={t('home.admin.awaiting')} value={awaiting}>
            {awaiting ? link : null}
          </Tile>
          <Tile label={t('home.admin.invited')} value={invited}>
            {invited ? link : null}
          </Tile>
          {passwords ? (
            <Tile label={t('home.admin.noTwoFactor')} value={noTwoFactor}>
              {noTwoFactor ? link : null}
            </Tile>
          ) : null}
        </div>
      </section>
    </Card>
  );
}

export function GoalBadge({ goal, own }: { goal: Goal; own: boolean }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-sm">
      {own ? (
        <span>{t('home.day.goal', { done: goal.completes, target: goal.target })}</span>
      ) : (
        <span className="tabular-nums">
          {goal.completes} / {goal.target}
        </span>
      )}
      <span className={`rounded px-2 py-0.5 text-xs font-medium ${GOAL_CLS[goal.state]}`}>
        {t(`home.day.goalState.${goal.state}`, { expected: goal.expectedByToday })}
      </span>
      {own && goal.periodTarget !== goal.target ? (
        <span className="text-slate-600">
          {t('home.day.goalPeriod', { done: goal.periodCompletes, target: goal.periodTarget })}
        </span>
      ) : null}
    </span>
  );
}

function MyDay({
  projects,
  summary,
  goal,
  canCall,
}: {
  projects: ProjectRow[];
  summary: HomeSummary;
  goal: (projectId: string) => Goal | undefined;
  canCall: (projectId: string) => boolean;
}) {
  const { t } = useTranslation();
  const mine = (id: string) => summary.projects.find((p) => p.id === id)?.mine;
  const total = (k: 'returned' | 'callbacksDue' | 'open') =>
    projects.reduce((a, p) => a + (mine(p.id)?.[k] ?? 0), 0);
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const due = summary.dueCallbacks.filter((c) => names.has(c.projectId));
  // Callbacks are counted only for the projects that call; none of them calls, no figure.
  const calls = (p: ProjectRow) => usesMode(p.modesEnabled, 'CATI');
  return (
    <Card>
      <section aria-labelledby="home-day">
        {/* The title and the day's figures on one line. */}
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 id="home-day" className="text-lg font-semibold">
            {t('home.day.title')}
          </h2>
          <div className="flex flex-wrap gap-2">
            <Tile label={t('home.day.returned')} value={total('returned')} />
            {projects.some(calls) ? (
              <Tile label={t('home.day.callbacksDue')} value={total('callbacksDue')} />
            ) : null}
            <Tile label={t('home.day.open')} value={total('open')} />
          </div>
        </div>
        {/* Callbacks due now, only when there are some: the figure above already says 0. */}
        {due.length ? (
          <>
            <h3 className="mb-1 font-semibold">{t('home.day.forToday')}</h3>
            <ul className="mb-3 divide-y divide-slate-100" data-testid="home-due">
              {due.map((c) => (
                <li
                  key={c.caseId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <span>
                    <span className="font-medium">{names.get(c.projectId)}</span>
                    <span className="text-slate-600">
                      {' · '}
                      {t('home.day.callbackDue', {
                        id: c.externalId ?? c.caseId.slice(0, 8),
                        at: dateTime(c.at),
                      })}
                    </span>
                  </span>
                  {canCall(c.projectId) ? (
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: c.projectId }}
                      search={{ tab: 'calls', call: c.caseId }}
                      className="rounded-md border border-indigo-600 bg-indigo-600 px-3 py-1 text-sm font-semibold text-on-fill hover:bg-indigo-500"
                    >
                      {t('home.day.call')}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <ul className="divide-y divide-slate-100">
          {projects.map((p) => {
            const m = must(mine(p.id), `the figures of project ${p.id}`);
            const g = goal(p.id);
            return (
              <li key={p.id} className="flex flex-col gap-1 py-2" data-testid="home-day-project">
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-medium">{p.name}</span>
                  {/* With one project the figures above are already its own. */}
                  {projects.length > 1 ? (
                    <span className="text-sm text-slate-600">
                      {t('home.day.returned')}: {m.returned} ·{' '}
                      {calls(p) ? `${t('home.day.callbacksDue')}: ${m.callbacksDue} · ` : null}
                      {t('home.day.open')}: {m.open}
                    </span>
                  ) : null}
                  {m.nextCallbackAt ? (
                    <span className="text-sm text-slate-600">
                      {t('home.day.nextCallback', { at: dateTime(m.nextCallbackAt) })}
                    </span>
                  ) : null}
                </span>
                {g ? <GoalBadge goal={g} own /> : null}
                <span className="flex gap-4 text-sm">
                  <Link
                    to="/projects/$projectId"
                    params={{ projectId: p.id }}
                    search={{ tab: 'cases' }}
                    className="touch-link text-indigo-ink-700 hover:underline"
                  >
                    {t('home.day.openCases')}
                  </Link>
                  {canCall(p.id) ? (
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: p.id }}
                      search={{ tab: 'calls' }}
                      className="touch-link text-indigo-ink-700 hover:underline"
                    >
                      {t('home.day.openCalls')}
                    </Link>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </Card>
  );
}

function ProjectName({ p }: { p: ProjectRow }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <ProjectLogo project={p} className="h-6 w-auto max-w-[5rem]" />
      <Link
        to="/projects/$projectId"
        params={{ projectId: p.id }}
        className="min-w-0 truncate text-indigo-ink-700 hover:underline"
        title={p.name}
      >
        {p.name}
      </Link>
    </span>
  );
}

function ProjectList({ projects }: { projects: ProjectRow[] }) {
  const { t } = useTranslation();
  return (
    <ul className="divide-y divide-slate-100">
      {projects.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3 py-2">
          <ProjectName p={p} />
          <span className="font-mono text-sm text-slate-500">
            {p.code} · {t(`app.projectStatus.${p.status}`, { defaultValue: p.status })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The projects with their fieldwork, for those who run or supervise them. */
function Portfolio({
  projects,
  byId,
  teamGoal,
  seesCases,
}: {
  projects: ProjectRow[];
  byId: Map<string, HomeSummary['projects'][number]>;
  teamGoal: (projectId: string) => Goal | undefined;
  seesCases: (projectId: string) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const tab = (p: ProjectRow, to: string, value: number) => (
    <Link
      to="/projects/$projectId"
      params={{ projectId: p.id }}
      search={{ tab: to }}
      className={value ? 'font-semibold text-indigo-ink-700 hover:underline' : 'text-slate-600'}
    >
      {number(value)}
    </Link>
  );
  /** A header written short on screen; the full name is its title and what it is read as. */
  const short = (full: string, abbr: string) => (
    <span title={full}>
      <span aria-hidden="true">{abbr}</span>
      <span className="sr-only">{full}</span>
    </span>
  );
  /** A planned fieldwork date (a calendar day), written short in the reader's language. */
  const day = (d: string) =>
    new Date(`${d}T12:00:00`).toLocaleDateString(wordsLocale(i18n.language), {
      dateStyle: 'medium',
    });
  const field = (p: ProjectRow) => byId.get(p.id)?.field;
  const phone = useMedia('(max-width: 599px)');
  const columns: DataColumn<ProjectRow>[] = [
    {
      id: 'project',
      header: t('home.portfolio.project'),
      sticky: 'start',
      maxWidth: '15rem',
      title: (p) => p.name,
      cell: (p) => {
        const status = `${p.code} · ${t(`app.projectStatus.${p.status}`, { defaultValue: p.status })}`;
        return (
          <>
            <ProjectName p={p} />
            <span className="block truncate font-mono text-xs text-slate-500" title={status}>
              {status}
            </span>
          </>
        );
      },
    },
    {
      id: 'progress',
      header: t('home.portfolio.progress'),
      align: 'end',
      className: 'whitespace-nowrap tabular-nums',
      cell: (p) => {
        const f = field(p);
        const target = p.settings?.fieldwork?.targetCompletes ?? null;
        if (!f) return '—';
        return (
          <>
            {target
              ? t('home.portfolio.ofTarget', {
                  done: number(f.completes),
                  target: number(target),
                })
              : number(f.completes)}
            {target ? (
              <span
                className="mt-1 block h-1.5 w-24 overflow-hidden rounded bg-slate-200 sm:ml-auto"
                aria-hidden
              >
                <span
                  className="block h-full bg-indigo-600"
                  style={{ width: `${Math.min(100, (100 * f.completes) / target)}%` }}
                />
              </span>
            ) : null}
          </>
        );
      },
    },
    {
      id: 'pace',
      header: short(t('home.portfolio.pace'), t('home.portfolio.paceShort')),
      cell: (p) => {
        const goal = teamGoal(p.id);
        return goal ? <GoalBadge goal={goal} own={false} /> : t('home.portfolio.noGoal');
      },
    },
    {
      id: 'unassigned',
      header: t('home.portfolio.unassigned'),
      align: 'end',
      className: 'tabular-nums',
      cell: (p) => {
        const f = field(p);
        // Web and paper cases are never assigned: nothing to count there.
        if (!f || !assignsCases(p.modesEnabled)) return '—';
        return seesCases(p.id) ? tab(p, 'cases', f.unassigned) : number(f.unassigned);
      },
    },
    {
      id: 'callbacks',
      header: short(t('home.portfolio.callbacksDue'), t('home.portfolio.callbacksDueShort')),
      align: 'end',
      className: 'tabular-nums',
      priority: 3,
      cell: (p) => {
        const f = field(p);
        return f && usesMode(p.modesEnabled, 'CATI') ? tab(p, 'dashboard', f.callbacksDue) : '—';
      },
    },
    {
      id: 'review',
      header: t('home.portfolio.toReview'),
      align: 'end',
      className: 'whitespace-nowrap tabular-nums',
      cell: (p) => {
        const s = byId.get(p.id);
        if (!s?.review) return '—';
        return (
          <>
            {tab(p, 'review', s.review.toReview)}
            {s.review.tooFast ? (
              <span className="block text-xs text-amber-ink-900">
                {t('home.portfolio.tooFast', { count: s.review.tooFast })}
              </span>
            ) : null}
          </>
        );
      },
    },
    {
      id: 'active',
      header: short(t('home.portfolio.activeNow'), t('home.portfolio.activeNowShort')),
      align: 'end',
      className: 'tabular-nums',
      priority: 3,
      cell: (p) => {
        const f = field(p);
        return f ? tab(p, 'dashboard', f.activeNow) : '—';
      },
    },
  ];
  /** A column as label and value, in a card or under "More data" (the full names). */
  const full: Record<string, string> = {
    pace: t('home.portfolio.pace'),
    callbacks: t('home.portfolio.callbacksDue'),
    active: t('home.portfolio.activeNow'),
  };
  const pair = (id: string, p: ProjectRow) => {
    const c = must(
      columns.find((x) => x.id === id),
      `the column ${id}`,
    );
    return (
      <div key={id} className="contents">
        <dt className="text-slate-600">{full[id] ?? c.header}</dt>
        <dd className="min-w-0">{c.cell(p)}</dd>
      </div>
    );
  };
  // A phone's card: what calls for action (completes, to review, unassigned); the rest folds.
  const card = (p: ProjectRow) => (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
      {['progress', 'review', 'unassigned'].map((id) => pair(id, p))}
    </dl>
  );
  // Seldom read: under each row's "More data" (⌄), at every width (on a phone, with the
  // figures its card leaves out).
  const details = (p: ProjectRow) => {
    const { startsOn, endsOn } = p.settings?.fieldwork ?? {};
    const f = field(p);
    return (
      <>
        {phone ? ['pace', 'callbacks', 'active'].map((id) => pair(id, p)) : null}
        <div className="contents">
          <dt className="text-slate-600">{t('home.portfolio.fieldwork')}</dt>
          <dd data-testid="home-fieldwork">
            {startsOn || endsOn
              ? t('home.portfolio.dates', {
                  from: startsOn ? day(startsOn) : '…',
                  to: endsOn ? day(endsOn) : '…',
                })
              : t('home.portfolio.noDates')}
          </dd>
        </div>
        <div className="contents">
          {/* The last change of a real interview: the questionnaire's preview does not count. */}
          <dt className="flex items-center gap-1 text-slate-600">
            {t('home.portfolio.lastInterview')}
            <InfoTip
              id="lastInterview"
              term={t('home.portfolio.lastInterview')}
              text={t('home.portfolio.lastInterviewTip')}
            />
          </dt>
          <dd data-testid="home-last-activity">
            {f ? (f.lastActivityAt ? dateTime(f.lastActivityAt) : t('home.portfolio.never')) : '—'}
          </dd>
        </div>
      </>
    );
  };
  return (
    <DataTable
      label={t('home.projects')}
      rows={projects}
      rowKey={(p) => p.id}
      rowLabel={(p) => p.name}
      columns={columns}
      card={card}
      details={details}
      className=""
      data-testid="home-portfolio"
    />
  );
}
