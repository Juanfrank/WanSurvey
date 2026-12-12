import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import type { ReviewSettings } from '@wansurvey/schema';
import { CasesService } from '../cases/cases.service.js';
import { Engine } from '../db/engine.js';
import { JobsService } from '../jobs/jobs.service.js';
import { REVIEW_REPO, type ReviewRepo, type ReviewTx } from './review-repo.js';
import type { Flags } from './flags.js';
import {
  answerLeaves,
  farFromAddress,
  fixOf,
  MIN_COMPARED,
  nearDuplicate,
  MAX_FIX_ACCURACY_METRES,
  medianDwell,
  positionCluster,
  positionMoved,
  riskOf,
  shortPages,
  type Fix,
} from './risk.js';

/**
 * The same interviewer's latest interviews of a version that a submission's answers are compared
 * with: a duplicate is most often made from a recent interview, and the read stays small.
 */
const NEAR_DUPLICATE_SAMPLE = 200;

/** Fraud signals added to the review flags, at each submission and again every night. */
@Injectable()
export class ReviewRisk implements OnModuleInit {
  private readonly logger = new Logger('ReviewRisk');

  constructor(
    private readonly cases: CasesService,
    private readonly engine: Engine,
    private readonly jobs: JobsService,
    @Inject(REVIEW_REPO) private readonly repo: ReviewRepo,
  ) {}

  onModuleInit() {
    this.jobs.register('review.risk', () => this.riskAll());
    this.jobs.schedule('review.risk', { cron: '45 3 * * *' });
  }

  /**
   * Fraud signals (ADR 0001) added to the flags: questions answered far faster than the
   * project's median, interviews started close together, distance to the case's address, and
   * an interview that ended far from where it started. Positions the device reported as
   * imprecise are left out.
   * They only point a reviewer at an interview; nothing is decided here. A failure to read
   * them never stops a submission.
   */
  async riskSignals(
    t: ReviewTx,
    row: {
      id: string;
      projectId: string;
      interviewerId: string | null;
      caseId: string | null;
      versionId: string;
    },
    risk: ReviewSettings['risk'],
    flags: Flags,
  ): Promise<Flags> {
    const out: Flags = { ...flags };
    delete out.shortPages;
    delete out.positionCluster;
    delete out.farFromAddress;
    delete out.positionMoved;
    delete out.risk;
    try {
      const own = (await t.paradataOf(row.id, ['leave_question']))
        // Paradata come from the devices: the payload may be any JSON, `null` included.
        .map((p) => p.payload as { key?: unknown; ms?: unknown } | null)
        .flatMap((p) =>
          typeof p?.key === 'string' && typeof p.ms === 'number' ? [{ key: p.key, ms: p.ms }] : [],
        );
      const sp = shortPages(
        own,
        medianDwell(await t.dwellSample(row.versionId, row.id, 200)),
        risk,
      );
      if (sp) out.shortPages = sp;

      // The first start fix and the last end fix the device sent, each only if precise enough.
      const gps = (await t.paradataOf(row.id, ['gps'])).map((p) => p.payload);
      const start = gps.map((p) => fixOf(p, 'start')).find((f) => f !== null) ?? null;
      const end = gps.map((p) => fixOf(p, 'end')).findLast((f) => f !== null) ?? null;
      if (start && row.interviewerId) {
        const others = await t.interviewerPositions(
          row.projectId,
          row.interviewerId,
          row.id,
          new Date(Date.now() - 30 * 86_400_000),
          MAX_FIX_ACCURACY_METRES,
        );
        const pc = positionCluster(start, others, risk);
        if (pc) out.positionCluster = pc;
      }
      const fixes = [start, end].filter((f): f is Fix => f !== null);
      if (fixes.length) {
        const far = farFromAddress(
          fixes,
          row.caseId ? await t.caseAddress(row.caseId) : null,
          risk,
        );
        if (far) out.farFromAddress = far;
      }
      const moved = positionMoved(start, end, risk);
      if (moved) out.positionMoved = moved;
    } catch (e) {
      this.logger.warn(`Risk signals of ${row.id} not computed: ${(e as Error).message}`);
    }
    const score = riskOf(out, risk.weights);
    if (score > 0) out.risk = score;
    return out;
  }

  /**
   * The near-duplicate signal, at submission only (it stays in the flags afterwards): this
   * interview's answers against the same interviewer's latest interviews of the version. A
   * failure to read it never stops a submission.
   */
  async nearDuplicateOf(
    t: ReviewTx,
    row: { id: string; interviewerId: string | null; versionId: string },
    compiled: CompiledQuestionnaire,
    answers: Record<string, unknown>,
    risk: ReviewSettings['risk'],
  ): Promise<Flags['nearDuplicate']> {
    if (!row.interviewerId || risk.nearDuplicatePercent >= 100) return undefined;
    try {
      const mine = answerLeaves(compiled, answers);
      // A share above the threshold needs this many matching answers over the fewest questions
      // compared: with fewer answers of its own, nothing to read.
      if (mine.size * 100 <= risk.nearDuplicatePercent * MIN_COMPARED) return undefined;
      const others = await t.interviewerAnswers(
        row.versionId,
        row.interviewerId,
        row.id,
        NEAR_DUPLICATE_SAMPLE,
      );
      return nearDuplicate(
        mine,
        others.map((o) => ({ id: o.id, leaves: answerLeaves(compiled, o.answers) })),
        risk,
      );
    } catch (e) {
      this.logger.warn(`Near duplicates of ${row.id} not computed: ${(e as Error).message}`);
      return undefined;
    }
  }

  /** Nightly: the cluster signal needs the other interviews, so the last 30 days are redone. */
  async riskAll(now = new Date()): Promise<number> {
    let n = 0;
    for (const tenantId of await this.engine.allTenantIds()) {
      try {
        n += await this.repo.inTenant(tenantId, async (t) => {
          let m = 0;
          for (const projectId of await t.projectIds()) {
            const risk = (await this.cases.settings(t, projectId)).review.risk;
            for (const c of await t.riskCandidates(
              projectId,
              new Date(now.getTime() - 30 * 86_400_000),
            )) {
              const next = await this.riskSignals(
                t,
                {
                  id: c.id,
                  projectId,
                  interviewerId: c.interviewerId,
                  caseId: c.caseId,
                  versionId: c.versionId,
                },
                risk,
                c.flags,
              );
              if (JSON.stringify(next) !== JSON.stringify(c.flags)) {
                await t.setFlags(c.id, next as Record<string, unknown>);
                m++;
              }
            }
          }
          return m;
        });
      } catch (e) {
        this.logger.error(`Risk recompute failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    return n;
  }
}
