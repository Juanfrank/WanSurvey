import { isClosedStatus } from '@wansurvey/schema';
import type { Selectable } from 'kysely';
import { contactSeal } from '../common/keys.js';
import { readJson } from '../db/mssql/json.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import type { InvitationRow } from './cawi-store.mssql.js';

const low = (s: string) => s.toLowerCase();
const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());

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

export function toInvitation(r: InvitationRow & { project_status?: string }): InvitationView {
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

/** The one conversion of a wave row to its view. */
export function toWaveView(r: Selectable<MssqlSchema['waves']>): WaveView {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    questionnaireId: low(r.questionnaire_id),
    name: r.name,
    status: r.status,
    channel: r.channel,
    filter: r.filter,
    reminderDays: readJson<number[]>(r.reminder_days),
    sendAt: r.send_at,
    bouncesToCati: !!r.bounces_to_cati,
    createdBy: lowOrNull(r.created_by),
    createdAt: r.created_at,
    sentAt: r.sent_at,
    linksExpireAt: r.links_expire_at,
  };
}

export const toOpenLink = (r: Record<string, unknown>): OpenLinkView =>
  ({
    id: low(r.id as string),
    tenantId: low(r.tenant_id as string),
    projectId: low(r.project_id as string),
    questionnaireId: low(r.questionnaire_id as string),
    slug: r.slug,
    active: !!r.active,
    createdAt: r.created_at,
  }) as unknown as OpenLinkView;
