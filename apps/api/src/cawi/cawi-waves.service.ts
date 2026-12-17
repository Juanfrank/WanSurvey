import { trimLower } from '../common/text.js';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { z } from 'zod';
import { DisplayName } from '../common/zod.js';
import { compileRule, ruleError } from '../cases/case-logic.js';
import { CasesService } from '../cases/cases.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { decryptField } from '../common/crypto.js';
import { SEALED, contactSeal, keysOf } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import { InterviewsService } from '../interviews/interviews.service.js';
import type { CawiTx, LinkPage, NewInvitationRow } from './cawi-repo.js';
import { isE164, segments, smsSends, smsText } from '../sms/sms.js';
import { badFilter, notFound, orNotFound } from '../common/errors.js';
import { CawiLinks } from './cawi-links.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';
import { CawiTemplates } from './cawi-templates.service.js';
import { emptyFields } from './templates.js';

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

export const LINK_DEFAULT_DAYS = 180;

/** Waves of invitations (e-mail, SMS or personal links only): making, sending, the funnel, and personal links. */
@Injectable()
export class CawiWaves {
  constructor(
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly links: CawiLinks,
    private readonly tpl: CawiTemplates,
    private readonly installation: InstallationSettings,
  ) {}

  async createWave(t: CawiTx, ctx: AuthContext, projectId: string, body: z.infer<typeof WaveBody>) {
    if (body.filter) {
      const err = ruleError(body.filter);
      if (err) throw badFilter(err);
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

  /**
   * A wave that would reach nobody is refused and stays a draft: marked sent, it would read as
   * done while no one got anything. `skipped` says why the cases its rule matched were left out.
   */
  private noRecipients(kind: 'email' | 'sms' | 'links', skipped: Record<string, number>) {
    const matched = Object.values(skipped).reduce((a, b) => a + b, 0);
    return new BadRequestException({
      code: 'NO_RECIPIENTS',
      message:
        matched === 0
          ? "No case matches this wave's rule: nothing was sent and the wave is still a draft"
          : `None of the ${matched} cases matching this wave's rule can be reached by ${kind}: nothing was sent and the wave is still a draft`,
      matched,
      skipped,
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
   * Who an e-mail wave would write to: the cases its rule lets through that are not finished,
   * each with an address the person has not refused and that is not on the list of those who
   * asked to stop. Sending and its preview share it, so the count asked about is the count sent.
   */
  private async emailPlan(
    t: CawiTx,
    projectId: string,
    w: { questionnaireId: string; filter: string | null },
  ) {
    const candidates = await this.candidatesOf(t, projectId, w);
    const emails = await t.emailContacts(candidates.map((c) => c.id));
    const suppressed = await t.suppressedHashes();
    const skipped = { noEmail: 0, suppressed: 0, optedOut: 0 };
    const rows: { c: (typeof candidates)[number]; email: (typeof emails)[number] }[] = [];
    for (const c of candidates) {
      const all = emails.filter((e) => e.caseId === c.id);
      const usable = all.filter((e) => (e.consent as { email?: boolean }).email !== false);
      const e = usable.find((x) => !suppressed.has(contactSeal.hash(x.value)));
      if (!all.length) skipped.noEmail++;
      else if (!usable.length) skipped.optedOut++;
      else if (!e) skipped.suppressed++;
      if (e) rows.push({ c, email: e });
    }
    return { rows, skipped };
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
    const w = orNotFound(await t.lockWave(projectId, waveId), 'Wave not found');
    if (w.status !== 'draft')
      throw new ConflictException({ code: 'WAVE_SENT', message: 'This wave has been sent' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const compiled = v.compiled;
    const plan = await this.emailPlan(t, projectId, w);
    if (!plan.rows.length) throw this.noRecipients('email', plan.skipped);
    const rows: NewInvitationRow[] = plan.rows.map(({ c, email: e }) => {
      const { tokenHash, tokenEnc } = this.links.newToken(t);
      return {
        projectId,
        questionnaireId: w.questionnaireId,
        waveId: w.id,
        caseId: c.id,
        contactId: e.id,
        email: trimLower(e.value),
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
      rows.map((r) => ({ caseId: r.caseId, type: 'invited', details: { waveId: w.id } })),
    );
    return { queued: rows.length, skipped: plan.skipped };
  }

  /**
   * What sending a wave would do, before it is sent: how many people it reaches, who is left
   * out and why, and how many reminders follow. An SMS wave adds what it costs.
   */
  async previewWave(t: CawiTx, projectId: string, waveId: string) {
    const channel = orNotFound(await t.waveChannel(projectId, waveId), 'Wave not found');
    if (channel === 'sms') return { channel, ...(await this.previewSmsWave(t, projectId, waveId)) };
    if (channel !== 'email')
      throw new BadRequestException({
        code: 'NOT_SENT',
        message: 'A links-only wave sends nothing: there is nothing to preview',
      });
    const w = orNotFound(await t.lockWave(projectId, waveId), 'Wave not found');
    const plan = await this.emailPlan(t, projectId, w);
    return {
      channel,
      recipients: plan.rows.length,
      skipped: plan.skipped,
      reminders: w.reminderDays.length,
      emptyFields: await this.emptyFieldsOf(t, projectId, w.questionnaireId, plan.rows),
    };
  }

  /**
   * The sample fields the invitation uses (with no fallback) that some recipients have no value
   * for, with how many: their e-mail would read "Estimado(a) :". Each recipient is checked
   * against the wording of their own language. Without a published version yet, the
   * questionnaire's language is not known and the project's default wording is checked.
   */
  private async emptyFieldsOf(
    t: CawiTx,
    projectId: string,
    questionnaireId: string,
    rows: { c: { sample: Record<string, unknown> } }[],
  ) {
    const compiled = await this.runtime
      .latestVersion(t, projectId, questionnaireId, 'CAWI')
      .then((v) => v.compiled)
      .catch(() => null);
    const templates = new Map<string, Awaited<ReturnType<CawiTemplates['templateFor']>>>();
    const counts = new Map<string, number>();
    for (const { c } of rows) {
      const language = compiled ? this.languageOf(c.sample, compiled) : 'es';
      let template = templates.get(language);
      if (!template) {
        template = await this.tpl.templateFor(t, projectId, 'invitation', language);
        templates.set(language, template);
      }
      for (const f of emptyFields(template, c.sample)) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    return [...counts].map(([field, cases]) => ({ field, cases }));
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
    const w = orNotFound(await t.lockWave(projectId, waveId), 'Wave not found');
    if ((await t.waveChannel(projectId, waveId)) !== 'sms')
      throw new BadRequestException({ code: 'NOT_SMS', message: 'This wave is not an SMS wave' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const plan = await this.smsPlan(t, projectId, w, v.compiled);
    // The longest text a recipient could get: the link is as long as a real one.
    const sample = smsText('invitation', 'es', {
      link: this.links.clickUrl('x'.repeat(32)),
      firstName: 'Nombre',
    });
    const seg = segments(sample).count;
    const reminders = w.reminderDays.length;
    const messages = plan.rows.length * (1 + reminders);
    const i = this.installation.get();
    return {
      recipients: plan.rows.length,
      skipped: plan.skipped,
      reminders,
      segmentsPerMessage: seg,
      estimatedSegments: messages * seg,
      estimatedCost: Math.round(messages * seg * i.smsPricePerSegment * 100) / 100,
      confirmAbove: i.smsConfirmAbove,
      needsConfirmation: plan.rows.length > i.smsConfirmAbove,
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
    const w = orNotFound(await t.lockWave(projectId, waveId), 'Wave not found');
    if (w.status !== 'draft')
      throw new ConflictException({ code: 'WAVE_SENT', message: 'This wave has been sent' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const compiled = v.compiled;
    const plan = await this.smsPlan(t, projectId, w, compiled);
    if (!plan.rows.length) throw this.noRecipients('sms', plan.skipped);
    // A large wave costs real money: it is sent only on a second, explicit confirmation.
    const confirmAbove = this.installation.get().smsConfirmAbove;
    if (plan.rows.length > confirmAbove && !confirm)
      throw new ConflictException({
        code: 'CONFIRM_REQUIRED',
        message: `This wave writes to ${plan.rows.length} numbers; confirm to send it`,
        recipients: plan.rows.length,
        confirmAbove,
      });
    const rows: NewInvitationRow[] = plan.rows.map(({ c, phone }) => {
      const { tokenHash, tokenEnc } = this.links.newToken(t);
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
   * A "links only" wave: a personal link for every eligible case matching its rule, e-mail
   * or not. Nothing is sent; the links are listed and downloaded (W7).
   */
  private async makeLinks(t: CawiTx, ctx: AuthContext, projectId: string, waveId: string) {
    const w = orNotFound(await t.lockWave(projectId, waveId), 'Wave not found');
    if (w.status !== 'draft')
      throw new ConflictException({ code: 'WAVE_SENT', message: 'This wave has been sent' });
    const v = await this.runtime.latestVersion(t, projectId, w.questionnaireId, 'CAWI');
    const compiled = v.compiled;
    const candidates = await this.candidatesOf(t, projectId, w);
    if (!candidates.length) throw this.noRecipients('links', {});
    const rows: NewInvitationRow[] = candidates.map((c) => {
      const token = this.links.newToken(t);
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
      url: this.links.surveyUrl(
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
    if (!(await t.lockWave(projectId, waveId))) throw notFound('Outreach not found');
    if (!(await t.setLinkExpiry(waveId, linkId, expiresAt ? new Date(expiresAt) : null)))
      throw notFound('Link not found');
  }

  /** Withdraws a personal link, handed to the wrong person or forwarded (the controller logs it). */
  async revokeLink(t: CawiTx, ctx: AuthContext, projectId: string, waveId: string, linkId: string) {
    if (!(await t.lockWave(projectId, waveId))) throw notFound('Outreach not found');
    if (!(await t.revokeLink(waveId, linkId, ctx.userId))) throw notFound('Link not found');
  }

  suppressionList(t: CawiTx) {
    return t.suppressionList();
  }
}
