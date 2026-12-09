import type { TFunction } from 'i18next';
import type { Goal } from '../../types/goal.js';
import { STATUSES, type CaseList, type CaseRow, type CaseStatus } from '../hooks.js';
import type { Kpi } from './CaseKpis.js';

/** How long ago a case was assigned: under an hour, hours, then days. */
export function assignedAge(t: TFunction, at: string, now = Date.now()) {
  const hours = Math.floor((now - Date.parse(at)) / 3_600_000);
  if (hours < 1) return t('cases.list.age.lessHour');
  if (hours < 48) return t('cases.list.age.hours', { count: hours });
  return t('cases.list.age.days', { count: Math.floor(hours / 24) });
}

/** The list's quick filters (the deadline ones only when the project sets a case deadline). */
export const QUICK = ['due_soon', 'overdue', 'no_attempt'] as const;
export type Quick = (typeof QUICK)[number];

/** The person's own goal in force today, a weekly one first; none when they have no goal. */
export function myGoal(
  goals: Goal[],
  userId: string | undefined,
  today = new Date().toLocaleDateString('en-CA'),
) {
  // `met` also marks a goal whose period is over: only those still running count.
  const live = goals.filter(
    (g) =>
      g.userId === userId &&
      g.endsOn >= today &&
      (g.state === 'on_track' || g.state === 'behind' || g.state === 'met'),
  );
  return live.find((g) => g.frequency === 'weekly') ?? live[0];
}

/** One's own open case: its interview starts (or continues) straight from the list. */
export const startable = (r: CaseRow, me?: string) =>
  (r.status === 'assigned' || r.status === 'in_progress') && !!me && r.assignedTo === me;

/**
 * The figures above the list. Managers get one card per status, with the same names as the
 * dashboard, so they add up to the total; interviewers get their own work: what to do, what is
 * due, what came back and what they finished.
 */
export function caseKpis(data: CaseList | undefined, mine: boolean, pool: boolean): Kpi[] {
  const c = data?.counts ?? {};
  const n = (s: CaseStatus) => c[s] ?? 0;
  const finalised: Kpi = {
    key: 'finalised',
    n: n('finalised'),
    sub: data?.completed ?? 0,
    status: 'finalised',
  };
  if (!mine)
    return STATUSES.map((s) => (s === 'finalised' ? finalised : { key: s, n: n(s), status: s }));
  return [
    { key: 'todo', n: n('assigned') + n('in_progress') },
    { key: 'due', n: data?.due ?? 0 },
    { key: 'returned', n: data?.returned ?? 0 },
    finalised,
    ...(pool ? [{ key: 'available', n: n('fresh'), status: 'fresh' } as Kpi] : []),
  ];
}

/** What the API sends in place of a hidden personal value. */
export const MASK = '•••';

export function formatValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

export const MAX_FIELD_COLUMNS = 4;
/**
 * The map view, column picker and rule filter come back later; their code stays. (With the rule
 * filter, "assign every matching case" would go in the list's "More" menu.)
 */
export const SHOW_LATER = false as boolean;
