import { Injectable } from '@nestjs/common';
import { caseVisits, type VisitRow } from '../capi/visits-store.mssql.js';
import { must } from '@wansurvey/schema';
import { sql as ksql, type Selectable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { contactSeal } from '../common/keys.js';
import type { AuditEntry } from '../audit/audit.service.js';
import { AuditStore } from '../audit/audit-store.mssql.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import { MssqlTxBase } from '../db/mssql/tx-base.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { instant } from '../db/mssql/instant.js';
import { parseProject } from '../projects/projects-store.mssql.js';
import { toProjectView, type ProjectView } from '../projects/projects-views.js';
import { CasesStore } from './cases-store.mssql.js';
import { idOrder } from '../db/mssql/order.js';
import { OPEN_STATUSES, refreshDue, refreshDueOf } from './due.js';
import { readJson } from '../db/mssql/json.js';
import { chunks } from '../common/chunks.js';
import { decisionsJson } from './final-disposition.js';
import {
  toCaseRow,
  toRuleView,
  type Assignee,
  type CaseRowView,
  type ContactView,
  type FieldLoad,
  type FieldView,
  type GoalView,
  type RuleView,
} from './cases-views.js';
import { low, lowOrNull } from '../common/text.js';
export type { Assignee, CaseRowView, ContactView, FieldLoad, FieldView, GoalView, RuleView };

/**
 * The database side of cases (the pattern of `auth/auth-repo.ts`): the implementation uses
 * `CasesStore` and direct queries. The rules (who may see, assign, claim, what a share-out
 * does) stay in the services, written once. Rows come out camelCase with lower-case ids.
 */
/** Which cases: always one project; the rest narrows. */
export interface CaseQuery {
  projectId: string;
  /** The questionnaire's cases and those of none. */
  questionnaireId?: string;
  status?: string;
  /** A user id, or `none`. */
  assignedTo?: string;
  ids?: string[];
  /** Someone who sees only their cases (and, in pool mode, the free fresh ones). */
  visibleTo?: { userId: string; pool: boolean };
  /** Text in the external id or the plain sample (personal fields hidden), or token hits. */
  search?: { term: string; hiddenFields: string[]; tokens: string[] };
  /** Held by a member of this team of the organisation. */
  teamId?: string;
  /**
   * Open cases by their deadline (`due_at`): past it, or reaching it within the next 48 hours.
   */
  deadline?: { kind: 'soon' | 'overdue'; now: Date };
  /** Assigned cases nobody has tried yet: no call attempt (counted or recorded) and no interview. */
  noAttempt?: boolean;
}

export interface CaseOrder {
  /**
   * `todo`: what an interviewer should do first — returned interviews, callbacks and
   * appointments due within a day, cases in progress, assigned, free, then the closed ones.
   */
  by: 'externalId' | 'priority' | 'updatedAt' | 'todo';
  dir: 'asc' | 'desc';
}

export interface CasesTx {
  /** The open tenant transaction itself, for modules that keep their own tables (the registry). */
  connection(): { tx: MssqlTx; tenantId: string };
  // ─── Project, people, dictionary ────────────────────────────────────────────────────
  project(projectId: string): Promise<ProjectView | null>;
  /** A person's name (whom a callback is promised to), or null. */
  userName(userId: string): Promise<string | null>;
  piiFields(projectId: string): Promise<Set<string>>;
  fields(projectId: string): Promise<FieldView[]>;
  updateField(
    projectId: string,
    name: string,
    patch: { label?: string | null; pii?: boolean; type?: string },
  ): Promise<FieldView | null>;
  /** Active members who can work cases (before the role-matrix filter). */
  assigneeRows(
    projectId: string,
  ): Promise<{ userId: string; role: string; name: string; email: string }[]>;
  rolePermissions(): Promise<unknown>;
  /** The organisation's teams these people are in, by person. */
  teamsOf(userIds: string[]): Promise<{ userId: string; id: string; name: string }[]>;
  /** The project's questionnaires, oldest first. */
  questionnaireIds(projectId: string): Promise<string[]>;

  // ─── Cases ─────────────────────────────────────────────────────────────────────────
  cases(
    q: CaseQuery,
    order?: CaseOrder,
    page?: { limit: number; offset: number },
  ): Promise<CaseRowView[]>;
  countCases(q: CaseQuery): Promise<number>;
  /**
   * Counts per status, those finished with a complete interview, those held by someone, the
   * open ones with an interview returned for corrections, and the open ones with a callback or
   * appointment due within a day.
   */
  caseCounts(q: CaseQuery): Promise<{
    byStatus: Record<string, number>;
    completed: number;
    held: number;
    returned: number;
    due: number;
  }>;
  /** Withdraws these cases of the project that nobody is working on; returns their ids. */
  withdrawMany(projectId: string, ids: string[]): Promise<string[]>;
  updateCase(
    id: string,
    patch: {
      priority?: number;
      modePreference?: string | null;
      status?: string;
      reopen?: boolean;
      sample?: {
        sample: Record<string, unknown>;
        samplePii: string | null;
        index?: string[] | null;
      };
    },
  ): Promise<{ id: string; status: string; priority: number } | null>;
  /**
   * Locks the case's row until the transaction ends (UPDLOCK) and returns its sample as stored:
   * an edit read after this sees no other edit, interview start or sealing slip in before it
   * writes. Null when there is no such case.
   */
  lockSample(
    projectId: string,
    id: string,
  ): Promise<{ sample: Record<string, unknown>; samplePii: string | null } | null>;
  contacts(caseId: string): Promise<ContactView[]>;
  history(
    caseId: string,
  ): Promise<{ type: string; details: unknown; at: Date; actor: string | null }[]>;
  /** The case's visits without an interview (made on a device), newest first. */
  visits(caseId: string): Promise<VisitRow[]>;
  caseRef(id: string): Promise<{ id: string; externalId: string } | null>;
  substituteOf(
    projectId: string,
    caseId: string,
  ): Promise<{ id: string; externalId: string } | null>;
  events(
    rows: {
      caseId: string;
      type: string;
      details?: Record<string, unknown>;
      actorUserId?: string | null;
    }[],
  ): Promise<void>;
  /** Cases of the project that are in one of the statuses, among these ids. */
  among(
    projectId: string,
    ids: string[],
    opts: { statuses?: string[]; unassigned?: boolean },
  ): Promise<{ id: string; assignedTo: string | null }[]>;
  /** Free fresh cases of the project (of the questionnaire, when given). */
  freeCaseIds(projectId: string, questionnaireId?: string): Promise<string[]>;
  /** The cases a person holds in these statuses (of the questionnaire, when given). */
  heldCaseIds(
    projectId: string,
    userId: string,
    statuses: string[],
    questionnaireId?: string,
  ): Promise<string[]>;
  /**
   * Gives these cases to the person (null: takes them back), locked and checked again; only cases
   * still in `only.statuses` and, with `only.unassigned`, still held by no one change hands.
   */
  assign(
    projectId: string,
    ids: string[],
    userId: string | null,
    only: { statuses?: string[]; unassigned?: boolean; holder?: string },
  ): Promise<{ id: string; from: string | null }[]>;
  /** The person takes a free fresh case; null when it is gone or not free. */
  claim(
    projectId: string,
    caseId: string,
    userId: string,
  ): Promise<{ id: string; externalId: string } | null>;
  caseHolder(
    projectId: string,
    caseId: string,
  ): Promise<{ id: string; assignedTo: string | null; status: string } | null>;
  release(caseId: string): Promise<void>;
  /** Open cases per person (assigned or in progress), among these people. */
  openLoad(projectId: string, people: string[]): Promise<{ userId: string; n: number }[]>;
  /** Cases per holder and status, for the workload. */
  workload(projectId: string): Promise<{ userId: string | null; status: string; n: number }[]>;
  /** Overdue cases, pending callbacks, today's completes and last contact, per person. */
  fieldLoad(
    projectId: string,
    v: { overdueAt: Date | null; todayFrom: Date; todayTo: Date },
  ): Promise<FieldLoad[]>;
  /**
   * Gives a case closed after its last allowed call attempt a new round: open again (held by
   * the same person, if any, with its deadline counted from now), its attempt count back to
   * zero. The calls stay recorded.
   */
  reopenExhausted(id: string): Promise<boolean>;
  /** Everything held per person (any status), for the rule strategies. */
  heldTotals(projectId: string): Promise<{ userId: string | null; n: number }[]>;

  // ─── Rules ─────────────────────────────────────────────────────────────────────────
  rules(
    projectId: string,
    opts?: { ruleId?: string; questionnaireId?: string; activeOnly?: boolean },
  ): Promise<(RuleView & { userName: string })[]>;
  createRule(v: {
    projectId: string;
    userId: string;
    questionnaireId: string | null;
    name: string | null;
    filter: string;
    quota: number | null;
    active: boolean;
    createdBy: string;
  }): Promise<RuleView>;
  updateRule(
    projectId: string,
    id: string,
    patch: {
      userId?: string;
      questionnaireId?: string | null;
      name?: string;
      filter?: string;
      quota?: number | null;
      active?: boolean;
    },
  ): Promise<RuleView | null>;
  deleteRule(projectId: string, id: string): Promise<boolean>;

  // ─── Share-out planning ────────────────────────────────────────────────────────────
  projectToday(projectId: string): Promise<string>;
  goalsInForce(projectId: string, today: string, questionnaireId?: string): Promise<GoalView[]>;
  /** Completes and days worked per person over the last `days` days. */
  output(
    projectId: string,
    people: string[],
    days: number,
    questionnaireId?: string,
  ): Promise<{ userId: string; completes: number; days: number }[]>;

  // ─── Geocoding ─────────────────────────────────────────────────────────────────────
  /** Address contacts of the project not geocoded yet (or all, with `again`). */
  pendingAddresses(
    projectId: string,
    limit: number,
    again: boolean,
  ): Promise<{ id: string; value: string }[]>;
  setGeocode(
    contactId: string,
    point: { lat: number; lng: number; quality: string } | null,
  ): Promise<void>;
  /** The project's geocoding run, the last one or the one under way (one row per project). */
  geocodeJob(projectId: string): Promise<GeocodeJobRow | null>;
  /**
   * Takes the project's run for `runId` over `total` addresses, unless another is under way
   * (not finished, heard from since `staleBefore`): then false. Locks the row, so of two starts
   * at once, in any process, one takes it.
   */
  claimGeocodeJob(
    projectId: string,
    runId: string,
    total: number,
    staleBefore: Date,
  ): Promise<boolean>;
  /**
   * Counts one address of run `runId` (and moves its heartbeat); with `finished`, ends it. False
   * when the run no longer holds the row (taken over after it went quiet): it stops.
   */
  recordGeocode(
    projectId: string,
    runId: string,
    step: { found?: number; notFound?: number; failed?: number; error?: string },
    finished?: boolean,
  ): Promise<boolean>;
  mapPoints(
    projectId: string,
    ownUserId?: string,
  ): Promise<
    {
      caseId: string;
      externalId: string;
      status: string;
      lat: number | null;
      lng: number | null;
      quality: string | null;
    }[]
  >;

  // ─── Other projects, expiry, audit ─────────────────────────────────────────────────
  /** Cases of other projects with one of these contacts. */
  contactMatches(
    projectId: string,
    pairs: [string, string][],
  ): Promise<{ type: string; value: string; caseId: string; projectId: string; name: string }[]>;
  /**
   * Brings the deadline of the project's open cases up to date (`due.ts`); returns how many
   * were computed again.
   */
  refreshDue(projectId: string, check?: 'rule' | 'all'): Promise<number>;
  /**
   * Open cases of the project past their deadline that can close now, locked: not on a device,
   * not being called, and with no interview in progress except web ones untouched since
   * `idleBefore` (`abandoned`: classified and broken off before the case closes).
   */
  expiryCandidates(
    projectId: string,
    now: Date,
    idleBefore: Date,
  ): Promise<{ caseIds: string[]; abandoned: string[] }>;
  /**
   * Those of `finals` still past their deadline and free closed (`closure` expired) with their
   * final disposition; returns them.
   */
  expireDue(
    projectId: string,
    now: Date,
    finals: Map<string, string>,
  ): Promise<
    {
      id: string;
      assignedTo: string | null;
      assignedAt: Date | null;
      dueAt: Date | null;
      disposition: string | null;
    }[]
  >;
  projectIds(): Promise<string[]>;
  /** Auto-views of personal data already recorded by the person for these cases. */
  piiViewsSeen(actorUserId: string, caseIds: string[]): Promise<Set<string>>;
  audit(entry: AuditEntry): Promise<void>;
}

export interface CasesRepo {
  inTenant<T>(tenantId: string, fn: (t: CasesTx) => Promise<T>): Promise<T>;
}

export const CHUNK = 1000;

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

/** An interview of the case is back with the interviewer now holding it, for corrections. */
const RETURNED = ksql<boolean>`EXISTS (SELECT 1 FROM interviews ri
  WHERE ri.case_id = c.id AND ri.status = 'returned' AND ri.interviewer_id = c.assigned_to)`;
/** A callback or appointment due within the next 24 hours, or already overdue. */
const DUE = ksql<boolean>`c.next_contact_at IS NOT NULL
  AND c.next_contact_at <= DATEADD(hour, 24, SYSDATETIMEOFFSET())`;
/** What an interviewer should do first (see `CaseOrder`). */
const TODO_RANK = ksql`CASE
  WHEN c.status IN ('assigned', 'in_progress') AND ${RETURNED} THEN 0
  WHEN c.status IN ('assigned', 'in_progress') AND ${DUE} THEN 1
  WHEN c.status = 'in_progress' THEN 2
  WHEN c.status = 'assigned' THEN 3
  WHEN c.status = 'fresh' THEN 4
  WHEN c.status = 'finalised' THEN 5
  ELSE 6 END`;
/** The review state of the case's latest submitted interview (see `CaseRowView.review`). */
const REVIEW = ksql<string | null>`(SELECT TOP 1 CASE
    WHEN rv.status IN ('submitted', 'in_review', 'resubmitted') THEN 'pending'
    ELSE rv.status END
  FROM interviews rv
  WHERE rv.case_id = c.id AND rv.status IN
    ('submitted', 'in_review', 'resubmitted', 'approved', 'returned', 'rejected')
  ORDER BY COALESCE(rv.submitted_at, rv.started_at) DESC, rv.id)`;

export class MssqlCasesTx extends MssqlTxBase implements CasesTx {
  constructor(
    tx: MssqlTx,
    tenantId: string,
    private readonly store: CasesStore,
  ) {
    super(tx, tenantId);
  }

  connection() {
    return { tx: this.tx, tenantId: this.tenantId };
  }

  async project(projectId: string) {
    const r = await this.tx
      .selectFrom('projects')
      .selectAll()
      .where('id', '=', projectId)
      .executeTakeFirst();
    return r ? toProjectView(parseProject(r)) : null;
  }

  async userName(userId: string) {
    const r = await this.tx
      .selectFrom('users')
      .select('name')
      .where('id', '=', userId)
      .executeTakeFirst();
    return r?.name ?? null;
  }

  async piiFields(projectId: string) {
    const rows = await this.tx
      .selectFrom('sample_fields')
      .select('name')
      .where('project_id', '=', projectId)
      .where('pii', '=', true)
      .execute();
    return new Set(rows.map((r) => r.name));
  }

  async fields(projectId: string) {
    const rows = await this.tx
      .selectFrom('sample_fields')
      .select(['name', 'label', 'type', 'pii'])
      .where('project_id', '=', projectId)
      .orderBy('position')
      .orderBy('name')
      .execute();
    return rows.map((r) => ({ ...r, pii: !!r.pii }));
  }

  async updateField(
    projectId: string,
    name: string,
    patch: { label?: string | null; pii?: boolean; type?: string },
  ) {
    const set = {
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.pii !== undefined ? { pii: patch.pii } : {}),
      ...(patch.type !== undefined ? { type: patch.type } : {}),
    };
    if (Object.keys(set).length)
      await this.tx
        .updateTable('sample_fields')
        .set(set)
        .where('project_id', '=', projectId)
        .where('name', '=', name)
        .execute();
    const r = await this.tx
      .selectFrom('sample_fields')
      .select(['name', 'label', 'type', 'pii'])
      .where('project_id', '=', projectId)
      .where('name', '=', name)
      .executeTakeFirst();
    return r ? { ...r, pii: !!r.pii } : null;
  }

  async assigneeRows(projectId: string) {
    const rows = await this.tx
      .selectFrom('memberships as g')
      .innerJoin('tenant_members as m', (j) =>
        j.onRef('m.user_id', '=', 'g.user_id').on('m.status', '=', 'active'),
      )
      .innerJoin('users as u', 'u.id', 'g.user_id')
      .select(['g.user_id', 'g.role', 'u.name', 'u.email'])
      .where((eb) => eb.or([eb('g.project_id', 'is', null), eb('g.project_id', '=', projectId)]))
      .orderBy('u.name')
      .execute();
    return rows.map((r) => ({
      userId: low(r.user_id),
      role: r.role,
      name: r.name,
      email: r.email,
    }));
  }

  async rolePermissions() {
    const t = await this.tx.selectFrom('tenants').select('role_permissions').executeTakeFirst();
    return t ? readJson(t.role_permissions) : undefined;
  }

  async teamsOf(userIds: string[]) {
    if (!userIds.length) return [];
    const rows = await this.tx
      .selectFrom('team_members as m')
      .innerJoin('teams as t', 't.id', 'm.team_id')
      .select(['m.user_id', 't.id', 't.name'])
      .where(
        ksql<boolean>`m.user_id IN (SELECT CAST(j.[value] AS uniqueidentifier) FROM OPENJSON(${JSON.stringify(userIds)}) j)`,
      )
      .orderBy('t.name')
      .execute();
    return rows.map((r) => ({ userId: low(r.user_id), id: low(r.id), name: r.name }));
  }

  async questionnaireIds(projectId: string) {
    const rows = await this.tx
      .selectFrom('questionnaires')
      .select('id')
      .where('project_id', '=', projectId)
      .orderBy('created_at')
      .orderBy(idOrder)
      .execute();
    return rows.map((r) => low(r.id));
  }

  private base(q: CaseQuery) {
    let b = this.tx
      .selectFrom('cases as c')
      .leftJoin('users as u', 'u.id', 'c.assigned_to')
      .where('c.project_id', '=', q.projectId);
    const questionnaireId = q.questionnaireId;
    if (questionnaireId)
      b = b.where((eb) =>
        eb.or([
          eb('c.questionnaire_id', '=', questionnaireId),
          eb('c.questionnaire_id', 'is', null),
        ]),
      );
    if (q.ids)
      b = b.where(
        ksql<boolean>`c.id IN (SELECT CAST(j.[value] AS uniqueidentifier) FROM OPENJSON(${JSON.stringify(q.ids)}) j)`,
      );
    if (q.visibleTo) {
      const u = q.visibleTo.userId;
      b = q.visibleTo.pool
        ? b.where((eb) =>
            eb.or([
              eb('c.assigned_to', '=', u),
              eb.and([eb('c.assigned_to', 'is', null), eb('c.status', '=', 'fresh')]),
            ]),
          )
        : b.where('c.assigned_to', '=', u);
    }
    if (q.status) b = b.where('c.status', '=', q.status);
    if (q.teamId)
      b = b.where(
        ksql<boolean>`c.assigned_to IN (SELECT tm.user_id FROM team_members tm WHERE tm.team_id = ${q.teamId})`,
      );
    if (q.deadline) {
      const now = q.deadline.now.getTime();
      b = b.where('c.status', 'in', [...OPEN_STATUSES]).where('c.due_at', 'is not', null);
      b =
        q.deadline.kind === 'overdue'
          ? b.where('c.due_at', '<=', instant(new Date(now)))
          : b
              .where('c.due_at', '>', instant(new Date(now)))
              .where('c.due_at', '<=', instant(new Date(now + 48 * 3_600_000)));
    }
    if (q.noAttempt)
      b = b
        .where('c.status', '=', 'assigned')
        .where('c.attempts', '=', 0)
        .where(ksql<boolean>`NOT EXISTS (SELECT 1 FROM interviews na WHERE na.case_id = c.id)`)
        .where(ksql<boolean>`NOT EXISTS (SELECT 1 FROM call_attempts nc WHERE nc.case_id = c.id)`);
    if (q.assignedTo === 'none') b = b.where('c.assigned_to', 'is', null);
    else if (q.assignedTo) b = b.where('c.assigned_to', '=', q.assignedTo);
    if (q.search) {
      const like = `%${q.search.term.replace(/[%_[]/g, '[$&]')}%`;
      const hidden = JSON.stringify(q.search.hiddenFields);
      // The values of the plain sample, without the personal fields (keys come in BIN2 collation).
      const values = ksql<string>`(SELECT STRING_AGG(CAST(j.[value] AS nvarchar(max)), N' ')
        FROM OPENJSON(c.sample) j
        WHERE j.[key] COLLATE DATABASE_DEFAULT NOT IN (SELECT h.[value] FROM OPENJSON(${hidden}) h))`;
      const tokenHits = q.search.tokens.length
        ? ksql<boolean>`(SELECT COUNT(DISTINCT t.[value]) FROM OPENJSON(c.sample_pii_index) t
            WHERE t.[value] COLLATE DATABASE_DEFAULT IN (SELECT w.[value] FROM OPENJSON(${JSON.stringify(
              q.search.tokens,
            )}) w)) = ${new Set(q.search.tokens).size}`
        : null;
      b = b.where((eb) =>
        eb.or([
          eb('c.external_id', 'like', like),
          ksql<boolean>`${values} LIKE ${like}`,
          ...(tokenHits ? [tokenHits] : []),
        ]),
      );
    }
    return b;
  }

  async cases(q: CaseQuery, order?: CaseOrder, page?: { limit: number; offset: number }) {
    const col =
      order?.by === 'priority'
        ? 'c.priority'
        : order?.by === 'updatedAt'
          ? 'c.updated_at'
          : 'c.external_id';
    let query = this.base(q)
      // Whom a callback is promised to, by name: a supervisor reads it in the list.
      .leftJoin('users as cb', 'cb.id', 'c.callback_user_id')
      .select([
        ksql<number>`CASE WHEN ${RETURNED} THEN 1 ELSE 0 END`.as('returned'),
        REVIEW.as('review'),
        'c.next_contact_at',
        'c.callback_user_id',
        'cb.name as callback_name',
        'c.last_attempt_at',
        'c.id',
        'c.external_id',
        'c.sample',
        'c.sample_pii',
        'c.questionnaire_id',
        'c.status',
        'c.disposition',
        'c.attempts',
        'c.assigned_at',
        'c.priority',
        'c.mode_preference',
        'c.assigned_to',
        'u.name as assigned_name',
        'c.checked_out_at',
        'c.anonymised_at',
        'c.updated_at',
        'c.selection_role',
        'c.substitute_for',
        'c.inclusion_prob',
        'c.base_weight',
        'c.closure',
        'c.due_at',
      ])
      .$if(order?.by === 'todo', (b) =>
        b
          .orderBy(TODO_RANK)
          // Soonest callback first; cases without one after.
          .orderBy(ksql`CASE WHEN c.next_contact_at IS NULL THEN 1 ELSE 0 END`)
          .orderBy('c.next_contact_at')
          .orderBy('c.priority', 'desc')
          .orderBy('c.external_id'),
      )
      .$if(order?.by !== 'todo', (b) => b.orderBy(col, order?.dir ?? 'asc'))
      .orderBy('c.id');
    if (page) query = query.offset(page.offset).fetch(page.limit);
    const rows = await query.execute();
    return rows.map(toCaseRow);
  }

  async countCases(q: CaseQuery) {
    const r = await this.base(q)
      .select(ksql<number>`COUNT(*)`.as('n'))
      .executeTakeFirstOrThrow();
    return r.n;
  }

  async caseCounts(q: CaseQuery) {
    const counts = await this.base(q)
      .select(['c.status', ksql<number>`COUNT(*)`.as('n')])
      .groupBy('c.status')
      .execute();
    const done = await this.base(q)
      .select(ksql<number>`COUNT(*)`.as('n'))
      .where('c.status', '=', 'finalised')
      .where('c.disposition', '=', 'COMPLETE')
      .executeTakeFirstOrThrow();
    const held = await this.base(q)
      .select(ksql<number>`COUNT(*)`.as('n'))
      .where('c.assigned_to', 'is not', null)
      .executeTakeFirstOrThrow();
    // SQL Server does not aggregate over a subquery: one count each.
    const open = (cond: typeof RETURNED) =>
      this.base(q)
        .select(ksql<number>`COUNT(*)`.as('n'))
        .where('c.status', 'in', ['assigned', 'in_progress'])
        .where(cond)
        .executeTakeFirstOrThrow();
    const returned = await open(RETURNED);
    const due = await open(DUE);
    return {
      byStatus: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      completed: done.n,
      held: held.n,
      returned: returned.n,
      due: due.n,
    };
  }

  async withdrawMany(projectId: string, ids: string[]) {
    const out: string[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const res = await ksql<Pick<Selectable<MssqlSchema['cases']>, 'id'>>`
        UPDATE c SET status = 'withdrawn', updated_at = SYSDATETIMEOFFSET()
        OUTPUT inserted.id
        FROM cases c
        WHERE c.project_id = ${projectId} AND c.id IN (${ksql.join(ids.slice(i, i + CHUNK))})
          AND c.status IN ('fresh', 'assigned') AND c.checked_out_device IS NULL
          AND (c.call_lock_until IS NULL OR c.call_lock_until < SYSDATETIMEOFFSET())`.execute(
        this.tx,
      );
      out.push(...res.rows.map((r) => low(r.id)));
    }
    return out;
  }

  async updateCase(id: string, patch: Parameters<CasesTx['updateCase']>[1]) {
    const set = {
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.modePreference !== undefined ? { mode_preference: patch.modePreference } : {}),
      ...(patch.status ? { status: patch.status } : {}),
      // A reopened case gets a new period from now (`caseDueAt`'s `restartedAt`).
      ...(patch.reopen
        ? {
            disposition: null,
            closure: null,
            assigned_to: null,
            assigned_at: null,
            due_restart_at: ksql<Date>`SYSDATETIMEOFFSET()`,
          }
        : {}),
      ...(patch.sample
        ? {
            sample: JSON.stringify(patch.sample.sample),
            sample_pii: patch.sample.samplePii,
            ...(patch.sample.index !== undefined
              ? {
                  sample_pii_index:
                    patch.sample.index === null ? null : JSON.stringify(patch.sample.index),
                }
              : {}),
          }
        : {}),
      updated_at: ksql<Date>`SYSDATETIMEOFFSET()`,
    };
    const res = await this.tx.updateTable('cases').set(set).where('id', '=', id).executeTakeFirst();
    if (Number(res.numUpdatedRows) === 0) return null;
    if (patch.reopen || patch.status) await refreshDueOf(this.tx, [id]);
    const r = await this.tx
      .selectFrom('cases')
      .select(['id', 'status', 'priority'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return { id: low(r.id), status: r.status, priority: r.priority };
  }

  async lockSample(projectId: string, id: string) {
    const res = await ksql<Pick<Selectable<MssqlSchema['cases']>, 'sample' | 'sample_pii'>>`
      SELECT sample, sample_pii FROM cases WITH (UPDLOCK, ROWLOCK)
      WHERE id = ${id} AND project_id = ${projectId}`.execute(this.tx);
    const r = res.rows[0];
    return r
      ? { sample: readJson<Record<string, unknown>>(r.sample), samplePii: r.sample_pii }
      : null;
  }

  async contacts(caseId: string) {
    const rows = await this.tx
      .selectFrom('contacts')
      .select(['id', 'type', 'value', 'label', 'valid', 'consent', 'lat', 'lng', 'geocode_quality'])
      .where('case_id', '=', caseId)
      .orderBy('created_at')
      .orderBy(idOrder)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      type: r.type,
      value: contactSeal.open('contacts.value', this.tenantId, r.value),
      label: r.label,
      valid: !!r.valid,
      consent: readJson(r.consent),
      lat: r.lat,
      lng: r.lng,
      geocodeQuality: r.geocode_quality,
    })) as ContactView[];
  }

  visits(caseId: string) {
    return caseVisits(this.tx, caseId);
  }

  async history(caseId: string) {
    const rows = await this.tx
      .selectFrom('case_events as e')
      .leftJoin('users as u', 'u.id', 'e.actor_user_id')
      .select(['e.type', 'e.details', 'e.at', 'u.name as actor'])
      .where('e.case_id', '=', caseId)
      .orderBy('e.at', 'desc')
      .top(200)
      .execute();
    return rows.map((r) => ({
      type: r.type,
      details: readJson(r.details),
      at: r.at,
      actor: r.actor,
    }));
  }

  async caseRef(id: string) {
    const r = await this.tx
      .selectFrom('cases')
      .select(['id', 'external_id'])
      .where('id', '=', id)
      .executeTakeFirst();
    return r ? { id: low(r.id), externalId: r.external_id } : null;
  }

  async substituteOf(projectId: string, caseId: string) {
    const r = await this.tx
      .selectFrom('cases')
      .select(['id', 'external_id'])
      .where('project_id', '=', projectId)
      .where('substitute_for', '=', caseId)
      .executeTakeFirst();
    return r ? { id: low(r.id), externalId: r.external_id } : null;
  }

  async events(rows: Parameters<CasesTx['events']>[0]) {
    // The store writes one actor per call: group by actor.
    const byActor = new Map<string | null, typeof rows>();
    for (const r of rows) {
      const k = r.actorUserId ?? null;
      byActor.set(k, [...(byActor.get(k) ?? []), r]);
    }
    for (const [actor, part] of byActor)
      await this.store.addEvents(
        this.tx,
        this.tenantId,
        actor,
        part.map((r) => ({ caseId: r.caseId, type: r.type, details: r.details })),
      );
  }

  async among(
    projectId: string,
    ids: string[],
    opts: { statuses?: string[]; unassigned?: boolean },
  ) {
    const out: { id: string; assignedTo: string | null }[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      let q = this.tx
        .selectFrom('cases')
        .select(['id', 'assigned_to'])
        .where('project_id', '=', projectId)
        .where('id', 'in', ids.slice(i, i + CHUNK));
      if (opts.statuses) q = q.where('status', 'in', opts.statuses);
      if (opts.unassigned) q = q.where('assigned_to', 'is', null);
      out.push(
        ...(await q.execute()).map((r) => ({
          id: low(r.id),
          assignedTo: lowOrNull(r.assigned_to),
        })),
      );
    }
    return out;
  }

  async freeCaseIds(projectId: string, questionnaireId?: string) {
    let q = this.tx
      .selectFrom('cases')
      .select('id')
      .where('project_id', '=', projectId)
      .where('status', '=', 'fresh')
      .where('assigned_to', 'is', null);
    if (questionnaireId)
      q = q.where((eb) =>
        eb.or([eb('questionnaire_id', '=', questionnaireId), eb('questionnaire_id', 'is', null)]),
      );
    return (await q.execute()).map((r) => low(r.id));
  }

  async heldCaseIds(
    projectId: string,
    userId: string,
    statuses: string[],
    questionnaireId?: string,
  ) {
    let q = this.tx
      .selectFrom('cases')
      .select('id')
      .where('project_id', '=', projectId)
      .where('assigned_to', '=', userId)
      .where('status', 'in', statuses);
    if (questionnaireId)
      q = q.where((eb) =>
        eb.or([eb('questionnaire_id', '=', questionnaireId), eb('questionnaire_id', 'is', null)]),
      );
    return (await q.execute()).map((r) => low(r.id));
  }

  async assign(
    projectId: string,
    ids: string[],
    userId: string | null,
    only: { statuses?: string[]; unassigned?: boolean; holder?: string },
  ) {
    // The store locks the rows, checks them again and changes the ones that qualify; its history
    // events are written by the service, so they are not duplicated here.
    return this.store.assignRows(this.tx, { projectId, caseIds: ids, userId, only });
  }

  async claim(projectId: string, caseId: string, userId: string) {
    const res = await this.tx
      .updateTable('cases')
      .set({
        assigned_to: userId,
        assigned_at: ksql<Date>`SYSDATETIMEOFFSET()`,
        status: 'assigned',
        updated_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', caseId)
      .where('project_id', '=', projectId)
      .where('assigned_to', 'is', null)
      .where('status', '=', 'fresh')
      .executeTakeFirst();
    if (Number(res.numUpdatedRows) === 0) return null;
    await refreshDue(this.tx, projectId, [caseId]);
    return this.caseRef(caseId);
  }

  async caseHolder(projectId: string, caseId: string) {
    const c = await this.tx
      .selectFrom('cases')
      .select(['id', 'assigned_to', 'status'])
      .where('id', '=', caseId)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return c ? { id: low(c.id), assignedTo: lowOrNull(c.assigned_to), status: c.status } : null;
  }

  async release(caseId: string) {
    await this.tx
      .updateTable('cases')
      .set({
        assigned_to: null,
        assigned_at: null,
        status: 'fresh',
        updated_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', caseId)
      .execute();
    await refreshDueOf(this.tx, [caseId]);
  }

  async openLoad(projectId: string, people: string[]) {
    const rows = await this.tx
      .selectFrom('cases')
      .select(['assigned_to', ksql<number>`COUNT(*)`.as('n')])
      .where('project_id', '=', projectId)
      .where('assigned_to', 'in', people)
      .where('status', 'in', ['assigned', 'in_progress'])
      .groupBy('assigned_to')
      .execute();
    return rows.map((r) => ({
      userId: low(must(r.assigned_to, 'the assignee of a case counted by assignee')),
      n: r.n,
    }));
  }

  async workload(projectId: string) {
    const rows = await this.tx
      .selectFrom('cases')
      .select(['assigned_to', 'status', ksql<number>`COUNT(*)`.as('n')])
      .where('project_id', '=', projectId)
      .groupBy(['assigned_to', 'status'])
      .execute();
    return rows.map((r) => ({ userId: lowOrNull(r.assigned_to), status: r.status, n: r.n }));
  }

  async fieldLoad(
    projectId: string,
    v: { overdueAt: Date | null; todayFrom: Date; todayTo: Date },
  ) {
    const overdue = v.overdueAt
      ? await ksql<{ id: string; n: number }>`
          SELECT assigned_to AS id, COUNT(*) AS n FROM cases
          WHERE project_id = ${projectId} AND status IN ('assigned', 'in_progress')
            AND assigned_to IS NOT NULL AND due_at <= ${instant(v.overdueAt)}
          GROUP BY assigned_to`.execute(this.tx)
      : { rows: [] };
    const callbacks = await ksql<{ id: string; n: number }>`
      SELECT COALESCE(callback_user_id, assigned_to) AS id, COUNT(*) AS n FROM cases
      WHERE project_id = ${projectId} AND status IN ('fresh', 'assigned', 'in_progress')
        AND next_contact_at IS NOT NULL AND COALESCE(callback_user_id, assigned_to) IS NOT NULL
      GROUP BY COALESCE(callback_user_id, assigned_to)`.execute(this.tx);
    const today = await ksql<{ id: string; n: number }>`
      SELECT interviewer_id AS id, COUNT(*) AS n FROM interviews
      WHERE project_id = ${projectId} AND interviewer_id IS NOT NULL
        AND disposition = 'COMPLETE' AND status <> 'rejected'
        AND submitted_at >= ${instant(v.todayFrom)} AND submitted_at < ${instant(v.todayTo)}
      GROUP BY interviewer_id`.execute(this.tx);
    const last = await ksql<{ id: string; at: Date }>`
      SELECT id, MAX(at) AS at FROM (
        SELECT interviewer_id AS id, started_at AS at FROM call_attempts
        WHERE project_id = ${projectId} AND interviewer_id IS NOT NULL
        UNION ALL
        SELECT interviewer_id AS id, started_at AS at FROM interviews
        WHERE project_id = ${projectId} AND interviewer_id IS NOT NULL
      ) x GROUP BY id`.execute(this.tx);
    const out = new Map<string, FieldLoad>();
    const row = (id: string) => {
      const k = low(id);
      let r = out.get(k);
      if (!r) {
        r = { userId: k, overdue: 0, callbacks: 0, completesToday: 0, lastContactAt: null };
        out.set(k, r);
      }
      return r;
    };
    for (const r of overdue.rows) row(r.id).overdue = r.n;
    for (const r of callbacks.rows) row(r.id).callbacks = r.n;
    for (const r of today.rows) row(r.id).completesToday = r.n;
    for (const r of last.rows) row(r.id).lastContactAt = r.at;
    return [...out.values()];
  }

  async reopenExhausted(id: string) {
    const res = await ksql`
      UPDATE cases SET
        status = CASE WHEN assigned_to IS NULL THEN 'fresh' ELSE 'assigned' END,
        assigned_at = CASE WHEN assigned_to IS NULL THEN assigned_at ELSE SYSDATETIMEOFFSET() END,
        disposition = NULL, closure = NULL, attempts = 0, next_contact_at = NULL,
        updated_at = SYSDATETIMEOFFSET(), due_restart_at = SYSDATETIMEOFFSET()
      WHERE id = ${id} AND status = 'finalised' AND closure = 'attempts_exhausted'`.execute(
      this.tx,
    );
    const done = Number(res.numAffectedRows ?? 0) > 0;
    if (done) await refreshDueOf(this.tx, [id]);
    return done;
  }

  async heldTotals(projectId: string) {
    const rows = await this.tx
      .selectFrom('cases')
      .select(['assigned_to', ksql<number>`COUNT(*)`.as('n')])
      .where('project_id', '=', projectId)
      .groupBy('assigned_to')
      .execute();
    return rows.map((r) => ({ userId: lowOrNull(r.assigned_to), n: r.n }));
  }

  async rules(
    projectId: string,
    opts: { ruleId?: string; questionnaireId?: string; activeOnly?: boolean } = {},
  ) {
    let q = this.tx
      .selectFrom('assignments as a')
      .innerJoin('users as u', 'u.id', 'a.user_id')
      .select([
        'a.id',
        'a.user_id',
        'a.questionnaire_id',
        'a.name',
        'a.filter',
        'a.quota',
        'a.active',
        'a.kind',
        'a.created_at',
        'u.name as user_name',
      ])
      .where('a.project_id', '=', projectId);
    if (opts.activeOnly) q = q.where('a.active', '=', true);
    if (opts.ruleId) q = q.where('a.id', '=', opts.ruleId);
    const questionnaireId = opts.questionnaireId;
    if (questionnaireId)
      q = q.where((eb) =>
        eb.or([
          eb('a.questionnaire_id', '=', questionnaireId),
          eb('a.questionnaire_id', 'is', null),
        ]),
      );
    const rows = await q.orderBy('a.created_at').orderBy('a.id').execute();
    return rows.map((r) => ({ ...toRuleView(r), userName: r.user_name }));
  }

  async createRule(v: Parameters<CasesTx['createRule']>[0]) {
    const id = randomUUID();
    await this.tx
      .insertInto('assignments')
      .values({
        id,
        tenant_id: this.tenantId,
        project_id: v.projectId,
        user_id: v.userId,
        questionnaire_id: v.questionnaireId,
        kind: 'rule',
        name: v.name,
        filter: v.filter,
        quota: v.quota,
        active: v.active,
        created_by: v.createdBy,
      })
      .execute();
    const r = await this.tx
      .selectFrom('assignments')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return toRuleView(r);
  }

  async updateRule(projectId: string, id: string, patch: Parameters<CasesTx['updateRule']>[2]) {
    const set = {
      ...(patch.userId !== undefined ? { user_id: patch.userId } : {}),
      ...(patch.questionnaireId !== undefined ? { questionnaire_id: patch.questionnaireId } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.filter !== undefined ? { filter: patch.filter } : {}),
      ...(patch.quota !== undefined ? { quota: patch.quota } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
    };
    const found = await this.tx
      .selectFrom('assignments')
      .select('id')
      .where('id', '=', id)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    if (!found) return null;
    if (Object.keys(set).length)
      await this.tx.updateTable('assignments').set(set).where('id', '=', id).execute();
    const r = await this.tx
      .selectFrom('assignments')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return toRuleView(r);
  }

  async deleteRule(projectId: string, id: string) {
    const res = await this.tx
      .deleteFrom('assignments')
      .where('id', '=', id)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  async projectToday(projectId: string) {
    const p = await this.project(projectId);
    // The zone's offset today, computed here (SQL Server takes Windows zone names).
    const tz = p?.timezone ?? 'UTC';
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    return parts;
  }

  async goalsInForce(projectId: string, today: string, questionnaireId?: string) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['interviewer_goals']>, 'user_id' | 'frequency' | 'target'> & {
        starts_on: string;
        ends_on: string;
      }
    >`
      SELECT user_id, frequency, CONVERT(varchar(10), starts_on, 23) AS starts_on,
             CONVERT(varchar(10), ends_on, 23) AS ends_on, target
      FROM interviewer_goals
      WHERE project_id = ${projectId} AND starts_on <= ${today} AND ends_on >= ${today}
        ${
          questionnaireId
            ? ksql`AND (questionnaire_id IS NULL OR questionnaire_id = ${questionnaireId})`
            : ksql``
        }`.execute(this.tx);
    return res.rows.map((r) => ({
      userId: lowOrNull(r.user_id),
      frequency: r.frequency,
      startsOn: r.starts_on,
      endsOn: r.ends_on,
      target: r.target,
    }));
  }

  async output(projectId: string, people: string[], days: number, questionnaireId?: string) {
    const p = await this.project(projectId);
    const tz = p?.timezone ?? 'UTC';
    // Days worked: the distinct local dates of the submissions, computed in the application
    // (SQL Server's AT TIME ZONE takes Windows zone names, not the IANA ones the project uses).
    const rows = await this.tx
      .selectFrom('interviews as i')
      .innerJoin('questionnaire_versions as v', 'v.id', 'i.questionnaire_version_id')
      .select(['i.interviewer_id', 'i.disposition', 'i.status', 'i.submitted_at'])
      .where('i.project_id', '=', projectId)
      .where('i.entry_pass', '=', 1)
      .where('i.interviewer_id', 'in', people)
      .where('i.submitted_at', '>=', instant(new Date(Date.now() - days * 86_400_000)))
      .$call((qb) => (questionnaireId ? qb.where('v.questionnaire_id', '=', questionnaireId) : qb))
      .execute();
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    const per = new Map<string, { completes: number; days: Set<string> }>();
    for (const r of rows) {
      const id = low(
        must(r.interviewer_id, 'the interviewer of an interview chosen by interviewer'),
      );
      const o = per.get(id) ?? { completes: 0, days: new Set<string>() };
      if (
        r.disposition === 'COMPLETE' &&
        ['submitted', 'in_review', 'approved', 'returned'].includes(r.status)
      )
        o.completes++;
      if (r.submitted_at) o.days.add(fmt.format(r.submitted_at));
      per.set(id, o);
    }
    return [...per].map(([userId, o]) => ({ userId, completes: o.completes, days: o.days.size }));
  }

  async pendingAddresses(projectId: string, limit: number, again: boolean) {
    let q = this.tx
      .selectFrom('contacts as c')
      .innerJoin('cases as k', 'k.id', 'c.case_id')
      .select(['c.id', 'c.value'])
      .where('k.project_id', '=', projectId)
      .where('c.type', '=', 'address');
    if (!again) q = q.where('c.geocoded_at', 'is', null);
    return (await q.orderBy('c.id').top(limit).execute()).map((r) => ({
      id: low(r.id),
      value: contactSeal.open('contacts.value', this.tenantId, r.value),
    }));
  }

  async setGeocode(contactId: string, point: { lat: number; lng: number; quality: string } | null) {
    await this.tx
      .updateTable('contacts')
      .set({
        lat: point?.lat ?? null,
        lng: point?.lng ?? null,
        geocode_quality: point?.quality ?? 'not_found',
        geocoded_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', contactId)
      .execute();
  }

  async geocodeJob(projectId: string): Promise<GeocodeJobRow | null> {
    const r = await this.tx
      .selectFrom('geocode_jobs')
      .selectAll()
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return r
      ? {
          runId: low(r.run_id),
          total: r.total,
          done: r.done,
          found: r.found,
          notFound: r.not_found,
          failed: r.failed,
          error: r.error,
          startedAt: new Date(r.started_at),
          heartbeatAt: new Date(r.heartbeat_at),
          finishedAt: r.finished_at ? new Date(r.finished_at) : null,
        }
      : null;
  }

  async claimGeocodeJob(projectId: string, runId: string, total: number, staleBefore: Date) {
    const held = await ksql<{ finished_at: Date | null; heartbeat_at: Date }>`
      SELECT finished_at, heartbeat_at FROM geocode_jobs WITH (UPDLOCK, HOLDLOCK)
      WHERE tenant_id = ${this.tenantId} AND project_id = ${projectId}`.execute(this.tx);
    const row = held.rows[0];
    if (row && !row.finished_at && new Date(row.heartbeat_at) > staleBefore) return false;
    const fresh = {
      run_id: runId,
      total,
      done: 0,
      found: 0,
      not_found: 0,
      failed: 0,
      error: null,
      started_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      heartbeat_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      finished_at: null,
    };
    if (row)
      await this.tx
        .updateTable('geocode_jobs')
        .set(fresh)
        .where('tenant_id', '=', this.tenantId)
        .where('project_id', '=', projectId)
        .execute();
    else
      await this.tx
        .insertInto('geocode_jobs')
        .values({ tenant_id: this.tenantId, project_id: projectId, ...fresh })
        .execute();
    return true;
  }

  async recordGeocode(
    projectId: string,
    runId: string,
    step: { found?: number; notFound?: number; failed?: number; error?: string },
    finished = false,
  ) {
    const n = (k: 'found' | 'notFound' | 'failed') => step[k] ?? 0;
    const counted = n('found') + n('notFound') + n('failed');
    const res = await this.tx
      .updateTable('geocode_jobs')
      .set({
        done: ksql<number>`done + ${counted}`,
        found: ksql<number>`found + ${n('found')}`,
        not_found: ksql<number>`not_found + ${n('notFound')}`,
        failed: ksql<number>`failed + ${n('failed')}`,
        ...(step.error !== undefined ? { error: step.error.slice(0, 400) } : {}),
        heartbeat_at: ksql<Date>`SYSDATETIMEOFFSET()`,
        ...(finished ? { finished_at: ksql<Date>`SYSDATETIMEOFFSET()` } : {}),
      })
      .where('tenant_id', '=', this.tenantId)
      .where('project_id', '=', projectId)
      .where('run_id', '=', runId)
      .where('finished_at', 'is', null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  async mapPoints(projectId: string, ownUserId?: string) {
    let q = this.tx
      .selectFrom('contacts as c')
      .innerJoin('cases as k', 'k.id', 'c.case_id')
      .select([
        'k.id as case_id',
        'k.external_id',
        'k.status',
        'c.lat',
        'c.lng',
        'c.geocode_quality',
      ])
      .where('k.project_id', '=', projectId)
      .where('c.type', '=', 'address')
      .where('c.lat', 'is not', null);
    if (ownUserId) q = q.where('k.assigned_to', '=', ownUserId);
    return (await q.top(20_000).execute()).map((r) => ({
      caseId: low(r.case_id),
      externalId: r.external_id,
      status: r.status,
      lat: r.lat,
      lng: r.lng,
      quality: r.geocode_quality,
    }));
  }

  async contactMatches(projectId: string, pairs: [string, string][]) {
    if (!pairs.length) return [];
    const rows = await ksql<
      Pick<Selectable<MssqlSchema['contacts']>, 'type'> &
        Pick<Selectable<MssqlSchema['projects']>, 'name'> & {
          value: string;
          case_id: string;
          project_id: string;
        }
    >`
      SELECT c.type, j.value, k.id AS case_id, p.id AS project_id, p.name
      FROM contacts c
      JOIN cases k ON k.id = c.case_id
      JOIN projects p ON p.id = k.project_id
      JOIN OPENJSON(${JSON.stringify(
        pairs.map(([type, value]) => ({ type, value, hash: contactSeal.hash(value) })),
      )})
        WITH (type nvarchar(64), value nvarchar(450), hash varchar(64)) j
        ON j.type = c.type COLLATE DATABASE_DEFAULT
          AND (j.hash = c.value_hash
            OR (c.value_hash IS NULL AND j.value = c.value COLLATE DATABASE_DEFAULT))
      WHERE k.project_id <> ${projectId}`.execute(this.tx);
    // The value asked for (the stored one is sealed, and matched ignoring case).
    return rows.rows.map((r) => ({
      type: r.type,
      value: r.value,
      caseId: low(r.case_id),
      projectId: low(r.project_id),
      name: r.name,
    }));
  }

  refreshDue(projectId: string, check: 'rule' | 'all' = 'all') {
    // Before a read (`rule`), a project another request is computing is not waited for.
    return refreshDue(this.tx, projectId, undefined, { check, wait: check === 'all' });
  }

  async expiryCandidates(projectId: string, now: Date, idleBefore: Date) {
    // Unassigned cases expire too: with a deadline counted from their addition or a date, the
    // period belongs to the case, not to whoever holds it.
    const res = await ksql<Pick<Selectable<MssqlSchema['cases']>, 'id'>>`
      SELECT c.id FROM cases c WITH (UPDLOCK, ROWLOCK)
      WHERE c.project_id = ${projectId} AND c.status IN (${ksql.join([...OPEN_STATUSES])})
        AND c.due_at IS NOT NULL AND c.due_at <= ${instant(now)}
        AND c.checked_out_device IS NULL
        AND (c.call_lock_until IS NULL OR c.call_lock_until < ${instant(now)})
        AND NOT EXISTS (SELECT 1 FROM interviews iv
                        WHERE iv.case_id = c.id AND iv.status = 'in_progress'
                          AND NOT (iv.mode = 'CAWI' AND iv.updated_at < ${instant(idleBefore)}))`.execute(
      this.tx,
    );
    const caseIds = res.rows.map((r) => low(r.id));
    const abandoned: string[] = [];
    for (const ids of chunks(caseIds, CHUNK)) {
      const rows = await this.tx
        .selectFrom('interviews')
        .select('id')
        .where('case_id', 'in', ids)
        .where('status', '=', 'in_progress')
        .where('mode', '=', 'CAWI')
        .execute();
      abandoned.push(...rows.map((r) => low(r.id)));
    }
    return { caseIds, abandoned };
  }

  async expireDue(projectId: string, now: Date, finals: Map<string, string>) {
    const out: {
      id: string;
      assignedTo: string | null;
      assignedAt: Date | null;
      dueAt: Date | null;
      disposition: string | null;
    }[] = [];
    for (const part of chunks([...finals], CHUNK)) {
      const res = await ksql<
        Pick<
          Selectable<MssqlSchema['cases']>,
          'id' | 'assigned_to' | 'assigned_at' | 'due_at' | 'disposition'
        >
      >`
        UPDATE c SET status = 'finalised', disposition = j.d, closure = 'expired',
                     next_contact_at = NULL, updated_at = ${instant(now)}
        OUTPUT inserted.id, inserted.assigned_to, inserted.assigned_at, inserted.due_at,
               inserted.disposition
        FROM cases c
        JOIN OPENJSON(${decisionsJson(new Map(part))})
          WITH (id uniqueidentifier '$.id', d nvarchar(64) '$.d') j ON j.id = c.id
        WHERE c.project_id = ${projectId} AND c.status IN (${ksql.join([...OPEN_STATUSES])})
          AND c.due_at IS NOT NULL AND c.due_at <= ${instant(now)}
          AND c.checked_out_device IS NULL
          AND (c.call_lock_until IS NULL OR c.call_lock_until < ${instant(now)})
          AND NOT EXISTS (SELECT 1 FROM interviews iv
                          WHERE iv.case_id = c.id AND iv.status = 'in_progress')`.execute(this.tx);
      out.push(
        ...res.rows.map((r) => ({
          id: low(r.id),
          assignedTo: lowOrNull(r.assigned_to),
          assignedAt: r.assigned_at,
          dueAt: r.due_at,
          disposition: r.disposition,
        })),
      );
    }
    return out;
  }

  async projectIds() {
    return (await this.tx.selectFrom('projects').select('id').execute()).map((p) => low(p.id));
  }

  async piiViewsSeen(actorUserId: string, caseIds: string[]) {
    const out = new Set<string>();
    for (let i = 0; i < caseIds.length; i += CHUNK) {
      const rows = await this.tx
        .selectFrom('audit_log')
        .select('target_id')
        .where('action', '=', 'case.pii_viewed')
        .where('actor_user_id', '=', actorUserId)
        .where('target_id', 'in', caseIds.slice(i, i + CHUNK))
        .execute();
      rows.forEach((r) =>
        out.add(low(must(r.target_id, 'the target of a PII view looked up by target'))),
      );
    }
    return out;
  }

  audit(entry: AuditEntry) {
    return new AuditStore().record(this.tx, this.tenantId, entry);
  }
}

@Injectable()
export class MssqlCasesRepo implements CasesRepo {
  private readonly store = new CasesStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: CasesTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlCasesTx(tx, tenantId, this.store)),
    );
  }
}

export const CASES_REPO = Symbol('CASES_REPO');

/** A project's geocoding run as stored (`geocode_jobs`). */
export interface GeocodeJobRow {
  runId: string;
  total: number;
  done: number;
  found: number;
  notFound: number;
  failed: number;
  error: string | null;
  startedAt: Date;
  heartbeatAt: Date;
  finishedAt: Date | null;
}
