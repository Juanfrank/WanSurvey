import { toCase, type CaseFull } from '../cases/cases-views.js';
import { Injectable } from '@nestjs/common';
import { must } from '@wansurvey/schema';
import { sql as ksql, type Selectable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { contactSeal } from '../common/keys.js';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import { instant } from '../db/mssql/instant.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import {
  MssqlInterviewsTx,
  type InterviewRow,
  type InterviewsTx,
} from '../interviews/interviews-repo.js';
import { InterviewsStore } from '../interviews/interviews-store.mssql.js';
import { hasNoContact } from '../registry/registry-store.mssql.js';
import { CatiStore } from './cati-store.mssql.js';
import { idOrder } from '../db/mssql/order.js';
import { low, lowOrNull } from '../common/text.js';

/**
 * The database side of telephone interviewing, whichever engine runs (the pattern of
 * `auth/auth-repo.ts`). A transaction here is also an `InterviewsTx`.
 */
export interface AttemptRow {
  id: string;
  tenantId: string;
  projectId: string;
  caseId: string;
  interviewerId: string;
  contactId: string | null;
  numberMasked: string | null;
  startedAt: Date;
  endedAt: Date | null;
  connectedMs: number | null;
  wrapUpMs: number | null;
  outcome: string | null;
  disposition: string | null;
  callbackAt: Date | null;
  note: string | null;
  interviewId: string | null;
  /** 'CATI': a call; 'CAPI': a visit without an interview, recorded on a device. */
  mode: string;
}

export interface QueueFilter {
  projectId: string;
  questionnaireId?: string;
  userId: string;
  pool: boolean;
  maxAttempts: number;
  limit: number;
}

export interface CasePatch {
  attempts?: number;
  lastAttemptAt?: Date;
  callLockUserId?: string | null;
  callLockUntil?: Date | null;
  nextContactAt?: Date | null;
  callbackUserId?: string | null;
  queuePinUserId?: string | null;
  disposition?: string | null;
  status?: string;
  /** How the case closed without a result of its own (`attempts_exhausted`). */
  closure?: string;
  updatedAt?: Date;
}

export interface AttemptPatch {
  contactId?: string;
  numberMasked?: string;
  note?: string;
  connectedMs?: number;
  wrapUpMs?: number;
  outcome?: string;
  disposition?: string;
  callbackAt?: Date | null;
  endedAt?: Date;
  interviewId?: string;
}

export interface CatiTx extends InterviewsTx {
  /** One request at a time per caller and project. */
  lockQueue(projectId: string, userId: string): Promise<void>;
  openAttempt(projectId: string, userId: string): Promise<AttemptRow | null>;
  attemptForUpdate(id: string): Promise<AttemptRow | null>;
  caseOf(id: string): Promise<CaseFull | null>;
  /** A case of the project that can be called by phone at all. */
  callable(projectId: string, caseId: string, lock: boolean): Promise<CaseFull | null>;
  /** The best eligible candidates by the SQL order. */
  candidates(f: QueueFilter): Promise<CaseFull[]>;
  /** When each call of these cases started, by case (for the call windows tried). */
  attemptTimes(caseIds: string[]): Promise<Map<string, Date[]>>;
  /**
   * Locks one case, skipping it when another transaction holds it or when it is no longer
   * callable by phone at all (as `callable`).
   */
  lockSkipping(id: string): Promise<CaseFull | null>;
  setCallLock(caseId: string, userId: string, until: Date): Promise<void>;
  startAttempt(v: {
    projectId: string;
    caseId: string;
    interviewerId: string;
  }): Promise<AttemptRow>;
  patchCase(id: string, patch: CasePatch): Promise<void>;
  patchAttempt(id: string, patch: AttemptPatch): Promise<void>;
  /** Why an interview stopped early (from the project's list), with an optional note. */
  setExit(interviewId: string, reason: string, note: string | null): Promise<void>;
  /** The caller's next callback time in the project. */
  upcoming(projectId: string, userId: string): Promise<Date | null>;
  usableQuestionnaires(projectId: string): Promise<{ id: string; name: string }[]>;
  phones(caseId: string): Promise<{ id: string; value: string; label: string | null }[]>;
  attempts(caseId: string): Promise<
    {
      id: string;
      startedAt: Date;
      endedAt: Date | null;
      outcome: string | null;
      disposition: string | null;
      callbackAt: Date | null;
      numberMasked: string | null;
      connectedMs: number | null;
      note: string | null;
      interviewer: string | null;
    }[]
  >;
  contactOf(caseId: string, contactId: string): Promise<{ id: string; value: string } | null>;
  names(userId: string): Promise<{ name: string; firstName: string | null } | null>;
  /** The caller's recorded calls in the project since a moment (their shift so far). */
  shift(
    projectId: string,
    userId: string,
    since: Date,
  ): Promise<{ calls: number; contacts: number; completes: number; talkMs: number }>;
  /**
   * Records a visit made on a device as a finished attempt (`mode` CAPI), under the device's own
   * id, so sending it again finds it (`attemptForUpdate`).
   */
  insertVisit(v: {
    id: string;
    projectId: string;
    caseId: string;
    interviewerId: string;
    at: Date;
    outcome: string;
    disposition: string;
    appointmentAt: Date | null;
    note: string | null;
  }): Promise<void>;
  /** Ends the call of the interview with its disposition and frees the case. */
  closeCallOfInterview(interview: InterviewRow, disposition: string): Promise<void>;
  /** Releases the caller's lock on a case. */
  unlock(caseId: string, userId: string): Promise<void>;
  callbacks(
    projectId: string,
    userId: string,
    pool: boolean,
  ): Promise<
    {
      c: CaseFull;
      forUserName: string | null;
      booking: { outcome: string; note: string | null; by: string | null } | null;
      phone: boolean;
      otherMode: boolean;
    }[]
  >;
}

export interface CatiRepo {
  inTenant<T>(tenantId: string, fn: (t: CatiTx) => Promise<T>): Promise<T>;
  /** This module's view of a transaction another module opened (a submit hook). */
  extend(t: InterviewsTx): CatiTx;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

/** Outcomes on which someone answered the phone (a contact, in AAPOR terms). */
const CONTACT_OUTCOMES = ['answered', 'refusal', 'callback', 'appointment', 'do_not_contact'];

/**
 * A case (`c`) that can be called by phone at all: open, not kept for another mode, not on a
 * device, not on the no-contact list, with a valid phone and no interview under way in another
 * mode.
 */
const callableCase = () => ksql<boolean>`
  c.status IN ('fresh', 'assigned', 'in_progress')
  AND (c.mode_preference IS NULL OR c.mode_preference = 'CATI')
  AND c.checked_out_device IS NULL
  AND NOT ${hasNoContact('c', 'CATI')}
  AND EXISTS (SELECT 1 FROM contacts ct WHERE ct.case_id = c.id AND ct.type = 'phone' AND ct.valid = 1)
  AND NOT EXISTS (SELECT 1 FROM interviews iv WHERE iv.case_id = c.id
                  AND iv.status = 'in_progress' AND iv.mode <> 'CATI')`;

function toAttempt(r: Selectable<MssqlSchema['call_attempts']>): AttemptRow {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    caseId: low(r.case_id),
    interviewerId: low(r.interviewer_id),
    contactId: lowOrNull(r.contact_id),
    numberMasked: r.number_masked,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    connectedMs: r.connected_ms,
    wrapUpMs: r.wrap_up_ms,
    outcome: r.outcome,
    disposition: r.disposition,
    callbackAt: r.callback_at,
    note: r.note,
    interviewId: lowOrNull(r.interview_id),
    mode: r.mode,
  };
}

export class MssqlCatiTx extends MssqlInterviewsTx implements CatiTx {
  constructor(
    tx: MssqlTx,
    tenantId: string,
    cstore: CasesStore,
    istore: InterviewsStore,
    private readonly cati: CatiStore,
  ) {
    super(tx, tenantId, cstore, istore);
  }

  lockQueue(projectId: string, userId: string) {
    return this.cati.lockUserQueue(this.tx, projectId, userId);
  }

  async openAttempt(projectId: string, userId: string) {
    const r = await this.tx
      .selectFrom('call_attempts')
      .selectAll()
      .where('project_id', '=', projectId)
      .where('interviewer_id', '=', userId)
      .where('ended_at', 'is', null)
      .where('disposition', 'is', null)
      .orderBy('started_at', 'desc')
      .top(1)
      .executeTakeFirst();
    return r ? toAttempt(r) : null;
  }

  async attemptForUpdate(id: string) {
    const res = await ksql<Selectable<MssqlSchema['call_attempts']>>`
      SELECT * FROM call_attempts WITH (UPDLOCK, ROWLOCK) WHERE id = ${id}`.execute(this.tx);
    return res.rows[0] ? toAttempt(res.rows[0]) : null;
  }

  async caseOf(id: string) {
    const res = await ksql<Selectable<MssqlSchema['cases']>>`
      SELECT * FROM cases WHERE id = ${id}`.execute(this.tx);
    return res.rows[0] ? toCase(res.rows[0]) : null;
  }

  async callable(projectId: string, caseId: string, lock: boolean) {
    const res = await ksql<Selectable<MssqlSchema['cases']>>`
      SELECT * FROM cases c ${ksql.raw(lock ? 'WITH (UPDLOCK, ROWLOCK)' : '')}
      WHERE c.id = ${caseId} AND c.project_id = ${projectId} AND ${callableCase()}`.execute(
      this.tx,
    );
    return res.rows[0] ? toCase(res.rows[0]) : null;
  }

  async candidates(f: QueueFilter) {
    const rows = await this.cati.candidates(this.tx, f);
    return rows.map((r) => toCase(r));
  }

  async attemptTimes(caseIds: string[]) {
    const out = new Map<string, Date[]>();
    // SQL Server takes at most 2,100 parameters in a statement: the queue reads 200 cases.
    for (let k = 0; k < caseIds.length; k += 1000) {
      const rows = await this.tx
        .selectFrom('call_attempts')
        .select(['case_id', 'started_at'])
        .where('case_id', 'in', caseIds.slice(k, k + 1000))
        // The call windows are about calls: a visit at the door says nothing of them.
        .where('mode', '=', 'CATI')
        .execute();
      for (const r of rows) {
        const id = low(r.case_id);
        out.set(id, [...(out.get(id) ?? []), r.started_at]);
      }
    }
    return out;
  }

  async lockSkipping(id: string) {
    // The candidates were read before any lock: a case withdrawn, finished or downloaded to a
    // device since then is not callable any more, and is skipped like a locked one.
    const res = await ksql<Selectable<MssqlSchema['cases']>>`
      SELECT * FROM cases c WITH (UPDLOCK, READPAST, ROWLOCK)
      WHERE c.id = ${id} AND ${callableCase()}`.execute(this.tx);
    return res.rows[0] ? toCase(res.rows[0]) : null;
  }

  async setCallLock(caseId: string, userId: string, until: Date) {
    await this.tx
      .updateTable('cases')
      .set({ call_lock_user_id: userId, call_lock_until: instant(until) })
      .where('id', '=', caseId)
      .execute();
  }

  async startAttempt(v: { projectId: string; caseId: string; interviewerId: string }) {
    const id = randomUUID();
    await this.tx
      .insertInto('call_attempts')
      .values({
        id,
        tenant_id: this.tenantId,
        project_id: v.projectId,
        case_id: v.caseId,
        interviewer_id: v.interviewerId,
        contact_id: null,
        number_masked: null,
        ended_at: null,
        connected_ms: null,
        wrap_up_ms: null,
        outcome: null,
        disposition: null,
        callback_at: null,
        note: null,
        interview_id: null,
      })
      .execute();
    const r = await this.tx
      .selectFrom('call_attempts')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return toAttempt(r);
  }

  async patchCase(id: string, p: CasePatch) {
    await this.tx
      .updateTable('cases')
      .set({
        ...(p.attempts !== undefined ? { attempts: p.attempts } : {}),
        ...(p.lastAttemptAt ? { last_attempt_at: instant(p.lastAttemptAt) } : {}),
        ...(p.callLockUserId !== undefined ? { call_lock_user_id: p.callLockUserId } : {}),
        ...(p.callLockUntil !== undefined
          ? { call_lock_until: p.callLockUntil ? instant(p.callLockUntil) : null }
          : {}),
        ...(p.nextContactAt !== undefined
          ? { next_contact_at: p.nextContactAt ? instant(p.nextContactAt) : null }
          : {}),
        ...(p.callbackUserId !== undefined ? { callback_user_id: p.callbackUserId } : {}),
        ...(p.queuePinUserId !== undefined ? { queue_pin_user_id: p.queuePinUserId } : {}),
        ...(p.disposition !== undefined ? { disposition: p.disposition } : {}),
        ...(p.status ? { status: p.status } : {}),
        ...(p.closure ? { closure: p.closure } : {}),
        updated_at: p.updatedAt ? instant(p.updatedAt) : ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', id)
      .execute();
  }

  async setExit(interviewId: string, reason: string, note: string | null) {
    await this.tx
      .updateTable('interviews')
      .set({ exit_reason: reason, exit_note: note ? note.slice(0, 1000) : null })
      .where('id', '=', interviewId)
      .execute();
  }

  async patchAttempt(id: string, p: AttemptPatch) {
    await this.tx
      .updateTable('call_attempts')
      .set({
        ...(p.contactId !== undefined ? { contact_id: p.contactId } : {}),
        ...(p.numberMasked !== undefined ? { number_masked: p.numberMasked } : {}),
        ...(p.note !== undefined ? { note: p.note } : {}),
        ...(p.connectedMs !== undefined ? { connected_ms: p.connectedMs } : {}),
        ...(p.wrapUpMs !== undefined ? { wrap_up_ms: p.wrapUpMs } : {}),
        ...(p.outcome !== undefined ? { outcome: p.outcome } : {}),
        ...(p.disposition !== undefined ? { disposition: p.disposition } : {}),
        ...(p.callbackAt !== undefined
          ? { callback_at: p.callbackAt ? instant(p.callbackAt) : null }
          : {}),
        ...(p.endedAt ? { ended_at: instant(p.endedAt) } : {}),
        ...(p.interviewId !== undefined ? { interview_id: p.interviewId } : {}),
      })
      .where('id', '=', id)
      .execute();
  }

  async upcoming(projectId: string, userId: string) {
    const r = await this.tx
      .selectFrom('cases')
      .select('next_contact_at')
      .where('project_id', '=', projectId)
      .where('next_contact_at', '>', ksql<Date>`SYSDATETIMEOFFSET()`)
      .where((eb) => eb.or([eb('callback_user_id', '=', userId), eb('assigned_to', '=', userId)]))
      .where('status', 'in', ['fresh', 'assigned', 'in_progress'])
      .orderBy('next_contact_at')
      .top(1)
      .executeTakeFirst();
    return r?.next_contact_at ?? null;
  }

  async usableQuestionnaires(projectId: string) {
    const res = await ksql<Pick<Selectable<MssqlSchema['questionnaires']>, 'id' | 'name'>>`
      SELECT DISTINCT q.id, q.name FROM questionnaires q
      JOIN questionnaire_versions v ON v.questionnaire_id = q.id
      WHERE q.project_id = ${projectId} AND v.status = 'published' AND q.state = 'active'
      ORDER BY q.name`.execute(this.tx);
    return res.rows.map((r) => ({ id: low(r.id), name: r.name }));
  }

  async phones(caseId: string) {
    const rows = await this.tx
      .selectFrom('contacts')
      .select(['id', 'value', 'label'])
      .where('case_id', '=', caseId)
      .where('type', '=', 'phone')
      .where('valid', '=', true)
      .orderBy('created_at')
      .orderBy(idOrder)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      value: contactSeal.open('contacts.value', this.tenantId, r.value),
      label: r.label,
    }));
  }

  async attempts(caseId: string) {
    const rows = await this.tx
      .selectFrom('call_attempts as a')
      .leftJoin('users as u', 'u.id', 'a.interviewer_id')
      .select([
        'a.id',
        'a.started_at',
        'a.ended_at',
        'a.outcome',
        'a.disposition',
        'a.callback_at',
        'a.number_masked',
        'a.connected_ms',
        'a.note',
        'u.name as interviewer',
      ])
      .where('a.case_id', '=', caseId)
      .where('a.mode', '=', 'CATI')
      .orderBy('a.started_at', 'desc')
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      startedAt: r.started_at,
      endedAt: r.ended_at,
      outcome: r.outcome,
      disposition: r.disposition,
      callbackAt: r.callback_at,
      numberMasked: r.number_masked,
      connectedMs: r.connected_ms,
      note: r.note,
      interviewer: r.interviewer,
    }));
  }

  async contactOf(caseId: string, contactId: string) {
    const c = await this.tx
      .selectFrom('contacts')
      .select(['id', 'value'])
      .where('id', '=', contactId)
      .where('case_id', '=', caseId)
      .executeTakeFirst();
    return c
      ? { id: low(c.id), value: contactSeal.open('contacts.value', this.tenantId, c.value) }
      : null;
  }

  async names(userId: string) {
    const u = await this.tx
      .selectFrom('users')
      .select(['name', 'first_name'])
      .where('id', '=', userId)
      .executeTakeFirst();
    return u ? { name: u.name, firstName: u.first_name } : null;
  }

  async shift(projectId: string, userId: string, since: Date) {
    const from = instant(since);
    // Calls and contacts by when they started; completes by when the interview closed the call;
    // time on the phone from the start of each call to its end (the interview included).
    const [r] =
      // Each SUM is NULL when no call matches; talk_ms is a bigint (DATEDIFF_BIG), a string.
      (
        await ksql<{
          calls: number | null;
          contacts: number | null;
          completes: number | null;
          talk_ms: string | null;
        }>`
      SELECT
        SUM(CASE WHEN started_at >= ${from} THEN 1 ELSE 0 END) AS calls,
        SUM(CASE WHEN started_at >= ${from} AND outcome IN (${ksql.join(CONTACT_OUTCOMES.map((o) => ksql`${o}`))}) THEN 1 ELSE 0 END) AS contacts,
        SUM(CASE WHEN disposition = 'COMPLETE' AND ended_at >= ${from} THEN 1 ELSE 0 END) AS completes,
        SUM(CASE WHEN started_at >= ${from} AND ended_at IS NOT NULL
          THEN DATEDIFF_BIG(millisecond, started_at, ended_at) ELSE 0 END) AS talk_ms
      FROM call_attempts
      WHERE project_id = ${projectId} AND interviewer_id = ${userId} AND outcome IS NOT NULL
        AND mode = 'CATI' AND (started_at >= ${from} OR ended_at >= ${from})`.execute(this.tx)
      ).rows;
    return {
      calls: Number(r?.calls ?? 0),
      contacts: Number(r?.contacts ?? 0),
      completes: Number(r?.completes ?? 0),
      talkMs: Number(r?.talk_ms ?? 0),
    };
  }

  async insertVisit(v: {
    id: string;
    projectId: string;
    caseId: string;
    interviewerId: string;
    at: Date;
    outcome: string;
    disposition: string;
    appointmentAt: Date | null;
    note: string | null;
  }) {
    await this.tx
      .insertInto('call_attempts')
      .values({
        id: v.id,
        tenant_id: this.tenantId,
        project_id: v.projectId,
        case_id: v.caseId,
        interviewer_id: v.interviewerId,
        contact_id: null,
        number_masked: null,
        started_at: instant(v.at),
        ended_at: instant(v.at),
        connected_ms: null,
        wrap_up_ms: null,
        outcome: v.outcome,
        disposition: v.disposition,
        callback_at: v.appointmentAt ? instant(v.appointmentAt) : null,
        note: v.note,
        interview_id: null,
        mode: 'CAPI',
      })
      .execute();
  }

  async closeCallOfInterview(row: InterviewRow, disposition: string) {
    await ksql`
      UPDATE call_attempts SET disposition = ${disposition}, ended_at = SYSDATETIMEOFFSET()
      WHERE interview_id = ${row.id} AND disposition IS NULL`.execute(this.tx);
    await this.tx
      .updateTable('cases')
      .set({
        call_lock_user_id: null,
        call_lock_until: null,
        next_contact_at: null,
        callback_user_id: null,
      })
      .where('id', '=', must(row.caseId, 'the case of a telephone interview'))
      .execute();
  }

  async unlock(caseId: string, userId: string) {
    await this.tx
      .updateTable('cases')
      .set({ call_lock_user_id: null, call_lock_until: null })
      .where('id', '=', caseId)
      .where('call_lock_user_id', '=', userId)
      .execute();
  }

  async callbacks(projectId: string, userId: string, pool: boolean) {
    const res = await ksql<
      Selectable<MssqlSchema['cases']> & {
        for_user_name: string | null;
        // The last booking's: NULL without one (and its interviewer's name, without a user).
        b_outcome: string | null;
        b_note: string | null;
        b_by: string | null;
        // CASE ... THEN 1 ELSE 0: an int.
        has_phone: number;
        other_mode: number;
      }
    >`
      SELECT TOP (200) c.*,
        (SELECT u.name FROM users u WHERE u.id = c.callback_user_id) AS for_user_name,
        (SELECT TOP (1) a.outcome FROM call_attempts a
          WHERE a.case_id = c.id AND a.callback_at IS NOT NULL AND a.mode = 'CATI' ORDER BY a.ended_at DESC) AS b_outcome,
        (SELECT TOP (1) a.note FROM call_attempts a
          WHERE a.case_id = c.id AND a.callback_at IS NOT NULL AND a.mode = 'CATI' ORDER BY a.ended_at DESC) AS b_note,
        (SELECT TOP (1) u.name FROM call_attempts a LEFT JOIN users u ON u.id = a.interviewer_id
          WHERE a.case_id = c.id AND a.callback_at IS NOT NULL AND a.mode = 'CATI' ORDER BY a.ended_at DESC) AS b_by,
        CASE WHEN EXISTS (SELECT 1 FROM contacts ct WHERE ct.case_id = c.id AND ct.type = 'phone' AND ct.valid = 1) THEN 1 ELSE 0 END AS has_phone,
        CASE WHEN EXISTS (SELECT 1 FROM interviews iv WHERE iv.case_id = c.id AND iv.status = 'in_progress' AND iv.mode <> 'CATI') THEN 1 ELSE 0 END AS other_mode
      FROM cases c
      WHERE c.project_id = ${projectId} AND c.disposition = 'CALLBACK'
        AND c.status IN ('fresh', 'assigned', 'in_progress')
        AND (c.callback_user_id = ${userId}
          OR (c.callback_user_id IS NULL AND ${
            pool
              ? ksql`(c.assigned_to = ${userId} OR c.assigned_to IS NULL)`
              : ksql`c.assigned_to = ${userId}`
          }))
      ORDER BY c.next_contact_at`.execute(this.tx);
    return res.rows.map((r) => ({
      c: toCase(r),
      forUserName: r.for_user_name,
      booking: r.b_outcome
        ? {
            outcome: r.b_outcome,
            note: r.b_note,
            by: r.b_by,
          }
        : null,
      phone: !!r.has_phone,
      otherMode: !!r.other_mode,
    }));
  }
}

@Injectable()
export class MssqlCatiRepo implements CatiRepo {
  private readonly cstore = new CasesStore();
  private readonly istore = new InterviewsStore();
  private readonly cati = new CatiStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: CatiTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlCatiTx(tx, tenantId, this.cstore, this.istore, this.cati)),
    );
  }

  extend(t: InterviewsTx): CatiTx {
    const h = t.handle();
    return new MssqlCatiTx(h.tx, h.tenantId, this.cstore, this.istore, this.cati);
  }
}

export const CATI_REPO = Symbol('CATI_REPO');
