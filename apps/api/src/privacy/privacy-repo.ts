import { Injectable } from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { sql as ksql, type Selectable } from 'kysely';
import { MssqlCasesTx, type CasesTx } from '../cases/cases-repo.js';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { contactSeal } from '../common/keys.js';
import { Engine } from '../db/engine.js';
import { instant } from '../db/mssql/instant.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { toCase, type CaseFull } from '../cases/cases-views.js';
import type { RecordingFile } from '../audio/audio.service.js';
import { readJson } from '../db/mssql/json.js';
import { low, lowOrNull } from '../common/text.js';

/**
 * The database side of personal-data handling (sealing, retention, erasure and access requests),
 * whichever engine runs (the pattern of `auth/auth-repo.ts`). A transaction here is also a
 * `CasesTx`.
 */
export interface UnitScrub {
  id: string;
  sample: Record<string, unknown>;
  importId: string | null;
}

export interface MismatchRow {
  id: string;
  variable: string;
  firstValue: unknown;
  secondValue: unknown;
  resolvedValue: unknown;
}

export interface PrivacyTx extends CasesTx {
  caseRow(projectId: string, caseId: string): Promise<CaseFull | null>;
  /**
   * Cases with a plain value in one of these personal fields: at most `limit`, in id order, after
   * the case `after` (a page; null for the first).
   */
  unsealed(
    projectId: string,
    fields: string[],
    limit: number,
    after: string | null,
  ): Promise<{ id: string; sample: Record<string, unknown>; samplePii: string | null }[]>;
  /**
   * Cases not yet anonymised whose retention period ended before `before`: finished or withdrawn
   * ones last changed before it, and any other (fresh, assigned, in progress) once the project was
   * closed before it. Oldest first.
   */
  dueForRetention(projectId: string, before: Date, limit: number): Promise<string[]>;
  /**
   * Units of the sampling frame that never became a case, still holding personal data (sealed
   * fields, contacts, or one of `piiFields` in plain), of a project closed before `before`.
   */
  framesDueForRetention(
    projectId: string,
    before: Date,
    piiFields: string[],
    limit: number,
  ): Promise<UnitScrub[]>;
  anonymiseCase(caseId: string, plain: Record<string, unknown>, now: Date): Promise<void>;
  deleteContacts(caseId: string): Promise<number>;
  scrubCalls(caseId: string): Promise<void>;
  scrubInvitations(caseId: string): Promise<void>;
  unitsOfCase(projectId: string, caseId: string, frameUnitId: string | null): Promise<UnitScrub[]>;
  scrubUnit(id: string, plain: Record<string, unknown>): Promise<void>;
  importsToScrub(
    projectId: string,
    ids: string[],
  ): Promise<{ id: string; headers: unknown; mapping: unknown; report: unknown }[]>;
  setImportReport(id: string, report: unknown): Promise<void>;
  deleteScanPages(caseId: string): Promise<void>;
  interviewsOfCase(
    caseId: string,
  ): Promise<{ id: string; answers: unknown; state: unknown; compiled: unknown }[]>;
  scrubInterview(id: string, answers: unknown, state: unknown, now: Date): Promise<void>;
  eraseHistory(interviewId: string, names: string[]): Promise<void>;
  /**
   * The recordings of the interviews. Nothing is deleted here: the files go after the transaction
   * commits, then their rows (`AudioService.removeRecordings`), so no lock is held while Blob
   * Storage answers.
   */
  recordingsOf(interviewIds: string[]): Promise<RecordingFile[]>;
  mismatches(caseId: string): Promise<MismatchRow[]>;
  setMismatch(
    id: string,
    v: { firstValue: unknown; secondValue: unknown; resolvedValue: unknown },
  ): Promise<void>;

  // Access request
  subjectContacts(
    caseId: string,
  ): Promise<{ type: string; value: string; label: string | null; consent: unknown }[]>;
  subjectInterviews(caseId: string): Promise<unknown[]>;
  subjectCalls(caseId: string): Promise<unknown[]>;
  subjectInvitations(caseId: string): Promise<unknown[]>;
  subjectEvents(caseId: string): Promise<{ type: string; at: Date }[]>;
  piiViews(caseId: string): Promise<Date[]>;

  // Access request across the organisation, by one phone or e-mail
  /**
   * The cases with a contact or an invitation to one of these values: matched by the keyed hash
   * (`contactSeal.hash`), or by the plain value on rows the `pii.encrypt` job has not sealed yet.
   * Nothing sealed is opened to search.
   */
  casesWithContact(
    hashes: string[],
    plain: string[],
  ): Promise<{ caseId: string; projectId: string; projectName: string }[]>;
  /** Every entry of the no-contact list for these values, lifted ones too. */
  noContactWith(hashes: string[], plain: string[]): Promise<unknown[]>;
  /** Who took part in what (the person register) for these values. */
  participationsWith(hashes: string[], plain: string[]): Promise<unknown[]>;
  /** E-mail suppressions (bounces, complaints, unsubscribes) for these values. */
  suppressionsWith(hashes: string[], plain: string[]): Promise<unknown[]>;
}

export interface PrivacyRepo {
  inTenant<T>(tenantId: string, fn: (t: PrivacyTx) => Promise<T>): Promise<T>;
  /** As `inTenant`, also in an organisation closed in single-tenant mode: retention only. */
  inTenantForRetention<T>(tenantId: string, fn: (t: PrivacyTx) => Promise<T>): Promise<T>;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

/**
 * SQL: the row's keyed hash is one of `hashes`, or it has none yet (written before 0041, not
 * sealed by the job) and its plain value is one of `plain`.
 */
const matches = (hashCol: string, valueCol: string, hashes: string[], plain: string[]) =>
  ksql`(${ksql.ref(hashCol)} IN (SELECT h.[value] FROM OPENJSON(${JSON.stringify(hashes)}) h)
    OR (${ksql.ref(hashCol)} IS NULL
      AND ${ksql.ref(valueCol)} IN (SELECT v.[value] FROM OPENJSON(${JSON.stringify(plain)}) v)))`;

export class MssqlPrivacyTx extends MssqlCasesTx implements PrivacyTx {
  async caseRow(projectId: string, caseId: string) {
    const r = await this.tx
      .selectFrom('cases')
      .selectAll()
      .where('id', '=', caseId)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return r ? toCase(r) : null;
  }

  async unsealed(projectId: string, fields: string[], limit: number, after: string | null) {
    const res = await ksql<Pick<Selectable<MssqlSchema['cases']>, 'id' | 'sample' | 'sample_pii'>>`
      SELECT TOP (${limit}) c.id, c.sample, c.sample_pii FROM cases c
      WHERE c.project_id = ${projectId}
        ${after ? ksql`AND c.id > CAST(${after} AS uniqueidentifier)` : ksql``}
        AND EXISTS (SELECT 1 FROM OPENJSON(c.sample) s
                    WHERE s.[key] COLLATE DATABASE_DEFAULT IN
                      (SELECT f.[value] FROM OPENJSON(${JSON.stringify(fields)}) f))
      ORDER BY c.id`.execute(this.tx);
    return res.rows.map((r) => ({
      id: low(r.id),
      sample: readJson<Record<string, unknown>>(r.sample),
      samplePii: r.sample_pii,
    }));
  }

  async dueForRetention(projectId: string, before: Date, limit: number) {
    const at = instant(before);
    const rows = await this.tx
      .selectFrom('cases')
      .select('id')
      .where('project_id', '=', projectId)
      .where('anonymised_at', 'is', null)
      .where((eb) =>
        eb.or([
          eb.and([eb('status', 'in', ['finalised', 'withdrawn']), eb('updated_at', '<', at)]),
          // A case still open when its project closed is never finished: the closing ends it.
          // closed_at is cleared when the project reopens, so a reopened project's cases wait.
          eb.exists(
            eb
              .selectFrom('projects as p')
              .select('p.id')
              .whereRef('p.id', '=', 'cases.project_id')
              .where('p.closed_at', '<', at),
          ),
        ]),
      )
      .orderBy('updated_at')
      .top(limit)
      .execute();
    return rows.map((r) => low(r.id));
  }

  async framesDueForRetention(projectId: string, before: Date, piiFields: string[], limit: number) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['frame_units']>, 'id' | 'sample' | 'import_id'>
    >`
      SELECT TOP (${limit}) f.id, f.sample, f.import_id FROM frame_units f
      WHERE f.project_id = ${projectId} AND f.case_id IS NULL
        AND EXISTS (SELECT 1 FROM projects p WHERE p.id = f.project_id AND p.closed_at < ${instant(before)})
        AND (f.sample_pii IS NOT NULL OR f.contacts <> N'[]'
          OR EXISTS (SELECT 1 FROM OPENJSON(f.sample) s
                     WHERE s.[key] COLLATE DATABASE_DEFAULT IN
                       (SELECT k.[value] FROM OPENJSON(${JSON.stringify(piiFields)}) k)))
      ORDER BY f.created_at, f.id`.execute(this.tx);
    return res.rows.map((r) => ({
      id: low(r.id),
      sample: readJson<Record<string, unknown>>(r.sample),
      importId: lowOrNull(r.import_id),
    }));
  }

  async anonymiseCase(caseId: string, plain: Record<string, unknown>, now: Date) {
    await this.tx
      .updateTable('cases')
      .set({
        sample: JSON.stringify(plain),
        sample_pii: null,
        sample_pii_index: null,
        anonymised_at: instant(now),
        updated_at: instant(now),
      })
      .where('id', '=', caseId)
      .execute();
  }

  async deleteContacts(caseId: string) {
    // Who took part in what goes with the person's contacts; the no-contact list stays, so an
    // erased person is still not contacted (ADR 0002). Found by the contacts' keyed hashes, and
    // by their plain values for participations not sealed yet.
    const values = (
      await this.tx.selectFrom('contacts').select('value').where('case_id', '=', caseId).execute()
    ).map((c) => contactSeal.open('contacts.value', this.tenantId, c.value));
    if (values.length)
      await ksql`DELETE p FROM participations p
        WHERE p.value_hash IN (SELECT h.[value] FROM OPENJSON(${JSON.stringify(values.map((v) => contactSeal.hash(v)))}) h)
          OR (p.value_hash IS NULL AND p.value IN (SELECT v.[value] FROM OPENJSON(${JSON.stringify(values)}) v))`.execute(
        this.tx,
      );
    const r = await this.tx.deleteFrom('contacts').where('case_id', '=', caseId).executeTakeFirst();
    return Number(r.numDeletedRows);
  }

  async scrubCalls(caseId: string) {
    // Calls with a result are history: the owner procedure clears only the note and the number.
    await ksql`EXEC erase_call_notes @case = ${caseId}`.execute(this.tx);
  }

  async scrubInvitations(caseId: string) {
    await this.tx
      .updateTable('invitations')
      .set({ email: null, email_hash: null })
      .where('case_id', '=', caseId)
      .execute();
  }

  async unitsOfCase(projectId: string, caseId: string, frameUnitId: string | null) {
    const rows = await this.tx
      .selectFrom('frame_units')
      .select(['id', 'sample', 'import_id'])
      .where('project_id', '=', projectId)
      .where((eb) =>
        eb.or([eb('case_id', '=', caseId), ...(frameUnitId ? [eb('id', '=', frameUnitId)] : [])]),
      )
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      sample: readJson<Record<string, unknown>>(r.sample),
      importId: lowOrNull(r.import_id),
    }));
  }

  async scrubUnit(id: string, plain: Record<string, unknown>) {
    await this.tx
      .updateTable('frame_units')
      .set({ sample: JSON.stringify(plain), sample_pii: null, contacts: '[]' })
      .where('id', '=', id)
      .execute();
  }

  async importsToScrub(projectId: string, ids: string[]) {
    const rows = await this.tx
      .selectFrom('sample_imports')
      .select(['id', 'headers', 'mapping', 'report'])
      .where('project_id', '=', projectId)
      .where('id', 'in', ids)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      headers: readJson(r.headers),
      mapping: readJson(r.mapping),
      report: readJson(r.report),
    }));
  }

  async setImportReport(id: string, report: unknown) {
    await this.tx
      .updateTable('sample_imports')
      .set({ report: JSON.stringify(report) })
      .where('id', '=', id)
      .execute();
  }

  async deleteScanPages(caseId: string) {
    await ksql`
      DELETE FROM papi_scan_pages
      WHERE form_id IN (SELECT id FROM papi_scan_forms WHERE case_id = ${caseId})`.execute(this.tx);
  }

  async interviewsOfCase(caseId: string) {
    const rows = await this.tx
      .selectFrom('interviews as i')
      .innerJoin('questionnaire_versions as v', 'v.id', 'i.questionnaire_version_id')
      .select(['i.id', 'i.answers', 'i.state', 'v.compiled'])
      .where('i.case_id', '=', caseId)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      answers: readJson(r.answers),
      state: readJson(r.state),
      compiled: readJson<CompiledQuestionnaire>(r.compiled),
    }));
  }

  async scrubInterview(id: string, answers: unknown, state: unknown, now: Date) {
    await this.tx
      .updateTable('interviews')
      .set({
        answers: JSON.stringify(answers),
        state: JSON.stringify(state),
        context: '{}',
        updated_at: instant(now),
      })
      .where('id', '=', id)
      .execute();
  }

  async recordingsOf(interviewIds: string[]) {
    if (!interviewIds.length) return [];
    const rows = await this.tx
      .selectFrom('interview_audio')
      .select(['id', 'storage_key'])
      .where('interview_id', 'in', interviewIds)
      .execute();
    return rows.map((r) => ({ id: low(r.id), key: r.storage_key }));
  }

  async eraseHistory(interviewId: string, names: string[]) {
    await ksql`EXEC erase_interview_history @interview = ${interviewId}, @variables = ${JSON.stringify(names)}`.execute(
      this.tx,
    );
  }

  async mismatches(caseId: string) {
    const rows = await this.tx
      .selectFrom('entry_mismatches')
      .select(['id', 'variable', 'first_value', 'second_value', 'resolved_value'])
      .where('case_id', '=', caseId)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      variable: r.variable,
      firstValue: readJson(r.first_value),
      secondValue: readJson(r.second_value),
      resolvedValue: readJson(r.resolved_value),
    }));
  }

  async setMismatch(
    id: string,
    v: { firstValue: unknown; secondValue: unknown; resolvedValue: unknown },
  ) {
    const j = (x: unknown) => (x === null || x === undefined ? null : JSON.stringify(x));
    await this.tx
      .updateTable('entry_mismatches')
      .set({
        first_value: j(v.firstValue),
        second_value: j(v.secondValue),
        resolved_value: j(v.resolvedValue),
      })
      .where('id', '=', id)
      .execute();
  }

  async subjectContacts(caseId: string) {
    const rows = await this.tx
      .selectFrom('contacts')
      .select(['type', 'value', 'label', 'consent'])
      .where('case_id', '=', caseId)
      .execute();
    return rows.map((r) => ({
      ...r,
      value: contactSeal.open('contacts.value', this.tenantId, r.value),
      consent: readJson<unknown>(r.consent),
    }));
  }

  async subjectInterviews(caseId: string) {
    const rows = await this.tx
      .selectFrom('interviews')
      .select(['id', 'mode', 'status', 'language', 'started_at', 'submitted_at', 'answers'])
      .where('case_id', '=', caseId)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      mode: r.mode,
      status: r.status,
      language: r.language,
      startedAt: r.started_at,
      submittedAt: r.submitted_at,
      answers: readJson(r.answers),
    }));
  }

  async subjectCalls(caseId: string) {
    const rows = await this.tx
      .selectFrom('call_attempts')
      .select(['started_at', 'outcome', 'note', 'number_masked'])
      .where('case_id', '=', caseId)
      .execute();
    return rows.map((r) => ({
      startedAt: r.started_at,
      outcome: r.outcome,
      note: r.note,
      number: r.number_masked,
    }));
  }

  async subjectInvitations(caseId: string) {
    const rows = await this.tx
      .selectFrom('invitations')
      .select(['email', 'status', 'sent_at', 'opened_at', 'completed_at'])
      .where('case_id', '=', caseId)
      .execute();
    return rows.map((r) => ({
      email: contactSeal.openOrNull('invitations.email', this.tenantId, r.email),
      status: r.status,
      sentAt: r.sent_at,
      openedAt: r.opened_at,
      completedAt: r.completed_at,
    }));
  }

  async subjectEvents(caseId: string) {
    const rows = await this.tx
      .selectFrom('case_events')
      .select(['type', 'at'])
      .where('case_id', '=', caseId)
      .orderBy('at')
      .execute();
    return rows.map((r) => ({ type: r.type, at: r.at }));
  }

  async piiViews(caseId: string) {
    const rows = await this.tx
      .selectFrom('audit_log')
      .select('at')
      .where('target_id', '=', caseId)
      .where('action', '=', 'case.pii_viewed')
      .execute();
    return rows.map((r) => r.at);
  }

  async casesWithContact(hashes: string[], plain: string[]) {
    // tenant_id is also the leading column of the contacts' hash index; the policy filters it
    // either way.
    const res = await ksql<{ case_id: string; project_id: string; name: string }>`
      SELECT c.id AS case_id, c.project_id, p.name FROM cases c
      JOIN projects p ON p.id = c.project_id
      WHERE c.tenant_id = ${this.tenantId} AND c.id IN (
        SELECT ct.case_id FROM contacts ct
        WHERE ct.tenant_id = ${this.tenantId} AND ${matches('ct.value_hash', 'ct.value', hashes, plain)}
        UNION
        SELECT i.case_id FROM invitations i
        WHERE i.case_id IS NOT NULL AND ${matches('i.email_hash', 'i.email', hashes, plain)})
      ORDER BY p.name, c.external_id`.execute(this.tx);
    return res.rows.map((r) => ({
      caseId: low(r.case_id),
      projectId: low(r.project_id),
      projectName: r.name,
    }));
  }

  async noContactWith(hashes: string[], plain: string[]) {
    const res = await ksql<
      Pick<
        Selectable<MssqlSchema['no_contact']>,
        | 'kind'
        | 'value'
        | 'channels'
        | 'reason'
        | 'source'
        | 'note'
        | 'expires_at'
        | 'created_at'
        | 'lifted_at'
      >
    >`
      SELECT n.kind, n.value, n.channels, n.reason, n.source, n.note, n.expires_at, n.created_at,
        n.lifted_at
      FROM no_contact n
      WHERE n.tenant_id = ${this.tenantId} AND ${matches('n.value_hash', 'n.value', hashes, plain)}
      ORDER BY n.created_at`.execute(this.tx);
    return res.rows.map((r) => ({
      kind: r.kind,
      value: contactSeal.open('no_contact.value', this.tenantId, r.value),
      channels: readJson<string[] | null>(r.channels),
      reason: r.reason,
      source: r.source,
      note: r.note,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      liftedAt: r.lifted_at,
    }));
  }

  async participationsWith(hashes: string[], plain: string[]) {
    const res = await ksql<
      Pick<
        Selectable<MssqlSchema['participations']>,
        'kind' | 'value' | 'channel' | 'occurred_at' | 'result' | 'project_name' | 'source'
      >
    >`
      SELECT p.kind, p.value, p.channel, p.occurred_at, p.result, p.project_name, p.source
      FROM participations p
      WHERE p.tenant_id = ${this.tenantId} AND ${matches('p.value_hash', 'p.value', hashes, plain)}
      ORDER BY p.occurred_at`.execute(this.tx);
    return res.rows.map((r) => ({
      kind: r.kind,
      value: contactSeal.open('participations.value', this.tenantId, r.value),
      channel: r.channel,
      occurredAt: r.occurred_at,
      result: r.result,
      projectName: r.project_name,
      source: r.source,
    }));
  }

  async suppressionsWith(hashes: string[], plain: string[]) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['suppressions']>, 'email' | 'reason' | 'created_at'>
    >`
      SELECT s.email, s.reason, s.created_at FROM suppressions s
      WHERE s.tenant_id = ${this.tenantId} AND ${matches('s.email_hash', 's.email', hashes, plain)}
      ORDER BY s.created_at`.execute(this.tx);
    return res.rows.map((r) => ({
      email: contactSeal.open('suppressions.email', this.tenantId, r.email),
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }
}

@Injectable()
export class MssqlPrivacyRepo implements PrivacyRepo {
  private readonly cstore = new CasesStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: PrivacyTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlPrivacyTx(tx, tenantId, this.cstore)),
    );
  }

  inTenantForRetention<T>(tenantId: string, fn: (t: PrivacyTx) => Promise<T>) {
    return this.engine.sql.withTenantForRetention(tenantId, (tx) =>
      fn(new MssqlPrivacyTx(tx, tenantId, this.cstore)),
    );
  }
}

export const PRIVACY_REPO = Symbol('PRIVACY_REPO');
