import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { SAMPLES } from '@wansurvey/fixtures';
import { analyze } from '@wansurvey/logic';
import {
  hasAgeScreen,
  hasSensitiveQuestions,
  must,
  opensWithNotice,
  Questionnaire,
} from '@wansurvey/schema';
import { AuditService } from '../audit/audit.service.js';
import { type AuthContext, can, isClosed } from '../common/auth-context.js';
import { notFound, orNotFound, projectClosed } from '../common/errors.js';
import { trimUnderscores } from '../common/text.js';
import { checkDraft } from './publish-checks.js';
import {
  QUESTIONNAIRES_REPO,
  type QuestionnaireView,
  type QuestionnairesRepo,
  type QuestionnairesTx,
} from './questionnaires-repo.js';
import type {
  ApprovalDecisionBodyInput,
  ApprovalRequestBodyInput,
  CheckBodyInput,
  CreateBodyInput,
  DraftBodyInput,
  PublishBodyInput,
  RenameBodyInput,
  ScenarioBodyInput,
  SimilarBodyInput,
  StateBodyInput,
} from './questionnaires.dto.js';
import { questionsOf, rankSimilar, type QuestionSource } from './similar.js';

/** Draft saves are audited at most once per editor and questionnaire in this window. */
const DRAFT_AUDIT_WINDOW_MS = 5 * 60_000;

/** Questionnaires of a project: drafts, versions, publishing, approval, state and scenarios. */
@Injectable()
export class QuestionnairesService {
  constructor(
    @Inject(QUESTIONNAIRES_REPO) private readonly repo: QuestionnairesRepo,
    private readonly audit: AuditService,
  ) {}

  list(ctx: AuthContext, projectId: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.project(t, projectId);
      const rows = await t.list(projectId);
      const versions = await t.versionsOf(rows.map((r) => r.id));
      return rows.map((r) => {
        const own = versions.filter((v) => v.questionnaireId === r.id);
        return {
          ...r,
          // Drafts written before modes existed are fielded in all four.
          modes:
            Array.isArray(r.modes) && r.modes.length ? r.modes : ['CATI', 'CAPI', 'CAWI', 'PAPI'],
          latestVersion: own[0] ?? null,
          publishedVersions: own.filter((v) => v.status === 'published').length,
        };
      });
    });
  }

  create(ctx: AuthContext, projectId: string, body: CreateBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = await this.project(t, projectId);
      const outside = project.modesEnabled.length
        ? body.modes.filter((m) => !project.modesEnabled.includes(m))
        : [];
      if (outside.length)
        throw new BadRequestException({
          code: 'MODES_NOT_IN_PROJECT',
          message: `The project does not use ${outside.join(', ')}`,
          modes: outside,
        });
      let definition: Record<string, unknown>;
      const src = body.source;
      if (src.kind === 'sample') {
        const sample = orNotFound(
          SAMPLES.find((s) => s.id === src.id),
          'Sample not found',
        );
        definition = structuredClone(sample.questionnaire);
      } else if (src.kind === 'version') {
        // A copy of a version of any questionnaire in the same project.
        const found = orNotFound(
          await t.versionDefinition(projectId, src.questionnaireId, src.version),
          'Version not found',
        );
        definition = found;
      } else if (src.kind === 'draft') {
        // A copy of the draft of a questionnaire in the same project, unpublished edits included.
        definition = structuredClone(
          (await this.questionnaire(t, projectId, src.questionnaireId)).draft,
        );
      } else if (src.kind === 'json') {
        definition = src.definition;
      } else {
        definition = blankQuestionnaire(body.name, project.languages);
      }
      // The chosen modes replace those of a sample, a copied version or a file.
      definition = { ...definition, modes: body.modes };
      // A file is checked before it becomes a draft: the designer cannot open one that is not
      // a questionnaire (no sections, a question without a type), and it would only show that
      // something went wrong. Samples and versions are questionnaires already.
      if (src.kind === 'json') refuseInvalidFile(definition);
      const id = await t.create({
        projectId,
        name: body.name,
        draft: definition,
        userId: ctx.userId,
      });
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.created',
        targetType: 'questionnaire',
        targetId: id,
        details: { projectId, name: body.name, source: src.kind },
      });
      return this.load(t, projectId, id);
    });
  }

  get(ctx: AuthContext, projectId: string, qid: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.load(t, projectId, qid));
  }

  rename(ctx: AuthContext, projectId: string, qid: string, body: RenameBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const row = orNotFound(
        await t.rename(projectId, qid, body.name, ctx.userId),
        'Questionnaire not found',
      );
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.renamed',
        targetType: 'questionnaire',
        targetId: qid,
        details: { name: body.name },
      });
      return row;
    });
  }

  async remove(ctx: AuthContext, projectId: string, qid: string): Promise<void> {
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      const current = await this.lockDraft(t, projectId, qid);
      if (await t.inUse(qid))
        throw new ConflictException({
          code: 'IN_USE',
          message: 'The questionnaire has been published or used for web surveys',
        });
      await t.remove(qid);
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.deleted',
        targetType: 'questionnaire',
        targetId: qid,
        details: { projectId, name: current.name },
      });
    });
  }

  saveDraft(ctx: AuthContext, projectId: string, qid: string, body: DraftBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const current = await this.lockDraft(t, projectId, qid);
      if (current.draftRevision !== body.baseRevision) throw await this.conflict(t, current);
      const row = await t.saveDraft(qid, {
        draft: body.definition,
        revision: current.draftRevision + 1,
        userId: ctx.userId,
        name: body.name,
      });
      const recent = await t.savedDraftSince(
        qid,
        ctx.userId,
        new Date(Date.now() - DRAFT_AUDIT_WINDOW_MS),
      );
      if (!recent || (body.name && body.name !== current.name)) {
        await this.audit.audited(t, ctx, {
          action: 'questionnaire.draft_saved',
          targetType: 'questionnaire',
          targetId: qid,
          details: {
            revision: row.draftRevision,
            ...(body.name && body.name !== current.name ? { name: body.name } : {}),
          },
        });
      }
      return { ...row, diagnostics: diagnosticsOf(body.definition) };
    });
  }

  versions(ctx: AuthContext, projectId: string, qid: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.questionnaire(t, projectId, qid);
      return t.versions(qid);
    });
  }

  version(ctx: AuthContext, projectId: string, qid: string, version: number) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.questionnaire(t, projectId, qid);
      const v = orNotFound(await t.version(qid, version), 'Version not found');
      return v;
    });
  }

  publishCheck(ctx: AuthContext, projectId: string, qid: string, body: CheckBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const q = await this.questionnaire(t, projectId, qid);
      const { check, questionnaire } = checkDraft(
        q.draft,
        await t.scenarios(qid),
        await t.previous(qid),
        body.mapping,
      );
      const rules = await this.publishProblems(t, projectId, questionnaire);
      const noticeMissing = rules.notice !== null;
      const ageScreenMissing = rules.age;
      return {
        ...check,
        ok: check.ok && !noticeMissing && !ageScreenMissing,
        noticeMissing,
        noticeReason: rules.notice,
        ageScreenMissing,
        draftRevision: q.draftRevision,
      };
    });
  }

  publish(ctx: AuthContext, projectId: string, qid: string, body: PublishBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      // The row lock serialises publishes (and saves) of this questionnaire.
      const q = await this.lockDraft(t, projectId, qid);
      if (q.draftRevision !== body.baseRevision) throw await this.conflict(t, q);
      // A project that asks for it publishes only a draft someone else has approved as it stands.
      const needsApproval = await t.approvalRequired(projectId);
      const approved = needsApproval ? await t.approvedFor(qid, q.draftRevision) : null;
      if (needsApproval && !approved)
        throw new ConflictException({
          code: 'APPROVAL_REQUIRED',
          message: 'This project needs the draft approved before it is published',
        });
      const previous = await t.previous(qid);
      const { check, questionnaire, compiled } = checkDraft(
        q.draft,
        await t.scenarios(qid),
        previous,
        body.mapping,
      );
      const rules = await this.publishProblems(t, projectId, questionnaire);
      if (rules.notice)
        throw new UnprocessableEntityException({
          code: 'NOTICE_REQUIRED',
          message:
            rules.notice === 'sensitive'
              ? 'A questionnaire with sensitive questions needs an information notice at the start (a consent text and the question that accepts or refuses)'
              : 'This project needs an information notice at the start of the questionnaire (a consent text and the question that accepts or refuses)',
        });
      if (rules.age)
        throw new UnprocessableEntityException({
          code: 'AGE_SCREEN_REQUIRED',
          message:
            'This project excludes people under a minimum age: the questionnaire needs a question about age that ends the interview as not eligible',
        });
      if (check.unchanged) {
        throw new ConflictException({
          code: 'NOTHING_TO_PUBLISH',
          message: `The draft is identical to version ${must(previous, 'the version the draft matches').version}`,
        });
      }
      if (!check.ok || !compiled || !questionnaire) {
        throw new UnprocessableEntityException({
          code: 'PUBLISH_BLOCKED',
          message: 'The questionnaire cannot be published yet',
          check,
        });
      }
      const version = (previous?.version ?? 0) + 1;
      const row = await t.publish({
        questionnaireId: qid,
        version,
        definition: questionnaire,
        compiled,
        mapping: check.breaking.length ? (body.mapping ?? null) : null,
        userId: ctx.userId,
      });
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.published',
        targetType: 'questionnaire',
        targetId: qid,
        details: {
          version,
          hash: compiled.hash,
          breakingChanges: check.breaking.map((b) => b.id),
          scenarios: check.scenarios.length,
          ...(approved ? { approvedBy: approved.decidedBy } : {}),
        },
      });
      if (approved) await t.consumeApproval(approved.id);
      return row;
    });
  }

  similar(ctx: AuthContext, body: SimilarBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const found = await t.questionSources();
      const sources: QuestionSource[] = [
        ...found.questionnaires
          .filter(
            (q) =>
              q.id !== body.questionnaireId &&
              can(ctx.memberships, 'questionnaires.read', q.projectId),
          )
          .flatMap((q) =>
            questionsOf(q.draft, body.language).map((x) => ({
              origin: {
                kind: 'questionnaire' as const,
                id: q.id,
                name: q.name,
                projectId: q.projectId,
              },
              variable: x.variable,
              text: x.text,
            })),
          ),
        ...found.library.flatMap((l) =>
          questionsOf([l.content], body.language).map((x) => ({
            origin: { kind: 'library' as const, id: l.id, name: l.name, projectId: null },
            variable: x.variable,
            text: x.text,
          })),
        ),
      ];
      return rankSimilar(body.text, sources).map((s) => ({
        score: s.score,
        text: s.text,
        variable: s.variable,
        origin: s.origin,
      }));
    });
  }

  approval(ctx: AuthContext, projectId: string, qid: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const q = await this.questionnaire(t, projectId, qid);
      const requests = await t.approvals(qid);
      return {
        required: await t.approvalRequired(projectId),
        draftRevision: q.draftRevision,
        /** The latest request still standing, and whether it is for the draft as it is now. */
        current: requests.find((r) => r.status === 'pending' || r.status === 'approved') ?? null,
        requests,
      };
    });
  }

  requestApproval(
    ctx: AuthContext,
    projectId: string,
    qid: string,
    body: ApprovalRequestBodyInput,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const q = await this.lockDraft(t, projectId, qid);
      if (q.draftRevision !== body.baseRevision) throw await this.conflict(t, q);
      const row = await t.requestApproval({
        questionnaireId: qid,
        draftRevision: q.draftRevision,
        note: body.note ?? null,
        userId: ctx.userId,
      });
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.approval_requested',
        targetType: 'questionnaire',
        targetId: qid,
        details: { draftRevision: q.draftRevision },
      });
      return row;
    });
  }

  decideApproval(
    ctx: AuthContext,
    projectId: string,
    qid: string,
    id: string,
    body: ApprovalDecisionBodyInput,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const q = await this.lockDraft(t, projectId, qid);
      const r = await t.approval(id);
      if (!r || r.questionnaireId !== qid) throw notFound('Request not found');
      if (r.status !== 'pending')
        throw new ConflictException({ code: 'NOT_PENDING', message: `The request is ${r.status}` });
      if (r.requestedBy === ctx.userId)
        throw new ForbiddenException({
          code: 'SELF_APPROVAL',
          message: 'Someone else has to approve what you ask to publish',
        });
      if (r.draftRevision !== q.draftRevision)
        throw new ConflictException({
          code: 'APPROVAL_STALE',
          message: 'The draft changed after the request: ask again',
        });
      if (!body.approve && !body.note?.trim())
        throw new BadRequestException({
          code: 'NOTE_REQUIRED',
          message: 'Say what has to change',
        });
      await t.decideApproval(id, {
        approved: body.approve,
        userId: ctx.userId,
        note: body.note?.trim() || null,
      });
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.approval_decided',
        targetType: 'questionnaire',
        targetId: qid,
        details: { draftRevision: r.draftRevision, approved: body.approve },
      });
      return must(await t.approval(id), 'the publish request just decided');
    });
  }

  retire(ctx: AuthContext, projectId: string, qid: string, version: number) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.questionnaire(t, projectId, qid);
      const row = orNotFound(await t.retire(qid, version), 'No published version with that number');
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.version_retired',
        targetType: 'questionnaire',
        targetId: qid,
        details: { version },
      });
      return row;
    });
  }

  setState(ctx: AuthContext, projectId: string, qid: string, body: StateBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const before = await this.questionnaire(t, projectId, qid);
      // Cases go back to fieldwork only while the project's fieldwork goes on.
      if (body.reopenCases && isClosed(ctx, projectId))
        throw projectClosed('This project is closed: reopen the project first');
      const successorId = body.state === 'completed' ? body.successorId : null;
      if (successorId) {
        const next = await t.sibling(projectId, successorId);
        if (!next || next.id === qid || next.state !== 'active')
          throw new BadRequestException({
            code: 'BAD_SUCCESSOR',
            message: 'The continuation must be another active questionnaire of the project',
          });
      }
      const row = await t.setState(qid, body.state, successorId);
      // Completing closes what is still pending; what is being interviewed is left to finish.
      const closed = body.state === 'completed' ? await t.closePendingCases(qid, ctx.userId) : 0;
      // Reopening its fieldwork leaves those cases closed unless they are asked back too.
      const reopened =
        body.state === 'active' && before.state === 'completed' && body.reopenCases
          ? await t.reopenClosedCases(qid, ctx.userId)
          : 0;
      await this.audit.audited(t, ctx, {
        action:
          body.state === 'disabled'
            ? 'questionnaire.disabled'
            : body.state === 'completed'
              ? 'questionnaire.completed'
              : 'questionnaire.enabled',
        targetType: 'questionnaire',
        targetId: qid,
        details: {
          from: before.state,
          successorId,
          casesClosed: closed,
          ...(reopened ? { casesReopened: reopened } : {}),
        },
      });
      return { ...row, casesClosed: closed, casesReopened: reopened };
    });
  }

  /**
   * Before closing or reopening a questionnaire's fieldwork: how many cases closing closes now,
   * how many it leaves open (on a device or being interviewed), and how many an earlier closing
   * closed and are still closed (what reopening may reopen).
   */
  closing(ctx: AuthContext, projectId: string, qid: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.questionnaire(t, projectId, qid);
      return t.closing(qid);
    });
  }

  scenarios(ctx: AuthContext, projectId: string, qid: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.questionnaire(t, projectId, qid);
      return t.scenarios(qid);
    });
  }

  saveScenario(ctx: AuthContext, projectId: string, qid: string, body: ScenarioBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.questionnaire(t, projectId, qid);
      const row = await t.saveScenario({
        questionnaireId: qid,
        name: body.scenario.name,
        scenario: body.scenario,
        userId: ctx.userId,
      });
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.scenario_saved',
        targetType: 'questionnaire',
        targetId: qid,
        details: { scenario: body.scenario.name },
      });
      return row;
    });
  }

  async deleteScenario(
    ctx: AuthContext,
    projectId: string,
    qid: string,
    sid: string,
  ): Promise<void> {
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.questionnaire(t, projectId, qid);
      const name = await t.deleteScenario(qid, sid);
      if (name === null) throw notFound('Scenario not found');
      await this.audit.audited(t, ctx, {
        action: 'questionnaire.scenario_deleted',
        targetType: 'questionnaire',
        targetId: qid,
        details: { scenario: name },
      });
    });
  }

  /**
   * What the project asks of a questionnaire that it lacks: an information notice (asked by the
   * project, or needed by any sensitive question) and, when the project sets a minimum age, a
   * screening question about it.
   */
  private async publishProblems(
    t: QuestionnairesTx,
    projectId: string,
    questionnaire: Questionnaire | undefined | null,
  ): Promise<{ notice: 'project' | 'sensitive' | null; age: boolean }> {
    if (!questionnaire) return { notice: null, age: false };
    const rules = await t.publishRules(projectId);
    const sensitive = hasSensitiveQuestions(questionnaire);
    const notice =
      (rules.notice || sensitive) && !opensWithNotice(questionnaire)
        ? sensitive
          ? 'sensitive'
          : 'project'
        : null;
    const age = rules.minAge !== null && !hasAgeScreen(questionnaire);
    return { notice, age };
  }

  // -------------------------------------------------------------------------

  private async project(t: QuestionnairesTx, projectId: string) {
    const p = orNotFound(await t.project(projectId), 'Project not found');
    return p;
  }

  private async questionnaire(t: QuestionnairesTx, projectId: string, qid: string) {
    const q = orNotFound(await t.get(projectId, qid), 'Questionnaire not found');
    return q;
  }

  private async lockDraft(t: QuestionnairesTx, projectId: string, qid: string) {
    const q = orNotFound(await t.lock(projectId, qid), 'Questionnaire not found');
    return q;
  }

  private async conflict(t: QuestionnairesTx, current: QuestionnaireView) {
    const who = current.updatedBy ? await t.userName(current.updatedBy) : null;
    return new ConflictException({
      code: 'DRAFT_CONFLICT',
      message: 'Someone else saved this questionnaire in the meantime',
      currentRevision: current.draftRevision,
      updatedBy: who,
      updatedAt: current.updatedAt,
    });
  }

  private async load(t: QuestionnairesTx, projectId: string, qid: string) {
    const q = await this.questionnaire(t, projectId, qid);
    const who = q.updatedBy ? await t.userName(q.updatedBy) : null;
    return {
      id: q.id,
      projectId: q.projectId,
      name: q.name,
      draft: q.draft,
      draftRevision: q.draftRevision,
      updatedAt: q.updatedAt,
      updatedBy: who,
      latestVersion: await t.latestVersion(qid),
    };
  }
}

/** A problem zod found, as a plain record (a union's own problems are in `errors`). */
interface FileIssue {
  code: string;
  path: PropertyKey[];
  message: string;
  errors?: FileIssue[][];
}

/**
 * The problem itself behind "no variant fits" (an item of a section, a skip): the variant the
 * value says it is by its `kind` (a question), else the only one, followed down to its first
 * problem.
 */
function innermost(issue: FileIssue, base: PropertyKey[] = []): FileIssue {
  const path = [...base, ...issue.path];
  if (issue.code === 'invalid_union' && issue.errors?.length) {
    const ofKind = (errs: FileIssue[]) =>
      !errs.some((e) => e.code === 'invalid_value' && e.path.length === 1 && e.path[0] === 'kind');
    const branch = issue.errors.length === 1 ? issue.errors[0] : issue.errors.filter(ofKind).at(0);
    const first = branch?.[0];
    if (first) return innermost(first, path);
  }
  return { ...issue, path };
}

/**
 * Refuses an imported file that is not a questionnaire, naming its first problem: where in the
 * file (`sections[0].items[2].type`), and whether it is missing or wrong. All of them (up to
 * 50) go in `issues`.
 */
function refuseInvalidFile(definition: Record<string, unknown>) {
  const parsed = Questionnaire.safeParse(definition);
  if (parsed.success) return;
  const where = (path: PropertyKey[]) =>
    path
      .map((p, i) => (typeof p === 'number' ? `[${p}]` : `${i ? '.' : ''}${String(p)}`))
      .join('') || '/';
  const valueAt = (path: PropertyKey[]) =>
    path.reduce<unknown>(
      (v, k) => (v && typeof v === 'object' ? (v as Record<PropertyKey, unknown>)[k] : undefined),
      definition,
    );
  const found = parsed.error.issues.map((i) => innermost(i as unknown as FileIssue));
  const issues = found.map((i) => ({ path: where(i.path), message: i.message }));
  const first = must(found[0], 'a problem of a file that does not parse');
  const missing =
    first.path.length > 0 &&
    ['invalid_type', 'invalid_value'].includes(first.code) &&
    valueAt(first.path) === undefined;
  const path = where(first.path);
  throw new BadRequestException({
    code: missing ? 'QUESTIONNAIRE_FILE_MISSING' : 'QUESTIONNAIRE_FILE_INVALID',
    message: missing
      ? `The file is not a complete questionnaire: ${path} is missing`
      : `The file is not a valid questionnaire: ${path}: ${first.message}`,
    path,
    problem: first.message,
    issues: issues.slice(0, 50),
  });
}

function diagnosticsOf(definition: unknown) {
  const parsed = Questionnaire.safeParse(definition);
  if (!parsed.success) {
    return parsed.error.issues.slice(0, 50).map((i) => ({
      severity: 'error' as const,
      code: 'format',
      message: `${i.path.join('.') || '(root)'}: ${i.message}`,
    }));
  }
  return analyze(parsed.data).diagnostics;
}

/** An id from the name, as exports show it: SATISFACCION_CON_SERVICIOS. */
export function questionnaireIdFrom(name: string): string {
  const id = trimUnderscores(
    trimUnderscores(
      name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_'),
    ).slice(0, 32),
  );
  return /^[A-Z]/.test(id) ? id : id ? `Q_${id}`.slice(0, 32) : 'QUESTIONNAIRE';
}

/** "Section A" in the languages the designer knows the word in; others are left to translate. */
const SECTION_A: Record<string, string> = {
  es: 'Sección A',
  en: 'Section A',
  pt: 'Seção A',
  fr: 'Section A',
};

/**
 * A new questionnaire: one empty section, in the project's languages, the project's main one
 * first (Spanish when the project has none). It used to start in Spanish only, so a project in
 * Spanish and English had to add English again in each questionnaire. The title is the name in
 * the main language; the other languages are left for the translation, which the checks ask for.
 */
export function blankQuestionnaire(
  name: string,
  languages: string[] = [],
): Record<string, unknown> {
  const langs = languages.length ? [...new Set(languages)] : ['es'];
  const main = langs[0] ?? 'es';
  const sectionTitle = Object.fromEntries(
    langs.flatMap((l) => {
      const word = SECTION_A[l] ?? SECTION_A[l.split('-')[0] ?? ''];
      return word ? [[l, word]] : [];
    }),
  );
  return {
    id: questionnaireIdFrom(name),
    title: { [main]: name },
    defaultLanguage: main,
    languages: langs,
    sections: [{ id: 'SEC_A', title: { [main]: 'A', ...sectionTitle }, items: [] }],
  };
}
