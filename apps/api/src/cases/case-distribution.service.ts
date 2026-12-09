import { Inject, Injectable } from '@nestjs/common';
import { must } from '@wansurvey/schema';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { daysBetween, windowsIn, type Frequency } from '../metrics/goal-periods.js';
import { CASES_REPO, type CasesRepo, type CasesTx } from './cases-repo.js';
import { CasesService } from './cases.service.js';
import type { DistributeInput } from './cases.dto.js';
import { deal, fairWeights, productivity, quotas, type Output } from './distribute.js';

const round = (x: number) => Math.round(x * 1000) / 1000;

/** How a share-out plan treats one person. */
export interface ShareRow {
  userId: string;
  weight: number;
  /** Their part of what is shared (0 to 1). */
  share: number;
  /** Where the weight comes from. */
  source: 'even' | 'manual' | 'goal' | 'team_goal' | 'no_goal' | 'output';
  /** Open cases now (the ones being shared out aside). */
  held: number;
  receive: number;
  /** The most they may receive, when something limits it. */
  limit: number | null;
}

/** Share-outs of cases among people: the plan (who gets how many) and the hand-out itself. */
@Injectable()
export class CaseDistributionService {
  constructor(
    @Inject(CASES_REPO) private readonly repo: CasesRepo,
    private readonly audit: AuditService,
    private readonly cases: CasesService,
  ) {}

  /** What a share-out would do, without doing it. */
  preview(ctx: AuthContext, projectId: string, body: DistributeInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const { rows, free, skipped, movable } = await this.sharePlan(t, projectId, body);
      return { rows, free, skipped, count: movable.length };
    });
  }

  /**
   * Hands cases out at random among some people: evenly, or in proportion to capacity or
   * productivity. Cases being interviewed or finished stay where they are.
   */
  distribute(ctx: AuthContext, projectId: string, body: DistributeInput) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const { movable, rows, free, skipped } = await this.sharePlan(t, projectId, body);
      const hands = deal(movable, new Map(rows.map((r) => [r.userId, r.receive])));
      const perPerson: Record<string, number> = {};
      const from: Record<string, number> = {};
      let changed = 0;
      for (const [userId, ids] of hands) {
        perPerson[userId] = ids.length;
        if (ids.length)
          changed += await this.cases.assign(
            t,
            ctx,
            projectId,
            ids,
            userId,
            'random',
            {
              statuses: ['fresh', 'assigned'],
              // Planned on the free cases: only those still free.
              unassigned: !body.caseIds,
            },
            from,
          );
      }
      await this.audit.audited(t, ctx, {
        action: 'cases.assigned',
        targetType: 'project',
        targetId: projectId,
        details: {
          distributed: true,
          method: body.method,
          balance: body.balance,
          ...(body.cap ? { cap: body.cap } : {}),
          weights: Object.fromEntries(rows.map((r) => [r.userId, round(r.weight)])),
          perPerson,
          ...(Object.keys(from).length ? { from } : {}),
          count: changed,
        },
      });
      return { changed, perPerson, free, skipped };
    });
  }

  /** The cases a share-out moves and how many each person gets. */
  private async sharePlan(t: CasesTx, projectId: string, body: DistributeInput) {
    await this.cases.project(t, projectId);
    const people = [...new Set(body.userIds)];
    const caseIds = body.caseIds ?? (await t.freeCaseIds(projectId, body.questionnaireId));
    const movable: string[] = [];
    // Who holds each movable case now: those do not count in their load.
    const inHand = new Map<string, number>();
    for (const r of await t.among(projectId, caseIds, { statuses: ['fresh', 'assigned'] })) {
      movable.push(r.id);
      if (r.assignedTo) inHand.set(r.assignedTo, (inHand.get(r.assignedTo) ?? 0) + 1);
    }
    const held = new Map(people.map((p) => [p, 0]));
    (await t.openLoad(projectId, people)).forEach((r) =>
      held.set(r.userId, r.n - (inHand.get(r.userId) ?? 0)),
    );
    const base = body.balance ? held : new Map<string, number>();

    // The weights.
    let weights = new Map(people.map((p) => [p, 1]));
    const source = new Map<string, ShareRow['source']>(people.map((p) => [p, 'even']));
    const manual = body.weights;
    if (body.method === 'capacity' && manual) {
      weights = new Map(people.map((p) => [p, manual[p] ?? 0]));
      people.forEach((p) => source.set(p, 'manual'));
    } else if (body.method === 'capacity') {
      const goals = await this.goalRates(t, projectId, people, body.questionnaireId);
      weights = goals.weights;
      goals.source.forEach((v, k) => source.set(k, v));
    } else if (body.method === 'performance' || body.method === 'fair') {
      const pace = productivity(
        people,
        await this.output(t, projectId, people, body.days, body.questionnaireId),
      );
      weights = body.method === 'fair' ? fairWeights(pace) : pace;
      people.forEach((p) => source.set(p, 'output'));
    }

    // The limits: the open-case cap, and for the fair share at most 20% over the even share.
    const room = new Map<string, number>();
    const total = movable.length + people.reduce((s, p) => s + (base.get(p) ?? 0), 0);
    for (const p of people) {
      let r = Infinity;
      if (body.cap) r = Math.max(0, body.cap - must(held.get(p), `the load of ${p}`));
      if (body.method === 'fair')
        r = Math.min(r, Math.max(0, Math.ceil((1.2 * total) / people.length) - (base.get(p) ?? 0)));
      if (r !== Infinity) room.set(p, r);
    }
    const amounts = quotas(people, weights, movable.length, base, room);
    const W = [...weights.values()].reduce((s, v) => s + v, 0) || 1;
    const rows: ShareRow[] = people.map((p) => {
      const weight = must(weights.get(p), `the weight of ${p}`);
      return {
        userId: p,
        weight,
        share: weight / W,
        source: must(source.get(p), `where the weight of ${p} comes from`),
        held: must(held.get(p), `the load of ${p}`),
        receive: must(amounts.get(p), `the share of ${p}`),
        limit: room.get(p) ?? null,
      };
    });
    const given = rows.reduce((s, r) => s + r.receive, 0);
    return {
      movable,
      rows,
      free: movable.length - given,
      skipped: caseIds.length - movable.length,
    };
  }

  /**
   * Each person's goal pace (completes a day) from the goals in force today. People without
   * a goal of their own get the team goal's pace split among those chosen; with no goals at
   * all, everyone weighs the same.
   */
  private async goalRates(
    t: CasesTx,
    projectId: string,
    people: string[],
    questionnaireId: string | undefined,
  ) {
    const today = await t.projectToday(projectId);
    const goals = await t.goalsInForce(projectId, today, questionnaireId);
    const pace = (g: (typeof goals)[number]) =>
      (g.target * windowsIn(g.frequency as Frequency, g.startsOn, g.endsOn)) /
      daysBetween(g.startsOn, g.endsOn);
    const own = new Map<string, number>();
    let team = 0;
    for (const g of goals) {
      if (g.userId) own.set(g.userId, (own.get(g.userId) ?? 0) + pace(g));
      else team += pace(g);
    }
    const weights = new Map<string, number>();
    const source = new Map<string, ShareRow['source']>();
    const ownValues = people.flatMap((x) => own.get(x) ?? []);
    const fallback = team
      ? team / people.length
      : ownValues.length
        ? ownValues.reduce((s, v) => s + v, 0) / ownValues.length
        : 1;
    for (const x of people) {
      const mine = own.get(x);
      if (mine !== undefined) {
        weights.set(x, mine);
        source.set(x, 'goal');
      } else {
        weights.set(x, fallback);
        source.set(x, team ? 'team_goal' : 'no_goal');
      }
    }
    return { weights, source };
  }

  /** Completes and days worked by each person over the last `days` days. */
  private async output(
    t: CasesTx,
    projectId: string,
    people: string[],
    days: number,
    questionnaireId: string | undefined,
  ): Promise<Map<string, Output>> {
    const rows = await t.output(projectId, people, days, questionnaireId);
    return new Map(rows.map((r) => [r.userId, { completes: r.completes, days: r.days }]));
  }
}
