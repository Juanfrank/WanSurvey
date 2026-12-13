import { Injectable } from '@nestjs/common';
import {
  CONFIRMED_STEPS,
  MANAGE_PROJECT,
  MODES,
  must,
  SETUP_STEPS,
  SetupProgress,
  roleMatrix,
  setupStepsFor,
  type Mode,
  type Permission,
  type RoleMatrix,
  type SetupStatus,
  type SetupStep,
  type SetupStepStatus,
} from '@wansurvey/schema';
import type { OrgTx, ProjectView, SetupFacts } from './org-repo.js';

/**
 * The project setup wizard's state (ADR 0003): which steps a project's modes need, and which of
 * them are done. Steps the data can tell are computed from it (the stored settings, not their
 * defaults, the people, the questionnaires, the cases, the waves and the open link); the others
 * are done once someone confirms them (`settings.setup`).
 *
 * The `missing` keys of a step still to do, for the web's words:
 * - settings: `dates`, `basis_phone` (CATI), `basis_visit` (CAPI), `basis_web` (CAWI);
 * - members: `interviewer` (CATI, CAPI), `clerk` (PAPI: someone who keys forms);
 * - questionnaire: `published` (no published version of an active questionnaire), `modes` (the
 *   published versions do not cover every mode of the project);
 * - sample: `cases`; web: `wave_or_link`; assignment: `cases` (no cases yet) or `unassigned`;
 * - calling, devices, paper, test: `confirm`; open: `steps` (required steps missing) or
 *   `confirmation` (ready, waiting to be opened).
 *
 * `pending` is what does not stop the opening but is still to do: cases nobody holds (a step
 * confirmed or skipped does not make them held) and outreach not sent.
 */

type ProjectFacts = Pick<ProjectView, 'status' | 'modesEnabled' | 'settings'>;

/** A role that works in the field with this permission (whoever runs the project does not count). */
const fieldRoleWith = (perms: readonly Permission[], p: Permission) =>
  perms.includes(p) && !perms.includes(MANAGE_PROJECT);

/** Stored settings, read without filling defaults (a value is there only if someone set it). */
interface Stored {
  assignmentMode?: unknown;
  setup?: unknown;
  fieldwork?: { startsOn?: unknown; endsOn?: unknown } | null;
  contactBasis?: { phone?: unknown; visit?: unknown } | null;
  cawi?: { lawfulBasis?: unknown } | null;
}
const stored = (settings: unknown): Stored =>
  settings && typeof settings === 'object' ? settings : {};

/** The wizard's stored progress (`settings.setup`); a malformed one counts as empty. */
export function setupProgress(settings: unknown): SetupProgress {
  const parsed = SetupProgress.safeParse(stored(settings).setup ?? {});
  return parsed.success ? parsed.data : SetupProgress.parse({});
}

/** The state of every step, `ready` and `next`, from what the project holds. */
export function computeSetup(
  project: ProjectFacts,
  facts: SetupFacts,
  matrix: RoleMatrix,
): SetupStatus {
  const modes: readonly Mode[] = project.modesEnabled.length
    ? (project.modesEnabled as Mode[])
    : MODES;
  const uses = (m: Mode) => modes.includes(m);
  const shown = new Set(setupStepsFor(project.modesEnabled as Mode[]));
  const s = stored(project.settings);
  const progress = setupProgress(project.settings);
  const confirmed = (step: SetupStep) => !!progress.confirmed[step];
  const skipped = (step: SetupStep) => progress.skipped.includes(step);

  // What each computed step lacks (empty: done).
  const lacks: Partial<Record<SetupStep, string[]>> = {};

  const settings: string[] = [];
  if (!s.fieldwork?.startsOn || !s.fieldwork.endsOn) settings.push('dates');
  if (uses('CATI') && !s.contactBasis?.phone) settings.push('basis_phone');
  if (uses('CAPI') && !s.contactBasis?.visit) settings.push('basis_visit');
  if (uses('CAWI') && !s.cawi?.lawfulBasis) settings.push('basis_web');
  lacks.settings = settings;

  const byRole = matrix as Record<string, readonly Permission[] | undefined>;
  const holders = (p: Permission, roles = facts.roles) =>
    roles.some((r) => fieldRoleWith(byRole[r] ?? [], p));
  const fieldPerms: Permission[] = [
    ...(uses('CATI') || uses('CAPI') ? (['interviews.conduct'] as const) : []),
    ...(uses('PAPI') ? (['dataentry.key'] as const) : []),
  ];
  const members: string[] = [];
  if ((uses('CATI') || uses('CAPI')) && !holders('interviews.conduct')) members.push('interviewer');
  if (uses('PAPI') && !holders('dataentry.key')) members.push('clerk');
  lacks.members = members;
  // Met only by people with a role in the whole organisation: the step says so, as the
  // project's own list of people is empty of them.
  const membersInfo =
    !members.length &&
    fieldPerms.length > 0 &&
    fieldPerms.some((p) => !holders(p, facts.projectRoles))
      ? ['org_wide']
      : undefined;

  const covered = (m: Mode) => facts.published.some((v) => !v.modes?.length || v.modes.includes(m));
  lacks.questionnaire = !facts.published.length
    ? ['published']
    : modes.every(covered)
      ? []
      : ['modes'];

  lacks.sample = facts.cases > 0 ? [] : ['cases'];
  lacks.web = facts.waves > 0 || facts.activeOpenLinks > 0 ? [] : ['wave_or_link'];
  lacks.assignment =
    s.assignmentMode === 'pool'
      ? []
      : !facts.cases
        ? ['cases']
        : facts.unassigned
          ? ['unassigned']
          : [];

  const steps: SetupStepStatus[] = SETUP_STEPS.map((step) => {
    if (!shown.has(step)) return { step, state: 'not_needed', required: false };
    const required = !(step === 'sample' && webOnly(project.modesEnabled));
    if ((CONFIRMED_STEPS as readonly SetupStep[]).includes(step))
      return confirmed(step)
        ? { step, state: 'done', required }
        : { step, state: 'todo', required, missing: ['confirm'] };
    const missing = lacks[step] ?? [];
    if (!missing.length || (step === 'assignment' && confirmed(step)))
      return step === 'members' && membersInfo
        ? { step, state: 'done', required, info: membersInfo }
        : { step, state: 'done', required };
    // A sample skipped while the project was web only counts no more once it calls or visits.
    if (skipped(step) && !(step === 'sample' && required))
      return { step, state: 'skipped', required };
    return { step, state: 'todo', required, missing };
  });

  // Opening is what `ready` allows, so it does not count towards it.
  const ready = steps.every(
    (x) => x.step === 'open' || !x.required || x.state === 'done' || x.state === 'skipped',
  );
  // Opening: still a draft, with steps missing (`steps`) or only waiting to be opened
  // (`confirmation`).
  const open = must(
    steps.find((x) => x.step === 'open'),
    'the opening step',
  );
  if (project.status === 'draft') {
    open.state = 'todo';
    open.missing = [ready ? 'confirmation' : 'steps'];
  }
  const pending = {
    unassigned:
      (uses('CATI') || uses('CAPI')) && s.assignmentMode !== 'pool' ? facts.unassigned : 0,
    unsentWaves: uses('CAWI') ? facts.unsentWaves : 0,
  };
  return { steps, ready, next: steps.find((x) => x.state === 'todo')?.step ?? null, pending };
}

/** A web survey only: it may run on an open link alone, without a sample (ADR 0003). */
export const webOnly = (modesEnabled: readonly string[]) =>
  modesEnabled.length > 0 && modesEnabled.every((m) => m === 'CAWI');

/** The required steps still to do before fieldwork opens (opening itself left out). */
export const missingSteps = (status: SetupStatus): SetupStep[] =>
  status.steps
    .filter((x) => x.step !== 'open' && x.required && x.state === 'todo')
    .map((x) => x.step);

@Injectable()
export class ProjectSetupService {
  /** `GET /projects/:id/setup` for a project already read in this transaction. */
  async status(t: OrgTx, project: ProjectView): Promise<SetupStatus> {
    // One after the other: the queries share the transaction's connection.
    const facts = await t.setupFacts(project.id);
    const tenant = await t.tenant();
    return computeSetup(project, facts, roleMatrix(tenant?.rolePermissions));
  }
}
