import { useQuery } from '@tanstack/react-query';
import type { CaseExpiry } from '@wansurvey/schema';
import { api } from '../api.js';
import type { SampleField } from '../designer/vars.js';

export const STATUSES = ['fresh', 'assigned', 'in_progress', 'finalised', 'withdrawn'] as const;
export type CaseStatus = (typeof STATUSES)[number];

export interface CaseRow {
  id: string;
  externalId: string;
  sample: Record<string, unknown>;
  status: CaseStatus;
  disposition: string | null;
  priority: number;
  modePreference: string | null;
  assignedTo: string | null;
  assignedName: string | null;
  updatedAt: string;
  assignedAt?: string | null;
  questionnaireId?: string | null;
  /** When the case expires by the project's deadline; null: it has none. */
  dueAt?: string | null;
  /** When a callback or appointment is due, if one is. */
  nextContactAt?: string | null;
  /** The respondent's time zone, in which the callback was booked (sent with one). */
  timezone?: string | null;
  /** Whom the callback is promised to (null: whoever calls first), and their name. */
  callbackUserId?: string | null;
  callbackName?: string | null;
  /** Call attempts made, and when the latest was. */
  attempts?: number;
  lastAttemptAt?: string | null;
  /** An interview of the case was sent back for corrections. */
  returned?: boolean;
  /** Where its latest submitted interview stands in review. */
  review?: 'pending' | 'approved' | 'returned' | 'rejected' | null;
}

export interface CaseList {
  total: number;
  page: number;
  limit: number;
  counts: Partial<Record<CaseStatus, number>>;
  /** Finished with a complete interview. */
  completed?: number;
  /** Held by someone, whatever their state. */
  held?: number;
  /** Open cases with an interview sent back for corrections. */
  returned?: number;
  /** Open cases with a callback or appointment due within a day. */
  due?: number;
  fields: SampleField[];
  assignmentMode: 'assigned' | 'pool';
  /** The project's deadline rule; null: cases do not expire (each row has its `dueAt`). */
  caseExpiry?: CaseExpiry | null;
  /** The older settings, still sent for older clients. */
  caseExpiryDays?: number | null;
  caseExpiryHours?: number | null;
  piiMasked: boolean;
  autoReveal: boolean;
  canReveal: boolean;
  rows: CaseRow[];
}

export interface Assignee {
  userId: string;
  name: string;
  email: string;
  roles: string[];
  /** A role of theirs conducts interviews; false: they only key paper forms. */
  interviews?: boolean;
  /** The organisation's teams the person is in. */
  teams?: { id: string; name: string }[];
  workload: Partial<Record<CaseStatus, number>>;
  /** Open cases past their deadline; null when the project sets none. */
  overdue?: number | null;
  /** Callbacks and appointments booked for them or on their cases. */
  callbacks?: number;
  /** Complete interviews submitted today. */
  completesToday?: number;
  /** Their latest call or interview in the project. */
  lastContactAt?: string | null;
}

/**
 * People who go to the field. `roles` lists only the roles that let the person work cases, so
 * anyone who has one besides owner or administrator (whose roles carry every permission) works
 * cases by design; owners and administrators alone are offered apart and not chosen by default.
 */
/** Goes to the field: a role other than owner or administrator, that interviews. */
export const isFieldWorker = (p: Pick<Assignee, 'roles' | 'interviews'>) =>
  p.interviews !== false && p.roles.some((r) => r !== 'owner' && r !== 'admin');

export function useAssignees(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['assignees', projectId],
    queryFn: () => api<Assignee[]>(`/projects/${projectId}/assignees`),
    enabled,
  });
}

export function useSampleFields(projectId: string) {
  return useQuery({
    queryKey: ['sample-fields', projectId],
    queryFn: () => api<SampleField[]>(`/projects/${projectId}/sample-fields`),
  });
}

export const qs = (params: Record<string, string | number | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
