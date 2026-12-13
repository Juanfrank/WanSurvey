import type { Selectable } from 'kysely';
import { readJson } from '../db/mssql/json.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { low, lowOrNull } from '../common/text.js';

/** The columns of a case row that every view of a case carries. */
type CaseCols = Pick<
  Selectable<MssqlSchema['cases']>,
  | 'id'
  | 'external_id'
  | 'sample'
  | 'sample_pii'
  | 'questionnaire_id'
  | 'status'
  | 'disposition'
  | 'attempts'
  | 'assigned_at'
  | 'priority'
  | 'mode_preference'
  | 'assigned_to'
  | 'checked_out_at'
  | 'anonymised_at'
  | 'updated_at'
  | 'selection_role'
  | 'substitute_for'
  | 'inclusion_prob'
  | 'base_weight'
  | 'next_contact_at'
  | 'closure'
>;

/**
 * The one conversion of a case row (all of it, or the columns of `CaseCols`) to its view fields:
 * `toCase` and `toCaseRow` add what they have on top.
 */
function caseCore(r: CaseCols) {
  return {
    id: low(r.id),
    externalId: r.external_id,
    sample: readJson<Record<string, unknown>>(r.sample),
    samplePii: r.sample_pii,
    questionnaireId: lowOrNull(r.questionnaire_id),
    status: r.status,
    disposition: r.disposition,
    attempts: r.attempts,
    assignedAt: r.assigned_at,
    priority: r.priority,
    modePreference: r.mode_preference,
    assignedTo: lowOrNull(r.assigned_to),
    checkedOutAt: r.checked_out_at,
    anonymisedAt: r.anonymised_at,
    updatedAt: r.updated_at,
    selectionRole: r.selection_role,
    substituteFor: lowOrNull(r.substitute_for),
    inclusionProb: r.inclusion_prob,
    baseWeight: r.base_weight,
    nextContactAt: r.next_contact_at,
    closure: r.closure,
  };
}

export interface CaseRowView {
  id: string;
  externalId: string;
  sample: Record<string, unknown>;
  samplePii: string | null;
  questionnaireId: string | null;
  status: string;
  disposition: string | null;
  attempts: number;
  assignedAt: Date | null;
  priority: number;
  modePreference: string | null;
  assignedTo: string | null;
  assignedName: string | null;
  checkedOutAt: Date | null;
  anonymisedAt: Date | null;
  updatedAt: Date;
  selectionRole: string | null;
  substituteFor: string | null;
  inclusionProb: number | null;
  baseWeight: number | null;
  /** When the case expires by the project's deadline (`due.ts`); null: it has none. */
  dueAt: Date | null;
  /** When the case is due for a callback or appointment, if it is. */
  nextContactAt: Date | null;
  /** How the case closed without a result of its own (see `CaseFull.closure`). */
  closure: string | null;
  /** Whom its callback is promised to (null: whoever calls first), and their name. */
  callbackUserId: string | null;
  callbackName: string | null;
  /** Its latest call attempt. */
  lastAttemptAt: Date | null;
  /** An interview of the case was sent back to its interviewer for corrections. */
  returned: boolean;
  /**
   * Where the case's latest submitted interview stands in review: pending (submitted, in review
   * or resubmitted), approved, returned or rejected; null without one.
   */
  review: 'pending' | 'approved' | 'returned' | 'rejected' | null;
}

export interface CaseFull {
  id: string;
  tenantId: string;
  projectId: string;
  questionnaireId: string | null;
  externalId: string;
  sample: unknown;
  samplePii: string | null;
  samplePiiIndex: string[] | null;
  anonymisedAt: Date | null;
  status: string;
  disposition: string | null;
  priority: number;
  modePreference: string | null;
  assignedTo: string | null;
  assignedAt: Date | null;
  importId: string | null;
  attempts: number;
  lastAttemptAt: Date | null;
  nextContactAt: Date | null;
  callbackUserId: string | null;
  /** The caller who made this case the next one to call. */
  queuePinUserId: string | null;
  callLockUserId: string | null;
  callLockUntil: Date | null;
  checkedOutDevice: string | null;
  /** The questionnaire version the case has on that device (unknown before 0055). */
  deviceVersionId: string | null;
  checkedOutBy: string | null;
  checkedOutAt: Date | null;
  frameUnitId: string | null;
  selectionRole: string | null;
  substituteFor: string | null;
  inclusionProb: number | null;
  baseWeight: number | null;
  /**
   * How the case was closed when no result of its own closed it (0050): its deadline passed
   * (`expired`), its questionnaire was completed (`fieldwork_closed`) or its call attempts ran
   * out (`attempts_exhausted`). Its disposition is then the final one of its history.
   */
  closure: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A case row, whole. */
export function toCase(r: Selectable<MssqlSchema['cases']>): CaseFull {
  return {
    ...caseCore(r),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    samplePiiIndex: r.sample_pii_index ? readJson<string[]>(r.sample_pii_index) : null,
    importId: lowOrNull(r.import_id),
    lastAttemptAt: r.last_attempt_at,
    callbackUserId: lowOrNull(r.callback_user_id),
    queuePinUserId: lowOrNull(r.queue_pin_user_id),
    callLockUserId: lowOrNull(r.call_lock_user_id),
    callLockUntil: r.call_lock_until,
    checkedOutDevice: r.checked_out_device,
    deviceVersionId: lowOrNull(r.device_version_id),
    checkedOutBy: lowOrNull(r.checked_out_by),
    frameUnitId: lowOrNull(r.frame_unit_id),
    createdAt: r.created_at,
  };
}

/** A row of the case list: the common columns plus what the list joins and computes. */
export function toCaseRow(
  r: CaseCols &
    Pick<Selectable<MssqlSchema['cases']>, 'due_at' | 'callback_user_id' | 'last_attempt_at'> & {
      assigned_name: string | null;
      callback_name: string | null;
      returned: number | boolean;
      review: string | null;
    },
): CaseRowView {
  return {
    ...caseCore(r),
    assignedName: r.assigned_name,
    dueAt: r.due_at,
    callbackUserId: lowOrNull(r.callback_user_id),
    callbackName: r.callback_name,
    lastAttemptAt: r.last_attempt_at,
    returned: Boolean(r.returned),
    review: (r.review ?? null) as CaseRowView['review'],
  };
}

/** Per person, the field figures of the workload table. */
export interface FieldLoad {
  userId: string;
  /** Open cases past their deadline (0 when the project sets none). */
  overdue: number;
  /** Open cases with a callback or appointment booked, theirs or on cases they hold. */
  callbacks: number;
  /** Complete interviews submitted today (project time zone), rejected ones aside. */
  completesToday: number;
  /** Their latest call or interview in the project. */
  lastContactAt: Date | null;
}

export interface Assignee {
  userId: string;
  name: string;
  email: string;
  roles: string[];
  /** A role of theirs conducts interviews (not only keys paper forms). */
  interviews: boolean;
}

export interface ContactView {
  id: string;
  type: string;
  value: string;
  label: string | null;
  valid: boolean;
  /** The consent record as stored (JSON, `{}` when none), not checked here. */
  consent: unknown;
  lat: number | null;
  lng: number | null;
  geocodeQuality: string | null;
}

export interface RuleView {
  id: string;
  userId: string;
  questionnaireId: string | null;
  name: string | null;
  filter: string | null;
  quota: number | null;
  active: boolean;
  kind: string;
  createdAt: Date;
}

export interface GoalView {
  userId: string | null;
  frequency: string;
  startsOn: string;
  endsOn: string;
  target: number;
}

export interface FieldView {
  name: string;
  label: string | null;
  type: string;
  pii: boolean;
}

export function toRuleView(r: {
  id: string;
  user_id: string;
  questionnaire_id: string | null;
  name: string | null;
  filter: string | null;
  quota: number | null;
  active: boolean;
  kind: string;
  created_at: Date;
}): RuleView {
  return {
    id: low(r.id),
    userId: low(r.user_id),
    questionnaireId: lowOrNull(r.questionnaire_id),
    name: r.name,
    filter: r.filter,
    quota: r.quota,
    active: !!r.active,
    kind: r.kind,
    createdAt: r.created_at,
  };
}
