import { Injectable } from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { must } from '@wansurvey/schema';
import { sql as ksql, type Selectable } from 'kysely';
import { MssqlCasesTx, type CasesTx } from '../cases/cases-repo.js';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import { instant } from '../db/mssql/instant.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { InterviewsStore } from './interviews-store.mssql.js';
import { readJson } from '../db/mssql/json.js';

/**
 * The database side of the interview runtime (the pattern of `auth/auth-repo.ts`). A transaction
 * here is also a `CasesTx`.
 */
export interface InterviewRow {
  id: string;
  tenantId: string;
  projectId: string;
  caseId: string | null;
  questionnaireVersionId: string;
  mode: string;
  interviewerId: string | null;
  status: string;
  disposition: string | null;
  language: string;
  context: unknown;
  state: unknown;
  answers: unknown;
  stateVersion: number;
  stateDevice: string | null;
  position: string | null;
  deviceId: string;
  startedAt: Date;
  endedAt: Date | null;
  entryPass: number;
  activeMs: number;
  totalMs: number;
  flags: unknown;
  sampled: boolean;
  submittedAt: Date | null;
  submissions: number;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  updatedAt: Date;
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
  checkedOutBy: string | null;
  checkedOutAt: Date | null;
  frameUnitId: string | null;
  selectionRole: string | null;
  substituteFor: string | null;
  inclusionProb: number | null;
  baseWeight: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AnswerEventRow {
  deviceId: string;
  seq: number;
  variable: string;
  oldValue: unknown;
  newValue: unknown;
  at: Date;
  byUserId: string | null;
  source: string;
  reason: string | null;
}

export interface ParadataRow {
  deviceId: string;
  seq: number;
  type: string;
  at: Date;
  monotonicMs: number | null;
  payload: unknown;
}

export interface FinishSync {
  id: string;
  device: string;
  seq: number;
  touch: boolean;
  hasState: boolean;
  state: Record<string, unknown> | null;
  position: string | null;
  active: number | null;
  total: number | null;
}

/** The open transaction, to build another module's view of it. */
export interface TxHandle {
  tx: MssqlTx;
  tenantId: string;
}

export interface InterviewsTx extends CasesTx {
  handle(): TxHandle;

  // Cases
  lockCase(projectId: string, id: string): Promise<CaseFull | null>;
  lockCases(projectId: string, ids: string[]): Promise<CaseFull[]>;
  lockCaseById(id: string): Promise<CaseFull | null>;
  setCaseInProgress(id: string): Promise<void>;
  finaliseCase(id: string, disposition: string): Promise<void>;
  setCheckout(id: string, v: { device: string; by: string; at: Date } | null): Promise<void>;
  checkIn(projectId: string, ids: string[], deviceId: string, userId: string): Promise<string[]>;
  /** Notes that a person's device has just synchronised with a project (169). */
  noteDeviceSync(projectId: string, userId: string, deviceId: string): Promise<void>;
  /**
   * Per interviewer: cases on a device, devices that hold them, and when they last synchronised
   * with the project (for someone holding cases, the device holding cases that synchronised the
   * longest time ago); those holding cases or synchronised lately.
   */
  devicesOverview(
    projectId: string,
    sinceDays: number,
  ): Promise<
    {
      userId: string;
      name: string;
      cases: number;
      devices: number;
      checkedOutAt: Date | null;
      lastSync: Date | null;
    }[]
  >;
  /**
   * Each device seen in a project (holding its cases, or synchronised with it lately), with its
   * person, its cases there, its last synchronisation and whether it was marked lost (M10).
   */
  projectDevices(
    projectId: string,
    sinceDays: number,
  ): Promise<
    {
      userId: string;
      deviceId: string;
      cases: number;
      lastSync: Date | null;
      revokedAt: Date | null;
    }[]
  >;
  /** When a device was marked lost or revoked (M10); null: it was not. */
  deviceRevokedAt(deviceId: string): Promise<Date | null>;
  /** Marks a person's device as revoked; false when it already was. */
  revokeDevice(deviceId: string, userId: string, by: string): Promise<boolean>;
  /** Frees every case held by a device, in every project: they leave it with its data. */
  releaseDevice(deviceId: string): Promise<{ id: string; projectId: string; by: string | null }[]>;
  /** Notes that a revoked device has deleted its data; false when not revoked, or noted already. */
  noteDeviceWiped(deviceId: string): Promise<boolean>;
  caseBrief(
    projectId: string,
    id: string,
  ): Promise<{ id: string; assignedTo: string | null } | null>;

  // Interviews
  openInterview(caseId: string): Promise<InterviewRow | null>;
  interview(id: string, lock?: boolean): Promise<InterviewRow | null>;
  takeOver(
    id: string,
    v: { deviceId: string; interviewerId?: string; now: Date },
  ): Promise<InterviewRow>;
  insertInterview(
    v: Pick<
      InterviewRow,
      | 'id'
      | 'projectId'
      | 'caseId'
      | 'questionnaireVersionId'
      | 'mode'
      | 'interviewerId'
      | 'language'
      | 'context'
      | 'deviceId'
    > & { entryPass?: number; startedAt?: Date },
  ): Promise<InterviewRow>;
  ensureDevice(interviewId: string, deviceId: string): Promise<void>;
  deviceSeq(interviewId: string, deviceId: string): Promise<number | undefined>;
  touchDevice(interviewId: string, deviceId: string): Promise<number>;
  insertAnswerEvents(
    interviewId: string,
    deviceId: string,
    rows: {
      seq: number;
      variable: string;
      oldValue: unknown;
      newValue: unknown;
      at: Date;
      byUserId: string | null;
      source: string;
      reason: string | null;
    }[],
  ): Promise<void>;
  insertParadata(
    interviewId: string,
    deviceId: string,
    rows: {
      seq: number;
      type: string;
      at: Date;
      monotonicMs: number | null;
      payload: unknown;
    }[],
  ): Promise<void>;
  finishSync(v: FinishSync): Promise<void>;
  markSubmitted(
    id: string,
    v: {
      extra: Partial<Pick<InterviewRow, 'flags' | 'sampled'>>;
      disposition: string;
      endedAt: Date | null;
      submissions: number;
    },
  ): Promise<InterviewRow>;

  // Versions
  latestPublished(
    projectId: string,
    qid: string,
  ): Promise<{ id: string; version: number; state: string } | null>;
  compiledRaw(versionId: string): Promise<CompiledQuestionnaire | null>;
  versionBrief(versionId: string): Promise<{ version: number; questionnaireId: string } | null>;
  versionRow(versionId: string): Promise<{ id: string; version: number; compiled: unknown } | null>;
  /** A published version of a questionnaire of the project, with the questionnaire's state. */
  publishedVersion(
    projectId: string,
    versionId: string,
  ): Promise<{
    id: string;
    version: number;
    compiled: unknown;
    questionnaireId: string;
    state: string;
  } | null>;
  /** Questionnaires with a published version, active ones, with the modes of their latest. */
  questionnairesWithModes(
    projectId: string,
  ): Promise<{ id: string; name: string; modes: string[] | null }[]>;

  userName(id: string): Promise<string | null>;
  projectName(projectId: string): Promise<string | null>;
  /** The latest note written during the interview (176): shown when it is taken up again. */
  lastNote(interviewId: string): Promise<{ key: string; text: string; at: Date } | null>;

  // History of a case
  caseInterviews(caseId: string): Promise<
    {
      id: string;
      status: string;
      mode: string;
      disposition: string | null;
      language: string;
      startedAt: Date;
      endedAt: Date | null;
      activeMs: number;
      interviewer: string | null;
      version: number;
      compiled: unknown;
    }[]
  >;
  answerEventsOf(ids: string[]): Promise<
    {
      interviewId: string;
      variable: string;
      oldValue: unknown;
      newValue: unknown;
      at: Date;
      source: string;
      reason: string | null;
      by: string | null;
      seq: number;
    }[]
  >;
}

export interface InterviewsRepo {
  inTenant<T>(tenantId: string, fn: (t: InterviewsTx) => Promise<T>): Promise<T>;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

const low = (s: string) => s.toLowerCase();
const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());

export function toCase(r: Selectable<MssqlSchema['cases']>): CaseFull {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    questionnaireId: lowOrNull(r.questionnaire_id),
    externalId: r.external_id,
    sample: readJson(r.sample),
    samplePii: r.sample_pii,
    samplePiiIndex: r.sample_pii_index ? readJson<string[]>(r.sample_pii_index) : null,
    anonymisedAt: r.anonymised_at,
    status: r.status,
    disposition: r.disposition,
    priority: r.priority,
    modePreference: r.mode_preference,
    assignedTo: lowOrNull(r.assigned_to),
    assignedAt: r.assigned_at,
    importId: lowOrNull(r.import_id),
    attempts: r.attempts,
    lastAttemptAt: r.last_attempt_at,
    nextContactAt: r.next_contact_at,
    callbackUserId: lowOrNull(r.callback_user_id),
    queuePinUserId: lowOrNull(r.queue_pin_user_id),
    callLockUserId: lowOrNull(r.call_lock_user_id),
    callLockUntil: r.call_lock_until,
    checkedOutDevice: r.checked_out_device,
    checkedOutBy: lowOrNull(r.checked_out_by),
    checkedOutAt: r.checked_out_at,
    frameUnitId: lowOrNull(r.frame_unit_id),
    selectionRole: r.selection_role,
    substituteFor: lowOrNull(r.substitute_for),
    inclusionProb: r.inclusion_prob,
    baseWeight: r.base_weight,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toInterview(r: Record<string, unknown>): InterviewRow {
  const g = (k: string) => r[k] as never;
  const id = (k: string) => lowOrNull((r[k] as string | null) ?? null);
  return {
    id: low(r.id as string),
    tenantId: low(r.tenant_id as string),
    projectId: low(r.project_id as string),
    caseId: id('case_id'),
    questionnaireVersionId: low(r.questionnaire_version_id as string),
    mode: g('mode'),
    interviewerId: id('interviewer_id'),
    status: g('status'),
    disposition: g('disposition'),
    language: g('language'),
    context: readJson(r.context as string),
    state: readJson(r.state as string),
    answers: readJson(r.answers as string),
    stateVersion: g('state_version'),
    stateDevice: g('state_device'),
    position: g('position'),
    deviceId: g('device_id'),
    startedAt: g('started_at'),
    endedAt: g('ended_at'),
    entryPass: g('entry_pass'),
    activeMs: g('active_ms'),
    totalMs: g('total_ms'),
    flags: readJson(r.flags as string),
    sampled: !!r.sampled,
    submittedAt: g('submitted_at'),
    submissions: g('submissions'),
    reviewedBy: id('reviewed_by'),
    reviewedAt: g('reviewed_at'),
    updatedAt: g('updated_at'),
  };
}

export class MssqlInterviewsTx extends MssqlCasesTx implements InterviewsTx {
  constructor(
    private readonly itx: MssqlTx,
    private readonly tenant: string,
    cstore: CasesStore,
    private readonly istore: InterviewsStore,
  ) {
    super(itx, tenant, cstore);
  }

  handle(): TxHandle {
    return { tx: this.itx, tenantId: this.tenant };
  }

  async lockCase(projectId: string, id: string) {
    const res = await ksql<Selectable<MssqlSchema['cases']>>`
      SELECT * FROM cases WITH (UPDLOCK, ROWLOCK) WHERE id = ${id} AND project_id = ${projectId}`.execute(
      this.itx,
    );
    return res.rows[0] ? toCase(res.rows[0]) : null;
  }

  async lockCases(projectId: string, ids: string[]) {
    if (!ids.length) return [];
    const res = await ksql<Selectable<MssqlSchema['cases']>>`
      SELECT * FROM cases WITH (UPDLOCK, ROWLOCK)
      WHERE project_id = ${projectId}
        AND id IN (SELECT CAST(j.[value] AS uniqueidentifier) FROM OPENJSON(${JSON.stringify(ids)}) j)
      ORDER BY id`.execute(this.itx);
    return res.rows.map(toCase);
  }

  async lockCaseById(id: string) {
    const res = await ksql<Selectable<MssqlSchema['cases']>>`
      SELECT * FROM cases WITH (UPDLOCK, ROWLOCK) WHERE id = ${id}`.execute(this.itx);
    return res.rows[0] ? toCase(res.rows[0]) : null;
  }

  async setCaseInProgress(id: string) {
    await this.itx
      .updateTable('cases')
      .set({ status: 'in_progress', updated_at: ksql<Date>`SYSDATETIMEOFFSET()` })
      .where('id', '=', id)
      .execute();
  }

  async finaliseCase(id: string, disposition: string) {
    await this.itx
      .updateTable('cases')
      .set({ status: 'finalised', disposition, updated_at: ksql<Date>`SYSDATETIMEOFFSET()` })
      .where('id', '=', id)
      .execute();
  }

  async setCheckout(id: string, v: { device: string; by: string; at: Date } | null) {
    await this.itx
      .updateTable('cases')
      .set(
        v
          ? {
              checked_out_device: v.device,
              checked_out_by: v.by,
              checked_out_at: instant(v.at),
            }
          : { checked_out_device: null, checked_out_by: null, checked_out_at: null },
      )
      .where('id', '=', id)
      .execute();
  }

  async checkIn(projectId: string, ids: string[], deviceId: string, userId: string) {
    const res = await ksql<Pick<Selectable<MssqlSchema['cases']>, 'id'>>`
      UPDATE cases SET checked_out_device = NULL, checked_out_by = NULL, checked_out_at = NULL
      OUTPUT inserted.id
      WHERE project_id = ${projectId}
        AND id IN (SELECT CAST(j.[value] AS uniqueidentifier) FROM OPENJSON(${JSON.stringify(ids)}) j)
        AND checked_out_device = ${deviceId} AND checked_out_by = ${userId}`.execute(this.itx);
    return res.rows.map((r) => low(r.id));
  }

  async noteDeviceSync(projectId: string, userId: string, deviceId: string) {
    await ksql`
      UPDATE device_syncs SET synced_at = SYSDATETIMEOFFSET()
      WHERE project_id = ${projectId} AND user_id = ${userId} AND device_id = ${deviceId};
      IF @@ROWCOUNT = 0
      BEGIN TRY
        INSERT INTO device_syncs (tenant_id, project_id, user_id, device_id)
        VALUES (${this.tenant}, ${projectId}, ${userId}, ${deviceId});
      END TRY
      BEGIN CATCH
        -- The same device at the same moment in another request: its row is there now.
        IF ERROR_NUMBER() NOT IN (2601, 2627) THROW;
      END CATCH;`.execute(this.itx);
  }

  async devicesOverview(projectId: string, sinceDays: number) {
    const res = await ksql<{
      user_id: string;
      name: string;
      cases: number;
      devices: number;
      checked_out_at: Date | null;
      last_sync: Date | null;
    }>`
      WITH by_device AS (
        SELECT checked_out_by AS user_id, checked_out_device AS device_id, COUNT(*) AS cases,
          MIN(checked_out_at) AS checked_out_at
        FROM cases
        WHERE project_id = ${projectId} AND checked_out_device IS NOT NULL
          AND checked_out_by IS NOT NULL
        GROUP BY checked_out_by, checked_out_device
      ), held AS (
        -- A person with cases on two devices is as late as the device that synchronised last
        -- the longest time ago (a download counts as a synchronisation).
        SELECT b.user_id, SUM(b.cases) AS cases, COUNT(*) AS devices,
          MIN(b.checked_out_at) AS checked_out_at,
          MIN(COALESCE(d.synced_at, b.checked_out_at)) AS last_sync
        FROM by_device b
        LEFT JOIN device_syncs d ON d.project_id = ${projectId} AND d.user_id = b.user_id
          AND d.device_id = b.device_id
        GROUP BY b.user_id
      ), synced AS (
        SELECT user_id, MAX(synced_at) AS last_sync FROM device_syncs
        WHERE project_id = ${projectId}
        GROUP BY user_id
      )
      SELECT u.id AS user_id, u.name, COALESCE(h.cases, 0) AS cases, COALESCE(h.devices, 0) AS devices,
        h.checked_out_at, COALESCE(h.last_sync, s.last_sync) AS last_sync
      FROM users u
      LEFT JOIN held h ON h.user_id = u.id
      LEFT JOIN synced s ON s.user_id = u.id
      WHERE h.user_id IS NOT NULL
        OR s.last_sync > DATEADD(day, ${-sinceDays}, SYSDATETIMEOFFSET())
      ORDER BY CASE WHEN h.user_id IS NULL THEN 1 ELSE 0 END,
        COALESCE(h.last_sync, s.last_sync), u.name`.execute(this.itx);
    return res.rows.map((r) => ({
      userId: low(r.user_id),
      name: r.name,
      cases: Number(r.cases),
      devices: Number(r.devices),
      checkedOutAt: r.checked_out_at,
      lastSync: r.last_sync,
    }));
  }

  async projectDevices(projectId: string, sinceDays: number) {
    const res = await ksql<{
      user_id: string;
      device_id: string;
      cases: number;
      last_sync: Date | null;
      revoked_at: Date | null;
    }>`
      WITH held AS (
        SELECT checked_out_by AS user_id, checked_out_device AS device_id, COUNT(*) AS cases,
          MIN(checked_out_at) AS checked_out_at
        FROM cases
        WHERE project_id = ${projectId} AND checked_out_device IS NOT NULL
          AND checked_out_by IS NOT NULL
        GROUP BY checked_out_by, checked_out_device
      ), seen AS (
        SELECT user_id, device_id FROM held
        UNION
        SELECT user_id, device_id FROM device_syncs
        WHERE project_id = ${projectId}
          AND synced_at > DATEADD(day, ${-sinceDays}, SYSDATETIMEOFFSET())
      )
      SELECT s.user_id, s.device_id, COALESCE(h.cases, 0) AS cases,
        COALESCE(d.synced_at, h.checked_out_at) AS last_sync, r.revoked_at
      FROM seen s
      LEFT JOIN held h ON h.user_id = s.user_id AND h.device_id = s.device_id
      LEFT JOIN device_syncs d ON d.project_id = ${projectId} AND d.user_id = s.user_id
        AND d.device_id = s.device_id
      LEFT JOIN device_revocations r ON r.device_id = s.device_id
      ORDER BY s.user_id, COALESCE(d.synced_at, h.checked_out_at) DESC`.execute(this.itx);
    return res.rows.map((r) => ({
      userId: low(r.user_id),
      deviceId: r.device_id,
      cases: Number(r.cases),
      lastSync: r.last_sync,
      revokedAt: r.revoked_at,
    }));
  }

  async deviceRevokedAt(deviceId: string) {
    const r = await this.itx
      .selectFrom('device_revocations')
      .select('revoked_at')
      .where('device_id', '=', deviceId)
      .executeTakeFirst();
    return r ? new Date(r.revoked_at) : null;
  }

  async revokeDevice(deviceId: string, userId: string, by: string) {
    const res = await ksql<Pick<Selectable<MssqlSchema['device_revocations']>, 'device_id'>>`
      INSERT INTO device_revocations (tenant_id, device_id, user_id, revoked_by)
      OUTPUT inserted.device_id
      SELECT ${this.tenant}, ${deviceId}, ${userId}, ${by}
      WHERE NOT EXISTS (SELECT 1 FROM device_revocations WITH (UPDLOCK, HOLDLOCK)
        WHERE device_id = ${deviceId})`.execute(this.itx);
    return res.rows.length > 0;
  }

  async releaseDevice(deviceId: string) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['cases']>, 'id' | 'project_id'> & {
        by: Selectable<MssqlSchema['cases']>['checked_out_by'];
      }
    >`
      UPDATE cases SET checked_out_device = NULL, checked_out_by = NULL, checked_out_at = NULL
      OUTPUT inserted.id, inserted.project_id, deleted.checked_out_by AS [by]
      WHERE checked_out_device = ${deviceId}`.execute(this.itx);
    return res.rows.map((r) => ({
      id: low(r.id),
      projectId: low(r.project_id),
      by: lowOrNull(r.by),
    }));
  }

  async noteDeviceWiped(deviceId: string) {
    const res = await this.itx
      .updateTable('device_revocations')
      .set({ wiped_at: new Date() })
      .where('device_id', '=', deviceId)
      .where('wiped_at', 'is', null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  async caseBrief(projectId: string, id: string) {
    const c = await this.itx
      .selectFrom('cases')
      .select(['id', 'assigned_to'])
      .where('id', '=', id)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return c ? { id: low(c.id), assignedTo: lowOrNull(c.assigned_to) } : null;
  }

  async openInterview(caseId: string) {
    const r = await this.istore.openForCase(this.itx, caseId);
    return r ? this.fresh(r.id) : null;
  }

  /** The row as the module's views take it. */
  private async fresh(id: string) {
    const r = await this.itx
      .selectFrom('interviews')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return r ? toInterview(r) : null;
  }

  async interview(id: string, lock = false) {
    if (lock) await this.istore.lock(this.itx, id);
    return this.fresh(id);
  }

  async takeOver(id: string, v: { deviceId: string; interviewerId?: string; now: Date }) {
    await this.itx
      .updateTable('interviews')
      .set({
        device_id: v.deviceId,
        ...(v.interviewerId ? { interviewer_id: v.interviewerId } : {}),
        updated_at: instant(v.now),
      })
      .where('id', '=', id)
      .execute();
    return must(await this.fresh(id), 'the interview just taken over');
  }

  async insertInterview(v: Parameters<InterviewsTx['insertInterview']>[0]) {
    await this.itx
      .insertInto('interviews')
      .values({
        id: v.id,
        tenant_id: this.tenant,
        project_id: v.projectId,
        case_id: v.caseId,
        questionnaire_version_id: v.questionnaireVersionId,
        mode: v.mode,
        interviewer_id: v.interviewerId,
        language: v.language,
        context: JSON.stringify(v.context),
        device_id: v.deviceId,
        entry_pass: v.entryPass ?? 1,
        state: '{}',
        answers: '{}',
        flags: '{}',
        ended_at: null,
        submitted_at: null,
        reviewed_by: null,
        reviewed_at: null,
        disposition: null,
        position: null,
        state_device: null,
        ...(v.startedAt ? { started_at: instant(v.startedAt) } : {}),
      })
      .execute();
    return must(await this.fresh(v.id), 'the interview just inserted');
  }

  async ensureDevice(interviewId: string, deviceId: string) {
    await this.istore.touchDevice(this.itx, { tenantId: this.tenant, interviewId, deviceId });
  }

  deviceSeq(interviewId: string, deviceId: string) {
    return this.istore.deviceSeq(this.itx, interviewId, deviceId);
  }

  touchDevice(interviewId: string, deviceId: string) {
    return this.istore.touchDevice(this.itx, { tenantId: this.tenant, interviewId, deviceId });
  }

  insertAnswerEvents(
    interviewId: string,
    deviceId: string,
    rows: Parameters<InterviewsTx['insertAnswerEvents']>[2],
  ) {
    return this.istore.appendAnswers(this.itx, {
      tenantId: this.tenant,
      interviewId,
      deviceId,
      ops: rows.map((o) => ({
        seq: o.seq,
        variable: o.variable,
        oldValue: o.oldValue,
        newValue: o.newValue,
        at: o.at.toISOString(),
        byUserId: o.byUserId,
        source: o.source,
        reason: o.reason,
      })),
    });
  }

  insertParadata(
    interviewId: string,
    deviceId: string,
    rows: Parameters<InterviewsTx['insertParadata']>[2],
  ) {
    return this.istore.appendParadata(this.itx, {
      tenantId: this.tenant,
      interviewId,
      deviceId,
      ops: rows.map((o) => ({
        seq: o.seq,
        type: o.type,
        at: o.at.toISOString(),
        monotonicMs: o.monotonicMs,
        payload: o.payload,
      })),
    });
  }

  finishSync(v: FinishSync) {
    return this.istore.finishSync(this.itx, {
      id: v.id,
      device: v.device,
      seq: v.seq,
      touch: v.touch,
      hasState: v.hasState,
      state: v.state,
      position: v.position,
      activeMs: v.active,
      totalMs: v.total,
    });
  }

  async markSubmitted(id: string, v: Parameters<InterviewsTx['markSubmitted']>[1]) {
    await this.istore.markSubmitted(this.itx, id, {
      disposition: v.disposition,
      flags: v.extra.flags as Record<string, unknown> | undefined,
      sampled: v.extra.sampled,
    });
    return must(await this.fresh(id), 'the interview just submitted');
  }

  async latestPublished(projectId: string, qid: string) {
    const r = await this.itx
      .selectFrom('questionnaire_versions as v')
      .innerJoin('questionnaires as q', 'q.id', 'v.questionnaire_id')
      .select(['v.id', 'v.version', 'q.state'])
      .where('q.id', '=', qid)
      .where('q.project_id', '=', projectId)
      .where('v.status', '=', 'published')
      .orderBy('v.version', 'desc')
      .top(1)
      .executeTakeFirst();
    return r ? { id: low(r.id), version: r.version, state: r.state } : null;
  }

  async compiledRaw(versionId: string) {
    const r = await this.itx
      .selectFrom('questionnaire_versions')
      .select('compiled')
      .where('id', '=', versionId)
      .executeTakeFirst();
    return r ? readJson<CompiledQuestionnaire>(r.compiled) : null;
  }

  async versionBrief(versionId: string) {
    const r = await this.itx
      .selectFrom('questionnaire_versions')
      .select(['version', 'questionnaire_id'])
      .where('id', '=', versionId)
      .executeTakeFirst();
    return r ? { version: r.version, questionnaireId: low(r.questionnaire_id) } : null;
  }

  async versionRow(versionId: string) {
    const r = await this.itx
      .selectFrom('questionnaire_versions')
      .select(['id', 'version', 'compiled'])
      .where('id', '=', versionId)
      .executeTakeFirst();
    return r ? { id: low(r.id), version: r.version, compiled: readJson(r.compiled) } : null;
  }

  async publishedVersion(projectId: string, versionId: string) {
    const r = await this.itx
      .selectFrom('questionnaire_versions as v')
      .innerJoin('questionnaires as q', 'q.id', 'v.questionnaire_id')
      .select(['v.id', 'v.version', 'v.compiled', 'q.id as qid', 'q.state'])
      .where('v.id', '=', versionId)
      .where('q.project_id', '=', projectId)
      .where('v.status', '=', 'published')
      .executeTakeFirst();
    return r
      ? {
          id: low(r.id),
          version: r.version,
          compiled: readJson(r.compiled),
          questionnaireId: low(r.qid),
          state: r.state,
        }
      : null;
  }

  async questionnairesWithModes(projectId: string) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['questionnaires']>, 'id' | 'name'> & {
        // JSON_QUERY: NULL when the compiled questionnaire names no modes.
        modes: string | null;
      }
    >`
      SELECT id, name, modes FROM (
        SELECT q.id, q.name,
          JSON_QUERY(v.compiled, '$.questionnaire.modes') AS modes,
          ROW_NUMBER() OVER (PARTITION BY q.id ORDER BY v.version DESC) AS rn
        FROM questionnaires q
        JOIN questionnaire_versions v ON v.questionnaire_id = q.id
        WHERE q.project_id = ${projectId} AND v.status = 'published' AND q.state = 'active'
      ) t WHERE rn = 1 ORDER BY id`.execute(this.itx);
    return res.rows.map((r) => ({
      id: low(r.id),
      name: r.name,
      modes: readJson<string[] | null>(r.modes),
    }));
  }

  async userName(id: string) {
    const u = await this.itx
      .selectFrom('users')
      .select('name')
      .where('id', '=', id)
      .executeTakeFirst();
    return u?.name ?? null;
  }

  async lastNote(interviewId: string) {
    const row = await this.itx
      .selectFrom('interview_paradata')
      .select(['payload', 'at'])
      .where('interview_id', '=', interviewId)
      .where('type', '=', 'note_added')
      .orderBy('at', 'desc')
      .orderBy('seq', 'desc')
      .top(1)
      .executeTakeFirst();
    if (!row) return null;
    // Paradata come from the devices: the payload may be any JSON, `null` included.
    const d = readJson<Record<string, unknown> | null>(row.payload) ?? {};
    const text = typeof d.text === 'string' ? d.text : '';
    return text ? { key: String(d.key ?? ''), text, at: row.at } : null;
  }

  async projectName(projectId: string) {
    const p = await this.itx
      .selectFrom('projects')
      .select('name')
      .where('id', '=', projectId)
      .executeTakeFirst();
    return p?.name ?? null;
  }

  async caseInterviews(caseId: string) {
    const rows = await this.itx
      .selectFrom('interviews as i')
      .innerJoin('questionnaire_versions as v', 'v.id', 'i.questionnaire_version_id')
      .leftJoin('users as u', 'u.id', 'i.interviewer_id')
      .select([
        'i.id',
        'i.status',
        'i.mode',
        'i.disposition',
        'i.language',
        'i.started_at',
        'i.ended_at',
        'i.active_ms',
        'u.name as interviewer',
        'v.version',
        'v.compiled',
      ])
      .where('i.case_id', '=', caseId)
      .orderBy('i.started_at', 'desc')
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      status: r.status,
      mode: r.mode,
      disposition: r.disposition,
      language: r.language,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      activeMs: r.active_ms,
      interviewer: r.interviewer,
      version: r.version,
      compiled: readJson(r.compiled),
    }));
  }

  async answerEventsOf(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.itx
      .selectFrom('interview_answer_events as e')
      .leftJoin('users as u', 'u.id', 'e.by_user_id')
      .select([
        'e.interview_id',
        'e.variable',
        'e.old_value',
        'e.new_value',
        'e.at',
        'e.source',
        'e.reason',
        'u.name as by',
        'e.seq',
      ])
      .where('e.interview_id', 'in', ids)
      .orderBy('e.at')
      .orderBy('e.seq')
      .execute();
    return rows.map((r) => ({
      interviewId: low(r.interview_id),
      variable: r.variable,
      oldValue: readJson<unknown>(r.old_value),
      newValue: readJson<unknown>(r.new_value),
      at: r.at,
      source: r.source,
      reason: r.reason,
      by: r.by,
      seq: r.seq,
    }));
  }
}

@Injectable()
export class MssqlInterviewsRepo implements InterviewsRepo {
  private readonly cstore = new CasesStore();
  private readonly store = new InterviewsStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: InterviewsTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlInterviewsTx(tx, tenantId, this.cstore, this.store)),
    );
  }
}

export const INTERVIEWS_REPO = Symbol('INTERVIEWS_REPO');
