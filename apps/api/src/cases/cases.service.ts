import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  projectSettings,
  roleHasPermission,
  roleMatrix,
  type ProjectSettings,
  type Role,
} from '@wansurvey/schema';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { can, isClosed } from '../common/auth-context.js';
import { CONFIG, type AppConfig } from '../config.js';
import { keysOf } from '../common/keys.js';
import type { ProjectView } from '../projects/org-repo.js';
import { maskSample } from './case-logic.js';
import { type CaseQuery, type CasesTx } from './cases-repo.js';
import { PiiCipher } from './pii.js';
import { STRATEGIES } from './strategies.js';

export type { Assignee } from './cases-repo.js';
import type { Assignee } from './cases-repo.js';

/** Batches of rows per INSERT, to stay under SQL Server's limit of 2100 parameters. */
export const BATCH = 1000;

export function chunks<T>(xs: T[], n = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Cases are neither handed out nor taken in a closed project: fieldwork is over (409). */
export function assertFieldOpen(ctx: AuthContext, projectId: string) {
  if (isClosed(ctx, projectId))
    throw new ConflictException({
      code: 'PROJECT_CLOSED',
      message: 'This project is closed: fieldwork is over',
    });
}

/**
 * The most cases a rule filter reads at once. Rules run in the engine over opened samples (the
 * personal fields are sealed, H1), so every case they look at is loaded and decrypted: past
 * this the request is refused, to be narrowed by questionnaire, status or search first.
 */
export const RULE_SCAN_MAX = 50_000;

/** Whether a rule filter may read the cases of this query: at most RULE_SCAN_MAX (L9). */
export async function scanFits(t: CasesTx, q: CaseQuery) {
  return (await t.countCases(q)) <= RULE_SCAN_MAX;
}

/** Refuses a rule filter that would have to read more than RULE_SCAN_MAX cases (L9). */
export async function boundedScan(t: CasesTx, q: CaseQuery) {
  if (!(await scanFits(t, q)))
    throw new UnprocessableEntityException({
      code: 'FILTER_TOO_BROAD',
      message: `A condition can look through at most ${RULE_SCAN_MAX} cases: narrow the list first (questionnaire, status or search)`,
      max: RULE_SCAN_MAX,
    });
}

@Injectable()
export class CasesService {
  /** Seals and opens personal sample fields (H1). */
  readonly pii: PiiCipher;

  constructor(
    private readonly audit: AuditService,
    @Inject(CONFIG) config: AppConfig,
  ) {
    this.pii = new PiiCipher(keysOf(config));
  }

  /** Rows with the whole sample: plain fields and the sealed personal ones (H1). */
  openRows<T extends { sample: unknown; samplePii: string | null }>(rows: T[]) {
    return rows.map(({ samplePii, ...r }) => ({
      ...r,
      sample: this.pii.read({ sample: r.sample, samplePii }),
    }));
  }

  async project(tx: CasesTx, projectId: string): Promise<ProjectView> {
    const p = await tx.project(projectId);
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
    return p;
  }

  async piiFields(tx: CasesTx, projectId: string): Promise<Set<string>> {
    return tx.piiFields(projectId);
  }

  canSeePii(ctx: AuthContext, projectId: string) {
    return can(ctx.memberships, 'pii.view', projectId);
  }

  /**
   * Cases as a person's rule filter sees them: without `pii.view`, personal fields masked,
   * as they are listed, so a filter cannot tell what a hidden value is.
   */
  forRules<T extends { sample: unknown }>(
    ctx: AuthContext,
    projectId: string,
    pii: ReadonlySet<string>,
    rows: T[],
  ): T[] {
    if (!pii.size || this.canSeePii(ctx, projectId)) return rows;
    return rows.map((r) => ({
      ...r,
      sample: maskSample(r.sample as Record<string, unknown>, pii, false),
    }));
  }

  /** Only cases assigned to them, for people who may not read every case of the project. */
  restrictedToOwn(ctx: AuthContext, projectId: string) {
    return !can(ctx.memberships, 'cases.read_all', projectId);
  }

  /**
   * Active members who can work cases in this project: a role with `interviews.conduct` or
   * `dataentry.key`, tenant-wide or for this project.
   */
  async assignees(tx: CasesTx, projectId: string): Promise<Assignee[]> {
    const t = tx;
    const rows = await t.assigneeRows(projectId);
    // What each role may do in this organisation.
    const matrix = roleMatrix(await t.rolePermissions());
    const byUser = new Map<string, Assignee>();
    for (const r of rows) {
      const role = r.role as Role;
      if (
        !(role in matrix) ||
        (!roleHasPermission(role, 'interviews.conduct', matrix) &&
          !roleHasPermission(role, 'dataentry.key', matrix))
      )
        continue;
      const a = byUser.get(r.userId) ?? {
        userId: r.userId,
        name: r.name,
        email: r.email,
        roles: [],
      };
      a.roles.push(role);
      byUser.set(r.userId, a);
    }
    return [...byUser.values()];
  }

  async assertAssignee(tx: CasesTx, projectId: string, userId: string) {
    const ok = (await this.assignees(tx, projectId)).some((a) => a.userId === userId);
    if (!ok) {
      throw new BadRequestException({
        code: 'NOT_AN_ASSIGNEE',
        message:
          'Cases can only be assigned to active interviewers or data entry clerks of this project',
      });
    }
  }

  async events(
    tx: CasesTx,
    actorUserId: string | null,
    rows: { caseId: string; type: string; details?: Record<string, unknown> }[],
  ) {
    if (!rows.length) return;
    await tx.events(rows.map((r) => ({ ...r, actorUserId })));
  }

  /**
   * Assigns (or unassigns, with null) cases; fresh ↔ assigned follows. Returns the count.
   * The cases are locked and checked again here, so a share-out planned on an older read does
   * not take a case someone claimed, started or finished meanwhile: only cases still in
   * `only.statuses` (and, with `only.unassigned`, still held by no one) change hands.
   * `from`, when given, counts the cases taken from each previous holder (for the log).
   */
  async assign(
    tx: CasesTx,
    ctx: AuthContext,
    projectId: string,
    caseIds: string[],
    userId: string | null,
    via: string,
    only: { statuses?: string[]; unassigned?: boolean; holder?: string } = {},
    from?: Record<string, number>,
  ): Promise<number> {
    if (userId) assertFieldOpen(ctx, projectId);
    if (userId) await this.assertAssignee(tx, projectId, userId);
    const changed = await tx.assign(projectId, caseIds, userId, only);
    if (from) for (const c of changed) if (c.from) from[c.from] = (from[c.from] ?? 0) + 1;
    await this.events(
      tx,
      ctx.userId,
      changed.map((c) => ({
        caseId: c.id,
        type: userId ? 'assigned' : 'unassigned',
        details: { from: c.from, to: userId, via },
      })),
    );
    return changed.length;
  }

  /**
   * The questionnaire new cases, frames and plans belong to: the one asked for (it must be
   * the project's), else the project's first; null while the project has none.
   */
  async questionnaireFor(tx: CasesTx, projectId: string, wanted?: string | null) {
    const ids = await tx.questionnaireIds(projectId);
    if (wanted) {
      if (!ids.includes(wanted))
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Questionnaire not found' });
      return wanted;
    }
    return ids[0] ?? null;
  }

  /** The project's settings, with defaults. */
  async settings(tx: CasesTx, projectId: string): Promise<ProjectSettings> {
    return projectSettings((await this.project(tx, projectId)).settings);
  }

  /**
   * Interviewers see the personal data of the cases they hold without asking, when the project
   * allows it and they hold `pii.view`. Supervisors and managers still reveal per case.
   */
  autoReveal(ctx: AuthContext, projectId: string, settings: ProjectSettings) {
    return (
      settings.revealToInterviewers &&
      this.restrictedToOwn(ctx, projectId) &&
      this.canSeePii(ctx, projectId)
    );
  }

  /**
   * Records `case.pii_viewed` for the cases this person has not been shown before. Automatic
   * views are recorded once per person and case; explicit reveals are recorded every time.
   */
  async recordAutoViews(
    tx: CasesTx,
    ctx: AuthContext,
    projectId: string,
    shown: { id: string; externalId: string }[],
    via: 'detail' | 'list',
  ) {
    if (!shown.length) return;
    const t = tx;
    const seen = await t.piiViewsSeen(
      ctx.userId,
      shown.map((c) => c.id),
    );
    for (const c of shown) {
      if (seen.has(c.id)) continue;
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'case.pii_viewed',
          targetType: 'case',
          targetId: c.id,
          details: { projectId, externalId: c.externalId, auto: true, via },
        }),
      );
    }
  }

  /**
   * Other projects of the organisation with a case sharing one of these phones or e-mails, and
   * how many such cases each has, keyed by the row that has them (`key`, e.g. a row number).
   * Only names and counts come back, never the matching values, and only for projects where the
   * caller sees every case (`cases.read_all`): a confidential study must not be named, nor its
   * size told, to the manager of another project. A match in a project the caller cannot see
   * only puts the key in `hidden`, so they still know to check before contacting someone twice.
   */
  async matchesElsewhere(
    tx: CasesTx,
    ctx: AuthContext,
    projectId: string,
    items: { key: string; type: string; value: string }[],
  ): Promise<{
    found: Map<string, { projectId: string; name: string; cases: number }[]>;
    hidden: Set<string>;
  }> {
    type Match = { projectId: string; name: string; cases: Set<string> };
    const out = new Map<string, Map<string, Match>>();
    const hidden = new Set<string>();
    const byValue = new Map<string, string[]>();
    for (const i of items) {
      const k = `${i.type}\u0000${i.value}`;
      byValue.set(k, [...(byValue.get(k) ?? []), i.key]);
    }
    const pairs = [...byValue.keys()].map((k) => k.split('\u0000') as [string, string]);
    for (const part of chunks(pairs, 500)) {
      const rows = await tx.contactMatches(projectId, part);
      for (const r of rows)
        for (const key of byValue.get(`${r.type}\u0000${r.value}`) ?? []) {
          if (!can(ctx.memberships, 'cases.read_all', r.projectId)) {
            hidden.add(key);
            continue;
          }
          const per = out.get(key) ?? new Map<string, Match>();
          const p = per.get(r.projectId) ?? {
            projectId: r.projectId,
            name: r.name,
            cases: new Set<string>(),
          };
          p.cases.add(r.caseId);
          per.set(r.projectId, p);
          out.set(key, per);
        }
    }
    const found = new Map(
      [...out].map(([key, per]) => [
        key,
        [...per.values()]
          .map((p) => ({ projectId: p.projectId, name: p.name, cases: p.cases.size }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      ]),
    );
    return { found, hidden };
  }

  /**
   * `matchesElsewhere` for one case's contacts: the projects the caller may see, and whether it
   * is also in one they may not.
   */
  async elsewhere(
    tx: CasesTx,
    ctx: AuthContext,
    projectId: string,
    cs: { type: string; value: string }[],
  ) {
    if (!cs.length) return { projects: [], hidden: false };
    const { found, hidden } = await this.matchesElsewhere(
      tx,
      ctx,
      projectId,
      cs.map((c) => ({ key: 'case', ...c })),
    );
    return { projects: found.get('case') ?? [], hidden: hidden.has('case') };
  }

  /**
   * Hands out unassigned fresh cases (optionally only `onlyCaseIds`, or only one rule) with the
   * project's active assignments, each kind by its strategy. Returns the number assigned.
   */
  async applyRules(
    tx: CasesTx,
    ctx: AuthContext,
    projectId: string,
    opts: { onlyCaseIds?: string[]; ruleId?: string; questionnaireId?: string | null } = {},
  ): Promise<number> {
    const t = tx;
    const eligible = new Set((await this.assignees(tx, projectId)).map((a) => a.userId));
    const rules = (
      await t.rules(projectId, {
        activeOnly: true,
        ruleId: opts.ruleId,
        // A questionnaire's rules, and the ones for the whole project.
        questionnaireId: opts.questionnaireId ?? undefined,
      })
    ).filter((r) => eligible.has(r.userId));
    if (!rules.length) return 0;
    const pool = (
      await t.cases(
        {
          projectId,
          status: 'fresh',
          assignedTo: 'none',
          ids: opts.onlyCaseIds,
          questionnaireId: opts.questionnaireId ?? undefined,
        },
        { by: 'priority', dir: 'desc' },
      )
    ).map(({ samplePii, ...r }) => ({
      ...r,
      sample: this.pii.read({ sample: r.sample, samplePii }),
    }));
    const load = await t.heldTotals(projectId);
    const held = new Map<string, number>(load.flatMap((l) => (l.userId ? [[l.userId, l.n]] : [])));
    const taken = new Set<string>();
    let total = 0;
    // A questionnaire's rules hand out its cases (and those of no questionnaire); rules for the
    // whole project hand out any case. Questionnaire rules go first.
    const groups = [...new Set(rules.map((r) => r.questionnaireId))].sort((a, b) =>
      a === null ? 1 : b === null ? -1 : 0,
    );
    for (const group of groups)
      for (const strategy of STRATEGIES) {
        const mine = rules.filter((r) => r.kind === strategy.kind && r.questionnaireId === group);
        if (!mine.length) continue;
        const reachable =
          group === null
            ? pool
            : pool.filter((c) => c.questionnaireId === group || c.questionnaireId === null);
        for (const hand of strategy.plan({ rules: mine, pool: reachable, held, taken }))
          total += await this.assign(
            tx,
            ctx,
            projectId,
            hand.caseIds,
            hand.userId,
            `rule:${hand.ruleId}`,
            { statuses: ['fresh'], unassigned: true },
          );
      }
    return total;
  }

  /**
   * Pool mode: the caller takes an unassigned fresh case. The conditional update makes two
   * simultaneous claims safe: only one finds the case still free. Null when the case is already
   * the caller's (a retried claim): nothing changed.
   */
  async claim(tx: CasesTx, ctx: AuthContext, projectId: string, caseId: string) {
    assertFieldOpen(ctx, projectId);
    const settings = await this.settings(tx, projectId);
    if (settings.assignmentMode !== 'pool')
      throw new BadRequestException({
        code: 'NOT_POOL',
        message: 'Cases of this project are assigned by a supervisor',
      });
    await this.assertAssignee(tx, projectId, ctx.userId);
    const t = tx;
    const row = await t.claim(projectId, caseId, ctx.userId);
    if (!row) {
      const holder = await t.caseHolder(projectId, caseId);
      if (!holder) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Case not found' });
      // Already theirs (a retry whose first answer was lost): nothing to do, nothing to record.
      if (
        holder.assignedTo === ctx.userId &&
        (holder.status === 'assigned' || holder.status === 'in_progress')
      )
        return null;
      throw new ConflictException({
        code: 'ALREADY_TAKEN',
        message: 'Someone else has taken this case',
      });
    }
    await this.events(tx, ctx.userId, [{ caseId, type: 'claimed', details: { to: ctx.userId } }]);
    return row;
  }

  /** Returns a case to the unassigned cases. Its holder, or someone with `cases.assign`. */
  async release(tx: CasesTx, ctx: AuthContext, projectId: string, caseId: string) {
    const t = tx;
    const c = await t.caseHolder(projectId, caseId);
    const manager = can(ctx.memberships, 'cases.assign', projectId);
    if (!c || (!manager && c.assignedTo !== ctx.userId))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Case not found' });
    if (!c.assignedTo) return { released: false };
    if (c.status !== 'assigned')
      throw new BadRequestException({
        code: 'NOT_RELEASABLE',
        message: 'Only cases not yet started can be released',
      });
    await t.release(caseId);
    await this.events(tx, ctx.userId, [
      { caseId, type: 'released', details: { from: c.assignedTo } },
    ]);
    return { released: true };
  }
}
