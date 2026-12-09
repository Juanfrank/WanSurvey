import {
  GoneException,
  Inject,
  Injectable,
  PayloadTooLargeException,
  type OnModuleInit,
} from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { projectSettings, type CawiTheme } from '@wansurvey/schema';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import { CasesService } from '../cases/cases.service.js';
import type { InterviewRow } from '../interviews/interviews-repo.js';
import { EDITABLE, InterviewsService } from '../interviews/interviews.service.js';
import { CAWI_REPO, type CawiRepo, type CawiTx, type InvitationView } from './cawi-repo.js';
import { DeviceId, RespondentSyncItem, SubmitBody } from '../interviews/schemas.js';
import { orNotFound } from '../common/errors.js';
import { assertLinkOpens } from './cawi-links.js';
import { CawiAccess } from './cawi-access.js';
import { CawiTargets } from './cawi-targets.service.js';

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

type InvitationRow = InvitationView;

/** The respondent's side of the interview runtime, reached with a link token instead of a sign-in. */
@Injectable()
export class CawiRespondents implements OnModuleInit {
  constructor(
    @Inject(CAWI_REPO) private readonly repo: CawiRepo,
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    private readonly access: CawiAccess,
    private readonly targets: CawiTargets,
  ) {}

  onModuleInit() {
    // A finished web interview completes its invitation.
    this.runtime.onSubmitted(async (t, row) => {
      if (row.mode !== 'CAWI') return;
      await this.repo.extend(t).completeInvitation(row.id);
    });
  }

  private writer(inv: InvitationRow) {
    return { tenantId: inv.tenantId, userId: null, ctx: null };
  }

  /**
   * Opens the respondent's interview, creating it on first use. The browser's device id takes
   * the interview over, so a respondent can continue on another device with the same link.
   */
  async respondent(token: string, deviceId: string, linkQuery = '') {
    return this.access.byToken(token, async (tx, inv) => {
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
        const target = await this.targets.startTarget(tx, inv.projectId, inv.questionnaireId);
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
    return this.access.byToken(token, async (tx, inv) => {
      const logo = orNotFound(await tx.logo(inv.projectId), 'No logo');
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

  async createInterview(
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
    return this.access.surveyByToken(token, deviceId, async (tx, inv, row, lastSeq) => {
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

  async respondentSubmit(
    token: string,
    body: SubmitBody,
    from: { ip: string | null; userAgent: string | null } = { ip: null, userAgent: null },
  ) {
    return this.access.surveyByToken(token, body.deviceId, async (tx, inv, row, lastSeq) =>
      this.runtime.submit(
        tx,
        row,
        body,
        { ...this.writer(inv), respondent: from },
        { lastSeq: lastSeq ?? 0 },
      ),
    );
  }
}

const quotaExceeded = () =>
  new PayloadTooLargeException({
    code: 'RESPONDENT_QUOTA',
    message: 'This survey has kept as much as it can for this link',
  });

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
