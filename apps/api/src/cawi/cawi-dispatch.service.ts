import { Inject, Injectable, Logger } from '@nestjs/common';
import { must, type ProjectSettings, withinHours } from '@wansurvey/schema';
import { randomUUID } from 'node:crypto';
import { RegistryService, parseContact } from '../registry/registry.service.js';
import { CasesService } from '../cases/cases.service.js';
import { decryptField } from '../common/crypto.js';
import { SEALED, keysOf } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import { CAWI_REPO, type CawiRepo, type CawiTx, type InvitationView } from './cawi-repo.js';
import { MAILER, type Mailer } from '../mail/mailer.js';
import { caseTimezone } from '../cati/queue.js';
import { SMS_PROVIDER, smsText, type SmsProvider } from '../sms/sms.js';
import {
  renderTemplate,
  type Template,
  type TemplateKind,
  type TemplateSenders,
} from './templates.js';
import { CawiLinks } from './cawi-links.js';
import { CawiTemplates } from './cawi-templates.service.js';

const MAX_SEND_ATTEMPTS = 5;
/**
 * A wave made without an end date for its links gets this one: so many days after it is sent (or
 * made). A personal link is a key to the respondent's answers for as long as it opens, and old
 * e-mails linger in mailboxes and logs; one that never expires is a choice made per link (its
 * end date can be cleared), not the default.
 */
/** E-mails per organisation and run of the dispatcher. */
export const DISPATCH_BATCH = 200;
/**
 * How long a dispatcher keeps the invitations it took; after that another run may take them. Each
 * send extends it from the moment the send starts, so it must stay well above the time one send
 * may take (the mailer's and the SMS provider's time limits).
 */
const DISPATCH_LEASE_MS = 10 * 60_000;
/**
 * A batch starts no send after this long; what is left goes back to the queue. Half the lease: a
 * batch that is slow (a mail server answering at its time limit) yields to the next run long
 * before the leases it has not reached could run out under it.
 */
export const DISPATCH_BUDGET_MS = DISPATCH_LEASE_MS / 2;

type InvitationRow = InvitationView;

/** Sends queued invitations and due reminders (called by the dispatcher, per organisation). */
@Injectable()
export class CawiDispatch {
  private readonly logger = new Logger('Cawi');

  constructor(
    @Inject(CAWI_REPO) private readonly repo: CawiRepo,
    private readonly cases: CasesService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    private readonly registry: RegistryService,
    private readonly links: CawiLinks,
    private readonly tpl: CawiTemplates,
  ) {}

  /**
   * Sends queued invitations and due reminders of one organisation. Returns how many went out.
   * A batch is taken under a lease in one short transaction, stamped with a token of this run;
   * then each message is prepared, sent and recorded on its own, so a lost worker or a failed
   * commit resends at most the one message in flight, and no row stays locked while the mail
   * server answers. Right before each send the lease is checked to be still this run's (and
   * extended): a batch that outlived its lease sends nothing another dispatcher has taken since,
   * and what it records is conditional on the same token (I2). A batch starts no send after
   * `DISPATCH_BUDGET_MS`; what is left goes back to the queue for the next run.
   */
  async dispatch(tenantId: string, now = new Date(), limit = DISPATCH_BATCH) {
    const owner = randomUUID();
    const started = Date.now();
    // The run's clock: `now` (tests pass their own) plus the time the batch has taken.
    const clock = () => new Date(now.getTime() + (Date.now() - started));
    const batch = await this.repo.inTenant(tenantId, (t) =>
      t.leaseBatch(now, limit, new Date(now.getTime() + DISPATCH_LEASE_MS), owner),
    );

    let sent = 0;
    let done = 0;
    const memo = new Map<string, Promise<unknown>>();
    for (const { inv, kind } of batch) {
      if (Date.now() - started > DISPATCH_BUDGET_MS) break;
      done++;
      try {
        if (await this.sendOne(tenantId, inv, kind, owner, clock(), memo)) sent++;
      } catch (e) {
        // The lease runs out and a later run tries again.
        this.logger.error(`Invitation ${inv.id} not sent: ${(e as Error).message}`);
      }
    }
    if (done < batch.length) {
      const left = batch.slice(done).map((b) => b.inv.id);
      await this.repo
        .inTenant(tenantId, (t) => t.releaseLeases(left, owner))
        .catch((e: unknown) =>
          // Their leases run out instead.
          this.logger.warn(`Leases not released: ${(e as Error).message}`),
        );
    }

    // Waves whose invitations have all left are sent.
    await this.repo.inTenant(tenantId, (t) => t.markWavesSent());
    return sent;
  }

  /**
   * Prepares one message and claims its send (short transaction), sends it (none), records the
   * result (short). False: not sent (suppressed, outside the calling hours, the lease lost, or
   * the send failed).
   */
  private async sendOne(
    tenantId: string,
    inv: InvitationRow,
    kind: TemplateKind,
    owner: string,
    now: Date,
    memo: Map<string, Promise<unknown>>,
  ) {
    const once = <T>(key: string, load: () => Promise<T>) => {
      if (!memo.has(key)) memo.set(key, load());
      return memo.get(key) as Promise<T>;
    };
    const prepared = await this.repo.inTenant(tenantId, async (t) => {
      const message = await this.prepare(t, inv, kind, owner, now, once);
      if (!message) return null;
      const claim = await t.claimSend(
        inv.id,
        owner,
        kind,
        now,
        new Date(now.getTime() + DISPATCH_LEASE_MS),
      );
      if (!claim) {
        this.logger.warn(`Invitation ${inv.id} skipped: its lease ran out or it changed meanwhile`);
        return null;
      }
      return { ...message, claim };
    });
    if (!prepared) return false;
    const to = must(inv.email, 'the address of an invitation in the send queue');
    const token = decryptField(inv.tokenEnc, keysOf(this.config), SEALED.invitationToken(tenantId));
    // Which message this is: the invitation (0) or the reminder's number.
    const n = kind === 'invitation' ? 0 : prepared.claim.remindersSent + 1;
    try {
      if ('sms' in prepared) {
        const firstName =
          typeof prepared.case.first_name === 'string' ? prepared.case.first_name : undefined;
        await this.sms.send({
          to,
          text: smsText(kind, inv.language, { link: this.links.clickUrl(token), firstName }),
          // Per message, attempt and first try: a resend after a crash repeats the request (the
          // provider drops it); one after a recorded failure, or long after, is a new request (I3).
          idempotencyKey: `inv:${inv.id}:${n}:${prepared.claim.sendAttempts}:${prepared.claim.sendStartedAt.getTime()}`,
          firstSentAt: prepared.claim.sendStartedAt,
        });
      } else {
        const t = renderTemplate(prepared.template, {
          case: prepared.case,
          link: this.links.clickUrl(token),
          unsubscribe: this.links.unsubscribeUrl(inv.id),
          senders: prepared.senders,
        });
        await this.mailer.send({
          to,
          subject: t.subject,
          text: t.body,
          html: htmlBody(
            t.body,
            prepared.settings.cawi.trackOpens ? this.links.pixelUrl(inv.id) : null,
          ),
          // Without a sender name of its own, the e-mail comes from the organisation: an address
          // alone reads as spam to someone who has never heard of it.
          ...(prepared.settings.cawi.senderName || prepared.senders.org
            ? { fromName: prepared.settings.cawi.senderName || prepared.senders.org }
            : {}),
          headers: {
            'List-Unsubscribe': `<${this.links.unsubscribeUrl(inv.id)}>`,
            'X-WanSurvey-Invitation': inv.id,
          },
          // SMTP sends at least once; the Message-ID made from this key is the same on a resend,
          // so mail servers and clients that dedupe by it show one (I3).
          idempotencyKey: `inv:${inv.id}:${n}`,
        });
      }
    } catch (e) {
      await this.record(tenantId, inv.id, owner, kind, now, (e as Error).message.slice(0, 500));
      return false;
    }
    await this.record(tenantId, inv.id, owner, kind, now, null);
    return true;
  }

  /**
   * What one message needs, read in the claim's transaction; null when it is not to be sent now
   * (suppressed, on the no-contact list, or an SMS outside the respondent's calling hours), with
   * the lease let go.
   */
  private async prepare(
    t: CawiTx,
    inv: InvitationRow,
    kind: TemplateKind,
    owner: string,
    now: Date,
    once: <T>(key: string, load: () => Promise<T>) => Promise<T>,
  ): Promise<
    | { sms: true; case: Record<string, unknown> }
    | {
        case: Record<string, unknown>;
        settings: ProjectSettings;
        template: Template;
        senders: TemplateSenders;
      }
    | null
  > {
    if (await t.isSuppressed(must(inv.email, 'the address of an invitation in the send queue'))) {
      await t.releaseLeases([inv.id], owner, true);
      return null;
    }
    // The no-contact list (ADR 0002): the address, or any contact of the case, for the web channel.
    const { tx, tenantId: tid } = t.handle();
    const known = inv.caseId ? await this.registry.store.contactsOfCase(tx, inv.caseId) : [];
    const mail = parseContact(inv.email ?? '');
    const asked = [...known, ...(mail ? [mail] : [])];
    if (asked.length && (await this.registry.blocked(tx, tid, asked, ['CAWI'])).size) {
      await t.releaseLeases([inv.id], owner, true);
      return null;
    }
    const waveId = inv.waveId;
    const channel =
      waveId && (await once(`channel:${waveId}`, () => t.waveChannel(inv.projectId, waveId)));
    const c = inv.caseId ? await t.caseSample(inv.caseId) : null;
    if (channel === 'sms') {
      // Only inside the calling hours of the respondent's time zone; otherwise it waits.
      const settings = await once(`settings:${inv.projectId}`, () =>
        this.cases.settings(t, inv.projectId),
      );
      const project = await once(`project:${inv.projectId}`, () =>
        this.cases.project(t, inv.projectId),
      );
      const sample = c ? this.cases.pii.read(c) : {};
      const tz = caseTimezone(sample.timezone, project.timezone);
      if (!withinHours(now, tz, settings.cati.callingHours)) {
        await t.releaseLeases([inv.id], owner);
        return null;
      }
      return { sms: true as const, case: sample };
    }
    const settings = await once(`settings:${inv.projectId}`, () =>
      this.cases.settings(t, inv.projectId),
    );
    const template = await once(`template:${inv.projectId}:${kind}:${inv.language}`, () =>
      this.tpl.templateFor(t, inv.projectId, kind, inv.language),
    );
    const senders = await once(`senders:${inv.projectId}`, () => t.senders(inv.projectId));
    return {
      case: c ? this.cases.pii.read(c) : {},
      settings,
      template,
      senders,
    };
  }

  /**
   * The send's result, recorded only while this run still holds the lease: the attempt counted in
   * SQL, and a status reached meanwhile (a bounce, a suppression) left as it is. `error` null: sent.
   */
  private async record(
    tenantId: string,
    id: string,
    owner: string,
    kind: TemplateKind,
    at: Date,
    error: string | null,
  ) {
    const recorded = await this.repo.inTenant(tenantId, (t) =>
      error === null
        ? t.markSent(id, owner, kind, at)
        : t.markFailed(id, owner, error, MAX_SEND_ATTEMPTS),
    );
    if (!recorded)
      this.logger.warn(
        `Invitation ${id}: the lease ran out during the send; its result is left to the run that holds it now`,
      );
  }
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The text body as simple HTML, links made clickable, with the open pixel. */
export function htmlBody(text: string, pixel: string | null) {
  const html = escapeHtml(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
    .replace(/\n/g, '<br>\n');
  const img = pixel ? `<img src="${escapeHtml(pixel)}" width="1" height="1" alt="">` : '';
  return `<!doctype html><html><body style="font-family:sans-serif;line-height:1.5">${html}${img}</body></html>`;
}
