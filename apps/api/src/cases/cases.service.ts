import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  caseExpiryHours,
  caseExpiryOf,
  MANAGE_PROJECT,
  projectSettings,
  roleHasPermission,
  roleMatrix,
  type ProjectSettings,
  type Role,
} from '@wansurvey/schema';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { can, isClosed } from '../common/auth-context.js';
import { dayBounds, localDay } from '../stats/zoned-day.js';
import { CONFIG, type AppConfig } from '../config.js';
import { keysOf } from '../common/keys.js';
import { caseTimezone } from '../cati/queue.js';
import type { ProjectView } from '../projects/org-repo.js';
import { compileRule, maskContact, maskSample, ruleError, ruleSummary } from './case-logic.js';
import { CASES_REPO, type CaseQuery, type CasesRepo, type CasesTx } from './cases-repo.js';
import type {
  AssignInput,
  CaseListInput,
  CasePatchInput,
  FieldPatchInput,
  WithdrawInput,
} from './cases.dto.js';
import { PiiCipher, words } from './pii.js';
import { STRATEGIES } from './strategies.js';

export type { Assignee } from './cases-repo.js';
import type { Assignee } from './cases-repo.js';
import { chunks } from '../common/chunks.js';
import { badFilter, notFound, orNotFound, projectClosed } from '../common/errors.js';

/** Closed once its attempts (calls or visits) ran out, with the final disposition of its history. */
const exhausted = (c: { status: string; closure: string | null; attempts: number }, max: number) =>
  c.status === 'finalised' && c.closure === 'attempts_exhausted' && c.attempts >= max;

/**
 * The fewest attempts that can have closed a case: its calls (`cati.maxAttempts`) or its visits
 * without an interview (`capi.maxVisits`), which both count among its attempts.
 */
const attemptLimit = (s: ProjectSettings) => Math.min(s.cati.maxAttempts, s.capi.maxVisits);

/** Closed by its deadline, with its questionnaire or with the project: reopened as a fresh case. */
const closedWithoutResult = (c: { status: string; closure: string | null }) =>
  c.status === 'finalised' &&
  (c.closure === 'expired' || c.closure === 'fieldwork_closed' || c.closure === 'project_closed');

/** Cases are neither handed out nor taken in a closed project: fieldwork is over (409). */
export function assertFieldOpen(ctx: AuthContext, projectId: string) {
  if (isClosed(ctx, projectId)) throw projectClosed();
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
    @Inject(CASES_REPO) private readonly repo: CasesRepo,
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
    const p = orNotFound(await tx.project(projectId), 'Project not found');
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
        interviews: false,
      };
      a.roles.push(role);
      if (roleHasPermission(role, 'interviews.conduct', matrix)) a.interviews = true;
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
      if (!ids.includes(wanted)) throw notFound('Questionnaire not found');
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
      await this.audit.audited(t, ctx, {
        action: 'case.pii_viewed',
        targetType: 'case',
        targetId: c.id,
        details: { projectId, externalId: c.externalId, auto: true, via },
      });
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
      const holder = orNotFound(await t.caseHolder(projectId, caseId), 'Case not found');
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
    if (!c || (!manager && c.assignedTo !== ctx.userId)) throw notFound('Case not found');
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

  /**
   * Paged list with counts per status. Interviewers and clerks only see cases assigned to them
   * and, in pool mode, the unassigned fresh cases they may claim. Personal fields are masked,
   * except an interviewer's own cases when the project shows them automatically (C4b).
   */
  list(ctx: AuthContext, projectId: string, q: CaseListInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const settings = await this.settings(t, projectId);
      // Cases written without a deadline (or before a new rule) get theirs before they are read.
      await t.refreshDue(projectId, 'rule');
      const own = this.restrictedToOwn(ctx, projectId);
      const base: CaseQuery = {
        projectId,
        questionnaireId: q.questionnaireId,
        ...(own
          ? { visibleTo: { userId: ctx.userId, pool: settings.assignmentMode === 'pool' } }
          : {}),
      };
      const pii = await this.piiFields(t, projectId);
      const canSee = this.canSeePii(ctx, projectId);
      const expiry = caseExpiryOf(settings.fieldwork);
      const conds: CaseQuery = {
        ...base,
        status: q.status,
        assignedTo: q.assignedTo === 'me' ? ctx.userId : q.assignedTo,
        ...(q.team && !own ? { teamId: q.team } : {}),
        ...(q.quick === 'no_attempt' ? { noAttempt: true } : {}),
        ...(q.quick === 'due_soon' || q.quick === 'overdue'
          ? expiry
            ? {
                deadline: {
                  kind: q.quick === 'overdue' ? ('overdue' as const) : ('soon' as const),
                  now: new Date(),
                },
              }
            : // Without a deadline in the project no case is due: an empty list of ids.
              { ids: [] }
          : {}),
        // Personal fields are searchable only by people allowed to see them: sealed ones by
        // whole words, through their keyed hashes (H1).
        search: q.q
          ? {
              term: q.q,
              hiddenFields: canSee ? [] : [...pii],
              tokens: canSee ? words(q.q).map((w) => this.pii.token(w)) : [],
            }
          : undefined,
      };
      if (q.filter) {
        const err = ruleError(q.filter);
        if (err) throw badFilter(err);
      }
      const order = { by: q.sort, dir: q.dir } as const;

      let rows;
      let total: number;
      if (q.filter) {
        // Rule filters run in the engine, over the already narrowed set (bounded).
        await boundedScan(t, conds);
        const match = compileRule(q.filter);
        const all = this.forRules(
          ctx,
          projectId,
          pii,
          this.openRows(await t.cases(conds, order)),
        ).filter(match);
        total = all.length;
        rows = all.slice((q.page - 1) * q.limit, q.page * q.limit);
      } else {
        total = await t.countCases(conds);
        rows = this.openRows(
          await t.cases(conds, order, { limit: q.limit, offset: (q.page - 1) * q.limit }),
        );
      }
      const { byStatus, completed, held, returned, due } = await t.caseCounts(base);
      const fields = await t.fields(projectId);
      // Lists mask personal fields; clear values come from an audited reveal per case, or,
      // for an interviewer's own cases, automatically with the first view recorded.
      const auto = this.autoReveal(ctx, projectId, settings);
      const clear = (r: { assignedTo: string | null }) => auto && r.assignedTo === ctx.userId;
      if (pii.size) await this.recordAutoViews(t, ctx, projectId, rows.filter(clear), 'list');
      // A callback is read in the respondent's time zone, in which it was booked (K3).
      const projectTz = rows.some((r) => r.nextContactAt)
        ? (await this.project(t, projectId)).timezone
        : null;
      return {
        total,
        page: q.page,
        limit: q.limit,
        counts: byStatus,
        // Completed: finished with a complete interview (finalised also covers refusals…).
        completed,
        // Assigned: held by someone, whatever their state.
        held,
        // Open cases with an interview sent back for corrections, and with a callback or
        // appointment due within a day.
        returned,
        due,
        fields,
        assignmentMode: settings.assignmentMode,
        // The deadline rule (null: cases do not expire); each row has its `dueAt`.
        caseExpiry: expiry,
        caseExpiryDays: settings.fieldwork.caseExpiryDays,
        caseExpiryHours: caseExpiryHours(settings.fieldwork),
        piiMasked: pii.size > 0,
        /** The caller's own cases are listed with personal data shown. */
        autoReveal: auto && pii.size > 0,
        canReveal: canSee,
        rows: rows.map((r) => ({
          ...r,
          timezone:
            projectTz && r.nextContactAt ? caseTimezone(r.sample.timezone, projectTz) : null,
          sample: maskSample(r.sample, pii, clear(r)),
        })),
      };
    });
  }

  /** One case with its contacts, history and what the caller may do with it. */
  detail(ctx: AuthContext, projectId: string, caseId: string, reveal?: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const settings = await this.settings(t, projectId);
      const pool = settings.assignmentMode === 'pool';
      await t.refreshDue(projectId, 'rule');
      const c = await this.loadCase(t, ctx, projectId, caseId, pool);
      const canSee = this.canSeePii(ctx, projectId);
      const pii = await this.piiFields(t, projectId);
      const revealed = reveal === 'pii' && canSee;
      if (reveal === 'pii' && !canSee)
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'You may not see personal data',
        });
      // Clear values are sent on an explicit, audited reveal, or automatically to the
      // interviewer holding the case when the project allows it (recorded once).
      const auto = this.autoReveal(ctx, projectId, settings) && c.assignedTo === ctx.userId;
      const show = revealed || auto;
      if (auto && !revealed) await this.recordAutoViews(t, ctx, projectId, [c], 'detail');
      if (revealed) {
        await this.audit.audited(t, ctx, {
          action: 'case.pii_viewed',
          targetType: 'case',
          targetId: caseId,
          details: { projectId, externalId: c.externalId },
        });
      }
      const cs = await t.contacts(caseId);
      const history = await t.history(caseId);
      const visits = await t.visits(caseId);
      const hasPii = pii.size > 0 || cs.length > 0;
      // The same phone or e-mail in other projects, for people who see all cases: named only
      // where they also see all cases, otherwise just «in a project you cannot see».
      const elsewhere = can(ctx.memberships, 'cases.read_all', projectId)
        ? await this.elsewhere(
            t,
            ctx,
            projectId,
            cs.filter((x) => x.type !== 'address'),
          )
        : { projects: [], hidden: false };
      const free = !c.assignedTo && c.status === 'fresh';
      const manager = can(ctx.memberships, MANAGE_PROJECT, projectId);
      // The sample keeps its history: the case this one substitutes, and its own substitute.
      const original = c.substituteFor ? await t.caseRef(c.substituteFor) : null;
      const substitute = await t.substituteOf(projectId, caseId);
      // Its phone work as a supervisor reads it: whom a callback is promised to, and the
      // respondent's time zone, in which callbacks and calling hours are set (K3).
      const callbackName = c.callbackUserId ? await t.userName(c.callbackUserId) : null;
      const timezone = caseTimezone(c.sample.timezone, (await this.project(t, projectId)).timezone);
      return {
        ...c,
        callbackName,
        timezone,
        // Who runs the field work may move a callback, or give it to someone else.
        canMoveCallback:
          !!c.nextContactAt &&
          c.disposition === 'CALLBACK' &&
          (c.status === 'fresh' || c.status === 'assigned') &&
          can(ctx.memberships, 'cases.assign', projectId) &&
          !isClosed(ctx, projectId),
        substitutes: original ?? null,
        substitutedBy: substitute ?? null,
        canSubstitute:
          can(ctx.memberships, 'cases.import', projectId) &&
          c.status === 'finalised' &&
          !!c.selectionRole &&
          !substitute,
        sample: maskSample(c.sample, pii, show),
        contacts: cs.map((x) => maskContact(x, show)),
        history,
        // Visits that ended without an interview, with the interviewer's note.
        visits,
        pii: { masked: hasPii && !show, canReveal: canSee && hasPii && !show, auto },
        assignmentMode: settings.assignmentMode,
        caseExpiry: caseExpiryOf(settings.fieldwork),
        caseExpiryDays: settings.fieldwork.caseExpiryDays,
        caseExpiryHours: caseExpiryHours(settings.fieldwork),
        elsewhere: elsewhere.projects,
        elsewhereHidden: elsewhere.hidden,
        canClaim: pool && free && can(ctx.memberships, 'cases.read_assigned', projectId),
        canRelease:
          c.status === 'assigned' &&
          (c.assignedTo === ctx.userId || can(ctx.memberships, 'cases.assign', projectId)),
        canForceRelease: !!c.checkedOutAt && can(ctx.memberships, 'cases.assign', projectId),
        // Phone attempts: how many the project allows, and whether a case closed after the last
        // one may be given a new round (by whoever runs the project, while fieldwork goes on).
        maxAttempts: settings.cati.maxAttempts,
        // Visits without an interview: how many the project allows before the case closes.
        maxVisits: settings.capi.maxVisits,
        canReopenAttempts:
          exhausted(c, attemptLimit(settings)) && manager && !isClosed(ctx, projectId),
        // An expired case (or one closed with its questionnaire) reopened as a fresh one: the same.
        canReopen: closedWithoutResult(c) && manager && !isClosed(ctx, projectId),
      };
    });
  }

  /** Withdraws several cases at once, with one reason for all (those being worked are skipped). */
  withdraw(ctx: AuthContext, projectId: string, body: WithdrawInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const ids = [...new Set(body.caseIds)];
      const done = await t.withdrawMany(projectId, ids);
      await this.events(
        t,
        ctx.userId,
        done.map((caseId) => ({
          caseId,
          type: 'withdrawn',
          details: { reason: body.reason, bulk: ids.length },
        })),
      );
      await this.audit.audited(t, ctx, {
        action: 'cases.withdrawn',
        targetType: 'project',
        targetId: projectId,
        details: { count: done.length, requested: ids.length, reason: body.reason },
      });
      return { withdrawn: done.length, skipped: ids.length - done.length };
    });
  }

  /** Edits a case: priority, mode preference, status (reopening included) and sample fields. */
  update(ctx: AuthContext, projectId: string, caseId: string, body: CasePatchInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      // Locked first (I7): two edits of the sample, or an edit and an interview starting, take
      // turns, so neither writes over what the other did from a stale read.
      await t.lockSample(projectId, caseId);
      const before = await this.loadCase(t, ctx, projectId, caseId);
      // An expired case, or one closed with its questionnaire, is reopened as a fresh one.
      const reopen = body.status === 'fresh' && closedWithoutResult(before);
      // Reopening a case is for whoever runs the project, and only while fieldwork goes on.
      if (reopen && !can(ctx.memberships, MANAGE_PROJECT, projectId))
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only whoever runs the project reopens a case',
        });
      if (reopen) assertFieldOpen(ctx, projectId);
      if (
        body.status &&
        !reopen &&
        before.status !== 'fresh' &&
        before.status !== 'assigned' &&
        before.status !== 'withdrawn'
      ) {
        throw new BadRequestException({
          code: 'STATUS_LOCKED',
          message: 'Cases with interviews in progress or finished cannot change status here',
        });
      }
      const status = reopen
        ? 'fresh'
        : body.status === 'fresh'
          ? before.assignedTo
            ? 'assigned'
            : 'fresh'
          : body.status;
      const piiFields = body.sample ? await this.piiFields(t, projectId) : new Set<string>();
      // Only the fields that change; the history keeps what a field that is not personal said
      // before, so a correction can be seen and undone. A personal one is only named there.
      const sampleEdits = Object.entries(body.sample ?? {}).filter(
        ([k, v]) => before.sample[k] !== v,
      );
      const personal = sampleEdits.filter(([k]) => piiFields.has(k)).map(([k]) => k);
      // Personal data is corrected under the same rule as it is seen: with `pii.view` (a person
      // who sees "•••" would write over what they cannot read), and never on a case whose
      // personal data was erased (a privacy request, or the retention period).
      if (personal.length && !this.canSeePii(ctx, projectId))
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'You may not change personal data you cannot see',
          fields: personal,
        });
      if (personal.length && before.anonymisedAt)
        throw new ConflictException({
          code: 'CASE_ERASED',
          message: "This case's personal data was erased: it cannot be written again",
          fields: personal,
        });
      const sealed = sampleEdits.length
        ? this.pii.seal({ ...before.sample, ...Object.fromEntries(sampleEdits) }, piiFields)
        : null;
      const row = await t.updateCase(caseId, {
        priority: body.priority,
        modePreference: body.modePreference,
        status,
        reopen,
        sample: sealed
          ? { sample: sealed.sample, samplePii: sealed.samplePii, index: sealed.samplePiiIndex }
          : undefined,
      });
      const { reason, ...edits } = body;
      const changed = Object.keys(edits);
      const moved = !!status && status !== before.status;
      await this.events(t, ctx.userId, [
        {
          caseId,
          type: moved ? 'status_changed' : 'edited',
          details: {
            fields: changed,
            ...(moved ? { from: before.status, to: status } : {}),
            // The reason goes with the change of status it explains, as a bulk withdrawal's.
            ...(moved && reason ? { reason } : {}),
            ...(sampleEdits.length
              ? {
                  sample: Object.fromEntries(
                    sampleEdits.map(([k, v]) => [
                      k,
                      piiFields.has(k)
                        ? { personal: true }
                        : { from: before.sample[k] ?? null, to: v },
                    ]),
                  ),
                }
              : {}),
          },
        },
      ]);
      await this.audit.audited(t, ctx, {
        action: 'case.updated',
        targetType: 'case',
        targetId: caseId,
        // Field names only: the audit log must not copy personal data.
        details: {
          projectId,
          fields: changed,
          ...(body.sample ? { sampleFields: sampleEdits.map(([k]) => k) } : {}),
        },
      });
      return row;
    });
  }

  /**
   * A case closed as a non-contact after its last allowed call attempt goes back to the queue
   * with a new round of attempts (held by the same person, if any). The calls made stay in its
   * history; the event and the audit entry keep how many there were.
   */
  reopenAttempts(ctx: AuthContext, projectId: string, caseId: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const settings = await this.settings(t, projectId);
      const before = await this.loadCase(t, ctx, projectId, caseId);
      const max = attemptLimit(settings);
      if (!exhausted(before, max) || !(await t.reopenExhausted(caseId)))
        throw new BadRequestException({
          code: 'NOT_EXHAUSTED',
          message: 'Only a case closed after its last call attempt can be reopened this way',
        });
      const status = before.assignedTo ? 'assigned' : 'fresh';
      await this.events(t, ctx.userId, [
        {
          caseId,
          type: 'status_changed',
          details: {
            from: before.status,
            to: status,
            reopened: 'attempts',
            attempts: before.attempts,
          },
        },
      ]);
      await this.audit.audited(t, ctx, {
        action: 'case.updated',
        targetType: 'case',
        targetId: caseId,
        details: {
          projectId,
          fields: ['status', 'attempts'],
          reopened: 'attempts',
          previousAttempts: before.attempts,
          maxAttempts: max,
          status,
        },
      });
      return { id: caseId, status, attempts: 0 };
    });
  }

  /**
   * Pool mode: take an unassigned case. 409 `ALREADY_TAKEN` when someone was quicker; a case the
   * caller already holds answers as claimed (a retry).
   */
  claimCase(ctx: AuthContext, projectId: string, caseId: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const row = await this.claim(t, ctx, projectId, caseId);
      if (!row) return { claimed: true };
      await this.audit.audited(t, ctx, {
        action: 'case.claimed',
        targetType: 'case',
        targetId: caseId,
        details: { projectId, externalId: row.externalId },
      });
      return { claimed: true };
    });
  }

  /** Give a case back: its holder, or someone who assigns cases. Only before it is started. */
  releaseCase(ctx: AuthContext, projectId: string, caseId: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const out = await this.release(t, ctx, projectId, caseId);
      if (out.released)
        await this.audit.audited(t, ctx, {
          action: 'case.released',
          targetType: 'case',
          targetId: caseId,
          details: { projectId },
        });
      return out;
    });
  }

  /** Assigns or unassigns a list of cases, or every case matching a filter. */
  assignMany(ctx: AuthContext, projectId: string, body: AssignInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.project(t, projectId);
      let ids = body.caseIds;
      if (body.filter !== undefined) {
        const err = ruleError(body.filter || 'true');
        if (body.filter && err) throw badFilter(err);
        const match = compileRule(body.filter);
        // Free cases only, when that is all that is wanted: fewer to read (and to count).
        const scope: CaseQuery = {
          projectId,
          questionnaireId: body.questionnaireId,
          ...(body.onlyUnassigned ? { assignedTo: 'none' } : {}),
        };
        await boundedScan(t, scope);
        const all = this.forRules(
          ctx,
          projectId,
          await this.piiFields(t, projectId),
          this.openRows(await t.cases(scope)),
        );
        ids = all.filter(match).map((c) => c.id);
      }
      if (body.fromUserId) {
        if (body.fromUserId.toLowerCase() === body.userId?.toLowerCase())
          throw new BadRequestException({
            code: 'SAME_PERSON',
            message: 'The cases already belong to this person',
          });
        ids = await t.heldCaseIds(projectId, body.fromUserId, ['assigned'], body.questionnaireId);
      }
      if (body.onlyUnassigned && ids?.length) {
        const free = new Set(
          (await t.among(projectId, ids, { unassigned: true })).map((r) => r.id),
        );
        ids = ids.filter((id) => free.has(id));
      }
      // Finished or withdrawn cases are not handed out again.
      const workable = new Set(
        (
          await t.among(projectId, ids ?? [], {
            statuses: ['fresh', 'assigned', 'in_progress'],
          })
        ).map((r) => r.id),
      );
      // Whose cases they were, per person (the log answers "who had them before").
      const from: Record<string, number> = {};
      const n = await this.assign(
        t,
        ctx,
        projectId,
        [...workable],
        body.userId,
        body.fromUserId ? 'moved' : 'manual',
        // Moving someone's cases: only those still theirs and not started meanwhile.
        body.fromUserId
          ? { statuses: ['assigned'], holder: body.fromUserId }
          : { statuses: ['fresh', 'assigned', 'in_progress'], unassigned: body.onlyUnassigned },
        from,
      );
      await this.audit.audited(t, ctx, {
        action: 'cases.assigned',
        targetType: 'project',
        targetId: projectId,
        details: {
          to: body.userId,
          count: n,
          // The rule's fields and fingerprint, not its text: it may quote a person's data.
          ...(body.filter !== undefined ? { filter: ruleSummary(body.filter) } : {}),
          ...(body.fromUserId
            ? { from: body.fromUserId }
            : Object.keys(from).length
              ? { from }
              : {}),
        },
      });
      return { changed: n, skipped: (ids?.length ?? 0) - workable.size };
    });
  }

  /** People cases can be assigned to, with their workload. */
  assigneesWithLoad(ctx: AuthContext, projectId: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const project = await this.project(t, projectId);
      const settings = await this.settings(t, projectId);
      const people = await this.assignees(t, projectId);
      const load = await t.workload(projectId);
      const teams = await t.teamsOf(people.map((p) => p.userId));
      await t.refreshDue(projectId, 'rule');
      // Overdue by the project's case deadline, today by its time zone.
      const now = new Date();
      const expiry = caseExpiryOf(settings.fieldwork);
      const day = dayBounds(localDay(now, project.timezone), project.timezone);
      const field = await t.fieldLoad(projectId, {
        overdueAt: expiry ? now : null,
        todayFrom: day.from,
        todayTo: day.to,
      });
      return people.map((p) => {
        const f = field.find((x) => x.userId === p.userId);
        return {
          ...p,
          teams: teams.filter((m) => m.userId === p.userId).map(({ id, name }) => ({ id, name })),
          workload: Object.fromEntries(
            load.filter((l) => l.userId === p.userId).map((l) => [l.status, l.n]),
          ),
          // Null when the project sets no deadline.
          overdue: expiry ? (f?.overdue ?? 0) : null,
          callbacks: f?.callbacks ?? 0,
          completesToday: f?.completesToday ?? 0,
          lastContactAt: f?.lastContactAt ?? null,
        };
      });
    });
  }

  /** Fields of the project's sample (`case.*`), for the case list and the designer. */
  sampleFields(ctx: AuthContext, projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => t.fields(projectId));
  }

  updateField(ctx: AuthContext, projectId: string, name: string, body: FieldPatchInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const row = orNotFound(await t.updateField(projectId, name, body), 'Field not found');
      await this.audit.audited(t, ctx, {
        action: 'sample_field.updated',
        targetType: 'project',
        targetId: projectId,
        details: { field: name, ...body },
      });
      return row;
    });
  }

  private async loadCase(
    t: CasesTx,
    ctx: AuthContext,
    projectId: string,
    caseId: string,
    pool = false,
  ) {
    const [c] = this.openRows(
      await t.cases({
        projectId,
        ids: [caseId],
        ...(this.restrictedToOwn(ctx, projectId)
          ? { visibleTo: { userId: ctx.userId, pool } }
          : {}),
      }),
    );
    if (!c) throw notFound('Case not found');
    return c;
  }
}
