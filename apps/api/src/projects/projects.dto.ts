import {
  ASSIGNMENT_MODES,
  AudioSettingsInput,
  CapiSettings,
  CatiSettings,
  CawiSettings,
  CleaningSettings,
  ContactBasisSettings,
  ContactRules,
  EarlyExitSettings,
  FieldworkSettings,
  Mode,
  NoticeSettings,
  OutcomeSettings,
  PapiSettings,
  PublishApprovalSettings,
  RetentionSettings,
  ReviewSettings,
  ShortcutSettings,
} from '@wansurvey/schema';
import { z } from 'zod';
import { DisplayName } from '../common/zod.js';

export const ProjectFields = z.object({
  name: DisplayName,
  code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  modesEnabled: z.array(Mode),
  timezone: z.string().min(1).max(64),
  languages: z.array(z.string().min(2).max(16)).min(1),
});
// Time zone and languages left out come from the organisation's defaults.
export const ProjectBody = ProjectFields.extend({
  modesEnabled: ProjectFields.shape.modesEnabled.default([]),
  timezone: ProjectFields.shape.timezone.optional(),
  languages: ProjectFields.shape.languages.optional(),
});
// No defaults here: fields left out of a PATCH keep their value.
export const ProjectPatch = ProjectFields.partial().extend({
  status: z.enum(['draft', 'active', 'closed', 'archived']).optional(),
  /**
   * Opening a draft whose setup is not finished (ADR 0003): the steps still missing are written
   * to the activity log.
   */
  force: z.boolean().optional(),
  /** Merged into the stored settings; keys left out keep their value. */
  settings: z
    .object({
      revealToInterviewers: z.boolean(),
      assignmentMode: z.enum(ASSIGNMENT_MODES),
      cati: CatiSettings,
      earlyExit: EarlyExitSettings,
      publishApproval: PublishApprovalSettings,
      contactRules: ContactRules,
      cleaning: CleaningSettings,
      capi: CapiSettings,
      audio: AudioSettingsInput,
      notice: NoticeSettings,
      contactBasis: ContactBasisSettings,
      cawi: CawiSettings,
      papi: PapiSettings,
      review: ReviewSettings,
      fieldwork: FieldworkSettings,
      retention: RetentionSettings,
      outcomes: OutcomeSettings,
      shortcuts: ShortcutSettings,
    })
    .partial()
    .strict()
    .optional(),
});

export type ProjectBodyInput = z.infer<typeof ProjectBody>;
export type ProjectPatchInput = z.infer<typeof ProjectPatch>;
