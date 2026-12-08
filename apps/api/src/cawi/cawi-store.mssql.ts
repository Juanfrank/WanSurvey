import { CLOSED_PROJECT_STATUSES, must } from '@wansurvey/schema';
import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import { contactSeal } from '../common/keys.js';
import type { MssqlTx } from '../db/mssql/database.js';
import { instant } from '../db/mssql/instant.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { readJson } from '../db/mssql/json.js';

/**
 * Web surveys and e-mail on SQL Server (Kysely): templates, waves, invitations with the leases the
 * dispatcher takes, delivery tracking, bounces and suppressions, open links, and quick feedback,
 * for `cawi.service.ts` and `feedback.service.ts`. Takes the transaction of `MssqlDatabase.withTenant`; the public lookups by
 * token or slug are `MssqlDatabase.withTenantOf`.
 */
export type InvitationRow = Selectable<MssqlSchema['invitations']>;
export type WaveRow = Omit<Selectable<MssqlSchema['waves']>, 'reminder_days'> & {
  reminder_days: number[];
};

/**
 * How long a message's first try stays its identity (`invitations.send_started_at`): a retry
 * within it (after a crash between the send and its record, once the 10-minute lease ran out)
 * repeats the same request, which a provider that dedupes drops; a later one is a new request, so
 * the provider is never told a first try older than its tracking window.
 */
export const SEND_IDENTITY_MS = 60 * 60_000;

const chunks = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));
const toWave = (w: Selectable<MssqlSchema['waves']>): WaveRow => ({
  ...w,
  reminder_days: readJson(w.reminder_days),
});

/** An invitation as stored, with its address opened (it is sealed, M11). */
const opened = (r: InvitationRow): InvitationRow => ({
  ...r,
  email: contactSeal.openOrNull('invitations.email', r.tenant_id, r.email),
});

export interface NewInvitation {
  caseId: string | null;
  contactId?: string | null;
  email: string | null;
  tokenHash: string;
  tokenEnc: string;
  language: string;
  /** 'queued' to send; 'sent' for a link nothing is sent to (or 'link'). */
  status?: string;
}

export class CawiStore {
  // Templates

  async saveTemplate(
    tx: MssqlTx,
    v: {
      tenantId: string;
      projectId: string;
      kind: string;
      language: string;
      subject: string;
      body: string;
      userId: string | null;
    },
  ): Promise<void> {
    await sql`
      BEGIN TRY
        INSERT INTO email_templates (id, tenant_id, project_id, kind, language, subject, body, updated_by)
        VALUES (${randomUUID()}, ${v.tenantId}, ${v.projectId}, ${v.kind}, ${v.language}, ${v.subject}, ${v.body}, ${v.userId});
      END TRY
      BEGIN CATCH
        IF ERROR_NUMBER() IN (2601, 2627)
          UPDATE email_templates SET subject = ${v.subject}, body = ${v.body}, updated_by = ${v.userId},
            updated_at = SYSDATETIMEOFFSET()
          WHERE project_id = ${v.projectId} AND kind = ${v.kind} AND language = ${v.language};
        ELSE
          THROW;
      END CATCH`.execute(tx);
  }

  async templates(tx: MssqlTx, projectId: string) {
    return tx
      .selectFrom('email_templates')
      .selectAll()
      .where('project_id', '=', projectId)
      .orderBy('kind')
      .orderBy('language')
      .execute();
  }

  // Waves

  async createWave(
    tx: MssqlTx,
    v: {
      tenantId: string;
      projectId: string;
      questionnaireId: string;
      name: string;
      channel?: 'email' | 'links';
      filter?: string | null;
      reminderDays?: number[];
      sendAt?: Date | null;
      bouncesToCati?: boolean;
      /** When the personal links made for it stop opening the survey; null: they do not. */
      linksExpireAt?: Date | null;
      createdBy: string | null;
    },
  ): Promise<string> {
    const id = randomUUID();
    await tx
      .insertInto('waves')
      .values({
        id,
        tenant_id: v.tenantId,
        project_id: v.projectId,
        questionnaire_id: v.questionnaireId,
        name: v.name,
        channel: v.channel ?? 'email',
        filter: v.filter ?? null,
        reminder_days: JSON.stringify([...(v.reminderDays ?? [])].sort((a, b) => a - b)),
        send_at: v.sendAt ?? null,
        bounces_to_cati: v.bouncesToCati ?? false,
        created_by: v.createdBy,
        sent_at: null,
        links_expire_at: v.linksExpireAt ? instant(v.linksExpireAt) : null,
      })
      .execute();
    return id;
  }

  async wave(tx: MssqlTx, id: string): Promise<WaveRow | undefined> {
    const w = await tx.selectFrom('waves').selectAll().where('id', '=', id).executeTakeFirst();
    return w && toWave(w);
  }

  /** The wave with a row lock for the rest of the transaction (sending is decided once). */
  async lockWave(tx: MssqlTx, id: string): Promise<WaveRow | undefined> {
    const res = await sql<
      Selectable<MssqlSchema['waves']>
    >`SELECT * FROM waves WITH (UPDLOCK, ROWLOCK) WHERE id = ${id}`.execute(tx);
    return res.rows[0] && toWave(res.rows[0]);
  }

  async setWaveStatus(
    tx: MssqlTx,
    id: string,
    status: 'draft' | 'sending' | 'sent',
  ): Promise<void> {
    await tx
      .updateTable('waves')
      .set({ status, ...(status === 'sent' ? { sent_at: sql<Date>`SYSDATETIMEOFFSET()` } : {}) })
      .where('id', '=', id)
      .execute();
  }

  /** The waves of a project with how far each invitation list has got. */
  async waveProgress(tx: MssqlTx, projectId: string) {
    const res = await sql<
      Pick<Selectable<MssqlSchema['waves']>, 'id' | 'name' | 'status'> & {
        invited: number;
        sent: number;
        opened: number;
        started: number;
        completed: number;
        bounced: number;
        reminders: number;
      }
    >`
      SELECT w.id, w.name, w.status, COUNT(i.id) AS invited,
        COALESCE(SUM(CASE WHEN i.sent_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS sent,
        COALESCE(SUM(CASE WHEN i.opened_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS opened,
        COALESCE(SUM(CASE WHEN i.started_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS started,
        COALESCE(SUM(CASE WHEN i.completed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS completed,
        COALESCE(SUM(CASE WHEN i.bounced_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS bounced,
        COALESCE(SUM(i.reminders_sent), 0) AS reminders
      FROM waves w LEFT JOIN invitations i ON i.wave_id = w.id
      WHERE w.project_id = ${projectId}
      GROUP BY w.id, w.name, w.status, w.created_at
      ORDER BY w.created_at, w.id`.execute(tx);
    return res.rows.map((r) => ({ ...r, id: r.id.toLowerCase() }));
  }

  // Invitations

  /**
   * Adds the invitations of a wave, one per case: a case already invited in the wave is skipped
   * (a NOT EXISTS), under a range lock so that two sends at once cannot
   * both add it. Returns how many were added.
   */
  async addInvitations(
    tx: MssqlTx,
    v: {
      tenantId: string;
      projectId: string;
      questionnaireId: string;
      waveId: string;
      rows: NewInvitation[];
    },
  ): Promise<number> {
    let added = 0;
    for (const part of chunks(v.rows, 1000)) {
      const rows = part.map((r) => ({
        id: randomUUID(),
        caseId: r.caseId,
        contactId: r.contactId ?? null,
        email: contactSeal.sealOrNull('invitations.email', v.tenantId, r.email),
        emailHash: contactSeal.hashOrNull(r.email),
        tokenHash: r.tokenHash,
        tokenEnc: r.tokenEnc,
        language: r.language,
        status: r.status ?? 'queued',
      }));
      const res = await sql<{ n: number }>`
        INSERT INTO invitations (id, tenant_id, project_id, questionnaire_id, wave_id, case_id,
          case_external_id, contact_id, email, email_hash, token_hash, token_enc, language, status,
          sent_at, expires_at)
        SELECT j.id, ${v.tenantId}, ${v.projectId}, ${v.questionnaireId}, ${v.waveId}, j.caseId,
          (SELECT c.external_id FROM cases c WHERE c.id = j.caseId),
          j.contactId, j.email, j.emailHash, j.tokenHash, j.tokenEnc, j.language, j.status,
          CASE WHEN j.status = 'sent' THEN SYSDATETIMEOFFSET() ELSE NULL END,
          (SELECT w.links_expire_at FROM waves w WHERE w.id = ${v.waveId})
        FROM OPENJSON(${JSON.stringify(rows)}) WITH (
          id uniqueidentifier, caseId uniqueidentifier, contactId uniqueidentifier,
          email nvarchar(2000), emailHash varchar(64), tokenHash nvarchar(450), tokenEnc nvarchar(max),
          language nvarchar(32), status nvarchar(32)
        ) j
        WHERE NOT EXISTS (
          SELECT 1 FROM invitations x WITH (UPDLOCK, HOLDLOCK)
          WHERE x.wave_id = ${v.waveId} AND x.case_id = j.caseId
        );
        SELECT @@ROWCOUNT AS n`.execute(tx);
      added += Number(res.rows[0]?.n ?? 0);
    }
    return added;
  }

  /** The anonymous start of an open link (no wave, no case). */
  async addOpenInvitation(
    tx: MssqlTx,
    v: {
      tenantId: string;
      projectId: string;
      questionnaireId: string;
      tokenHash: string;
      tokenEnc: string;
      language: string;
    },
  ): Promise<string> {
    const id = randomUUID();
    await tx
      .insertInto('invitations')
      .values({
        id,
        tenant_id: v.tenantId,
        project_id: v.projectId,
        questionnaire_id: v.questionnaireId,
        wave_id: null,
        case_id: null,
        contact_id: null,
        email: null,
        token_hash: v.tokenHash,
        token_enc: v.tokenEnc,
        language: v.language,
        sent_at: null,
        delivered_at: null,
        bounced_at: null,
        bounce_type: null,
        opened_at: null,
        clicked_at: null,
        started_at: null,
        completed_at: null,
        last_reminder_at: null,
        lease_until: null,
        last_error: null,
        interview_id: null,
      })
      .execute();
    return id;
  }

  async invitation(tx: MssqlTx, id: string): Promise<InvitationRow | undefined> {
    const r = await tx
      .selectFrom('invitations')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return r && opened(r);
  }

  async invitationByToken(tx: MssqlTx, tokenHash: string): Promise<InvitationRow | undefined> {
    const r = await tx
      .selectFrom('invitations')
      .selectAll()
      .where('token_hash', '=', tokenHash)
      .executeTakeFirst();
    return r && opened(r);
  }

  /**
   * Takes a batch for one dispatcher: queued invitations (oldest first) and reminders that are due
   * (the days since the last send have passed), both of waves whose send time has come and
   * questionnaires that are active, never of cases already finished. Each is leased until
   * `leaseUntil`; another dispatcher skips them until then (READPAST), and takes them again if
   * this one is lost. The candidates are chosen first, without locks, and only those are locked.
   * The lease carries `owner`, the dispatcher run's token: `claimSend` and the marks below act
   * only while it is still that run's (I2).
   */
  async lease(
    tx: MssqlTx,
    v: { now: Date; limit: number; leaseMs: number; owner?: string },
  ): Promise<{ invitation: InvitationRow; kind: 'invitation' | 'reminder' }[]> {
    const owner = v.owner ?? randomUUID();
    const now = v.now.toISOString();
    const free = sql`(i.lease_until IS NULL OR i.lease_until < ${now})`;
    // Nothing goes out for a disabled questionnaire, nor for a project that is closed, archived
    // or still a draft (ADR 0003: a draft sends nothing until it is opened).
    const active = sql`EXISTS (SELECT 1 FROM questionnaires q WHERE q.id = i.questionnaire_id AND q.state = 'active')
      AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = i.project_id
        AND p.status IN (${sql.join([...CLOSED_PROJECT_STATUSES, 'draft'])}))`;
    // A revoked or expired link is not sent, nor reminded of.
    const live = sql`i.revoked_at IS NULL AND (i.expires_at IS NULL OR i.expires_at > ${now})`;
    const queued = await sql<Pick<InvitationRow, 'id'>>`
      SELECT TOP (${v.limit}) i.id FROM invitations i
      JOIN waves w ON w.id = i.wave_id
      WHERE i.status = 'queued' AND ${free} AND (w.send_at IS NULL OR w.send_at <= ${now}) AND ${active} AND ${live}
      ORDER BY i.queued_at, i.id`.execute(tx);
    const due = await sql<Pick<InvitationRow, 'id'>>`
      SELECT TOP (${v.limit}) i.id FROM invitations i
      JOIN waves w ON w.id = i.wave_id
      WHERE i.status = 'sent' AND i.completed_at IS NULL AND ${free} AND ${active} AND ${live}
        AND NOT EXISTS (SELECT 1 FROM cases c WHERE c.id = i.case_id AND c.status IN ('finalised', 'withdrawn'))
        AND i.reminders_sent < (SELECT COUNT(*) FROM OPENJSON(w.reminder_days))
        AND DATEADD(day, CAST(JSON_VALUE(w.reminder_days, CONCAT('$[', i.reminders_sent, ']')) AS int), i.sent_at) <= ${now}
      ORDER BY i.sent_at, i.id`.execute(tx);
    const ids = [...queued.rows.map((r) => r.id), ...due.rows.map((r) => r.id)];
    if (!ids.length) return [];
    const taken = await sql<InvitationRow>`
      UPDATE i SET lease_until = DATEADD(millisecond, ${v.leaseMs}, ${now}), lease_owner = ${owner}
      OUTPUT inserted.*
      FROM invitations i WITH (UPDLOCK, READPAST, ROWLOCK)
      WHERE i.id IN (${sql.join(ids)}) AND i.status IN ('queued', 'sent') AND ${free} AND ${live}`.execute(
      tx,
    );
    return taken.rows.map((r) => ({
      invitation: opened(r),
      kind: r.status === 'queued' ? 'invitation' : 'reminder',
    }));
  }

  /**
   * Right before a send: the lease is checked to be still `owner`'s, unexpired at `now`, on an
   * invitation still waiting for this kind of message, and extended by `leaseMs`; the first try of
   * the message is stamped (kept by a retry after a crash, which repeats the same request). Null:
   * the lease was lost (another dispatcher took it once it ran out) or the invitation moved on
   * (bounced, suppressed, completed, revoked): nothing is sent.
   */
  async claimSend(
    tx: MssqlTx,
    v: { id: string; owner: string; kind: 'invitation' | 'reminder'; now: Date; leaseMs: number },
  ): Promise<{ sendStartedAt: Date; sendAttempts: number; remindersSent: number } | null> {
    const now = v.now.toISOString();
    const waiting =
      v.kind === 'invitation'
        ? sql`status = 'queued'`
        : sql`status = 'sent' AND completed_at IS NULL`;
    // A first try older than SEND_IDENTITY_MS (the message waited for the calling hours, or for
    // the next run) is not repeated as such: the message is tried afresh, as a new request.
    const stale = new Date(v.now.getTime() - SEND_IDENTITY_MS).toISOString();
    // send_started_at is set by this very statement, so it is never NULL in its output.
    const res = await sql<
      Pick<InvitationRow, 'send_attempts' | 'reminders_sent'> & {
        // Set by this update when null.
        send_started_at: Date;
      }
    >`
      UPDATE invitations SET lease_until = DATEADD(millisecond, ${v.leaseMs}, ${now}),
        send_started_at = CASE WHEN send_started_at IS NULL OR send_started_at < ${stale}
          THEN ${now} ELSE send_started_at END
      OUTPUT inserted.send_started_at, inserted.send_attempts, inserted.reminders_sent
      WHERE id = ${v.id} AND lease_owner = ${v.owner} AND lease_until > ${now} AND ${waiting}
        AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${now})`.execute(tx);
    const r = res.rows[0];
    return r
      ? {
          sendStartedAt: r.send_started_at,
          sendAttempts: r.send_attempts,
          remindersSent: r.reminders_sent,
        }
      : null;
  }

  /**
   * The invitation went out (or a reminder did): recorded, and the lease let go. With `owner`,
   * only while the lease is still that dispatcher's (whoever took it since records instead). A
   * status reached meanwhile (bounced, suppressed, completed) stays: only 'queued' becomes 'sent'.
   * Returns whether it was recorded.
   */
  async markSent(
    tx: MssqlTx,
    id: string,
    kind: 'invitation' | 'reminder',
    opts: { owner?: string; at?: Date } = {},
  ): Promise<boolean> {
    const at = opts.at ? sql`${opts.at.toISOString()}` : sql`SYSDATETIMEOFFSET()`;
    const mine = opts.owner ? sql`AND lease_owner = ${opts.owner}` : sql``;
    const res = await sql`
      UPDATE invitations SET lease_until = NULL, lease_owner = NULL, send_started_at = NULL,
        last_error = NULL,
        sent_at = CASE WHEN ${kind} = 'invitation' AND status = 'queued' THEN ${at} ELSE sent_at END,
        status = CASE WHEN ${kind} = 'invitation' AND status = 'queued' THEN 'sent' ELSE status END,
        reminders_sent = reminders_sent + CASE WHEN ${kind} = 'reminder' THEN 1 ELSE 0 END,
        last_reminder_at = CASE WHEN ${kind} = 'reminder' THEN ${at} ELSE last_reminder_at END
      WHERE id = ${id} ${mine}`.execute(tx);
    return Number(res.numAffectedRows ?? 0) > 0;
  }

  /**
   * The send failed: the attempt is counted (in SQL, so none is lost) and, after `maxAttempts`, a
   * queued invitation is failed; the lease is let go. With `owner`, only while the lease is still
   * that dispatcher's. Returns whether it was recorded.
   */
  async markFailed(
    tx: MssqlTx,
    id: string,
    error: string,
    maxAttempts: number,
    opts: { owner?: string } = {},
  ): Promise<boolean> {
    const mine = opts.owner ? sql`AND lease_owner = ${opts.owner}` : sql``;
    const res = await sql`
      UPDATE invitations SET send_attempts = send_attempts + 1, last_error = ${error},
        lease_until = NULL, lease_owner = NULL, send_started_at = NULL,
        status = CASE WHEN send_attempts + 1 >= ${maxAttempts} AND status = 'queued' THEN 'failed' ELSE status END
      WHERE id = ${id} ${mine}`.execute(tx);
    return Number(res.numAffectedRows ?? 0) > 0;
  }

  /**
   * Lets `owner`'s leases go without sending (outside the calling hours, or the batch ran out of
   * time); `suppress` also marks a waiting invitation suppressed. A lease another dispatcher holds
   * now is left alone.
   */
  async releaseLeases(
    tx: MssqlTx,
    v: { ids: string[]; owner: string; suppress?: boolean },
  ): Promise<void> {
    for (const ids of chunks(v.ids, 500)) {
      if (!ids.length) continue;
      await sql`
        UPDATE invitations SET lease_until = NULL, lease_owner = NULL
          ${v.suppress ? sql`, status = CASE WHEN status IN ('queued', 'sent') THEN 'suppressed' ELSE status END` : sql``}
        WHERE id IN (${sql.join(ids)}) AND lease_owner = ${v.owner}`.execute(tx);
    }
  }

  async markSuppressed(tx: MssqlTx, id: string): Promise<void> {
    await tx
      .updateTable('invitations')
      .set({ status: 'suppressed', lease_until: null, lease_owner: null })
      .where('id', '=', id)
      .execute();
  }

  // Tracking (each is recorded once, the first time)

  async track(
    tx: MssqlTx,
    id: string,
    event: 'delivered' | 'opened' | 'clicked' | 'started',
  ): Promise<void> {
    const column = {
      delivered: 'delivered_at',
      opened: 'opened_at',
      clicked: 'clicked_at',
      started: 'started_at',
    }[event];
    await sql`UPDATE invitations SET ${sql.raw(column)} = SYSDATETIMEOFFSET() WHERE id = ${id} AND ${sql.raw(column)} IS NULL`.execute(
      tx,
    );
  }

  /** The respondent finished: the invitation is completed and tied to the interview. */
  async markCompleted(tx: MssqlTx, id: string, interviewId: string): Promise<void> {
    await tx
      .updateTable('invitations')
      .set({
        status: 'completed',
        completed_at: sql<Date>`COALESCE(completed_at, SYSDATETIMEOFFSET())`,
        interview_id: interviewId,
      })
      .where('id', '=', id)
      .execute();
  }

  /**
   * A bounce reported by the provider: noted on the invitation and, if hard, the address is never
   * mailed again. Returns whether it was recorded (it is not for an invitation that is gone).
   */
  async bounce(
    tx: MssqlTx,
    v: { tenantId: string; id: string; type: 'hard' | 'soft' | 'complaint' },
  ): Promise<boolean> {
    const inv = await this.invitation(tx, v.id);
    if (!inv) return false;
    await tx
      .updateTable('invitations')
      .set({
        status: v.type === 'soft' ? inv.status : 'bounced',
        bounced_at: sql<Date>`COALESCE(bounced_at, SYSDATETIMEOFFSET())`,
        bounce_type: v.type,
      })
      .where('id', '=', v.id)
      .execute();
    if (v.type !== 'soft' && inv.email)
      await this.suppress(tx, {
        tenantId: v.tenantId,
        email: inv.email,
        reason: v.type === 'hard' ? 'hard_bounce' : 'complaint',
      });
    return true;
  }

  // Suppressions

  async suppress(
    tx: MssqlTx,
    v: { tenantId: string; email: string; reason: 'hard_bounce' | 'complaint' | 'unsubscribe' },
  ): Promise<void> {
    // Sealed, with its keyed hash, which the unique index holds (an address not sealed yet is
    // found by its plain value).
    const hash = contactSeal.hash(v.email);
    await sql`
      IF NOT EXISTS (SELECT 1 FROM suppressions WHERE tenant_id = ${v.tenantId}
        AND (email_hash = ${hash} OR (email_hash IS NULL AND email = ${v.email})))
      BEGIN
        BEGIN TRY
          INSERT INTO suppressions (id, tenant_id, email, email_hash, reason)
          VALUES (${randomUUID()}, ${v.tenantId}, ${contactSeal.seal('suppressions.email', v.tenantId, v.email)}, ${hash}, ${v.reason});
        END TRY
        BEGIN CATCH
          IF ERROR_NUMBER() NOT IN (2601, 2627) THROW;
        END CATCH
      END`.execute(tx);
  }

  /** Which of the addresses must not be mailed (address comparison ignores case). */
  async suppressed(tx: MssqlTx, emails: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const part of chunks(emails, 1000)) {
      if (!part.length) continue;
      const byHash = new Map(part.map((e) => [contactSeal.hash(e), e.toLowerCase()]));
      const rows = await tx
        .selectFrom('suppressions')
        .select(['email', 'email_hash'])
        .where((eb) =>
          eb.or([
            eb('email_hash', 'in', [...byHash.keys()]),
            eb.and([eb('email_hash', 'is', null), eb('email', 'in', part)]),
          ]),
        )
        .execute();
      for (const r of rows)
        out.add(
          r.email_hash
            ? must(byHash.get(r.email_hash), 'the address of a suppressed hash')
            : r.email.toLowerCase(),
        );
    }
    return out;
  }

  async unsuppress(tx: MssqlTx, email: string): Promise<void> {
    await tx
      .deleteFrom('suppressions')
      .where((eb) =>
        eb.or([
          eb('email_hash', '=', contactSeal.hash(email)),
          eb.and([eb('email_hash', 'is', null), eb('email', '=', email)]),
        ]),
      )
      .execute();
  }

  // Open links

  async createOpenLink(
    tx: MssqlTx,
    v: { tenantId: string; projectId: string; questionnaireId: string; slug: string },
  ): Promise<string> {
    const id = randomUUID();
    await tx
      .insertInto('open_links')
      .values({
        id,
        tenant_id: v.tenantId,
        project_id: v.projectId,
        questionnaire_id: v.questionnaireId,
        slug: v.slug,
      })
      .execute();
    return id;
  }

  async setOpenLinkActive(tx: MssqlTx, id: string, active: boolean): Promise<void> {
    await tx.updateTable('open_links').set({ active }).where('id', '=', id).execute();
  }

  async openLink(tx: MssqlTx, id: string) {
    return tx.selectFrom('open_links').selectAll().where('id', '=', id).executeTakeFirst();
  }

  // Quick feedback

  async createPoint(
    tx: MssqlTx,
    v: {
      tenantId: string;
      projectId: string;
      name: string;
      question: Record<string, string>;
      faces?: 3 | 5;
      askComment?: boolean;
      slug: string;
      items?: unknown[];
    },
  ): Promise<string> {
    const id = randomUUID();
    await tx
      .insertInto('feedback_points')
      .values({
        id,
        tenant_id: v.tenantId,
        project_id: v.projectId,
        name: v.name,
        question: JSON.stringify(v.question),
        faces: v.faces ?? 3,
        ask_comment: v.askComment ?? true,
        slug: v.slug,
        items: JSON.stringify(v.items ?? []),
      })
      .execute();
    return id;
  }

  /** Changing the questions or the follow-up items raises the version (the answers kept say which they answered). */
  async updatePoint(
    tx: MssqlTx,
    id: string,
    v: {
      name?: string;
      question?: Record<string, string>;
      faces?: 3 | 5;
      askComment?: boolean;
      items?: unknown[];
      active?: boolean;
    },
  ): Promise<void> {
    const now = sql<Date>`SYSDATETIMEOFFSET()`;
    await tx
      .updateTable('feedback_points')
      .set({
        updated_at: now,
        ...(v.name !== undefined ? { name: v.name } : {}),
        ...(v.faces !== undefined ? { faces: v.faces } : {}),
        ...(v.askComment !== undefined ? { ask_comment: v.askComment } : {}),
        ...(v.active !== undefined ? { active: v.active } : {}),
        ...(v.question !== undefined ? { question: JSON.stringify(v.question) } : {}),
        ...(v.items !== undefined ? { items: JSON.stringify(v.items) } : {}),
        ...(v.question !== undefined || v.items !== undefined || v.faces !== undefined
          ? { version: sql<number>`version + 1` }
          : {}),
      })
      .where('id', '=', id)
      .execute();
  }

  async point(tx: MssqlTx, id: string) {
    const p = await tx
      .selectFrom('feedback_points')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return (
      p && {
        ...p,
        question: readJson<Record<string, string>>(p.question),
        items: readJson<unknown[]>(p.items),
      }
    );
  }

  async addResponse(
    tx: MssqlTx,
    v: {
      tenantId: string;
      pointId: string;
      score: number;
      channel?: 'link' | 'widget' | 'paper';
      ref?: string | null;
      comment?: string | null;
      editHash?: string | null;
      answers?: unknown;
    },
  ): Promise<string> {
    const id = randomUUID();
    await tx
      .insertInto('feedback_responses')
      .values({
        id,
        tenant_id: v.tenantId,
        point_id: v.pointId,
        score: v.score,
        channel: v.channel ?? 'link',
        ref: v.ref ?? null,
        comment: v.comment ?? null,
        edit_hash: v.editHash ?? null,
        answers: v.answers === undefined || v.answers === null ? null : JSON.stringify(v.answers),
      })
      .execute();
    return id;
  }

  /** The browser that answered adds its comment once, with the key it was given. */
  async addCommentOnce(
    tx: MssqlTx,
    v: { id: string; editHash: string; comment: string },
  ): Promise<boolean> {
    const r = await tx
      .updateTable('feedback_responses')
      .set({ comment: v.comment, edit_hash: null })
      .where('id', '=', v.id)
      .where('edit_hash', '=', v.editHash)
      .where('comment', 'is', null)
      .executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  /** Answers per score, and the average, of a point. */
  async scoreSummary(tx: MssqlTx, pointId: string) {
    const rows = await tx
      .selectFrom('feedback_responses')
      .select(['score', sql<number>`COUNT(*)`.as('n')])
      .where('point_id', '=', pointId)
      .groupBy('score')
      .orderBy('score')
      .execute();
    const total = rows.reduce((s, r) => s + r.n, 0);
    const sum = rows.reduce((s, r) => s + r.score * r.n, 0);
    return {
      total,
      average: total ? sum / total : null,
      byScore: Object.fromEntries(rows.map((r) => [r.score, r.n])),
    };
  }
}
