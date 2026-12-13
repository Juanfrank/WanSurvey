import { z } from 'zod';
import type { Mode } from './common.js';

/**
 * The project setup wizard (ADR 0003): its steps, in order, and the state of each one as
 * `GET /projects/:id/setup` returns it.
 */
export const SETUP_STEPS = [
  'settings',
  'members',
  'questionnaire',
  'sample',
  // The steps of each mode, in the order of a sequential mixed-mode design: web, phone,
  // face-to-face, paper.
  'web',
  'calling',
  'assignment',
  'devices',
  'paper',
  'test',
  'open',
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** `not_needed`: the project's modes do not use the step (it is left out of the wizard). */
export const SETUP_STATES = ['done', 'todo', 'skipped', 'not_needed'] as const;
export type SetupState = (typeof SETUP_STATES)[number];

/** Steps that are done only when someone confirms them (their values all have defaults). */
export const CONFIRMED_STEPS = [
  'calling',
  'devices',
  'paper',
  'test',
] as const satisfies readonly SetupStep[];
/** Steps that can also be confirmed or skipped, although their state is computed. */
export const CONFIRMABLE_STEPS = [
  ...CONFIRMED_STEPS,
  'assignment',
] as const satisfies readonly SetupStep[];
export const SKIPPABLE_STEPS = ['sample', 'assignment'] as const satisfies readonly SetupStep[];

/** The modes each mode-specific step belongs to; the other steps are for every project. */
export const SETUP_STEP_MODES: Partial<Record<SetupStep, readonly Mode[]>> = {
  web: ['CAWI'],
  calling: ['CATI'],
  assignment: ['CATI', 'CAPI'],
  devices: ['CAPI'],
  paper: ['PAPI'],
};

/** The steps a project with these modes goes through (an empty list stands for every mode). */
export function setupStepsFor(modes: readonly Mode[]): SetupStep[] {
  const all = modes.length === 0;
  return SETUP_STEPS.filter((s) => {
    const of = SETUP_STEP_MODES[s];
    return !of || all || of.some((m) => modes.includes(m));
  });
}

/** What the wizard keeps in the project's settings (`settings.setup`). */
export const SetupProgress = z.object({
  confirmed: z
    .partialRecord(z.enum(SETUP_STEPS), z.object({ at: z.string(), by: z.string() }))
    .default({}),
  skipped: z.array(z.enum(SETUP_STEPS)).default([]),
});
export type SetupProgress = z.infer<typeof SetupProgress>;

/** One step as `GET /projects/:id/setup` answers. */
export interface SetupStepStatus {
  step: SetupStep;
  state: SetupState;
  /** Whether the step must be done before fieldwork opens. */
  required: boolean;
  /** For `todo`: a short machine key for what is missing (shown through the web's i18n). */
  missing?: string[];
  /**
   * For `done`, how it was met when the page alone would not tell: `org_wide` (members: only
   * people with a role in the whole organisation do the fieldwork, none added to the project).
   */
  info?: string[];
}

/** `GET /projects/:id/setup`. */
export interface SetupStatus {
  steps: SetupStepStatus[];
  /** Every required step is done (or skipped where it may be). */
  ready: boolean;
  /** The first step that is not done, where the wizard opens (null when all are). */
  next: SetupStep | null;
  /**
   * What is still to do that does not stop fieldwork from opening, said before and after it
   * opens: open cases nobody holds (left out when the project hands cases from a pool, or does
   * not call nor visit), and web outreach prepared but not sent yet.
   */
  pending?: { unassigned: number; unsentWaves: number };
}
