import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
  CONFIRMABLE_STEPS,
  CONFIRMED_STEPS,
  MODES,
  SETUP_STEPS,
  SKIPPABLE_STEPS,
  setupStepsFor,
  type Mode,
  type SetupState,
  type SetupStatus,
  type SetupStep,
  type SetupStepStatus,
  must,
} from '@wansurvey/schema';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { AssignmentsTab } from '../cases/AssignmentsTab.js';
import { DistributeDialog } from '../cases/DistributeDialog.js';
import { useAssignees } from '../cases/hooks.js';
import { SamplingTab } from '../cases/SamplingTab.js';
import { QuestionnaireScope } from '../cases/scope.js';
import { SettingsTab } from '../cases/SettingsTab.js';
import { CawiTab } from '../cawi/CawiTab.js';
import { controlCls, FoldedHelp, smallBtn } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';
import {
  QuestionnairesSection,
  type QPanel,
  type QuestionnaireRow,
} from '../designer/ProjectPages.js';
import { localiseError, modeLabel, useNote } from '../i18n-messages.js';
import { useMe } from '../routes/AppLayout.js';
import { PageHeader } from '../routes/PageHeader.js';
import { ProjectLogo } from '../routes/ProjectLogo.js';
import { Badge, Button, Card, ErrorText, type Tone } from '../routes/ui.js';
import { ProjectPeople } from '../team/ProjectPeople.js';
import {
  missingText,
  setupKey,
  STEP_PERMISSION,
  stepsLeft,
  useSetupStatus,
  whoCan,
} from './hooks.js';
import { queryKeys, useProject, useSaveMutation } from '../queries.js';
import type { Project } from '../types/project.js';
import { Dialog } from '../ui/Dialog.js';
import { useConfirm } from '../ui/confirm.js';
import { wordsLocale } from '../format.js';
import {
  JumpContext,
  SaveTogether,
  UnsavedContext,
  type Jump,
  useSaveTogether,
  useUnsaved,
  type PendingForm,
} from './unsaved.js';

const STATE_TONE: Record<SetupState, Tone> = {
  done: 'success',
  todo: 'warning',
  skipped: 'neutral',
  not_needed: 'neutral',
};

const has = <T extends string>(list: readonly T[], v: string | null | undefined): v is T =>
  !!v && (list as readonly string[]).includes(v);

/**
 * The project setup wizard (ADR 0003): the steps the project's modes need, in the order the
 * work happens, each with its state; one step at a time, embedding the editor that does the
 * work. It opens at the first step not done, and keeps the open step in the address (?step=).
 */
export function ProjectSetupPage() {
  const { projectId } = useParams({ from: '/app/projects/$projectId/setup' });
  const search = useSearch({ from: '/app/projects/$projectId/setup' });
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const canUpdate = useCan('projects.update', projectId);
  const project = useProject(projectId);
  const setup = useSetupStatus(projectId, canUpdate);

  // The wizard is for who can edit the project; anyone else goes to the project's page.
  const allowed = !me.data || canUpdate;
  useEffect(() => {
    if (!allowed)
      void navigate({ to: '/projects/$projectId', params: { projectId }, replace: true });
  }, [allowed, navigate, projectId]);

  // Every save of an embedded editor may change a step's state: the status is asked again.
  useEffect(
    () =>
      qc.getMutationCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'success')
          void qc.invalidateQueries({ queryKey: setupKey(projectId) });
      }),
    [qc, projectId],
  );

  const steps = project.data ? setupStepsFor(project.data.modesEnabled as Mode[]) : [];
  const statusOf = (s: SetupStep) => setup.data?.steps.find((x) => x.step === s);
  // The step the page opened at stays chosen: a new status does not move the person on.
  const [chosen, setChosen] = useState<SetupStep | null>(null);
  const loaded = !!project.data && (!!setup.data || setup.isError);
  // A step asked for in the address later (a link, Back): the wizard follows it.
  useEffect(() => {
    if (chosen && has(steps, search.step) && search.step !== chosen) setChosen(search.step);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the address only
  }, [search.step]);
  useEffect(() => {
    if (chosen || !loaded) return;
    setChosen(
      has(steps, search.step)
        ? search.step
        : has(steps, setup.data?.next)
          ? setup.data.next
          : (steps.at(-1) ?? null),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page has what it needs
  }, [loaded]);
  // A step the modes no longer use (changed in the first step): the nearest one before it.
  const current: SetupStep | null = chosen
    ? has(steps, chosen)
      ? chosen
      : ([...steps].reverse().find((s) => setupIndex(s) < setupIndex(chosen)) ?? steps[0] ?? null)
    : null;
  const index = current ? steps.indexOf(current) : -1;
  const prevStep = steps[index - 1];
  const nextStep = steps[index + 1];

  // Moving to another step: into the address, and the focus to its heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const [listOpen, setListOpen] = useState(false);
  const [note, setNote] = useNote();
  const [error, setError] = useNote();
  const move = (s: SetupStep, keepNote = false) => {
    moved.current = true;
    setListOpen(false);
    if (!keepNote) setNote(null);
    setError(null);
    setChosen(s);
  };
  // The step's forms with changes not saved: leaving the step asks first (save, drop or stay).
  const [pending, setPending] = useState<Record<string, PendingForm>>({});
  const unsaved = useMemo(
    () => ({
      set: (key: string, form: PendingForm | null) =>
        setPending((cur) => {
          if (form) return { ...cur, [key]: form };
          if (!(key in cur)) return cur;
          const { [key]: _gone, ...rest } = cur;
          return rest;
        }),
    }),
    [],
  );
  const dirty = Object.keys(pending).length > 0;
  // "Still missing" leads to the place that fixes each item.
  const [jump, setJump] = useState<Jump | null>(null);
  const jumpTo = (key: string) => {
    const place = JUMPS[key];
    if (place) setJump({ ...place, tick: (jump?.tick ?? 0) + 1 });
  };
  useEffect(() => {
    if (!jump) return;
    // The topic may have to open first: a few frames to find the field.
    let frames = 0;
    let id = 0;
    const find = () => {
      const el = document.querySelector<HTMLElement>(`[data-jump="${jump.target}"]`);
      if (el) {
        el.scrollIntoView({ block: 'center' });
        el.focus();
      } else if (frames++ < 30) id = requestAnimationFrame(find);
    };
    id = requestAnimationFrame(find);
    return () => cancelAnimationFrame(id);
  }, [jump]);
  const [leaving, setLeaving] = useState<SetupStep | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  /** Saves every form of the step with changes, one after the other; false if one failed. */
  const saveAll = async () => {
    setSavingAll(true);
    try {
      for (const form of Object.values(pending)) if (!(await form.save())) return false;
      return true;
    } finally {
      setSavingAll(false);
    }
  };
  const go = (s: SetupStep, keepNote = false) => {
    if (dirty && s !== current) return setLeaving(s);
    move(s, keepNote);
  };
  // Closing or reloading the page with changes not saved: the browser asks.
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);
  useEffect(() => {
    if (!current) return;
    if (search.step !== current)
      void navigate({
        to: '/projects/$projectId/setup',
        params: { projectId },
        search: { step: current },
        replace: true,
      });
    if (moved.current) {
      moved.current = false;
      heading.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the step only
  }, [current]);

  const act = useSaveMutation({
    mutationFn: (v: { step: SetupStep; what: 'confirm' | 'skip'; undo?: boolean }) =>
      api<SetupStatus>(`/projects/${projectId}/setup/${v.step}/${v.what}`, {
        method: v.undo ? 'DELETE' : 'POST',
      }),
    onSuccess: (status, v) => {
      qc.setQueryData(setupKey(projectId), status);
      // The confirmations are kept in the project's settings.
      void qc.invalidateQueries({ queryKey: queryKeys.project(projectId) });
      setError(null);
      const vars = { step: { key: `wizard.steps.${v.step}` } };
      setNote({
        key: v.undo
          ? 'wizard.undone'
          : v.what === 'confirm'
            ? 'wizard.confirmed'
            : 'wizard.skipped',
        vars,
      });
      // Confirmed or skipped: on to the next step.
      const next = steps[steps.indexOf(v.step) + 1];
      if (!v.undo && next) go(next, true);
    },
    setNote: setError,
  });
  const listId = useId();
  const can = useStepCans(projectId);
  if (!allowed) return null;
  const p = project.data;
  const status = current ? statusOf(current) : undefined;

  return (
    <div className="flex flex-col gap-6" data-testid="project-setup">
      <PageHeader
        parents={[
          <Link key="projects" to="/projects" className="hover:underline">
            {t('designer.projects')}
          </Link>,
        ]}
        icon={p ? <ProjectLogo project={p} className="h-7 w-auto max-w-[6rem]" /> : null}
        title={
          p ? (
            <Link
              to="/projects/$projectId"
              params={{ projectId }}
              className="hover:underline"
              title={p.name}
            >
              {p.name}
            </Link>
          ) : (
            '…'
          )
        }
        current={t('wizard.title')}
      />
      {!p || !current ? (
        project.isError ? (
          <ErrorText>{localiseError(t, project.error)}</ErrorText>
        ) : (
          <p role="status" aria-busy="true" className="text-slate-600">
            {t('common.loading')}
          </p>
        )
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <nav
            aria-label={t('wizard.stepsLabel')}
            className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-4"
            data-testid="setup-steps"
          >
            {/* Below 1024 px: "Step n of m · name ▾", which opens the list. */}
            <button
              type="button"
              className="inline-flex min-h-11 max-w-full items-center gap-2 self-start rounded-md border border-slate-300 bg-white px-3 font-medium text-indigo-ink-700 hover:bg-indigo-50 lg:hidden"
              aria-expanded={listOpen}
              aria-controls={listId}
              onClick={() => setListOpen((o) => !o)}
              data-testid="setup-step-of"
            >
              <span className="truncate">
                {t('wizard.stepOf', { n: index + 1, total: steps.length })} ·{' '}
                {t(`wizard.steps.${current}`)}
              </span>
              <span aria-hidden="true" className="text-xs">
                ▾
              </span>
            </button>
            <ol
              id={listId}
              className={`${listOpen ? 'flex' : 'hidden'} flex-col gap-1 rounded-lg border border-slate-200 bg-white p-1 lg:flex`}
            >
              {steps.map((s, i) => {
                const st = statusOf(s);
                return (
                  <li key={s}>
                    <button
                      type="button"
                      aria-current={s === current ? 'step' : undefined}
                      data-step={s}
                      data-state={st?.state}
                      className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-indigo-50 aria-[current=step]:bg-indigo-50 aria-[current=step]:font-semibold"
                      onClick={() => go(s)}
                    >
                      <span
                        aria-hidden="true"
                        className="grid h-6 w-6 flex-none place-items-center rounded-full border border-slate-300 text-xs tabular-nums"
                      >
                        {st?.state === 'done' ? '✓' : i + 1}
                      </span>
                      <span className="min-w-0 flex-1">{t(`wizard.steps.${s}`)}</span>
                      {st ? (
                        <>
                          <span className="sr-only">: </span>
                          <Badge tone={STATE_TONE[st.state]}>
                            {t(`wizard.states.${st.state}`)}
                          </Badge>
                        </>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
          <section
            aria-labelledby="setup-step-title"
            className="flex min-w-0 flex-col gap-4"
            data-testid="setup-step"
            data-step={current}
          >
            <Card className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h2
                  id="setup-step-title"
                  ref={heading}
                  tabIndex={-1}
                  className="text-lg font-semibold focus:outline-none"
                >
                  {t(`wizard.steps.${current}`)}
                </h2>
                {status ? (
                  <Badge tone={STATE_TONE[status.state]}>
                    {t(`wizard.states.${status.state}`)}
                  </Badge>
                ) : null}
                {status && !status.required && status.state === 'todo' ? (
                  <Badge>{t('wizard.optional')}</Badge>
                ) : null}
              </div>
              <p className="max-w-prose text-sm text-slate-700">{t(`wizard.help.${current}`)}</p>
              {setup.isError ? <ErrorText>{t('wizard.statusFailed')}</ErrorText> : null}
              {status?.state === 'todo' && status.missing?.length && current !== 'open' ? (
                <MissingList items={status.missing} onJump={jumpTo} />
              ) : null}
              {status?.state === 'done' && status.info?.includes('org_wide') ? (
                <p className="max-w-prose text-sm text-slate-700" data-testid="setup-info">
                  {t('wizard.info.org_wide')}
                </p>
              ) : null}
            </Card>
            {can[current] ? (
              <UnsavedContext.Provider value={unsaved}>
                <JumpContext.Provider value={jump}>
                  <StepBody
                    // Each step starts from its own state; leaving one with changes asks first.
                    key={current}
                    step={current}
                    project={p}
                    setup={setup.data}
                    onGo={go}
                    statusOf={statusOf}
                    dirty={dirty}
                    saveAll={saveAll}
                    savingAll={savingAll}
                  />
                </JumpContext.Provider>
              </UnsavedContext.Provider>
            ) : (
              <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                {whoCan(t, STEP_PERMISSION[current])}
              </p>
            )}
            <div className="flex flex-col gap-2">
              {status?.state === 'todo' && can[current] && has(CONFIRMABLE_STEPS, current) ? (
                <ConfirmSummary step={current} project={p} />
              ) : null}
              <p role="status" aria-live="polite" className="text-sm empty:hidden">
                {note}
              </p>
              <ErrorText>{error}</ErrorText>
              <div
                className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4"
                data-testid="setup-actions"
              >
                <Button
                  type="button"
                  variant="secondary"
                  disabled={index <= 0}
                  onClick={() => prevStep && go(prevStep)}
                >
                  <span aria-hidden="true">← </span>
                  {t('wizard.back')}
                </Button>
                <span className="flex-1" />
                {status && can[current] ? (
                  <StepActions
                    step={current}
                    status={status}
                    confirmed={!!p.settings.setup.confirmed[current]}
                    last={!nextStep}
                    busy={act.isPending}
                    onAct={(what, undo) => {
                      setNote(null);
                      // Changes not saved yet are saved first: a confirmation is of what is kept.
                      if (what === 'confirm' && !undo && dirty)
                        void saveAll().then(
                          (ok) => ok && act.mutate({ step: current, what, undo }),
                        );
                      else act.mutate({ step: current, what, undo });
                    }}
                  />
                ) : null}
                {nextStep ? (
                  // Beside "Confirm and continue", this one says it leaves the step unconfirmed.
                  <Button
                    type="button"
                    variant={
                      status &&
                      status.state === 'todo' &&
                      (has(CONFIRMED_STEPS, current) ||
                        (can[current] && has(CONFIRMABLE_STEPS, current)))
                        ? 'secondary'
                        : 'primary'
                    }
                    onClick={() => go(nextStep)}
                  >
                    {status?.state === 'todo' && can[current] && has(CONFIRMABLE_STEPS, current)
                      ? t('wizard.continueUnconfirmed')
                      : t('common.continue')}
                    <span aria-hidden="true"> →</span>
                  </Button>
                ) : (
                  <Link
                    to="/projects/$projectId"
                    params={{ projectId }}
                    className={`${smallBtn} inline-flex min-h-10 items-center`}
                  >
                    {t('wizard.toProject')}
                  </Link>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
      {leaving ? (
        <Dialog
          title={t('wizard.unsaved.title')}
          onClose={() => setLeaving(null)}
          stackFooter
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setLeaving(null)}>
                {t('wizard.unsaved.stay')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  for (const form of Object.values(pending)) form.discard();
                  setLeaving(null);
                  move(leaving);
                }}
              >
                {t('wizard.unsaved.discard')}
              </Button>
              <Button
                type="button"
                busy={savingAll}
                onClick={() => {
                  const to = leaving;
                  void saveAll().then((ok) => {
                    setLeaving(null);
                    if (ok) move(to);
                  });
                }}
              >
                {t('wizard.unsaved.save')}
              </Button>
            </>
          }
        >
          <p className="text-sm">{t('wizard.unsaved.text')}</p>
        </Dialog>
      ) : null}
    </div>
  );
}

const setupIndex = (s: SetupStep) => SETUP_STEPS.indexOf(s);

/** Whether the person may do each step (the permission of the screen it embeds). */
function useStepCans(projectId: string): Record<SetupStep, boolean> {
  const update = useCan('projects.update', projectId);
  const edit = useCan('questionnaires.edit', projectId);
  const load = useCan('cases.import', projectId);
  const web = useCan('cawi.waves', projectId);
  const read = useCan('questionnaires.read', projectId);
  return {
    settings: update,
    members: update,
    questionnaire: edit,
    sample: load,
    web,
    calling: update,
    assignment: update,
    devices: update,
    paper: update,
    test: read,
    open: update,
  };
}

/** Where each item of "Still missing" is fixed: a settings topic and the field, or a button. */
const JUMPS: Partial<Record<string, Omit<Jump, 'tick'>>> = {
  dates: { topic: 'fieldwork', target: 'dates' },
  basis_phone: { topic: 'privacy', target: 'basis-phone' },
  basis_visit: { topic: 'privacy', target: 'basis-visit' },
  basis_web: { topic: 'privacy', target: 'basis-web' },
  interviewer: { target: 'add-member' },
  clerk: { target: 'add-member' },
};

function MissingList({ items, onJump }: { items: string[]; onJump(key: string): void }) {
  const { t, i18n } = useTranslation();
  // One line per text (several keys may say the same), with the first key that leads somewhere.
  const lines = new Map<string, string>();
  for (const k of items) {
    const text = missingText(t, (x) => i18n.exists(x), k);
    if (!lines.has(text) || (!JUMPS[lines.get(text) ?? ''] && JUMPS[k])) lines.set(text, k);
  }
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="setup-missing">
      <p className="font-medium">{t('wizard.missingTitle')}</p>
      <ul className="list-disc pl-5">
        {[...lines].map(([text, key]) => (
          <li key={text}>
            {JUMPS[key] ? (
              <button
                type="button"
                className="touch-link text-left text-indigo-ink-700 underline hover:no-underline"
                onClick={() => onJump(key)}
              >
                {text}
              </button>
            ) : (
              text
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * What "Confirm" keeps, in one sentence from the saved settings: these steps have defaults, so
 * confirming without looking would otherwise accept values never seen.
 */
function ConfirmSummary({ step, project }: { step: SetupStep; project: Project }) {
  const { t } = useTranslation();
  const s = project.settings;
  const text = (() => {
    switch (step) {
      case 'calling':
        return t('wizard.summary.calling', {
          from: s.cati.callingHours.from,
          to: s.cati.callingHours.to,
          count: s.cati.maxAttempts,
          retry: s.cati.retryMinutes.no_answer,
        });
      case 'devices':
        return t('wizard.summary.devices', {
          gps: t(`wizard.summary.gps.${s.capi.gps}`),
          count: s.capi.fieldworkFields.length + (s.capi.fieldworkAddress ? 1 : 0),
        });
      case 'paper':
        return t(s.papi.doubleEntry ? 'wizard.summary.paperDouble' : 'wizard.summary.paperOnce');
      case 'assignment':
        return t(`wizard.summary.assignment.${s.assignmentMode}`);
      case 'test':
        return t('wizard.summary.test');
      default:
        return null;
    }
  })();
  return text ? (
    <p
      className="rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-ink-950"
      data-testid="setup-confirm-summary"
    >
      {text}
    </p>
  ) : null;
}

/** Confirm, skip, or undo either, where the contract allows it for the step. */
function StepActions({
  step,
  status,
  confirmed,
  last,
  busy,
  onAct,
}: {
  step: SetupStep;
  status: SetupStepStatus;
  /** Someone confirmed the step (kept in the project's settings). */
  confirmed: boolean;
  /** No step follows: confirming does not move on. */
  last: boolean;
  busy: boolean;
  onAct(what: 'confirm' | 'skip', undo?: boolean): void;
}) {
  const { t } = useTranslation();
  const confirmable = has(CONFIRMABLE_STEPS, step);
  const skippable = has(SKIPPABLE_STEPS, step);
  const buttons: ReactNode[] = [];
  if (status.state === 'skipped')
    buttons.push(
      <Button
        key="unskip"
        type="button"
        variant="secondary"
        busy={busy}
        onClick={() => onAct('skip', true)}
      >
        {t('wizard.undoSkip')}
      </Button>,
    );
  if (status.state === 'todo' && skippable && !status.required)
    buttons.push(
      <Button
        key="skip"
        type="button"
        variant="secondary"
        busy={busy}
        onClick={() => onAct('skip')}
      >
        {t('wizard.skip')}
      </Button>,
    );
  if (status.state === 'done' && confirmable && (confirmed || has(CONFIRMED_STEPS, step)))
    buttons.push(
      <Button
        key="unconfirm"
        type="button"
        variant="secondary"
        busy={busy}
        onClick={() => onAct('confirm', true)}
      >
        {t('wizard.undoConfirm')}
      </Button>,
    );
  if (status.state === 'todo' && confirmable)
    buttons.push(
      <Button key="confirm" type="button" busy={busy} onClick={() => onAct('confirm')}>
        {last ? t('common.confirm') : t('wizard.confirmNext')}
      </Button>,
    );
  return <>{buttons}</>;
}

/**
 * Hands the questionnaire's free cases out now, from the step itself: the same share-out as
 * the case list (field workers chosen, roles shown, a team's members at once).
 */
function ShareOut({
  projectId,
  questionnaire,
}: {
  projectId: string;
  questionnaire: { id: string; name: string };
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useNote();
  const people = useAssignees(projectId, true);
  return (
    <Card>
      <div className="flex flex-col items-start gap-2" data-testid="setup-share-out">
        <h3 className="font-semibold">{t('wizard.shareOut.title')}</h3>
        <p className="max-w-prose text-sm text-slate-700">
          {t('wizard.shareOut.hint', { name: questionnaire.name })}
        </p>
        <Button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {t('wizard.shareOut.open')}
        </Button>
        <p role="status" className="text-sm empty:hidden">
          {note}
        </p>
      </div>
      {open ? (
        <DistributeDialog
          projectId={projectId}
          questionnaireId={questionnaire.id}
          caseIds={[]}
          people={people.data ?? []}
          onClose={() => setOpen(false)}
          onDone={(m) => {
            setOpen(false);
            setNote(m);
          }}
        />
      ) : null}
    </Card>
  );
}

/** The project's first questionnaire, which the wizard sets up (the oldest, as the API). */
function useFirstQuestionnaire(projectId: string) {
  const list = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () => api<QuestionnaireRow[]>(`/projects/${projectId}/questionnaires`),
  });
  const first = [...((list.data ?? []) as (QuestionnaireRow & { createdAt?: string })[])].sort(
    (a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id),
  )[0];
  return { list, first };
}

/** What a step shows: the editor that does its work. */
function StepBody({
  step,
  project,
  setup,
  onGo,
  statusOf,
  dirty,
  saveAll,
  savingAll,
}: {
  step: SetupStep;
  project: Project;
  setup: SetupStatus | undefined;
  onGo(s: SetupStep): void;
  statusOf(s: SetupStep): SetupStepStatus | undefined;
  /** A form of the step has changes not saved. */
  dirty: boolean;
  saveAll(): Promise<boolean>;
  savingAll: boolean;
}) {
  const { t } = useTranslation();
  const projectId = project.id;
  const canAssign = useCan('cases.assign', projectId);
  const { list, first } = useFirstQuestionnaire(projectId);
  const [panel, setPanel] = useState<QPanel>(null);

  // The steps that work on the first questionnaire wait for it.
  const needsFirst = step === 'sample' || step === 'web' || step === 'test';
  if (needsFirst && list.isPending)
    return (
      <p role="status" aria-busy="true" className="text-slate-600">
        {t('common.loading')}
      </p>
    );
  if (needsFirst && !first)
    return (
      <Card className="flex flex-col items-start gap-3 text-sm">
        <p>{t('wizard.needsQuestionnaire')}</p>
        <Button type="button" variant="secondary" onClick={() => onGo('questionnaire')}>
          {t('wizard.toQuestionnaire')}
        </Button>
      </Card>
    );
  const firstName = first ? (
    <p className="text-sm text-slate-600" data-testid="setup-questionnaire">
      {t('wizard.firstQuestionnaire', { name: first.name })}
    </p>
  ) : null;

  switch (step) {
    case 'settings':
      return (
        // One button saves both forms (the time zone, languages and modes, and the settings).
        <SaveTogether>
          <div className="flex flex-col gap-4">
            <Basics project={project} />
            <Card>
              <SettingsTab
                project={project}
                topic="fieldwork"
                only={['fieldwork', 'privacy', 'cleaning']}
              />
            </Card>
            <SaveAllBar dirty={dirty} saveAll={saveAll} saving={savingAll} />
          </div>
        </SaveTogether>
      );
    case 'members':
      return <ProjectPeople projectId={projectId} />;
    case 'questionnaire':
      return (
        <div className="flex flex-col gap-3">
          <FoldedHelp className="max-w-prose text-sm">{t('wizard.questionnaireHint')}</FoldedHelp>
          <QuestionnairesSection
            projectId={projectId}
            project={project}
            canWeb={false}
            canPaper={false}
            panel={panel}
            onPanel={setPanel}
            onDistribution={() => undefined}
          />
        </div>
      );
    case 'sample':
      return (
        <QuestionnaireScope.Provider value={must(first, 'the first questionnaire').id}>
          <div className="flex flex-col gap-3">
            {firstName}
            <SamplingTab projectId={projectId} />
          </div>
        </QuestionnaireScope.Provider>
      );
    case 'web': {
      const { id } = must(first, 'the first questionnaire');
      return (
        <div className="flex flex-col gap-3">
          {firstName}
          <CawiTab key={id} projectId={projectId} questionnaireId={id} />
        </div>
      );
    }
    case 'calling':
      return (
        <Card>
          <SettingsTab project={project} only={['phone']} />
        </Card>
      );
    case 'assignment':
      return (
        <div className="flex flex-col gap-4">
          <Card>
            <SettingsTab project={project} only={['assignment']} />
          </Card>
          {canAssign && first ? (
            <QuestionnaireScope.Provider value={first.id}>
              <ShareOut projectId={projectId} questionnaire={first} />
              <Card className="flex flex-col gap-3">
                {firstName}
                <AssignmentsTab projectId={projectId} />
              </Card>
            </QuestionnaireScope.Provider>
          ) : null}
        </div>
      );
    case 'devices':
      return (
        <Card>
          <SettingsTab project={project} only={['field']} />
        </Card>
      );
    case 'paper':
      return (
        <div className="flex flex-col gap-4">
          <Card>
            <SettingsTab project={project} only={['paper']} />
          </Card>
          <Link
            to="/projects/$projectId/papi/print"
            params={{ projectId }}
            className={`${smallBtn} inline-flex min-h-10 items-center self-start`}
          >
            {t('wizard.printForms')}
          </Link>
        </div>
      );
    case 'test': {
      const q = must(first, 'the first questionnaire');
      const modes = MODES.filter(
        (m) =>
          q.modes.includes(m) && (!project.modesEnabled.length || project.modesEnabled.includes(m)),
      );
      return (
        <Card className="flex flex-col gap-3 text-sm">
          {firstName}
          <p className="max-w-prose text-slate-700">{t('wizard.testHint')}</p>
          <ul className="flex flex-wrap gap-2" data-testid="setup-test-links">
            {(modes.length ? modes : q.modes).map((m) => (
              <li key={m}>
                <Link
                  to="/projects/$projectId/questionnaires/$qid"
                  params={{ projectId, qid: q.id }}
                  search={{ tab: 'design', sub: 'preview', mode: m }}
                  className={`${smallBtn} inline-flex min-h-10 items-center`}
                >
                  {t('wizard.testIn', { mode: t(`designer.modeNames.${m}`) })}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      );
    }
    case 'open':
      return <OpenStep project={project} setup={setup} onGo={onGo} statusOf={statusOf} />;
  }
}

/** A language code in words in the reader's language ("es" → "español"); the code if unknown. */
function languageName(code: string, language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Time zone, languages and modes: editable while the project is a draft (ADR 0003 §6). */
function Basics({ project }: { project: Project }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const id = useId();
  const draft = project.status === 'draft';
  const [timezone, setTimezone] = useState(project.timezone ?? 'UTC');
  const [codes, setCodes] = useState<string[]>(project.languages);
  const [modes, setModes] = useState<Mode[]>(
    MODES.filter((m) => !project.modesEnabled.length || project.modesEnabled.includes(m)),
  );
  const [message, setMessage] = useNote();
  const [error, setError] = useNote();
  const codesOk = codes.length > 0;
  const zones = useZones();
  // Every zone to pick from, the saved one first if the browser does not know it.
  const zoneList = zones.includes(timezone) ? zones : [timezone, ...zones];
  const savedModes = MODES.filter(
    (m) => !project.modesEnabled.length || project.modesEnabled.includes(m),
  );
  const dirty =
    draft &&
    (timezone.trim() !== (project.timezone ?? 'UTC') ||
      codes.join(',') !== project.languages.join(',') ||
      modes.join(',') !== savedModes.join(','));
  const together = useSaveTogether();
  // What is wrong before sending (said under the form), or null.
  const invalid = () =>
    !modes.length
      ? 'wizard.basics.modesRequired'
      : !codesOk
        ? 'wizard.basics.languagesInvalid'
        : null;
  const save = useSaveMutation({
    mutationFn: () =>
      api<Project>(`/projects/${project.id}`, {
        method: 'PATCH',
        body: { timezone: timezone.trim(), languages: codes, modesEnabled: modes },
      }),
    onSuccess: async (p) => {
      // Only what changed here: the settings form below keeps what is typed in it.
      qc.setQueryData<Project>(queryKeys.project(project.id), (old) =>
        old
          ? {
              ...old,
              timezone: p.timezone,
              languages: p.languages,
              modesEnabled: p.modesEnabled,
              status: p.status,
            }
          : p,
      );
      setError(null);
      // Saved with the step's one button, that button says so.
      if (!together) setMessage({ key: 'wizard.basics.saved' });
    },
    invalidate: [['projects']],
    onError: (e) => {
      setMessage(null);
      setError({ error: e });
    },
  });
  useUnsaved('project-basics', dirty, {
    save: async () => {
      const wrong = invalid();
      if (wrong) {
        setError({ key: wrong });
        return false;
      }
      setError(null);
      return save.mutateAsync().then(
        () => true,
        () => false,
      );
    },
    discard: () => {
      setTimezone(project.timezone ?? 'UTC');
      setCodes(project.languages);
      setModes(savedModes);
      setError(null);
    },
  });
  if (!draft)
    return (
      <Card className="flex flex-col gap-1 text-sm">
        <h3 className="font-semibold">{t('wizard.basics.title')}</h3>
        <p data-testid="setup-basics-fixed">
          {t('wizard.basics.fixed', {
            timezone: project.timezone ?? 'UTC',
            languages: project.languages.map((c) => languageName(c, i18n.language)).join(', '),
            modes: (project.modesEnabled.length ? project.modesEnabled : MODES)
              .map((m) => modeLabel(t, m))
              .join(', '),
          })}
        </p>
        <p className="text-slate-600">{t('wizard.basics.fixedHelp')}</p>
      </Card>
    );
  return (
    <Card>
      <form
        className="flex flex-col gap-4 text-sm"
        aria-labelledby={`${id}-title`}
        data-testid="setup-basics"
        onSubmit={(e) => {
          e.preventDefault();
          setMessage(null);
          const wrong = invalid();
          if (wrong) return setError({ key: wrong });
          setError(null);
          save.mutate();
        }}
      >
        <div>
          <h3 id={`${id}-title`} className="font-semibold">
            {t('wizard.basics.title')}
          </h3>
          <p className="text-slate-600">{t('wizard.basics.help')}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {/* Picked from the list (typing in it jumps to the zone), never typed in full. */}
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-slate-700">{t('wizard.basics.timezone')}</span>
            <select
              className={`${controlCls} py-2`}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
            >
              {zoneList.map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </label>
          <LanguagePicker id={id} codes={codes} onChange={setCodes} invalid={!codesOk} />
        </div>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="mb-1 font-medium text-slate-700">{t('wizard.basics.modes')}</legend>
          {MODES.map((m) => (
            <label
              key={m}
              className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50"
            >
              <input
                type="checkbox"
                checked={modes.includes(m)}
                onChange={(e) =>
                  setModes((cur) =>
                    e.target.checked
                      ? MODES.filter((x) => x === m || cur.includes(x))
                      : cur.filter((x) => x !== m),
                  )
                }
              />
              {t(`designer.modeNames.${m}`)}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          {together ? null : (
            <Button type="submit" busy={save.isPending}>
              {t('common.save')}
            </Button>
          )}
          <p role="status" aria-live="polite">
            {message}
          </p>
        </div>
        <ErrorText>{error}</ErrorText>
      </form>
    </Card>
  );
}

/** The IANA zones the browser knows, for the time zone's suggestions. */
/** Languages offered by name; the project may keep others it already has. */
const COMMON_LANGUAGES = ['es', 'en', 'pt', 'fr', 'qu', 'ay', 'gn', 'it', 'de', 'zh', 'ar', 'ht'];

/** The project's languages by name, the main one first: add from a list, remove, or make main. */
function LanguagePicker({
  id,
  codes,
  onChange,
  invalid,
}: {
  id: string;
  codes: string[];
  onChange(codes: string[]): void;
  invalid: boolean;
}) {
  const { t, i18n } = useTranslation();
  const name = useMemo(() => {
    const names = new Intl.DisplayNames([i18n.language], { type: 'language' });
    return (code: string) => {
      try {
        return names.of(code) ?? code;
      } catch {
        return code;
      }
    };
  }, [i18n.language]);
  const left = COMMON_LANGUAGES.filter((c) => !codes.includes(c));
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span id={`${id}-languages`} className="font-medium text-slate-700">
        {t('wizard.basics.languages')}
      </span>
      <ul
        className="flex flex-wrap gap-2"
        aria-labelledby={`${id}-languages`}
        data-testid="setup-languages"
      >
        {codes.map((c, i) => (
          <li
            key={c}
            className="flex min-h-11 items-center gap-1 rounded-lg border border-slate-200 bg-white py-1 pl-3 pr-1"
          >
            <span>
              {name(c)} <span className="font-mono text-xs text-slate-500">{c}</span>
            </span>
            {i === 0 ? (
              <span className="rounded bg-indigo-50 px-1.5 text-xs text-indigo-ink-800">
                {t('wizard.basics.main')}
              </span>
            ) : (
              <button
                type="button"
                className="min-h-9 rounded px-2 text-xs text-indigo-ink-700 underline hover:no-underline"
                onClick={() => onChange([c, ...codes.filter((x) => x !== c)])}
              >
                {t('wizard.basics.makeMain')}
              </button>
            )}
            <button
              type="button"
              className="flex size-9 items-center justify-center rounded text-slate-600 hover:bg-slate-100"
              aria-label={t('wizard.basics.removeLanguage', { name: name(c) })}
              title={t('wizard.basics.removeLanguage', { name: name(c) })}
              onClick={() => onChange(codes.filter((x) => x !== c))}
            >
              <span aria-hidden>✕</span>
            </button>
          </li>
        ))}
      </ul>
      {left.length ? (
        <select
          className={`${controlCls} py-2`}
          aria-label={t('wizard.basics.addLanguage')}
          aria-describedby={`${id}-languages-help`}
          aria-invalid={invalid || undefined}
          value=""
          onChange={(e) => e.target.value && onChange([...codes, e.target.value])}
        >
          <option value="">{t('wizard.basics.addLanguage')}</option>
          {left.map((c) => (
            <option key={c} value={c}>
              {name(c)} ({c})
            </option>
          ))}
        </select>
      ) : null}
      <span id={`${id}-languages-help`} className="text-slate-600">
        {t('wizard.basics.languagesHelp')}
      </span>
    </div>
  );
}

function useZones(): string[] {
  const [zones] = useState(() => {
    try {
      return (
        (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ??
        []
      );
    } catch {
      return [];
    }
  });
  return zones;
}

/** The last step: what is still missing, and opening fieldwork (draft → active). */
function OpenStep({
  project,
  setup,
  onGo,
  statusOf,
}: {
  project: Project;
  setup: SetupStatus | undefined;
  onGo(s: SetupStep): void;
  statusOf(s: SetupStep): SetupStepStatus | undefined;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [error, setError] = useNote();
  const [message, setMessage] = useNote();
  const modes = project.modesEnabled.length ? project.modesEnabled : [...MODES];
  const pending = setup?.pending;
  const startsOn = project.settings.fieldwork.startsOn;
  // Today's day (UTC): enough to tell a start date still to come.
  const today = new Date().toISOString().slice(0, 10);
  /**
   * Opening cannot be taken back from here: what starts, what stays as it is, and what is still
   * to do without stopping it, are said first.
   */
  const ask = () => {
    const starts = (['CATI', 'CAPI', 'CAWI', 'PAPI'] as const).filter((m) => modes.includes(m));
    const later = [
      pending?.unassigned ? t('wizard.open.pending.unassigned', { count: pending.unassigned }) : '',
      pending?.unsentWaves
        ? t('wizard.open.pending.unsentWaves', { count: pending.unsentWaves })
        : '',
      startsOn && startsOn > today
        ? t('wizard.open.pending.startsLater', {
            date: new Date(`${startsOn}T12:00:00Z`).toLocaleDateString(wordsLocale(i18n.language), {
              dateStyle: 'long',
              timeZone: 'UTC',
            }),
          })
        : '',
    ].filter(Boolean);
    const list = (items: string[]) => items.map((x) => `• ${x}`).join('\n');
    return confirm({
      title: t('wizard.open.confirm.title', { name: project.name }),
      message: [
        t('wizard.open.confirm.starts'),
        list(starts.map((m) => t(`wizard.open.confirm.mode.${m}`))),
        t('wizard.open.confirm.fixed', {
          timezone: project.timezone ?? 'UTC',
          languages: project.languages.join(', '),
          modes: modes.map((m) => modeLabel(t, m)).join(', '),
        }),
        ...(later.length ? [t('wizard.open.confirm.pending'), list(later)] : []),
      ].join('\n\n'),
      confirmLabel: t('wizard.open.button'),
    });
  };
  const open = useSaveMutation({
    mutationFn: () =>
      api<Project>(`/projects/${project.id}`, { method: 'PATCH', body: { status: 'active' } }),
    onSuccess: async (p) => {
      qc.setQueryData(queryKeys.project(project.id), p);
      setError(null);
      setMessage({ key: 'wizard.open.opened' });
    },
    invalidate: [['projects']],
    setNote: setError,
  });
  const left = stepsLeft(setup);
  if (project.status !== 'draft')
    return (
      <Card className="flex flex-col gap-2 text-sm">
        <p role="status" data-testid="setup-opened">
          {message ||
            t('wizard.open.already', { status: t(`app.projectStatus.${project.status}`) })}
        </p>
        {project.status === 'active' ? (
          // What comes next, each one a click away.
          <div className="flex flex-col gap-1" data-testid="setup-next-steps">
            <h3 className="font-semibold">{t('wizard.open.next.title')}</h3>
            <ul className="flex flex-col gap-1">
              {pending?.unsentWaves ? (
                <li>
                  <button
                    type="button"
                    className="touch-link font-medium text-indigo-ink-700 underline"
                    onClick={() => onGo('web')}
                  >
                    {t('wizard.open.next.send', { count: pending.unsentWaves })}
                  </button>
                </li>
              ) : null}
              {pending?.unassigned ? (
                <li>
                  <button
                    type="button"
                    className="touch-link font-medium text-indigo-ink-700 underline"
                    onClick={() => onGo('assignment')}
                  >
                    {t('wizard.open.next.assign', { count: pending.unassigned })}
                  </button>
                </li>
              ) : null}
              <li>
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: project.id }}
                  className="touch-link font-medium text-indigo-ink-700 underline"
                >
                  {t('wizard.open.next.follow')}
                </Link>
              </li>
            </ul>
          </div>
        ) : null}
      </Card>
    );
  return (
    <Card className="flex flex-col gap-3 text-sm">
      {setup?.ready ? (
        <p>{t('wizard.open.ready')}</p>
      ) : !setup ? null : (
        <div className="flex flex-col gap-2" data-testid="setup-open-missing">
          <p>{t('wizard.open.notReady')}</p>
          <ul className="flex flex-col gap-2">
            {left.map((s) => {
              const missing = statusOf(s.step)?.missing;
              return (
                <li key={s.step} data-step={s.step} className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    className="self-start font-medium text-indigo-ink-700 underline"
                    onClick={() => onGo(s.step)}
                  >
                    {t(`wizard.steps.${s.step}`)}
                  </button>
                  {missing?.length ? (
                    <span className="text-slate-600">
                      {[
                        ...new Set(missing.map((k) => missingText(t, (x) => i18n.exists(x), k))),
                      ].join(' · ')}
                    </span>
                  ) : null}
                </li>
              );
            })}
            {left.length ? null : <li>{t('wizard.missing.steps')}</li>}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          busy={open.isPending}
          disabled={!setup?.ready}
          onClick={async () => {
            if (await ask()) open.mutate();
          }}
        >
          {t('wizard.open.button')}
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

/** The Settings step's one save button, for both of its forms. */
function SaveAllBar({
  dirty,
  saveAll,
  saving,
}: {
  dirty: boolean;
  saveAll(): Promise<boolean>;
  saving: boolean;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useNote();
  // A new change makes "Settings saved." old news.
  useEffect(() => {
    if (dirty) setNote(null);
  }, [dirty, setNote]);
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="setup-save-all">
      <Button
        type="button"
        busy={saving}
        onClick={() => {
          setNote(null);
          if (!dirty) return setNote({ key: 'wizard.unsaved.nothing' });
          void saveAll().then((ok) => {
            if (ok) setNote({ key: 'wizard.unsaved.saved' });
          });
        }}
      >
        {t('wizard.unsaved.saveButton')}
      </Button>
      <p role="status" aria-live="polite" className="text-sm">
        {note || (dirty ? t('wizard.unsaved.pending') : null)}
      </p>
    </div>
  );
}
