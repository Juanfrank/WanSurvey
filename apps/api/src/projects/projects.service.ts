import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  CONFIRMABLE_STEPS,
  isClosedStatus,
  projectSettings,
  roleMatrix,
  SETUP_STEPS,
  setupStepsFor,
  SKIPPABLE_STEPS,
  staysWhenClosed,
  type Role,
  type SetupStep,
} from '@wansurvey/schema';
import { themeProblems } from '@wansurvey/schema/cawi-theme';
import { AuditService } from '../audit/audit.service.js';
import { can, type AuthContext } from '../common/auth-context.js';
import { BUS, projectChannel, type Bus } from '../jobs/bus.js';
import { ruleProblem } from '../cases/cleaning.js';
import { ORG_REPO, type OrgRepo, type OrgTx } from './org-repo.js';
import type { ProjectBodyInput, ProjectPatchInput } from './projects.dto.js';
import { ProjectSetupService, missingSteps, webOnly } from './setup.service.js';
import { imageType } from '../common/image-type.js';
import { orNotFound } from '../common/errors.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';

/** The largest logo accepted, in bytes. */
export const LOGO_MAX = 512 * 1024;

/** Days after which a new project removes the personal data of finished cases, until changed. */
export const DEFAULT_RETENTION_DAYS = 365;

/** A project row with its settings' defaults filled in. */
const withSettings = <T extends { settings: unknown }>(p: T) => ({
  ...p,
  settings: projectSettings(p.settings),
});

/** Projects of an organisation: list, create, update, close-out, setup steps and logo. */
@Injectable()
export class ProjectsService {
  constructor(
    @Inject(ORG_REPO) private readonly repo: OrgRepo,
    private readonly audit: AuditService,
    private readonly setup: ProjectSetupService,
    private readonly installation: InstallationSettings,
    @Inject(BUS) private readonly bus: Bus,
  ) {}

  list(ctx: AuthContext) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      if (can(ctx.memberships, 'projects.read'))
        return (await t.projects())
          .filter((p) => can(ctx.memberships, 'projects.read', p.id))
          .map(withSettings);
      const ids = ctx.memberships.flatMap((m) =>
        m.projectId !== null && can([m], 'projects.read', m.projectId) ? [m.projectId] : [],
      );
      return (await t.projects(ids)).map(withSettings);
    });
  }

  create(ctx: AuthContext, body: ProjectBodyInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      if (await t.codeTaken(body.code))
        throw new ConflictException({
          code: 'PROJECT_CODE_TAKEN',
          message: 'A project with this code already exists',
        });
      const org = await t.tenant();
      const defaults = (org?.settings ?? {}) as {
        defaultLanguage?: string;
        defaultTimezone?: string;
      };
      const created = await t.createProject({
        name: body.name,
        code: body.code,
        modesEnabled: body.modesEnabled,
        timezone: body.timezone ?? defaults.defaultTimezone ?? 'UTC',
        languages: body.languages ?? [defaults.defaultLanguage ?? 'es'],
      });
      // A new project starts with a retention period (personal data of finished cases is removed
      // after a year); the organisation changes it, or clears it knowingly. Projects that
      // already exist are not touched: removing data is not something to start by itself.
      const project =
        (await t.updateProject(created.id, {
          settings: { retention: { anonymiseAfterDays: DEFAULT_RETENTION_DAYS } },
        })) ?? created;
      await this.audit.audited(t, ctx, {
        action: 'project.created',
        targetType: 'project',
        targetId: project.id,
        details: body,
      });
      return withSettings(project);
    });
  }

  get(ctx: AuthContext, id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = orNotFound(await t.project(id), 'Project not found');
      return withSettings(project);
    });
  }

  async update(
    ctx: AuthContext,
    id: string,
    body: ProjectPatchInput,
    sent?: { fieldwork?: Record<string, unknown> },
  ) {
    const updated = await this.repo.inTenant(ctx.tenantId, async (t) => {
      // Locked before anything is read: the settings below are merged with the stored ones, and
      // two people saving different fields at once must both keep theirs.
      await t.lockProject(id);
      // Each wording of the recording consent has its own version, kept with every answer.
      if (body.settings?.audio) {
        const current = orNotFound(await t.project(id), 'Project not found');
        const before = projectSettings(current.settings).audio;
        const next = body.settings.audio;
        if (next.consentText !== before.consentText && next.consentVersion <= before.consentVersion)
          body.settings.audio = { ...next, consentVersion: before.consentVersion + 1 };
      }
      // A web survey style respondents could not read is not saved (the same rule as the form).
      const theme = body.settings?.cawi?.theme;
      const problems = theme ? themeProblems(theme) : [];
      if (problems.length)
        throw new BadRequestException({
          code: 'THEME_CONTRAST',
          message: 'Those colours do not keep the web survey readable',
          problems,
        });
      // A cleaning rule is checked as it is saved: it must read, and its patterns be valid.
      for (const r of body.settings?.cleaning?.rules ?? []) {
        const problem = ruleProblem(r.expression);
        if (problem)
          throw new BadRequestException({
            code: 'CLEANING_RULE_INVALID',
            message: `${r.name}: ${problem}`,
            ruleId: r.id,
          });
      }
      // Fieldwork fields left out keep their value: a client that sends only the target does
      // not clear the planned dates.
      const sentFieldwork = sent?.fieldwork;
      if (body.settings?.fieldwork && sentFieldwork) {
        const current = orNotFound(await t.project(id), 'Project not found');
        const given = body.settings.fieldwork;
        body.settings.fieldwork = {
          ...projectSettings(current.settings).fieldwork,
          ...Object.fromEntries(
            Object.entries(given).filter(([k]) => Object.hasOwn(sentFieldwork, k)),
          ),
        };
        // A client that only knows the older hours or days sets the deadline with them: the
        // newer rule, which would win over them, goes.
        const legacy = ['caseExpiryHours', 'caseExpiryDays'].some((k) =>
          Object.hasOwn(sentFieldwork, k),
        );
        if (legacy && !Object.hasOwn(sentFieldwork, 'caseExpiry'))
          body.settings.fieldwork.caseExpiry = null;
        // And the other way: a client that sets the rule (or none) leaves no older hours or days
        // behind, which would count again once the rule is null.
        if (!legacy && Object.hasOwn(sentFieldwork, 'caseExpiry')) {
          body.settings.fieldwork.caseExpiryHours = null;
          body.settings.fieldwork.caseExpiryDays = null;
        }
      }
      const field = body.settings?.fieldwork;
      if (field?.startsOn && field.endsOn && field.endsOn < field.startsOn)
        throw new BadRequestException({
          code: 'FIELDWORK_DATES',
          message: 'Fieldwork ends before it starts',
        });
      const { force, ...changes } = body;
      const before = body.status ? await t.project(id) : null;
      // A draft was never opened: it is opened (below), not closed or archived (ADR 0003).
      if (before?.status === 'draft' && body.status && isClosedStatus(body.status))
        throw new ConflictException({
          code: 'PROJECT_NOT_OPEN',
          message: 'This project was never opened: open it before closing it',
        });
      const project = orNotFound(await t.updateProject(id, changes), 'Project not found');
      // Opening a draft waits for its setup (ADR 0003), unless it is forced knowingly. It is
      // judged on the project as this change leaves it (modes or settings sent with it count);
      // a refusal undoes the change with the transaction.
      let forcedOpen: SetupStep[] = [];
      if (before?.status === 'draft' && project.status === 'active') {
        const missing = missingSteps(await this.setup.status(t, project));
        if (missing.length && !force)
          throw new ConflictException({
            code: 'PROJECT_NOT_READY',
            message: 'The project’s setup is not finished',
            missing,
          });
        forcedOpen = missing;
      }
      if (forcedOpen.length)
        await this.audit.audited(t, ctx, {
          action: 'project.opened_unready',
          targetType: 'project',
          targetId: id,
          details: { missing: forcedOpen },
        });
      // Closing (or archiving) an open project gives its pending cases their final disposition,
      // as closing a questionnaire's fieldwork does, so its outcome rates are final; cases on a
      // device or being interviewed are left to finish. Reopening it gives those cases back as
      // they were held, so "reopening restores the cases as they were" stays true.
      const closing = !!before && !isClosedStatus(before.status) && isClosedStatus(project.status);
      const reopening =
        !!before && isClosedStatus(before.status) && !isClosedStatus(project.status);
      const casesClosed = closing ? await t.closePendingCases(id, ctx.userId) : 0;
      const casesReopened = reopening ? await t.reopenClosedCases(id, ctx.userId) : 0;
      // The deadline rule or the time zone may have changed: open cases are computed again.
      if (body.settings?.fieldwork || body.timezone) await t.refreshDue(id);
      await this.audit.audited(t, ctx, {
        action: 'project.updated',
        targetType: 'project',
        targetId: id,
        details: {
          ...changes,
          ...(closing ? { casesClosed } : {}),
          ...(reopening ? { casesReopened } : {}),
        },
      });
      return {
        ...withSettings(project),
        ...(closing ? { casesClosed } : {}),
        ...(reopening ? { casesReopened } : {}),
      };
    });
    // Announced once saved: the open dashboards show the target and the planned dates, and one
    // opened within a second of another would be given the snapshot from before the change.
    await this.bus.publish(projectChannel(id), { type: 'project' });
    return updated;
  }

  closeout(ctx: AuthContext, id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = orNotFound(await t.project(id), 'Project not found');
      const { grants, ...open } = await t.closeout(id);
      // Who loses access when the project closes: people all of whose roles here are field
      // roles (`staysWhenClosed`). Their roles stay; reopening gives the access back.
      const matrix = roleMatrix((await t.tenant())?.rolePermissions);
      const byPerson = new Map<string, boolean>();
      for (const g of grants) {
        if (!(g.role in matrix)) continue;
        const stays = staysWhenClosed(matrix[g.role as Role]);
        byPerson.set(g.userId, (byPerson.get(g.userId) ?? false) || stays);
      }
      const fieldPeople = [...byPerson.values()].filter((stays) => !stays).length;
      // What closing does to the open cases (said in the close dialog), and, once closed, how
      // many it closed (reopening gives them back).
      const cases = await t.closing(id);
      const retention = this.installation.get().exportRetentionDays;
      return {
        status: project.status,
        closedAt: project.closedAt ?? null,
        ...open,
        fieldPeople,
        casesToClose: cases.closable,
        casesKeptOpen: cases.keptOpen,
        casesClosedByClosing: cases.closedCases,
        // Export files are deleted EXPORT_RETENTION_DAYS after they are built: until when the
        // latest one can still be downloaded (null: kept for good, or no export).
        exportRetentionDays: retention || null,
        lastExportAvailableUntil:
          open.lastExportAt && retention
            ? new Date(open.lastExportAt.getTime() + retention * 86_400_000)
            : null,
      };
    });
  }

  setupStatus(ctx: AuthContext, id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => this.setupOf(t, id));
  }

  uploadLogo(ctx: AuthContext, id: string, file: { buffer: Buffer; size: number } | undefined) {
    if (!file)
      throw new BadRequestException({ code: 'NO_FILE', message: 'Attach the image as "file"' });
    if (file.size > LOGO_MAX)
      throw new PayloadTooLargeException({ code: 'TOO_LARGE', message: 'Too large' });
    const contentType = imageType(file.buffer);
    if (!contentType)
      throw new UnprocessableEntityException({
        code: 'NOT_AN_IMAGE',
        message: 'Use a PNG, JPEG, WebP or GIF image',
      });
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = orNotFound(
        await t.setLogo(id, { contentType, image: file.buffer }),
        'Project not found',
      );
      await this.audit.audited(t, ctx, {
        action: 'project.updated',
        targetType: 'project',
        targetId: id,
        details: { logo: contentType, size: file.size },
      });
      return withSettings(project);
    });
  }

  removeLogo(ctx: AuthContext, id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = orNotFound(await t.removeLogo(id), 'Project not found');
      await this.audit.audited(t, ctx, {
        action: 'project.updated',
        targetType: 'project',
        targetId: id,
        details: { logo: null },
      });
      return withSettings(project);
    });
  }

  /** The project's logo, or 404 when it has none. */
  async logo(ctx: AuthContext, id: string) {
    return orNotFound(await this.repo.inTenant(ctx.tenantId, (t) => t.logo(id)), 'No logo');
  }

  private async setupOf(t: OrgTx, id: string) {
    const project = orNotFound(await t.project(id), 'Project not found');
    return this.setup.status(t, project);
  }

  /** Confirms or skips a step, or takes that back, in `settings.setup`; audited. */
  markStep(ctx: AuthContext, id: string, step: string, kind: 'confirm' | 'skip', on: boolean) {
    const allowed: readonly string[] = kind === 'confirm' ? CONFIRMABLE_STEPS : SKIPPABLE_STEPS;
    if (!(SETUP_STEPS as readonly string[]).includes(step) || !allowed.includes(step))
      throw new BadRequestException({
        code: 'SETUP_STEP_INVALID',
        message: `This step cannot be ${kind === 'confirm' ? 'confirmed' : 'skipped'}`,
      });
    const s = step as SetupStep;
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = orNotFound(await t.project(id), 'Project not found');
      if (!setupStepsFor(project.modesEnabled as never).includes(s))
        throw new BadRequestException({
          code: 'SETUP_STEP_INVALID',
          message: 'The project’s modes do not use this step',
        });
      // The sample may be left out only by a web survey, which may run on an open link alone.
      if (kind === 'skip' && on && s === 'sample' && !webOnly(project.modesEnabled))
        throw new BadRequestException({
          code: 'SETUP_STEP_INVALID',
          message: 'Only a web survey may go without a sample',
        });
      await t.changeSetup(id, (setup) => {
        const confirmed = { ...((setup.confirmed ?? {}) as Record<string, unknown>) };
        let skipped = Array.isArray(setup.skipped) ? (setup.skipped as string[]) : [];
        if (kind === 'confirm') {
          if (on) {
            confirmed[s] = { at: new Date().toISOString(), by: ctx.userId };
            skipped = skipped.filter((x) => x !== s);
          } else delete confirmed[s];
        } else if (on) {
          if (!skipped.includes(s)) skipped = [...skipped, s];
          delete confirmed[s];
        } else skipped = skipped.filter((x) => x !== s);
        return { ...setup, confirmed, skipped };
      });
      await this.audit.audited(t, ctx, {
        action:
          kind === 'confirm'
            ? on
              ? 'project.setup_confirmed'
              : 'project.setup_unconfirmed'
            : on
              ? 'project.setup_skipped'
              : 'project.setup_unskipped',
        targetType: 'project',
        targetId: id,
        details: { step: s },
      });
      return this.setupOf(t, id);
    });
  }
}
