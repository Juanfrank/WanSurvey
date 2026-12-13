import { MODES } from '@wansurvey/schema';
import { z } from 'zod';
import { pageParam } from '../common/paging.js';

/** Permissions that read cases: everyone's, or only the ones assigned to the caller. */
export const READ = ['cases.read_all', 'cases.read_assigned'] as const;

export const WithdrawBody = z.strictObject({
  caseIds: z.array(z.uuid()).min(1).max(500),
  /** One reason for all: what is recorded in each case's history. */
  reason: z.string().trim().min(3).max(500),
});
export const STATUSES = ['fresh', 'assigned', 'in_progress', 'finalised', 'withdrawn'] as const;

export const ListQuery = z.object({
  /** The questionnaire whose cases to list (each questionnaire has its own). */
  questionnaireId: z.uuid().optional(),
  status: z.enum(STATUSES).optional(),
  /** A user id, `me` or `none`. */
  assignedTo: z.union([z.uuid(), z.enum(['me', 'none'])]).optional(),
  q: z.string().max(200).optional(),
  /** Cases held by members of this team of the organisation (people who see every case). */
  team: z.uuid().optional(),
  /**
   * Quick filters: open cases past their deadline or reaching it within 48 hours (by the
   * project's case expiry), or assigned cases not yet tried (no call, no interview).
   */
  quick: z.enum(['due_soon', 'overdue', 'no_attempt']).optional(),
  /** Rule-style filter over case.*, status, priority (evaluated on the server). */
  filter: z.string().max(2000).optional(),
  sort: z.enum(['externalId', 'priority', 'updatedAt', 'todo']).default('externalId'),
  dir: z.enum(['asc', 'desc']).default('asc'),
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const CasePatch = z.object({
  priority: z.number().int().min(-1000).max(1000).optional(),
  modePreference: z.enum(MODES).nullable().optional(),
  status: z.enum(['fresh', 'withdrawn']).optional(),
  /** Why the status changes (a withdrawal, say): kept in the case's history. */
  reason: z.string().trim().max(500).optional(),
  sample: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export const AssignBody = z
  .object({
    caseIds: z.array(z.uuid()).max(50_000).optional(),
    /** Assign every case matching this rule-style filter instead of a list. */
    filter: z.string().max(2000).optional(),
    onlyUnassigned: z.boolean().default(false),
    /** With a filter: only this questionnaire's cases. */
    questionnaireId: z.uuid().optional(),
    /**
     * Move the cases this person holds and has not started (for instance when they fall ill)
     * instead of a list; with `questionnaireId`, only that questionnaire's.
     */
    fromUserId: z.uuid().optional(),
    userId: z.uuid().nullable(),
  })
  .refine(
    (b) => [!!b.caseIds, b.filter !== undefined, !!b.fromUserId].filter(Boolean).length === 1,
    'Give one of caseIds, filter or fromUserId',
  )
  .refine((b) => !(b.fromUserId && b.onlyUnassigned), 'A move takes held cases, not free ones');

export const DistributeBody = z.object({
  /** Left out: every free case (of the questionnaire, when given). */
  caseIds: z.array(z.uuid()).min(1).max(50_000).optional(),
  questionnaireId: z.uuid().optional(),
  userIds: z.array(z.uuid()).min(1).max(500),
  /** Count the cases each person already holds, so the totals come out even. */
  balance: z.boolean().default(false),
  /**
   * even: the same to each; capacity: in proportion to `weights` or, without them, to each
   * person's goal; performance: to recent productivity; fair: even, moved at most 20% by
   * productivity (softened).
   */
  method: z.enum(['even', 'capacity', 'performance', 'fair']).default('even'),
  weights: z.record(z.uuid(), z.number().min(0).max(1_000_000)).optional(),
  /** The window productivity is measured over, in days. */
  days: z.number().int().min(7).max(90).default(14),
  /** At most this many open cases per person after the share-out. */
  cap: z.number().int().min(1).max(100_000).optional(),
});

export const FieldPatch = z.object({
  label: z.string().max(200).nullable().optional(),
  pii: z.boolean().optional(),
  type: z.enum(['text', 'number', 'date', 'code']).optional(),
});

export type WithdrawInput = z.infer<typeof WithdrawBody>;
export type CaseListInput = z.infer<typeof ListQuery>;
export type CasePatchInput = z.infer<typeof CasePatch>;
export type AssignInput = z.infer<typeof AssignBody>;
export type DistributeInput = z.infer<typeof DistributeBody>;
export type FieldPatchInput = z.infer<typeof FieldPatch>;
