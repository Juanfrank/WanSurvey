import { Injectable } from '@nestjs/common';
import { isClosedStatus, must } from '@wansurvey/schema';
import { sql as ksql, type Selectable, type UpdateObject } from 'kysely';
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
import { CawiStore, type InvitationRow } from './cawi-store.mssql.js';
import { readJson } from '../db/mssql/json.js';

/** Keyset page of a wave's personal links: at most `limit`, after the link given. */
export interface LinkPage {
  limit: number;
  after?: { externalId: string; id: string };
}

/**
 * The database side of web surveys and their e-mail, whichever engine runs (the pattern of
 * `auth/auth-repo.ts`). A transaction here is also an `InterviewsTx`: the respondent runs the
 * interview runtime with the link's token instead of a sign-in.
 */
export interface InvitationView {
  id: string;
  tenantId: string;
  projectId: string;
  questionnaireId: string;
  waveId: string | null;
  caseId: string | null;
  contactId: string | null;
  email: string | null;
  tokenHash: string;
  tokenEnc: string;
  language: string;
  status: string;
  sendAttempts: number;
  queuedAt: Date;
  sentAt: Date | null;
  deliveredAt: Date | null;
  bouncedAt: Date | null;
  bounceType: string | null;
  openedAt: Date | null;
  clickedAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  remindersSent: number;
  lastReminderAt: Date | null;
  leaseUntil: Date | null;
  lastError: string | null;
  interviewId: string | null;
  /** After it the link no longer opens the survey; null: it does not expire. */
  expiresAt: Date | null;
  /** Withdrawn by project staff: the link no longer opens the survey. */
  revokedAt: Date | null;
  /** The project is closed or archived (read with the locked link): the survey no longer opens. */
  projectClosed?: boolean;
  /** The project is still a draft: the survey does not open yet (ADR 0003). */
  projectDraft?: boolean;
}
export interface WaveView {
  id: string;
  tenantId: string;
  projectId: string;
  questionnaireId: string;
  name: string;
  status: string;
  channel: string;
  filter: string | null;
  reminderDays: number[];
  sendAt: Date | null;
  bouncesToCati: boolean;
  createdBy: string | null;
  createdAt: Date;
  sentAt: Date | null;
  linksExpireAt: Date | null;
}
export interface SuppressionView {
  id: string;
  tenantId: string;
  email: string;
  reason: string;
  createdAt: Date;
}
export interface OpenLinkView {
  id: string;
  tenantId: string;
  projectId: string;
  questionnaireId: string;
  slug: string;
  active: boolean;
  createdAt: Date;
}

export type InvitationPatch = Partial<
  Pick<
    InvitationView,
    | 'status'
    | 'sendAttempts'
    | 'sentAt'
    | 'deliveredAt'
    | 'bouncedAt'
    | 'bounceType'
    | 'openedAt'
    | 'clickedAt'
    | 'startedAt'
    | 'remindersSent'
    | 'lastReminderAt'
    | 'leaseUntil'
    | 'lastError'
    | 'questionnaireId'
  >
>;

export interface NewInvitationRow {
  projectId: string;
  questionnaireId: string;
  waveId: string;
  caseId: string;
  contactId?: string;
  email?: string;
  /** Left out for 'queued'; 'link' for a personal link nothing is sent to. */
  status?: string;
  tokenHash: string;
  tokenEnc: string;
  language: string;
}

export interface WaveCount {
  waveId: string;
  total: number;
  queued: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  started: number;
  completed: number;
  bounced: number;
  suppressed: number;
  failed: number;
  reminders: number;
}

export interface TargetView {
  state: string;
  successorId: string | null;
  versionId: string | null;
  version: number | null;
}

export interface CawiTx extends InterviewsTx {
  // Templates
  projectLanguages(projectId: string): Promise<string[] | null>;
  ownTemplates(
    projectId: string,
  ): Promise<{ kind: string; language: string; subject: string; body: string }[]>;
  saveTemplate(
    projectId: string,
    userId: string,
    v: { kind: string; language: string; subject: string; body: string },
  ): Promise<void>;
  template(
    projectId: string,
    kind: string,
    language: string,
  ): Promise<{ subject: string; body: string } | null>;

  // Waves
  hasQuestionnaire(projectId: string, questionnaireId: string): Promise<boolean>;
  insertWave(v: {
    projectId: string;
    questionnaireId: string;
    name: string;
    filter: string | null;
    reminderDays: number[];
    sendAt: Date | null;
    bouncesToCati: boolean;
    channel: string;
    linksExpireAt: Date | null;
    createdBy: string;
  }): Promise<WaveView>;
  waves(projectId: string): Promise<WaveView[]>;
  waveCounts(projectId: string): Promise<WaveCount[]>;
  waveChannel(projectId: string, waveId: string): Promise<string | null>;
  lockWave(projectId: string, waveId: string): Promise<WaveView | null>;
  wave(id: string): Promise<WaveView | null>;
  setWaveStatus(id: string, status: 'sending' | 'sent'): Promise<void>;
  /** Fresh or assigned cases of the questionnaire (or of none), by external id. */
  waveCandidates(
    projectId: string,
    questionnaireId: string,
  ): Promise<
    {
      id: string;
      sample: unknown;
      samplePii: string | null;
      status: string;
      priority: number;
      modePreference: string | null;
    }[]
  >;
  /** Valid e-mail contacts of these cases, oldest first. */
  emailContacts(
    caseIds: string[],
  ): Promise<{ id: string; caseId: string; value: string; consent: unknown }[]>;
  /** The keyed hashes (`contactSeal.hash`) of the addresses and numbers never written to again. */
  suppressedHashes(): Promise<Set<string>>;
  phoneContacts(
    caseIds: string[],
  ): Promise<{ id: string; caseId: string; value: string; consent: unknown }[]>;
  /** A case already invited in the wave is skipped. */
  insertInvitations(rows: NewInvitationRow[]): Promise<void>;
  /** A page of a wave's links, by case external id (then link id), after a given one. */
  waveLinkRows(
    projectId: string,
    waveId: string,
    page: LinkPage,
  ): Promise<
    {
      id: string;
      tokenEnc: string;
      externalId: string;
      startedAt: Date | null;
      completedAt: Date | null;
      expiresAt: Date | null;
      revokedAt: Date | null;
    }[]
  >;
  /** A link of the wave gets an end date (null: none); false when the wave has no such link. */
  setLinkExpiry(waveId: string, id: string, expiresAt: Date | null): Promise<boolean>;
  /** A link of the wave is withdrawn (once); false when the wave has no such link. */
  revokeLink(waveId: string, id: string, userId: string): Promise<boolean>;
  suppressionList(): Promise<SuppressionView[]>;

  // Open link
  openLinkOf(projectId: string): Promise<OpenLinkView | null>;
  updateOpenLink(id: string, patch: { active: boolean; questionnaireId?: string }): Promise<void>;
  insertOpenLink(v: {
    projectId: string;
    questionnaireId: string;
    slug: string;
    active: boolean;
  }): Promise<void>;
  openLinkTarget(id: string): Promise<
    | (TargetView & {
        projectId: string;
        questionnaireId: string;
        projectClosed: boolean;
        projectDraft: boolean;
      })
    | null
  >;
  insertOpenInvitation(v: {
    projectId: string;
    questionnaireId: string;
    tokenHash: string;
    tokenEnc: string;
    language: string;
  }): Promise<string>;

  // Dispatch
  /** Queued invitations and due reminders, leased until `leaseUntil` (others skip them). */
  leaseBatch(
    now: Date,
    limit: number,
    leaseUntil: Date,
    owner: string,
  ): Promise<{ inv: InvitationView; kind: 'invitation' | 'reminder' }[]>;
  /**
   * Right before a send: the lease is still `owner`'s and the invitation still waits for this
   * kind of message; the lease is extended to `leaseUntil`. Null: do not send (see
   * `CawiStore.claimSend`).
   */
  claimSend(
    id: string,
    owner: string,
    kind: 'invitation' | 'reminder',
    now: Date,
    leaseUntil: Date,
  ): Promise<{ sendStartedAt: Date; sendAttempts: number; remindersSent: number } | null>;
  /** Recorded only while the lease is `owner`'s; false when it was not. */
  markSent(id: string, owner: string, kind: 'invitation' | 'reminder', at: Date): Promise<boolean>;
  markFailed(id: string, owner: string, error: string, maxAttempts: number): Promise<boolean>;
  /** Lets `owner`'s leases go; `suppress` also marks the invitations suppressed. */
  releaseLeases(ids: string[], owner: string, suppress?: boolean): Promise<void>;
  /** Waves whose invitations have all left are sent. */
  markWavesSent(): Promise<void>;
  isSuppressed(email: string): Promise<boolean>;
  caseSample(caseId: string): Promise<{ sample: unknown; samplePii: string | null } | null>;
  patchInvitation(id: string, patch: InvitationPatch): Promise<void>;

  // Tracking, webhook, unsubscribe
  /** The invitation, locked. */
  lockInvitation(id: string): Promise<InvitationView | null>;
  suppress(email: string, reason: string): Promise<void>;
  /** A hard bounce: the case is marked, and optionally moved to telephone interviewing. */
  markBounced(caseId: string, toCati: boolean): Promise<boolean>;
  /** Whether the case's history already has an event of this type. */
  hasCaseEvent(caseId: string, type: string): Promise<boolean>;

  // Respondents
  /** The link's invitation, locked; the project comes with it where that saves a read. */
  lockLink(id: string): Promise<InvitationView>;
  /** The invitation and its interview, both locked, and the device's last acknowledged change. */
  lockSurvey(
    id: string,
    device: string,
  ): Promise<{ inv: InvitationView; interview: InterviewRow; lastSeq: number | null } | null>;
  caseStatusOf(caseId: string): Promise<string | null>;
  /**
   * The characters of text the interview's recorded changes and paradata keep (their values and
   * details as stored), for the respondent's quota.
   */
  storedEventChars(interviewId: string): Promise<number>;
  logo(projectId: string): Promise<{ contentType: string; image: Buffer } | null>;
  /** The organisation's regional format of dates and numbers (null: the language's). */
  formatLocale(): Promise<string | null>;
  setInterviewContext(id: string, context: unknown): Promise<void>;
  /** The case's sample for piping, as stored. */
  casePiping(caseId: string): Promise<{ sample: unknown; samplePii: string | null } | null>;
  /** A fresh or assigned case goes in progress (any other status stays). */
  startCase(caseId: string): Promise<void>;
  /** Ties the interview to the invitation and stamps its start. */
  startInvitation(id: string, interviewId: string): Promise<void>;
  completeInvitation(interviewId: string): Promise<void>;
  questionnaireState(id: string): Promise<{ state: string; successorId: string | null } | null>;
  questionnaireTarget(questionnaireId: string, projectId: string): Promise<TargetView | null>;
}

export interface CawiRepo {
  inTenant<T>(tenantId: string, fn: (t: CawiTx) => Promise<T>): Promise<T>;
  /** Only to record a person's opt-out, even in a closed organisation (single-tenant mode). */
  inTenantForOptOut<T>(tenantId: string, fn: (t: CawiTx) => Promise<T>): Promise<T>;
  /** The organisation of a respondent's token, then the work in it; `found` is null if unknown. */
  ofToken<T>(
    hash: string,
    fn: (t: CawiTx, found: { id: string; tenantId: string } | null) => Promise<T>,
  ): Promise<T>;
  ofOpenLink<T>(
    slug: string,
    fn: (t: CawiTx, found: { id: string; tenantId: string } | null) => Promise<T>,
  ): Promise<T>;
  /** The same transaction, seen as CAWI (for the submit hook). */
  extend(t: InterviewsTx): CawiTx;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

const low = (s: string) => s.toLowerCase();
const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());

function toInvitation(r: InvitationRow & { project_status?: string }): InvitationView {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    questionnaireId: low(r.questionnaire_id),
    waveId: lowOrNull(r.wave_id),
    caseId: lowOrNull(r.case_id),
    contactId: lowOrNull(r.contact_id),
    // Sealed (M11); a row the store has opened already stays as it is.
    email: contactSeal.openOrNull('invitations.email', r.tenant_id, r.email),
    tokenHash: r.token_hash,
    tokenEnc: r.token_enc,
    language: r.language,
    status: r.status,
    sendAttempts: r.send_attempts,
    queuedAt: r.queued_at,
    sentAt: r.sent_at,
    deliveredAt: r.delivered_at,
    bouncedAt: r.bounced_at,
    bounceType: r.bounce_type,
    openedAt: r.opened_at,
    clickedAt: r.clicked_at,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    remindersSent: r.reminders_sent,
    lastReminderAt: r.last_reminder_at,
    leaseUntil: r.lease_until,
    lastError: r.last_error,
    interviewId: lowOrNull(r.interview_id),
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
    ...(r.project_status !== undefined
      ? {
          projectClosed: isClosedStatus(r.project_status),
          projectDraft: r.project_status === 'draft',
        }
      : {}),
  };
}

function toWave(r: Record<string, unknown>): WaveView {
  const g = (k: string) => r[k] as never;
  return {
    id: low(r.id as string),
    tenantId: low(r.tenant_id as string),
    projectId: low(r.project_id as string),
    questionnaireId: low(r.questionnaire_id as string),
    name: g('name'),
    status: g('status'),
    channel: g('channel'),
    filter: g('filter'),
    reminderDays: readJson<number[]>(r.reminder_days as string),
    sendAt: g('send_at'),
    bouncesToCati: !!r.bounces_to_cati,
    createdBy: lowOrNull((r.created_by as string | null) ?? null),
    createdAt: g('created_at'),
    sentAt: g('sent_at'),
    linksExpireAt: (r.links_expire_at as Date | null) ?? null,
  };
}

const toOpenLink = (r: Record<string, unknown>): OpenLinkView =>
  ({
    id: low(r.id as string),
    tenantId: low(r.tenant_id as string),
    projectId: low(r.project_id as string),
    questionnaireId: low(r.questionnaire_id as string),
    slug: r.slug,
    active: !!r.active,
    createdAt: r.created_at,
  }) as unknown as OpenLinkView;

export class MssqlCawiTx extends MssqlInterviewsTx implements CawiTx {
  constructor(
    private readonly mctx: MssqlTx,
    private readonly mten: string,
    cstore: CasesStore,
    istore: InterviewsStore,
    private readonly cawi: CawiStore,
  ) {
    super(mctx, mten, cstore, istore);
  }

  async projectLanguages(projectId: string) {
    const p = await this.mctx
      .selectFrom('projects')
      .select('languages')
      .where('id', '=', projectId)
      .executeTakeFirst();
    return p ? readJson<string[]>(p.languages) : null;
  }

  async ownTemplates(projectId: string) {
    const rows = await this.cawi.templates(this.mctx, projectId);
    return rows.map((r) => ({
      kind: r.kind,
      language: r.language,
      subject: r.subject,
      body: r.body,
    }));
  }

  saveTemplate(
    projectId: string,
    userId: string,
    v: { kind: string; language: string; subject: string; body: string },
  ) {
    return this.cawi.saveTemplate(this.mctx, { tenantId: this.mten, projectId, userId, ...v });
  }

  async template(projectId: string, kind: string, language: string) {
    const t = await this.mctx
      .selectFrom('email_templates')
      .select(['subject', 'body'])
      .where('project_id', '=', projectId)
      .where('kind', '=', kind)
      .where('language', '=', language)
      .executeTakeFirst();
    return t ?? null;
  }

  async hasQuestionnaire(projectId: string, questionnaireId: string) {
    const q = await this.mctx
      .selectFrom('questionnaires')
      .select('id')
      .where('id', '=', questionnaireId)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return !!q;
  }

  async insertWave(v: Parameters<CawiTx['insertWave']>[0]) {
    const id = await this.cawi.createWave(this.mctx, {
      tenantId: this.mten,
      projectId: v.projectId,
      questionnaireId: v.questionnaireId,
      name: v.name,
      channel: v.channel as 'email' | 'links',
      filter: v.filter,
      reminderDays: v.reminderDays,
      sendAt: v.sendAt,
      bouncesToCati: v.bouncesToCati,
      linksExpireAt: v.linksExpireAt,
      createdBy: v.createdBy,
    });
    return must(await this.wave(id), 'the wave just created');
  }

  async waves(projectId: string) {
    const rows = await this.mctx
      .selectFrom('waves')
      .selectAll()
      .where('project_id', '=', projectId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map((r) => toWave(r as never));
  }

  async waveCounts(projectId: string) {
    const res = await ksql<{
      wave_id: string;
      total: number;
      queued: number;
      sent: number;
      delivered: number;
      opened: number;
      clicked: number;
      started: number;
      completed: number;
      bounced: number;
      suppressed: number;
      failed: number;
      reminders: number;
    }>`
      SELECT wave_id,
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
        COUNT(sent_at) AS sent, COUNT(delivered_at) AS delivered, COUNT(opened_at) AS opened,
        COUNT(clicked_at) AS clicked, COUNT(started_at) AS started, COUNT(completed_at) AS completed,
        SUM(CASE WHEN bounce_type = 'hard' THEN 1 ELSE 0 END) AS bounced,
        SUM(CASE WHEN status = 'suppressed' THEN 1 ELSE 0 END) AS suppressed,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
        COALESCE(SUM(reminders_sent), 0) AS reminders
      FROM invitations
      WHERE project_id = ${projectId} AND wave_id IS NOT NULL
      GROUP BY wave_id`.execute(this.mctx);
    return res.rows.map((r) => ({
      waveId: low(r.wave_id),
      total: Number(r.total),
      queued: Number(r.queued),
      sent: Number(r.sent),
      delivered: Number(r.delivered),
      opened: Number(r.opened),
      clicked: Number(r.clicked),
      started: Number(r.started),
      completed: Number(r.completed),
      bounced: Number(r.bounced),
      suppressed: Number(r.suppressed),
      failed: Number(r.failed),
      reminders: Number(r.reminders),
    }));
  }

  async waveChannel(projectId: string, waveId: string) {
    const w = await this.mctx
      .selectFrom('waves')
      .select('channel')
      .where('id', '=', waveId)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return w?.channel ?? null;
  }

  async lockWave(projectId: string, waveId: string) {
    const w = await this.cawi.lockWave(this.mctx, waveId);
    if (!w || low(w.project_id) !== projectId) return null;
    return toWave({ ...w, reminder_days: JSON.stringify(w.reminder_days) });
  }

  async wave(id: string) {
    const w = await this.mctx
      .selectFrom('waves')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return w ? toWave(w) : null;
  }

  async setWaveStatus(id: string, status: 'sending' | 'sent') {
    await this.mctx
      .updateTable('waves')
      .set({ status, sent_at: ksql<Date>`SYSDATETIMEOFFSET()` })
      .where('id', '=', id)
      .execute();
  }

  async waveCandidates(projectId: string, questionnaireId: string) {
    const res = await ksql<
      Pick<
        Selectable<MssqlSchema['cases']>,
        'id' | 'sample' | 'sample_pii' | 'status' | 'priority' | 'mode_preference'
      >
    >`
      SELECT id, sample, sample_pii, status, priority, mode_preference FROM cases
      WHERE project_id = ${projectId}
        AND (questionnaire_id IS NULL OR questionnaire_id = ${questionnaireId})
        AND status IN ('fresh', 'assigned')
      ORDER BY external_id`.execute(this.mctx);
    return res.rows.map((r) => ({
      id: low(r.id),
      sample: readJson(r.sample),
      samplePii: r.sample_pii,
      status: r.status,
      priority: r.priority,
      modePreference: r.mode_preference,
    }));
  }

  async emailContacts(caseIds: string[]) {
    // A case's contacts are all in one chunk, oldest first.
    const out: { id: string; caseId: string; value: string; consent: unknown }[] = [];
    for (let i = 0; i < caseIds.length; i += 1000) {
      const rows = await this.mctx
        .selectFrom('contacts')
        .select(['id', 'case_id', 'value', 'consent'])
        .where('case_id', 'in', caseIds.slice(i, i + 1000))
        .where('type', '=', 'email')
        .where('valid', '=', true)
        .orderBy('created_at')
        .execute();
      for (const r of rows)
        out.push({
          id: low(r.id),
          caseId: low(r.case_id),
          value: contactSeal.open('contacts.value', this.mten, r.value),
          consent: readJson(r.consent),
        });
    }
    return out;
  }

  async phoneContacts(caseIds: string[]) {
    const out: { id: string; caseId: string; value: string; consent: unknown }[] = [];
    for (let i = 0; i < caseIds.length; i += 1000) {
      const rows = await this.mctx
        .selectFrom('contacts')
        .select(['id', 'case_id', 'value', 'consent'])
        .where('case_id', 'in', caseIds.slice(i, i + 1000))
        .where('type', '=', 'phone')
        .where('valid', '=', true)
        .orderBy('created_at')
        .execute();
      for (const r of rows)
        out.push({
          id: low(r.id),
          caseId: low(r.case_id),
          value: contactSeal.open('contacts.value', this.mten, r.value),
          consent: readJson(r.consent),
        });
    }
    return out;
  }

  async suppressedHashes() {
    // A row not sealed yet has no hash: it is made from its plain value.
    const rows = await this.mctx
      .selectFrom('suppressions')
      .select(['email', 'email_hash'])
      .execute();
    return new Set(rows.map((r) => r.email_hash ?? contactSeal.hash(r.email)));
  }

  async insertInvitations(rows: NewInvitationRow[]) {
    // Rows of one wave share its questionnaire and project.
    const first = rows[0];
    if (!first) return;
    await this.cawi.addInvitations(this.mctx, {
      tenantId: this.mten,
      projectId: first.projectId,
      questionnaireId: first.questionnaireId,
      waveId: first.waveId,
      rows: rows.map((r) => ({
        caseId: r.caseId,
        contactId: r.contactId ?? null,
        email: r.email ?? null,
        tokenHash: r.tokenHash,
        tokenEnc: r.tokenEnc,
        language: r.language,
        status: (r.status ?? 'queued') as 'queued' | 'sent',
      })),
    });
  }

  async waveLinkRows(projectId: string, waveId: string, page: LinkPage) {
    const { after } = page;
    // invitations_wave_links_idx (0046) holds the wave's links in this order, so the page is a
    // seek to the cursor and a read of `limit` rows. The cursor's lower bound is a plain `>=` so
    // that it bounds the seek; the `OR` only sorts out the few links of the cursor's own case.
    const res = await ksql<
      Pick<
        InvitationRow,
        'id' | 'token_enc' | 'started_at' | 'completed_at' | 'expires_at' | 'revoked_at'
      > & {
        // A wave's links are made for cases, and such a link always carries the case's external
        // id (invitations_case_external_ck).
        external_id: string;
      }
    >`
      SELECT TOP (${page.limit}) i.id, i.token_enc, i.case_external_id AS external_id,
        i.started_at, i.completed_at, i.expires_at, i.revoked_at
      FROM invitations i
      WHERE i.tenant_id = ${this.mten} AND i.wave_id = ${waveId} AND i.project_id = ${projectId}
        ${
          after
            ? ksql`AND i.case_external_id >= ${after.externalId}
                AND (i.case_external_id > ${after.externalId} OR i.id > ${after.id})`
            : ksql``
        }
      ORDER BY i.case_external_id, i.id`.execute(this.mctx);
    return res.rows.map((r) => ({
      id: low(r.id),
      tokenEnc: r.token_enc,
      externalId: r.external_id,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
    }));
  }

  async setLinkExpiry(waveId: string, id: string, expiresAt: Date | null) {
    const r = await this.mctx
      .updateTable('invitations')
      .set({ expires_at: expiresAt ? instant(expiresAt) : null })
      .where('id', '=', id)
      .where('wave_id', '=', waveId)
      .executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  async revokeLink(waveId: string, id: string, userId: string) {
    // A queued invitation that is revoked is not sent: it leaves the queue.
    const r = await ksql`
      UPDATE invitations
      SET revoked_at = COALESCE(revoked_at, SYSDATETIMEOFFSET()),
        revoked_by = COALESCE(revoked_by, ${userId}),
        status = CASE WHEN status = 'queued' THEN 'revoked' ELSE status END
      WHERE id = ${id} AND wave_id = ${waveId}`.execute(this.mctx);
    return Number(r.numAffectedRows ?? 0) > 0;
  }

  async suppressionList() {
    const rows = await this.mctx
      .selectFrom('suppressions')
      .selectAll()
      .orderBy('created_at', 'desc')
      .top(1000)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      tenantId: low(r.tenant_id),
      email: contactSeal.open('suppressions.email', this.mten, r.email),
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }

  async openLinkOf(projectId: string) {
    const l = await this.mctx
      .selectFrom('open_links')
      .selectAll()
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return l ? toOpenLink(l) : null;
  }

  async updateOpenLink(id: string, patch: { active: boolean; questionnaireId?: string }) {
    await this.mctx
      .updateTable('open_links')
      .set({
        active: patch.active,
        ...(patch.questionnaireId ? { questionnaire_id: patch.questionnaireId } : {}),
      })
      .where('id', '=', id)
      .execute();
  }

  async insertOpenLink(v: Parameters<CawiTx['insertOpenLink']>[0]) {
    const id = await this.cawi.createOpenLink(this.mctx, {
      tenantId: this.mten,
      projectId: v.projectId,
      questionnaireId: v.questionnaireId,
      slug: v.slug,
    });
    if (!v.active) await this.cawi.setOpenLinkActive(this.mctx, id, false);
  }

  async openLinkTarget(id: string) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['open_links']>, 'project_id' | 'questionnaire_id'> &
        Pick<Selectable<MssqlSchema['questionnaires']>, 'state' | 'successor_id'> & {
          // OUTER APPLY: null without a published version.
          version_id: string | null;
          version: number | null;
          project_status: string;
        }
    >`
      SELECT l.project_id, l.questionnaire_id, q.state, q.successor_id, v.id AS version_id, v.version,
        p.status AS project_status
      FROM open_links l
      JOIN questionnaires q ON q.id = l.questionnaire_id
      JOIN projects p ON p.id = l.project_id
      OUTER APPLY (
        SELECT TOP 1 id, version FROM questionnaire_versions
        WHERE questionnaire_id = q.id AND status = 'published' ORDER BY version DESC
      ) v
      WHERE l.id = ${id}`.execute(this.mctx);
    const r = res.rows[0];
    return r
      ? {
          projectId: low(r.project_id),
          questionnaireId: low(r.questionnaire_id),
          state: r.state,
          successorId: lowOrNull(r.successor_id),
          versionId: lowOrNull(r.version_id),
          version: r.version,
          projectClosed: isClosedStatus(r.project_status),
          projectDraft: r.project_status === 'draft',
        }
      : null;
  }

  async insertOpenInvitation(v: Parameters<CawiTx['insertOpenInvitation']>[0]) {
    const id = randomUUID();
    await ksql`
      INSERT INTO invitations (id, tenant_id, project_id, questionnaire_id, token_hash,
        token_enc, language, status, sent_at)
      VALUES (${id}, ${this.mten}, ${v.projectId}, ${v.questionnaireId}, ${v.tokenHash},
        ${v.tokenEnc}, ${v.language}, 'sent', SYSDATETIMEOFFSET())`.execute(this.mctx);
    return id;
  }

  async leaseBatch(now: Date, limit: number, leaseUntil: Date, owner: string) {
    const taken = await this.cawi.lease(this.mctx, {
      now,
      limit,
      leaseMs: leaseUntil.getTime() - now.getTime(),
      owner,
    });
    return taken.map((t) => ({
      inv: toInvitation(t.invitation),
      kind: t.kind,
    }));
  }

  claimSend(
    id: string,
    owner: string,
    kind: 'invitation' | 'reminder',
    now: Date,
    leaseUntil: Date,
  ) {
    return this.cawi.claimSend(this.mctx, {
      id,
      owner,
      kind,
      now,
      leaseMs: leaseUntil.getTime() - now.getTime(),
    });
  }

  markSent(id: string, owner: string, kind: 'invitation' | 'reminder', at: Date) {
    return this.cawi.markSent(this.mctx, id, kind, { owner, at });
  }

  markFailed(id: string, owner: string, error: string, maxAttempts: number) {
    return this.cawi.markFailed(this.mctx, id, error, maxAttempts, { owner });
  }

  releaseLeases(ids: string[], owner: string, suppress = false) {
    return this.cawi.releaseLeases(this.mctx, { ids, owner, suppress });
  }

  async markWavesSent() {
    // An invitation whose link expired before it went out is not sent any more: it leaves the queue.
    await ksql`
      UPDATE invitations SET status = 'expired'
      WHERE status = 'queued' AND expires_at <= SYSDATETIMEOFFSET()`.execute(this.mctx);
    await ksql`
      UPDATE waves SET status = 'sent'
      WHERE status = 'sending' AND NOT EXISTS (
        SELECT 1 FROM invitations i WHERE i.wave_id = waves.id AND i.status = 'queued')`.execute(
      this.mctx,
    );
  }

  async isSuppressed(email: string) {
    const s = await this.mctx
      .selectFrom('suppressions')
      .select('id')
      .where((eb) =>
        eb.or([
          eb('email_hash', '=', contactSeal.hash(email)),
          eb.and([eb('email_hash', 'is', null), eb('email', '=', email)]),
        ]),
      )
      .executeTakeFirst();
    return !!s;
  }

  async caseSample(caseId: string) {
    return this.casePiping(caseId);
  }

  async patchInvitation(id: string, patch: InvitationPatch) {
    // An instant as SQL Server takes it; undefined (not changed) and null stay as they are.
    const at = (d: Date | null | undefined) => (d ? instant(d) : d);
    // Kysely leaves out the columns whose value is undefined.
    const set: UpdateObject<MssqlSchema, 'invitations'> = {
      status: patch.status,
      send_attempts: patch.sendAttempts,
      sent_at: at(patch.sentAt),
      delivered_at: at(patch.deliveredAt),
      bounced_at: at(patch.bouncedAt),
      bounce_type: patch.bounceType,
      opened_at: at(patch.openedAt),
      clicked_at: at(patch.clickedAt),
      started_at: at(patch.startedAt),
      reminders_sent: patch.remindersSent,
      last_reminder_at: at(patch.lastReminderAt),
      lease_until: at(patch.leaseUntil),
      last_error: patch.lastError,
      questionnaire_id: patch.questionnaireId,
    };
    // Nothing to change: a key can be present with undefined, which Object.values does not type.
    const given: unknown[] = Object.values(patch);
    if (given.every((v) => v === undefined)) return;
    await this.mctx.updateTable('invitations').set(set).where('id', '=', id).execute();
  }

  async lockInvitation(id: string) {
    // A link's project always exists (foreign key), so its status is never NULL.
    const res = await ksql<InvitationRow & { project_status: string }>`
      SELECT i.*, (SELECT p.status FROM projects p WHERE p.id = i.project_id) AS project_status
      FROM invitations i WITH (UPDLOCK, ROWLOCK) WHERE i.id = ${id}`.execute(this.mctx);
    return res.rows[0] ? toInvitation(res.rows[0]) : null;
  }

  suppress(email: string, reason: string) {
    return this.cawi.suppress(this.mctx, {
      tenantId: this.mten,
      email,
      reason: reason as 'hard_bounce' | 'complaint' | 'unsubscribe',
    });
  }

  async hasCaseEvent(caseId: string, type: string) {
    const r = await this.mctx
      .selectFrom('case_events')
      .select('id')
      .where('case_id', '=', caseId)
      .where('type', '=', type)
      .executeTakeFirst();
    return !!r;
  }

  async markBounced(caseId: string, toCati: boolean) {
    const c = await this.mctx
      .selectFrom('cases')
      .select('status')
      .where('id', '=', caseId)
      .executeTakeFirst();
    if (!c || c.status === 'finalised' || c.status === 'withdrawn') return false;
    await this.mctx
      .updateTable('cases')
      .set({
        disposition: 'EMAIL_BOUNCED',
        ...(toCati
          ? { mode_preference: 'CATI', next_contact_at: ksql<Date>`SYSDATETIMEOFFSET()` }
          : {}),
        updated_at: ksql<Date>`SYSDATETIMEOFFSET()`,
      })
      .where('id', '=', caseId)
      .execute();
    return true;
  }

  async lockLink(id: string) {
    // Found by its token in this transaction.
    return must(await this.lockInvitation(id), 'the invitation of the link');
  }

  async lockSurvey(id: string, device: string) {
    const inv = await this.lockInvitation(id);
    if (!inv?.interviewId) return null;
    const interview = await this.interview(inv.interviewId, true);
    if (!interview) return null;
    const lastSeq = (await this.deviceSeq(interview.id, device)) ?? null;
    return { inv, interview, lastSeq };
  }

  async caseStatusOf(caseId: string) {
    const c = await this.mctx
      .selectFrom('cases')
      .select('status')
      .where('id', '=', caseId)
      .executeTakeFirst();
    return c?.status ?? null;
  }

  async storedEventChars(interviewId: string) {
    // DATALENGTH counts bytes, two per character of an nvarchar.
    // bigint (a sum of bigints, never NULL), which the driver returns as a string.
    const res = await ksql<{ bytes: string }>`
      SELECT
        (SELECT ISNULL(SUM(CAST(ISNULL(DATALENGTH(old_value), 0) AS bigint)
            + ISNULL(DATALENGTH(new_value), 0)), 0)
          FROM interview_answer_events WHERE interview_id = ${interviewId})
        + (SELECT ISNULL(SUM(CAST(DATALENGTH(payload) AS bigint)), 0)
          FROM interview_paradata WHERE interview_id = ${interviewId}) AS bytes`.execute(this.mctx);
    return Number(res.rows[0]?.bytes ?? 0) / 2;
  }

  async logo(projectId: string) {
    const l = await this.mctx
      .selectFrom('project_logos')
      .select(['content_type', 'image'])
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return l ? { contentType: l.content_type, image: l.image } : null;
  }

  async formatLocale() {
    const t = await this.mctx
      .selectFrom('tenants')
      .select('format_locale')
      .where('id', '=', this.mten)
      .executeTakeFirst();
    return t?.format_locale ?? null;
  }

  async setInterviewContext(id: string, context: unknown) {
    await this.mctx
      .updateTable('interviews')
      .set({ context: JSON.stringify(context) })
      .where('id', '=', id)
      .execute();
  }

  async casePiping(caseId: string) {
    const c = await this.mctx
      .selectFrom('cases')
      .select(['sample', 'sample_pii'])
      .where('id', '=', caseId)
      .executeTakeFirst();
    return c ? { sample: readJson(c.sample), samplePii: c.sample_pii } : null;
  }

  async startCase(caseId: string) {
    await this.mctx
      .updateTable('cases')
      .set({ status: 'in_progress', updated_at: ksql<Date>`SYSDATETIMEOFFSET()` })
      .where('id', '=', caseId)
      .where('status', 'in', ['fresh', 'assigned'])
      .execute();
  }

  async startInvitation(id: string, interviewId: string) {
    await this.mctx
      .updateTable('invitations')
      .set({
        interview_id: interviewId,
        started_at: ksql<Date>`COALESCE(started_at, SYSDATETIMEOFFSET())`,
      })
      .where('id', '=', id)
      .execute();
  }

  async completeInvitation(interviewId: string) {
    await this.mctx
      .updateTable('invitations')
      .set({ status: 'completed', completed_at: ksql<Date>`SYSDATETIMEOFFSET()` })
      .where('interview_id', '=', interviewId)
      .execute();
  }

  async questionnaireState(id: string) {
    const q = await this.mctx
      .selectFrom('questionnaires')
      .select(['state', 'successor_id'])
      .where('id', '=', id)
      .executeTakeFirst();
    return q ? { state: q.state, successorId: lowOrNull(q.successor_id) } : null;
  }

  async questionnaireTarget(questionnaireId: string, projectId: string) {
    const res = await ksql<
      Pick<Selectable<MssqlSchema['questionnaires']>, 'state' | 'successor_id'> & {
        // OUTER APPLY: null without a published version.
        version_id: string | null;
        version: number | null;
      }
    >`
      SELECT q.state, q.successor_id, v.id AS version_id, v.version
      FROM questionnaires q
      OUTER APPLY (
        SELECT TOP 1 id, version FROM questionnaire_versions
        WHERE questionnaire_id = q.id AND status = 'published' ORDER BY version DESC
      ) v
      WHERE q.id = ${questionnaireId} AND q.project_id = ${projectId}`.execute(this.mctx);
    const r = res.rows[0];
    return r
      ? {
          state: r.state,
          successorId: lowOrNull(r.successor_id),
          versionId: lowOrNull(r.version_id),
          version: r.version,
        }
      : null;
  }
}

@Injectable()
export class MssqlCawiRepo implements CawiRepo {
  private readonly cstore = new CasesStore();
  private readonly istore = new InterviewsStore();
  private readonly cawi = new CawiStore();

  constructor(private readonly engine: Engine) {}

  private view(tx: MssqlTx, tenantId: string) {
    return new MssqlCawiTx(tx, tenantId, this.cstore, this.istore, this.cawi);
  }

  inTenant<T>(tenantId: string, fn: (t: CawiTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) => fn(this.view(tx, tenantId)));
  }

  inTenantForOptOut<T>(tenantId: string, fn: (t: CawiTx) => Promise<T>) {
    return this.engine.sql.withTenantForOptOut(tenantId, (tx) => fn(this.view(tx, tenantId)));
  }

  ofToken<T>(
    hash: string,
    fn: (t: CawiTx, found: { id: string; tenantId: string } | null) => Promise<T>,
  ) {
    return this.engine.sql.withTenantOf('invitation_by_token', hash, (tx, found) =>
      fn(this.view(tx, found?.tenantId ?? ''), found),
    );
  }

  ofOpenLink<T>(
    slug: string,
    fn: (t: CawiTx, found: { id: string; tenantId: string } | null) => Promise<T>,
  ) {
    return this.engine.sql.withTenantOf('open_link_by_slug', slug, (tx, found) =>
      fn(this.view(tx, found?.tenantId ?? ''), found),
    );
  }

  extend(t: InterviewsTx): CawiTx {
    const h = t.handle();
    return this.view(h.tx, h.tenantId);
  }
}

export const CAWI_REPO = Symbol('CAWI_REPO');
