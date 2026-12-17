import type { InvitationView as InvitationRow } from './cawi-repo.js';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { must } from '@wansurvey/schema';
import { z } from 'zod';
import { randomToken } from '../common/crypto.js';
import { InterviewsService } from '../interviews/interviews.service.js';
import { CAWI_REPO, type CawiRepo, type CawiTx } from './cawi-repo.js';
import { limitOrThrow, notFound } from '../common/errors.js';
import { CawiLinks, surveyNotOpen } from './cawi-links.js';
import { CawiTargets } from './cawi-targets.service.js';
import { CawiRespondents } from './cawi-respondents.service.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';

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

/** The project's open link (W6): setting it, links with answers prefilled, and starting from it. */
@Injectable()
export class CawiOpenLinks {
  constructor(
    private readonly runtime: InterviewsService,
    @Inject(CAWI_REPO) private readonly repo: CawiRepo,
    @Inject(ThrottlerStorage) private readonly throttle: ThrottlerStorage,
    private readonly links: CawiLinks,
    private readonly targets: CawiTargets,
    private readonly respondents: CawiRespondents,
    private readonly installation: InstallationSettings,
  ) {}

  async openLink(t: CawiTx, projectId: string) {
    const l = await t.openLinkOf(projectId);
    return l ? { ...l, url: `${this.links.webBase}/o/${l.slug}` } : null;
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
    const target = await this.targets.startTarget(t, projectId, open.questionnaireId);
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
    const { token, tokenHash, tokenEnc } = this.links.newToken(t);
    const language = compiled.questionnaire.defaultLanguage;
    const id = await t.insertOpenInvitation({
      projectId,
      questionnaireId: target.questionnaireId,
      tokenHash,
      tokenEnc,
      language,
    });
    await this.respondents.createInterview(
      t,
      { id, projectId, caseId: null, language } as unknown as InvitationRow,
      `pending-${id}`,
      target.version,
      params,
    );
    return { url: this.links.surveyUrl(token), answers: Object.keys(params) };
  }

  /**
   * Counts a start on an open link against its day's allowance (`OPEN_LINK_DAILY_STARTS`, per UTC
   * day), on top of the per-address limit of the route: each start keeps an invitation, so many
   * addresses together cannot make it keep them without end (L3). Counted where the request
   * limits are (Redis when configured, so every instance shares the count; otherwise this
   * process's memory, which a restart empties). Beyond it: 429 `OPEN_LINK_LIMIT`.
   */
  private async openLinkToday(linkId: string) {
    const limit = this.installation.get().openLinkDailyStarts;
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
    limitOrThrow(hits.totalHits > limit, {
      code: 'OPEN_LINK_LIMIT',
      message: 'This survey takes no more answers today: try again tomorrow',
    });
  }

  /** Starts an anonymous interview from an open link; the browser keeps the token (W6). */
  async openLinkStart(slug: string) {
    if (!/^[A-Za-z0-9_-]{6,32}$/.test(slug)) throw notFound('Link not found');
    return this.repo.ofOpenLink(slug, async (tx, found) => {
      if (!found) throw notFound('Link not found');
      // The link, its questionnaire's state and latest version, in one query.
      const l = must(await tx.openLinkTarget(found.id), 'the open link found by its slug');
      if (l.projectClosed)
        throw new GoneException({ code: 'PROJECT_CLOSED', message: 'This survey is closed' });
      if (l.projectDraft) throw surveyNotOpen();
      // A completed questionnaire's link goes on with its continuation.
      const { questionnaireId, version } = await this.targets.startTarget(
        tx,
        l.projectId,
        l.questionnaireId,
        l,
      );
      await this.openLinkToday(found.id);
      const { token, tokenHash, tokenEnc } = this.links.newToken(tx);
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
