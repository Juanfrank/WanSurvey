import { Mode, Scenario, VersionMapping } from '@wansurvey/schema';
import { z } from 'zod';
import { DisplayName } from '../common/zod.js';
import { QUESTIONNAIRE_STATES } from './state.js';

export const Definition = z.record(z.string(), z.unknown());

export const CreateBody = z.object({
  name: DisplayName,
  /** The modes it is fielded in, chosen at creation (Q1); within the project's modes. */
  modes: z
    .array(Mode)
    .min(1)
    .refine((m) => new Set(m).size === m.length, { message: 'Each mode once' }),
  source: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('blank') }),
      z.object({ kind: z.literal('sample'), id: z.string() }),
      z.object({
        kind: z.literal('version'),
        questionnaireId: z.uuid(),
        version: z.number().int().positive(),
      }),
      // A copy of another questionnaire's draft, as it stands (Duplicate).
      z.object({ kind: z.literal('draft'), questionnaireId: z.uuid() }),
      z.object({ kind: z.literal('json'), definition: Definition }),
    ])
    .default({ kind: 'blank' }),
});

export const DraftBody = z.object({
  definition: Definition,
  baseRevision: z.number().int().positive(),
  name: DisplayName.optional(),
});

export const PublishBody = z.object({
  baseRevision: z.number().int().positive(),
  mapping: VersionMapping.optional(),
});
export const CheckBody = PublishBody.partial();
export const SimilarBody = z.strictObject({
  text: z.string().trim().min(3).max(1000),
  language: z.string().max(16).optional(),
  /** The questionnaire being edited, whose own questions are not shown back. */
  questionnaireId: z.uuid().optional(),
});
export const ApprovalRequestBody = z.strictObject({
  baseRevision: z.number().int().positive(),
  note: z.string().trim().max(1000).optional(),
});
export const ApprovalDecisionBody = z.strictObject({
  approve: z.boolean(),
  /** Needed to reject: what to fix. */
  note: z.string().trim().max(1000).optional(),
});

export const ScenarioBody = z.object({ scenario: Scenario });
export const RenameBody = z.object({ name: DisplayName });
export const StateBody = z.object({
  state: z.enum(QUESTIONNAIRE_STATES),
  /** With `completed`: the questionnaire its web links continue in. */
  successorId: z.uuid().nullable().default(null),
  /**
   * With `active`, on a questionnaire whose fieldwork was closed: also reopen the cases that
   * closing closed (they go back to whoever held them). Left out, they stay closed.
   */
  reopenCases: z.boolean().default(false),
});

export type CreateBodyInput = z.infer<typeof CreateBody>;
export type DraftBodyInput = z.infer<typeof DraftBody>;
export type PublishBodyInput = z.infer<typeof PublishBody>;
export type CheckBodyInput = z.infer<typeof CheckBody>;
export type SimilarBodyInput = z.infer<typeof SimilarBody>;
export type ApprovalRequestBodyInput = z.infer<typeof ApprovalRequestBody>;
export type ApprovalDecisionBodyInput = z.infer<typeof ApprovalDecisionBody>;
export type ScenarioBodyInput = z.infer<typeof ScenarioBody>;
export type RenameBodyInput = z.infer<typeof RenameBody>;
export type StateBodyInput = z.infer<typeof StateBody>;
