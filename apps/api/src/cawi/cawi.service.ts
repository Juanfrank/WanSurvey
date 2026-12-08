import {
  BadRequestException,
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  type OnModuleInit,
} from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { must } from '@wansurvey/schema';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { uuidv7 } from 'uuidv7';
import {
  projectSettings,
  withinHours,
  type CawiTheme,
  type ProjectSettings,
} from '@wansurvey/schema';
import { z } from 'zod';
import { DisplayName } from '../common/zod.js';
import { compileRule, ruleError } from '../cases/case-logic.js';
import { RegistryService, parseContact } from '../registry/registry.service.js';
import { CasesService } from '../cases/cases.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { decryptField, encryptField, randomToken, sha256Hex } from '../common/crypto.js';
import { contactSeal, keysOf, SEALED } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Engine } from '../db/engine.js';
import type { InterviewRow } from '../interviews/interviews-repo.js';
import { EDITABLE, fieldedIn, InterviewsService } from '../interviews/interviews.service.js';
import {
  CAWI_REPO,
  type CawiRepo,
  type CawiTx,
  type InvitationView,
  type LinkPage,
  type NewInvitationRow,
  type TargetView,
} from './cawi-repo.js';
import { closedCode } from '../questionnaires/state.js';
import { DeviceId, RespondentSyncItem, SubmitBody } from '../interviews/schemas.js';
import { MAILER, type Mailer } from '../mail/mailer.js';
import { caseTimezone } from '../cati/queue.js';
import {
  isE164,
  isOptOut,
  maskPhone,
  SMS_PROVIDER,
  segments,
  smsSends,
  smsText,
  type SmsProvider,
} from '../sms/sms.js';
import {
  TEMPLATE_KINDS,
  defaultTemplate,
  renderTemplate,
  templateProblems,
  type Template,
  type TemplateKind,
} from './templates.js';

export const TemplateBody = z.strictObject({
  kind: z.enum(TEMPLATE_KINDS),
  language: z.string().min(2).max(16),
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(20_000),
});

export const WaveBody = z.strictObject({
  name: DisplayName,
  questionnaireId: z.uuid(),
  filter: z.string().max(2000).optional(),
  reminderDays: z.array(z.number().int().min(1).max(90)).max(5).default([]),
  sendAt: z.iso.datetime({ offset: true }).optional(),
  bouncesToCati: z.boolean().default(false),
  /** email or sms: invitations are sent; links: a personal link per case, nothing sent. */
  channel: z.enum(['email', 'sms', 'links']).default('email'),
  /**
   * When its personal links stop opening the survey (each link can change it); none: the
   * default, LINK_DEFAULT_DAYS after the wave is sent.
   */
  linksExpireAt: z.iso.datetime({ offset: true }).optional(),
});

/** A personal link's own end date; null: it does not expire. */
export const LinkExpiryBody = z.strictObject({
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
});

export const OpenLinkBody = z.strictObject({
  active: z.boolean(),
  questionnaireId: z.uuid().optional(),
});

/** Answers known beforehand, by the link parameter of the question they feed. */
export const PrefilledLinkBody = z.strictObject({
  answers: z
    .record(z.string().min(1).max(64), z.union([z.string().max(500), z.number(), z.boolean()]))
    .refine((a) => Object.keys(a).length > 0 && Object.keys(a).length <= 50, {
      message: 'Between 1 and 50 answers',
    }),
});

export const WebhookBody = z.object({
  events: z
    .array(
      z.object({
        invitationId: z.uuid(),
        type: z.enum(['delivered', 'bounce', 'complaint']),
        bounceType: z.enum(['hard', 'soft']).optional(),
        reason: z.string().max(500).optional(),
      }),
    )
    .max(500),
});

export const RespondentSync = RespondentSyncItem.extend({ deviceId: DeviceId });

/**
 * The most one respondent's interview keeps, in characters of stored text (about 2 MB): its
 * changes and paradata as recorded, plus its latest snapshot (L3). A respondent answering a long
 * questionnaire stays far below it; a script replaying changes to fill the database stops there.
 */
export const RESPONDENT_MAX_STORED = 2_000_000;

/** The characters a value takes stored as JSON (what SQL Server keeps, two bytes each). */
const storedChars = (v: unknown) =>
  // JSON.stringify gives undefined, not text, for a function or a symbol.
  v === undefined || v === null ? 0 : ((JSON.stringify(v) as string | undefined) ?? '').length;

const MAX_SEND_ATTEMPTS = 5;
/**
 * A wave made without an end date for its links gets this one: so many days after it is sent (or
 * made). A personal link is a key to the respondent's answers for as long as it opens, and old
 * e-mails linger in mailboxes and logs; one that never expires is a choice made per link (its
 * end date can be cleared), not the default.
 */
export const LINK_DEFAULT_DAYS = 180;

/** What a derived identifier is for (each has its own key, so one cannot stand for the other). */
type LinkPurpose = 'open' | 'unsubscribe';
/** 32 hex digits of the invitation id, then 22 characters of its keyed hash. */
const DERIVED_ID = /^([0-9a-f]{32})([A-Za-z0-9_-]{22})$/;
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
type TargetRow = TargetView;

const lower = (e: string) => e.trim().toLowerCase();

/**
 * Web surveys by e-mail (spec §6.4, §8; decisions W1–W7): templates, waves of invitations
 * with reminders, delivery tracking, bounces and unsubscribes, and the respondent's side of
 * the interview runtime, reached with a link token instead of a sign-in.
 */
/** A survey of a draft project: it opens once the project does (409, ADR 0003). */
const surveyNotOpen = () =>
  new ConflictException({ code: 'PROJECT_NOT_OPEN', message: 'This survey is not open yet' });

/** A personal link withdrawn by the project, or past its end date, no longer opens the survey. */
function assertLinkOpens(inv: {
  revokedAt: Date | null;
  expiresAt: Date | null;
  projectClosed?: boolean;
  projectDraft?: boolean;
}) {
  // The project was closed: fieldwork is over, no answer is taken any more.
  if (inv.projectClosed)
    throw new GoneException({ code: 'PROJECT_CLOSED', message: 'This survey is closed' });
  // The project is still being set up: no answer is taken yet (ADR 0003).
  if (inv.projectDraft) throw surveyNotOpen();
  if (inv.revokedAt)
    throw new GoneException({ code: 'LINK_REVOKED', message: 'This link was withdrawn' });
  if (inv.expiresAt && inv.expiresAt.getTime() <= Date.now())
    throw new GoneException({ code: 'LINK_EXPIRED', message: 'This link has expired' });
}

@Injectable()
export class CawiService implements OnModuleInit {
  private readonly logger = new Logger('Cawi');

  constructor(
    @Inject(CAWI_REPO) private readonly repo: CawiRepo,
    private readonly engine: Engine,
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    private readonly registry: RegistryService,
    @Inject(ThrottlerStorage) private readonly throttle: ThrottlerStorage,
  ) {}

  onModuleInit() {
    // A finished web interview completes its invitation.
    this.runtime.onSubmitted(async (t, row) => {
      if (row.mode !== 'CAWI') return;
      await this.repo.extend(t).completeInvitation(row.id);
    });
  }

  // -------------------------------------------------------------------------
  // Links
  // -------------------------------------------------------------------------

  private get webBase() {
    return this.config.PUBLIC_SURVEY_URL ?? this.config.PUBLIC_URL;
  }
  surveyUrl(token: string) {
    return `${this.webBase}/s/${token}`;
  }
  private clickUrl(token: string) {
    return `${this.config.PUBLIC_URL}/api/v1/t/c/${token}`;
  }
  private pixelUrl(invitationId: string) {
    return `${this.config.PUBLIC_URL}/api/v1/t/o/${this.derivedId(invitationId, 'open')}.gif`;
  }
  private unsubscribeUrl(invitationId: string) {
    return `${this.webBase}/u/${this.derivedId(invitationId, 'unsubscribe')}`;
  }

  /**
   * The open pixel and the unsubscribe link do not carry the survey token: mail proxies, image
   * caches and link scanners fetch and log them, and the token opens the respondent's answers.
   * They carry the invitation's id with a keyed hash of it (a key per purpose, derived from
   * the index root with HKDF, as the search index of personal data is), which the server can
   * check and nobody else can make; it records an open or an opt-out, and opens nothing.
   */
  private derivedId(invitationId: string, purpose: LinkPurpose) {
    const hex = invitationId.replace(/-/g, '').toLowerCase();
    return hex + this.linkMac(hex, purpose);
  }

  private linkMac(hex: string, purpose: LinkPurpose) {
    const key = (this.linkKeys[purpose] ??= Buffer.from(
      // From the index root: links already sent keep working when the encryption key rotates.
      keysOf(this.config).derive(`wansurvey-cawi-${purpose}`),
    ));
    return createHmac('sha256', key).update(hex).digest('base64url').slice(0, 22);
  }
  private readonly linkKeys: Partial<Record<LinkPurpose, Buffer>> = {};

  /** The invitation id a derived identifier stands for; null when it is not one, or forged. */
  private fromDerivedId(value: string, purpose: LinkPurpose): string | null {
    const [, h, mac] = DERIVED_ID.exec(value) ?? [];
    if (!h || !mac) return null;
    const expected = Buffer.from(this.linkMac(h, purpose));
    const given = Buffer.from(mac);
    if (!timingSafeEqual(expected, given)) return null;
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  /** A new link token: the raw value goes in the link only (W1). */
  private newToken(t: { handle(): { tenantId: string } }) {
    const token = randomToken(24);
    return {
      token,
      tokenHash: sha256Hex(token),
      tokenEnc: encryptField(
        token,
        keysOf(this.config),
        SEALED.invitationToken(t.handle().tenantId),
      ),
    };
  }

  // -------------------------------------------------------------------------
  // Templates
  // -------------------------------------------------------------------------

  private async languages(t: CawiTx, projectId: string) {
    const languages = await t.projectLanguages(projectId);
    if (!languages)
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
    return [...new Set(['es', ...languages])];
  }

  /** Every kind × project language, the project's own wording or the default. */
  async templates(t: CawiTx, projectId: string) {
    const own = await t.ownTemplates(projectId);
    const out = [];
    for (const language of await this.languages(t, projectId))
      for (const kind of TEMPLATE_KINDS) {
        const x = own.find((o) => o.kind === kind && o.language === language);
        const d = defaultTemplate(kind, language);
        out.push({
          kind,
          language,
          subject: x?.subject ?? d.subject,
          body: x?.body ?? d.body,
          custom: !!x,
        });
      }
    return out;
  }

  async saveTemplate(
    t: CawiTx,
    ctx: AuthContext,
    projectId: string,
    body: z.infer<typeof TemplateBody>,
  ) {
    const problems = templateProblems(body);
    if (problems.length)
      throw new BadRequestException({
        code: 'TEMPLATE_INVALID',
        message: `Unknown or missing placeholders: ${problems.join(', ')}`,
        problems,
      });
    await t.saveTemplate(projectId, ctx.userId, body);
    return this.templates(t, projectId);
  }

  private async templateFor(t: CawiTx, projectId: string, kind: TemplateKind, language: string) {
    return (await t.template(projectId, kind, language)) ?? defaultTemplate(kind, language);
  }

  // -------------------------------------------------------------------------
  // Waves
  // -------------------------------------------------------------------------

  async createWave(t: CawiTx, ctx: AuthContext, projectId: string, body: z.infer<typeof WaveBody>) {
    if (body.filter) {
      const err = ruleError(body.filter);
      if (err) throw new BadRequestException({ code: 'BAD_FILTER', message: err });
    }
    if (!(await t.hasQuestionnaire(projectId, body.questionnaireId)))
      throw new BadRequestException({ code: 'NOT_FOUND', message: 'Unknown questionnaire' });
    // Links made already expired would open nothing (and e-mails would never leave).
    if (body.linksExpireAt && new Date(body.linksExpireAt).getTime() <= Date.now())
      throw new BadRequestException({
        code: 'LINKS_EXPIRY_PAST',
        message: 'The links would expire before they are made',
      });
    await this.runtime.latestVersion(t, projectId, body.questionnaireId, 'CAWI');
    return t.insertWave({
      projectId,
      questionnaireId: body.questionnaireId,
      name: body.name,
      filter: body.filter?.trim() || null,
      reminderDays: [...body.reminderDays].sort((a, b) => a - b),
      sendAt: body.sendAt ? new Date(body.sendAt) : null,
      bouncesToCati: body.bouncesToCati,
      channel: body.channel,
      linksExpireAt: body.linksExpireAt
        ? new Date(body.linksExpireAt)
        : new Date(
            (body.sendAt ? new Date(body.sendAt).getTime() : Date.now()) +
              LINK_DEFAULT_DAYS * 86_400_000,
          ),
      createdBy: ctx.userId,
    });
  }

  /** Waves with their funnel: sent → delivered → opened → clicked → started → completed. */
  async listWaves(t: CawiTx, projectId: string) {
    const ws = await t.waves(projectId);
    const counts = await t.waveCounts(projectId);
    return ws.map((w) => {
      const c = counts.find((x) => x.waveId === w.id);
      return {
        ...w,
        funnel: {
          total: c?.total ?? 0,
          queued: c?.queued ?? 0,
          sent: c?.sent ?? 0,
          delivered: c?.delivered ?? 0,
          opened: c?.opened ?? 0,
          clicked: c?.clicked ?? 0,
          started: c?.started ?? 0,
          completed: c?.completed ?? 0,
          bounced: c?.bounced ?? 0,
          suppressed: c?.suppressed ?? 0,
          failed: c?.failed ?? 0,
          reminders: c?.reminders ?? 0,
        },
      };
    });
  }

  /** The cases of a wave that its rule lets through, with their samples opened. */
  private async candidatesOf(
    t: CawiTx,
    projectId: string,
    w: { questionnaireId: string; filter: string | null },
  ) {
    const match = compileRule(w.filter);
    return (await t.waveCandidates(projectId, w.questionnaireId))
      .map((r) => ({ ...r, sample: this.cases.pii.read(r) }))
      .filter(match);
  }

  /** The language of an invitation: the case's own when the questionnaire has it. */
  private languageOf(sample: Record<string, unknown>, compiled: CompiledQuestionnaire) {
    return typeof sample.language === 'string' &&
      compiled.questionnaire.languages.includes(sample.language)
      ? sample.language
      : compiled.questionnaire.defaultLanguage;
  }

  /**
   * Queues an invitation for every eligible case of the wave: matching its rule, not
   * finished, with a usable e-mail address that is not suppressed, and only once the project
   * has declared its lawful basis for e-mailing (W4). The dispatcher sends them.
   */
  async sendWave(t: CawiTx, ctx: AuthContext, projectId: string, waveId: string, confirm = false) {
    const settings = await this.cases.settings(t, projectId);
    const channel = await t.waveChannel(projectId, waveId);
    if (channel === 'links') return this.makeLinks(t, ctx, projectId, waveId);
    if (channel === 'sms') return this.sendSmsWave(t, ctx, projectId, waveId, confirm);
    if (!settings.cawi.lawfulBasis)
      throw new BadRequestException({
        code: 'NO_LAWFUL_BASIS',
        message: 'Declare the lawful basis for e-mailing this sample first',
      });
    const w = await t.lockWave(projectId, waveId);
    if (!w) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Wave not found' });
    if (w.status !== 'draft')
      throw new ConflictException({ code: 'WAVE_SENT', message: 'This wave has been sent' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const compiled = v.compiled;
    const candidates = await this.candidatesOf(t, projectId, w);
    const emails = await t.emailContacts(candidates.map((c) => c.id));
    const suppressed = await t.suppressedHashes();
    const skipped = { noEmail: 0, suppressed: 0, optedOut: 0 };
    const rows: NewInvitationRow[] = [];
    for (const c of candidates) {
      const all = emails.filter((e) => e.caseId === c.id);
      const usable = all.filter((e) => (e.consent as { email?: boolean }).email !== false);
      const e = usable.find((x) => !suppressed.has(contactSeal.hash(x.value)));
      if (!all.length) skipped.noEmail++;
      else if (!usable.length) skipped.optedOut++;
      else if (!e) skipped.suppressed++;
      if (!e) continue;
      const { tokenHash, tokenEnc } = this.newToken(t);
      rows.push({
        projectId,
        questionnaireId: w.questionnaireId,
        waveId: w.id,
        caseId: c.id,
        contactId: e.id,
        email: lower(e.value),
        tokenHash,
        tokenEnc,
        language: this.languageOf(c.sample, compiled),
      });
    }
    await t.insertInvitations(rows);
    await t.setWaveStatus(w.id, 'sending');
    await this.cases.events(
      t,
      ctx.userId,
      rows.map((r) => ({ caseId: r.caseId, type: 'invited', details: { waveId: w.id } })),
    );
    return { queued: rows.length, skipped };
  }

  // -------------------------------------------------------------------------
  // SMS (ADR 0001, decision 4)
  // -------------------------------------------------------------------------

  /**
   * Who an SMS wave would write to: the cases its rule lets through, each with a valid
   * E.164 number the person has not refused and that is not on the list of those who asked
   * to stop. The list is shared with e-mail (numbers and addresses cannot be mistaken).
   */
  private async smsPlan(
    t: CawiTx,
    projectId: string,
    w: { questionnaireId: string; filter: string | null },
    compiled: CompiledQuestionnaire,
  ) {
    const candidates = await this.candidatesOf(t, projectId, w);
    const phones = await t.phoneContacts(candidates.map((c) => c.id));
    const suppressed = await t.suppressedHashes();
    const skipped = { noPhone: 0, badNumber: 0, suppressed: 0, optedOut: 0 };
    const rows: { c: (typeof candidates)[number]; phone: { id: string; value: string } }[] = [];
    for (const c of candidates) {
      const all = phones.filter((p) => p.caseId === c.id);
      const usable = all.filter((p) => (p.consent as { sms?: boolean }).sms !== false);
      const valid = usable.filter((p) => isE164(p.value));
      const open = valid.find((p) => !suppressed.has(contactSeal.hash(p.value)));
      if (!all.length) skipped.noPhone++;
      else if (!usable.length) skipped.optedOut++;
      else if (!valid.length) skipped.badNumber++;
      else if (!open) skipped.suppressed++;
      if (open) rows.push({ c, phone: open });
    }
    return { rows, skipped, compiled };
  }

  /** What sending an SMS wave would do and cost, before it is sent. */
  async previewSmsWave(t: CawiTx, projectId: string, waveId: string) {
    const w = await t.lockWave(projectId, waveId);
    if (!w) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Wave not found' });
    if ((await t.waveChannel(projectId, waveId)) !== 'sms')
      throw new BadRequestException({ code: 'NOT_SMS', message: 'This wave is not an SMS wave' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const plan = await this.smsPlan(t, projectId, w, v.compiled);
    // The longest text a recipient could get: the link is as long as a real one.
    const sample = smsText('invitation', 'es', {
      link: this.clickUrl('x'.repeat(32)),
      firstName: 'Nombre',
    });
    const seg = segments(sample).count;
    const reminders = w.reminderDays.length;
    const messages = plan.rows.length * (1 + reminders);
    return {
      recipients: plan.rows.length,
      skipped: plan.skipped,
      reminders,
      segmentsPerMessage: seg,
      estimatedSegments: messages * seg,
      estimatedCost: Math.round(messages * seg * this.config.SMS_PRICE_PER_SEGMENT * 100) / 100,
      confirmAbove: this.config.SMS_CONFIRM_ABOVE,
      needsConfirmation: plan.rows.length > this.config.SMS_CONFIRM_ABOVE,
    };
  }

  private async sendSmsWave(
    t: CawiTx,
    ctx: AuthContext,
    projectId: string,
    waveId: string,
    confirm: boolean,
  ) {
    // The console provider of the production template only logs: a wave would be marked sent and
    // reach nobody, so it is refused until a real provider is set.
    if (!smsSends(this.config))
      throw new BadRequestException({
        code: 'SMS_NOT_CONFIGURED',
        message: 'No SMS provider is set up (SMS_PROVIDER=console): nothing would be sent',
      });
    const settings = await this.cases.settings(t, projectId);
    if (!settings.cawi.lawfulBasis)
      throw new BadRequestException({
        code: 'NO_LAWFUL_BASIS',
        message: 'Declare the lawful basis for contacting this sample first',
      });
    const w = await t.lockWave(projectId, waveId);
    if (!w) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Wave not found' });
    if (w.status !== 'draft')
      throw new ConflictException({ code: 'WAVE_SENT', message: 'This wave has been sent' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const compiled = v.compiled;
    const plan = await this.smsPlan(t, projectId, w, compiled);
    // A large wave costs real money: it is sent only on a second, explicit confirmation.
    if (plan.rows.length > this.config.SMS_CONFIRM_ABOVE && !confirm)
      throw new ConflictException({
        code: 'CONFIRM_REQUIRED',
        message: `This wave writes to ${plan.rows.length} numbers; confirm to send it`,
        recipients: plan.rows.length,
        confirmAbove: this.config.SMS_CONFIRM_ABOVE,
      });
    const rows: NewInvitationRow[] = plan.rows.map(({ c, phone }) => {
      const { tokenHash, tokenEnc } = this.newToken(t);
      return {
        projectId,
        questionnaireId: w.questionnaireId,
        waveId: w.id,
        caseId: c.id,
        contactId: phone.id,
        // The invitation's address: here, the number.
        email: phone.value,
        tokenHash,
        tokenEnc,
        language: this.languageOf(c.sample, compiled),
      };
    });
    await t.insertInvitations(rows);
    await t.setWaveStatus(w.id, 'sending');
    await this.cases.events(
      t,
      ctx.userId,
      rows.map((r) => ({
        caseId: r.caseId,
        type: 'invited',
        details: { waveId: w.id, channel: 'sms' },
      })),
    );
    return { queued: rows.length, skipped: plan.skipped };
  }

  /**
   * A reply from a respondent, handed over by the provider: a stop word puts the number on the
   * list of those never written to again, in every organisation that wrote to it: closed ones
   * too (single-tenant mode), so the opt-out holds once they open again.
   */
  async smsInbound(body: { from: string; text: string }) {
    const from = body.from.replace(/[\s()-]/g, '');
    if (!isOptOut(body.text) || !isE164(from)) return { optedOut: 0 };
    let n = 0;
    for (const tenantId of await this.engine.tenantsInvitedAt(from, { evenClosed: true })) {
      await this.repo.inTenantForOptOut(tenantId, async (t) => {
        await t.suppress(from, 'unsubscribe');
        n++;
      });
    }
    return { optedOut: n };
  }

  /**
   * A "links only" wave: a personal link for every eligible case matching its rule, e-mail
   * or not. Nothing is sent; the links are listed and downloaded (W7).
   */
  private async makeLinks(t: CawiTx, ctx: AuthContext, projectId: string, waveId: string) {
    const w = await t.lockWave(projectId, waveId);
    if (!w) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Wave not found' });
    if (w.status !== 'draft')
      throw new ConflictException({ code: 'WAVE_SENT', message: 'This wave has been sent' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const compiled = v.compiled;
    const candidates = await this.candidatesOf(t, projectId, w);
    const rows: NewInvitationRow[] = candidates.map((c) => {
      const token = this.newToken(t);
      return {
        projectId,
        questionnaireId: w.questionnaireId,
        waveId: w.id,
        caseId: c.id,
        status: 'link',
        tokenHash: token.tokenHash,
        tokenEnc: token.tokenEnc,
        language: this.languageOf(c.sample, compiled),
      };
    });
    await t.insertInvitations(rows);
    await t.setWaveStatus(w.id, 'sent');
    await this.cases.events(
      t,
      ctx.userId,
      rows.map((r) => ({ caseId: r.caseId, type: 'link_made', details: { waveId: w.id } })),
    );
    return { queued: 0, links: rows.length, skipped: { noEmail: 0, suppressed: 0, optedOut: 0 } };
  }

  /**
   * A page of the personal links of a wave, one per case, with how far each got and until when
   * it opens: in case external id order, after the link given (keyset paging, L18).
   */
  async waveLinks(t: CawiTx, projectId: string, waveId: string, page: LinkPage) {
    const rows = await t.waveLinkRows(projectId, waveId, page);
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id,
      externalId: r.externalId,
      url: this.surveyUrl(
        decryptField(r.tokenEnc, keysOf(this.config), SEALED.invitationToken(t.handle().tenantId)),
      ),
      status: r.completedAt
        ? 'completed'
        : r.revokedAt
          ? 'revoked'
          : r.expiresAt && r.expiresAt.getTime() <= now
            ? 'expired'
            : r.startedAt
              ? 'started'
              : 'notStarted',
      expiresAt: r.expiresAt,
      revokedAt: r.revokedAt,
    }));
  }

  /** A personal link's own end date (the controller logs it). */
  async setLinkExpiry(
    t: CawiTx,
    projectId: string,
    waveId: string,
    linkId: string,
    expiresAt: string | null,
  ) {
    if (!(await t.lockWave(projectId, waveId)))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Outreach not found' });
    if (!(await t.setLinkExpiry(waveId, linkId, expiresAt ? new Date(expiresAt) : null)))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
  }

  /** Withdraws a personal link, handed to the wrong person or forwarded (the controller logs it). */
  async revokeLink(t: CawiTx, ctx: AuthContext, projectId: string, waveId: string, linkId: string) {
    if (!(await t.lockWave(projectId, waveId)))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Outreach not found' });
    if (!(await t.revokeLink(waveId, linkId, ctx.userId)))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
  }

  suppressionList(t: CawiTx) {
    return t.suppressionList();
  }

  // -------------------------------------------------------------------------
  // Open link (W6)
  // -------------------------------------------------------------------------

  async openLink(t: CawiTx, projectId: string) {
    const l = await t.openLinkOf(projectId);
    return l ? { ...l, url: `${this.webBase}/o/${l.slug}` } : null;
  }

  async setOpenLink(t: CawiTx, projectId: string, body: z.infer<typeof OpenLinkBody>) {
    const current = await this.openLink(t, projectId);
    // The questionnaire must be this project's, in use and fielded on the web.
    if (body.questionnaireId && body.questionnaireId !== current?.questionnaireId)
      await this.runtime.latestVersion(t, projectId, body.questionnaireId, 'CAWI');
    if (current) {
      await t.updateOpenLink(current.id, {
        active: body.active,
        ...(body.questionnaireId ? { questionnaireId: body.questionnaireId } : {}),
      });
    } else {
      if (!body.questionnaireId)
        throw new BadRequestException({
          code: 'CHOOSE_QUESTIONNAIRE',
          message: 'Choose a questionnaire',
        });
      await t.insertOpenLink({
        projectId,
        questionnaireId: body.questionnaireId,
        slug: randomToken(9),
        active: body.active,
      });
    }
    return this.openLink(t, projectId);
  }

  /**
   * A short link of the open link's questionnaire with the answers already given, written as
   * plain values (no URL encoding): the interview is created with them kept as if they had
   * come in the address, so nothing personal is visible in the link.
   */
  async prefilledLink(t: CawiTx, projectId: string, body: z.infer<typeof PrefilledLinkBody>) {
    const open = await t.openLinkOf(projectId);
    if (!open || !open.active)
      throw new ConflictException({
        code: 'NO_OPEN_LINK',
        message: 'There is no active open link',
      });
    const target = await this.startTarget(t, projectId, open.questionnaireId);
    const compiled = target.version.compiled;
    const known = new Set<string>();
    for (const n of compiled.nodes)
      if (n.kind === 'question') {
        const name = (n.def as { urlParam?: string }).urlParam;
        if (name) known.add(name);
      }
    const params: Record<string, string> = {};
    const unknown: string[] = [];
    for (const [k, v] of Object.entries(body.answers)) {
      if (!known.has(k)) unknown.push(k);
      else params[k] = String(v).slice(0, 500);
    }
    if (unknown.length)
      throw new BadRequestException({
        code: 'UNKNOWN_PARAM',
        message: `No question takes: ${unknown.join(', ')}. Available: ${[...known].join(', ') || 'none'}`,
      });
    const { token, tokenHash, tokenEnc } = this.newToken(t);
    const language = compiled.questionnaire.defaultLanguage;
    const id = await t.insertOpenInvitation({
      projectId,
      questionnaireId: target.questionnaireId,
      tokenHash,
      tokenEnc,
      language,
    });
    await this.createInterview(
      t,
      { id, projectId, caseId: null, language } as unknown as InvitationRow,
      `pending-${id}`,
      target.version,
      params,
    );
    return { url: this.surveyUrl(token), answers: Object.keys(params) };
  }

  // -------------------------------------------------------------------------
  // Dispatch (called by the dispatcher, per organisation)
  // -------------------------------------------------------------------------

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
          text: smsText(kind, inv.language, { link: this.clickUrl(token), firstName }),
          // Per message, attempt and first try: a resend after a crash repeats the request (the
          // provider drops it); one after a recorded failure, or long after, is a new request (I3).
          idempotencyKey: `inv:${inv.id}:${n}:${prepared.claim.sendAttempts}:${prepared.claim.sendStartedAt.getTime()}`,
          firstSentAt: prepared.claim.sendStartedAt,
        });
      } else {
        const t = renderTemplate(prepared.template, {
          case: prepared.case,
          link: this.clickUrl(token),
          unsubscribe: this.unsubscribeUrl(inv.id),
        });
        await this.mailer.send({
          to,
          subject: t.subject,
          text: t.body,
          html: htmlBody(t.body, prepared.settings.cawi.trackOpens ? this.pixelUrl(inv.id) : null),
          ...(prepared.settings.cawi.senderName
            ? { fromName: prepared.settings.cawi.senderName }
            : {}),
          headers: {
            'List-Unsubscribe': `<${this.unsubscribeUrl(inv.id)}>`,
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
      this.templateFor(t, inv.projectId, kind, inv.language),
    );
    return {
      case: c ? this.cases.pii.read(c) : {},
      settings,
      template,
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

  // -------------------------------------------------------------------------
  // Tracking, webhook, unsubscribe (no sign-in)
  // -------------------------------------------------------------------------

  /**
   * The invitation of an open pixel or unsubscribe link: by its derived identifier (see
   * `derivedId`), or by the survey token itself, as e-mails sent before carry it (their
   * unsubscribe links keep working; the token in them is no more exposed than it already is).
   */
  private async byLinkId<T>(
    value: string,
    purpose: LinkPurpose,
    fn: (t: CawiTx, inv: InvitationRow) => Promise<T>,
  ) {
    const id = this.fromDerivedId(value, purpose);
    if (!id) return this.byToken(value, fn);
    const tenantId = await this.engine.invitationTenant(id);
    if (!tenantId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
    return this.repo.inTenant(tenantId, async (t) => {
      const inv = await t.lockInvitation(id);
      if (!inv) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
      return fn(t, inv);
    });
  }

  /** One transaction per respondent request: the token's organisation, then its invitation, locked. */
  private async byToken<T>(token: string, fn: (t: CawiTx, inv: InvitationRow) => Promise<T>) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
    return this.repo.ofToken(sha256Hex(token), async (t, found) => {
      if (!found) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
      // The project comes with the link: the request reads it once (settings, logo, hooks).
      return fn(t, await t.lockLink(found.id));
    });
  }

  /**
   * A respondent's sync or submission: the invitation, its interview (both locked), the
   * project and the device's last acknowledged change, in the transaction's second statement.
   */
  private async surveyByToken<T>(
    token: string,
    deviceId: string,
    fn: (t: CawiTx, inv: InvitationRow, row: InterviewRow, lastSeq: number | null) => Promise<T>,
  ) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
    return this.repo.ofToken(sha256Hex(token), async (t, found) => {
      if (!found) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
      const r = await t.lockSurvey(found.id, deviceId);
      if (!r)
        throw new NotFoundException({ code: 'SURVEY_NOT_STARTED', message: 'Survey not started' });
      if (r.interview.status === 'in_progress') assertLinkOpens(r.inv);
      return fn(t, r.inv, r.interview, r.lastSeq);
    });
  }

  /**
   * The questionnaire a respondent starts and its version. In the usual case (active, with a
   * published version fielded on the web) one query answers; otherwise the full rules run
   * (continuation, closed questionnaire, errors), as `respondentTarget` and `latestVersion`.
   */
  private async startTarget(
    t: CawiTx,
    projectId: string,
    questionnaireId: string,
    known?: TargetRow,
  ): Promise<{
    questionnaireId: string;
    version: { id: string; version: number; compiled: CompiledQuestionnaire };
  }> {
    const row = known ?? (await t.questionnaireTarget(questionnaireId, projectId));
    if (row && !closedCode(row.state) && row.versionId) {
      const compiled = await this.runtime.compiledOf(t, row.versionId);
      if (fieldedIn(compiled, 'CAWI'))
        return {
          questionnaireId,
          version: {
            id: row.versionId,
            version: must(row.version, 'the number of the published version'),
            compiled,
          },
        };
    }
    const target = await this.respondentTarget(t, questionnaireId, projectId);
    const v = await this.runtime.latestVersion(t, projectId, target, 'CAWI');
    return {
      questionnaireId: target,
      version: { id: v.id, version: v.version, compiled: v.compiled },
    };
  }

  /**
   * The open pixel (approximate: image blocking and proxies distort it, W2), by its derived
   * identifier (or an older e-mail's token): recorded, and nothing to go to.
   */
  async trackOpen(value: string) {
    try {
      await this.byLinkId(value, 'open', async (t, inv) => {
        await t.patchInvitation(inv.id, { openedAt: inv.openedAt ?? new Date() });
      });
    } catch {
      // Tracking never fails the respondent.
    }
  }

  /** The click on the survey link (by its token): recorded, then on to the survey. */
  async track(token: string) {
    try {
      await this.byToken(token, async (t, inv) => {
        const now = new Date();
        await t.patchInvitation(inv.id, {
          clickedAt: inv.clickedAt ?? now,
          openedAt: inv.openedAt ?? now,
        });
      });
    } catch {
      // Tracking never fails the respondent.
    }
    return this.surveyUrl(token);
  }

  /** Delivery events from the mail provider (W3). */
  async webhook(body: z.infer<typeof WebhookBody>) {
    let applied = 0;
    for (const ev of body.events) {
      const tenantId = await this.engine.invitationTenant(ev.invitationId, { evenClosed: true });
      if (!tenantId) continue;
      if (!(await this.engine.opens(tenantId))) {
        // A closed organisation (single-tenant mode): only an opt-out is kept (a hard bounce or a
        // complaint), so it holds once the organisation opens again; nothing else is recorded.
        if (ev.type === 'delivered' || (ev.type === 'bounce' && ev.bounceType !== 'hard')) continue;
        await this.repo.inTenantForOptOut(tenantId, async (t) => {
          const inv = await t.lockInvitation(ev.invitationId);
          if (!inv) return;
          await this.suppress(t, inv.email, ev.type === 'complaint' ? 'complaint' : 'hard_bounce');
          applied++;
        });
        continue;
      }
      await this.repo.inTenant(tenantId, async (t) => {
        const inv = await t.lockInvitation(ev.invitationId);
        if (!inv) return;
        const now = new Date();
        if (ev.type === 'delivered') {
          await t.patchInvitation(inv.id, { deliveredAt: inv.deliveredAt ?? now });
        } else if (ev.type === 'bounce' && ev.bounceType !== 'hard') {
          await t.patchInvitation(inv.id, {
            bounceType: inv.bounceType ?? 'soft',
            lastError: ev.reason ?? 'soft bounce',
          });
        } else {
          const bounceType = ev.type === 'complaint' ? 'complaint' : 'hard';
          // Already recorded (the provider delivered the event again, or retried the whole batch
          // after a later event failed): nothing is applied twice, so a case that has moved on
          // since (called, given an appointment) is not put back at the front of the queue (I8).
          // A hard bounce after a complaint is skipped too: the address is already suppressed.
          if (inv.bouncedAt && (ev.type === 'bounce' || inv.bounceType === 'complaint')) return;
          await this.suppress(t, inv.email, ev.type === 'complaint' ? 'complaint' : 'hard_bounce');
          await t.patchInvitation(inv.id, {
            status: inv.status === 'completed' ? inv.status : 'bounced',
            bouncedAt: inv.bouncedAt ?? now,
            bounceType,
            lastError: ev.reason ?? null,
          });
          if (ev.type === 'bounce' && inv.caseId && inv.waveId) {
            const w = await t.wave(inv.waveId);
            await this.bounced(t, inv.caseId, !!w?.bouncesToCati);
          }
        }
        applied++;
      });
    }
    return { applied };
  }

  /** A hard bounce: the case is marked, and optionally moved to telephone interviewing. */
  private async bounced(t: CawiTx, caseId: string, toCati: boolean) {
    if (!(await t.markBounced(caseId, toCati))) return;
    await this.cases.events(t, null, [{ caseId, type: 'email_bounced', details: { toCati } }]);
  }

  private async suppress(t: CawiTx, email: string | null, reason: string) {
    if (!email) return;
    await t.suppress(lower(email), reason);
  }

  /** What the unsubscribe page shows. */
  async unsubscribeInfo(token: string) {
    return this.byLinkId(token, 'unsubscribe', async (t, inv) => {
      const unsubscribed = inv.email ? await t.isSuppressed(inv.email) : false;
      return { email: maskEmail(inv.email), unsubscribed };
    });
  }

  async unsubscribe(token: string) {
    return this.byLinkId(token, 'unsubscribe', async (t, inv) => {
      await this.suppress(t, inv.email, 'unsubscribe');
      // Unsubscribing again (a second click, a retried request) records no second event.
      if (inv.caseId && !(await t.hasCaseEvent(inv.caseId, 'unsubscribed')))
        await this.cases.events(t, null, [
          { caseId: inv.caseId, type: 'unsubscribed', details: { invitationId: inv.id } },
        ]);
      return { email: maskEmail(inv.email), unsubscribed: true };
    });
  }

  // -------------------------------------------------------------------------
  // Respondents
  // -------------------------------------------------------------------------

  private writer(inv: InvitationRow) {
    return { tenantId: inv.tenantId, userId: null, ctx: null };
  }

  /**
   * Opens the respondent's interview, creating it on first use. The browser's device id takes
   * the interview over, so a respondent can continue on another device with the same link.
   */
  async respondent(token: string, deviceId: string, linkQuery = '') {
    return this.byToken(token, async (tx, inv) => {
      // A finished survey still says so; otherwise a withdrawn or expired link opens nothing.
      if (!inv.completedAt) assertLinkOpens(inv);
      // The project once (read with the link): its settings, its logo and the interview's.
      const project = await this.cases.project(tx, inv.projectId);
      const settings = projectSettings(project.settings);
      let row: InterviewRow | undefined;
      if (inv.interviewId) row = (await tx.interview(inv.interviewId)) ?? undefined;
      if (!row) {
        if (inv.caseId) {
          const status = await tx.caseStatusOf(inv.caseId);
          if (status === 'finalised' || status === 'withdrawn')
            throw new GoneException({ code: 'CASE_CLOSED', message: 'This survey is closed' });
        }
        const target = await this.startTarget(tx, inv.projectId, inv.questionnaireId);
        // A completed questionnaire's respondents who had not started go to its continuation.
        if (target.questionnaireId !== inv.questionnaireId) {
          await tx.patchInvitation(inv.id, { questionnaireId: target.questionnaireId });
          inv = { ...inv, questionnaireId: target.questionnaireId };
        }
        row = await this.createInterview(tx, inv, deviceId, target.version);
        // createInterview set the invitation's interview and start time.
        inv = { ...inv, startedAt: inv.startedAt ?? new Date() };
      } else if (row.status === 'in_progress' && row.deviceId !== deviceId) {
        row = await tx.takeOver(row.id, { deviceId, now: new Date() });
      }
      const completion = {
        message: settings.cawi.completionMessage,
        redirectUrl: settings.cawi.redirectUrl,
      };
      const branding = this.branding(project.logoUpdatedAt, settings.cawi.theme, token);
      // Dates and numbers in the form as the organisation writes them (null: the language's).
      const formatLocale = await tx.formatLocale();
      // A finished survey says so and nothing more: its answers and the respondent's record
      // are not handed to whoever holds the link.
      if (row.status !== 'in_progress')
        return {
          interview: {
            id: row.id,
            mode: row.mode,
            language: row.language,
            status: row.status,
            startedAt: row.startedAt,
            state: {},
            stateVersion: 0,
            ownState: false,
            activeMs: 0,
            totalMs: 0,
          },
          context: { case: {}, params: {} },
          compiled: await this.runtime.compiledOf(tx, row.questionnaireVersionId),
          lastSeq: 0,
          serverTime: new Date().toISOString(),
          completion,
          branding,
          formatLocale,
        };
      const lastSeq = await this.runtime.touchDevice(tx, row.id, deviceId);
      if (!inv.startedAt) await tx.patchInvitation(inv.id, { startedAt: new Date() });
      const p = await this.runtime.payload(tx, row, deviceId, settings, lastSeq);
      const params = await this.keepParams(tx, row, p.compiled, linkQuery);
      return {
        interview: {
          id: p.interview.id,
          mode: p.interview.mode,
          language: p.interview.language,
          status: p.interview.status,
          startedAt: p.interview.startedAt,
          state: p.interview.state,
          stateVersion: p.interview.stateVersion,
          ownState: p.interview.ownState,
          activeMs: p.interview.activeMs,
          totalMs: p.interview.totalMs,
        },
        context: { case: p.context.case ?? {}, params },
        compiled: p.compiled,
        lastSeq: p.lastSeq,
        serverTime: p.serverTime,
        completion,
        branding,
        formatLocale,
      };
    });
  }

  /** The project's look for respondents: the theme, and the logo's address when there is one. */
  private branding(at: Date | null, theme: CawiTheme, token: string) {
    return {
      theme,
      logo:
        at && theme.logo !== 'hidden'
          ? `/api/v1/public/s/${encodeURIComponent(token)}/logo?v=${at.getTime()}`
          : null,
    };
  }

  /** The logo of the link's project, for the respondent's page. */
  respondentLogo(token: string) {
    return this.byToken(token, async (tx, inv) => {
      const logo = await tx.logo(inv.projectId);
      if (!logo) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No logo' });
      return logo;
    });
  }

  /**
   * The link's parameters (`?sede=2`), kept with the interview: the first link that brings
   * any of the questionnaire's parameters sets them, and later visits (with other values, or
   * none, or from another device) get the same ones, so the answers they give cannot change.
   */
  private async keepParams(
    tx: CawiTx,
    row: InterviewRow,
    compiled: CompiledQuestionnaire,
    linkQuery: string,
  ): Promise<Record<string, string>> {
    const context = row.context as { params?: Record<string, string> };
    if (context.params || row.status !== 'in_progress') return context.params ?? {};
    const names = new Set<string>();
    for (const n of compiled.nodes)
      if (n.kind === 'question') {
        const name = (n.def as { urlParam?: string }).urlParam;
        if (name) names.add(name);
      }
    const params: Record<string, string> = {};
    new URLSearchParams(linkQuery).forEach((v, k) => {
      if (names.has(k) && !(k in params)) params[k] = v.slice(0, 500);
    });
    if (!Object.keys(params).length) return {};
    await tx.setInterviewContext(row.id, { ...context, params });
    return params;
  }

  private async createInterview(
    tx: CawiTx,
    inv: InvitationRow,
    deviceId: string,
    version: { id: string; version: number; compiled: CompiledQuestionnaire },
    params?: Record<string, string>,
  ) {
    let sample: Record<string, unknown> = {};
    if (inv.caseId) {
      const c = await tx.casePiping(inv.caseId);
      // The respondent's own record, for piping (W1): only the fields the questionnaire uses,
      // so a forwarded link shows nothing else of the case.
      sample = c ? caseFieldsFor(version.compiled, this.cases.pii.read(c)) : {};
    }
    const row = await tx.insertInterview({
      id: uuidv7(),
      projectId: inv.projectId,
      caseId: inv.caseId,
      questionnaireVersionId: version.id,
      mode: 'CAWI',
      interviewerId: null,
      language: inv.language,
      // Sealed as the case's personal fields are (`InterviewsService.contextOf` opens it).
      context: {
        case: {},
        ...(Object.keys(sample).length ? { casePii: this.cases.pii.sealJson(sample) } : {}),
        ...(params ? { params } : {}),
      },
      deviceId,
    });
    // The interview and the start time in one update of the invitation.
    await tx.startInvitation(inv.id, row.id);
    if (inv.caseId) {
      await tx.startCase(inv.caseId);
      await this.cases.events(tx, null, [
        {
          caseId: inv.caseId,
          type: 'interview_started',
          details: { interviewId: row.id, mode: 'CAWI', version: version.version },
        },
      ]);
    }
    return row;
  }

  async respondentSync(token: string, body: z.infer<typeof RespondentSync>) {
    const { deviceId, ...item } = body;
    return this.surveyByToken(token, deviceId, async (tx, inv, row, lastSeq) => {
      await this.withinQuota(tx, row, item, lastSeq ?? 0);
      return this.runtime.sync(
        tx,
        this.writer(inv),
        deviceId,
        [{ ...item, id: row.id }],
        (r) => (r.id === inv.interviewId ? null : 'NOT_FOUND'),
        undefined,
        row,
      );
    });
  }

  /**
   * Refuses a respondent's sync that would make the interview keep more than
   * `RESPONDENT_MAX_STORED` (413 `RESPONDENT_QUOTA`). Counted: the text of the changes and
   * paradata already recorded (one sum over the interview's rows), the new changes of this sync
   * (those after the device's acknowledged number: a repeated one is not written again), and the
   * snapshot the interview keeps after it (the one sent, or else the one it has).
   */
  private async withinQuota(
    tx: CawiTx,
    row: InterviewRow,
    item: Omit<z.infer<typeof RespondentSync>, 'deviceId'>,
    lastSeq: number,
  ) {
    // Whatever the sync may write counts (a returned interview too); others write nothing.
    if (!EDITABLE.has(row.status)) return;
    const fresh = item.ops.filter((o) => o.seq > lastSeq);
    if (!fresh.length && !item.state) return;
    let incoming = 0;
    for (const o of fresh)
      incoming +=
        o.kind === 'answer'
          ? storedChars(o.oldValue) + storedChars(o.newValue)
          : storedChars(o.payload);
    const state = storedChars(item.state ?? row.state);
    if (incoming + state > RESPONDENT_MAX_STORED) throw quotaExceeded();
    const stored = await tx.storedEventChars(row.id);
    if (stored + incoming + state > RESPONDENT_MAX_STORED) throw quotaExceeded();
  }

  async respondentSubmit(token: string, body: SubmitBody) {
    return this.surveyByToken(token, body.deviceId, async (tx, inv, row, lastSeq) =>
      this.runtime.submit(tx, row, body, this.writer(inv), { lastSeq: lastSeq ?? 0 }),
    );
  }

  /**
   * The questionnaire a respondent starts: this one, or for a completed one the questionnaire
   * it continues in. A disabled one, or a completed one without continuation, answers 410 with
   * the reason and, when the project's open link leads somewhere open, where to go on (`next`).
   */
  private async respondentTarget(tx: CawiTx, questionnaireId: string, projectId: string) {
    const q = await tx.questionnaireState(questionnaireId);
    const code = closedCode(q?.state);
    if (!code) return questionnaireId;
    const successorId = q?.successorId;
    if (code === 'QUESTIONNAIRE_COMPLETED' && successorId) {
      const next = await tx.questionnaireState(successorId);
      if (next?.state === 'active') return successorId;
    }
    let next: string | null = null;
    const link = await this.openLink(tx, projectId);
    if (link?.active && link.questionnaireId !== questionnaireId) {
      const l = await tx.questionnaireState(link.questionnaireId);
      if (l?.state === 'active') next = `/o/${link.slug}`;
    }
    throw new GoneException({ code, message: 'This survey is closed', next });
  }

  /**
   * Counts a start on an open link against its day's allowance (`OPEN_LINK_DAILY_STARTS`, per UTC
   * day), on top of the per-address limit of the route: each start keeps an invitation, so many
   * addresses together cannot make it keep them without end (L3). Counted where the request
   * limits are (Redis when configured, so every instance shares the count; otherwise this
   * process's memory, which a restart empties). Beyond it: 429 `OPEN_LINK_LIMIT`.
   */
  private async openLinkToday(linkId: string) {
    const limit = this.config.OPEN_LINK_DAILY_STARTS;
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const untilMidnight =
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
    const hits = await this.throttle.increment(
      `open-link:${linkId}:${day}`,
      untilMidnight,
      limit,
      0,
      'open-link-day',
    );
    if (hits.totalHits > limit)
      throw new HttpException(
        {
          code: 'OPEN_LINK_LIMIT',
          message: 'This survey takes no more answers today: try again tomorrow',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }

  /** Starts an anonymous interview from an open link; the browser keeps the token (W6). */
  async openLinkStart(slug: string) {
    if (!/^[A-Za-z0-9_-]{6,32}$/.test(slug))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
    return this.repo.ofOpenLink(slug, async (tx, found) => {
      if (!found) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
      // The link, its questionnaire's state and latest version, in one query.
      const l = must(await tx.openLinkTarget(found.id), 'the open link found by its slug');
      if (l.projectClosed)
        throw new GoneException({ code: 'PROJECT_CLOSED', message: 'This survey is closed' });
      if (l.projectDraft) throw surveyNotOpen();
      // A completed questionnaire's link goes on with its continuation.
      const { questionnaireId, version } = await this.startTarget(
        tx,
        l.projectId,
        l.questionnaireId,
        l,
      );
      await this.openLinkToday(found.id);
      const { token, tokenHash, tokenEnc } = this.newToken(tx);
      await tx.insertOpenInvitation({
        projectId: l.projectId,
        questionnaireId,
        tokenHash,
        tokenEnc,
        language: version.compiled.questionnaire.defaultLanguage,
      });
      return { token };
    });
  }
}

const quotaExceeded = () =>
  new PayloadTooLargeException({
    code: 'RESPONDENT_QUOTA',
    message: 'This survey has kept as much as it can for this link',
  });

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

function maskEmail(e: string | null) {
  if (!e) return null;
  if (!e.includes('@')) return maskPhone(e);
  const [user = '', domain] = e.split('@');
  return `${user.slice(0, 2)}•••@${domain}`;
}

/** Case fields a questionnaire reads (`case.<field>`, and the name fields `respondent.*` uses). */
export function caseFieldsFor(
  compiled: CompiledQuestionnaire,
  sample: Record<string, unknown>,
): Record<string, unknown> {
  const text = JSON.stringify(compiled.questionnaire);
  const used = new Set(
    [...text.matchAll(/\bcase\.([A-Za-z_][A-Za-z0-9_]*)/g)]
      .map((m) => m[1])
      .filter((f) => f !== undefined),
  );
  if (/\brespondent\./.test(text))
    for (const f of ['first_name', 'last_name', 'nombre', 'apellido']) used.add(f);
  return Object.fromEntries(Object.entries(sample).filter(([k]) => used.has(k)));
}
