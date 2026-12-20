import * as Tabs from '@radix-ui/react-tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { SAMPLES } from '@wansurvey/fixtures';
import { MODES, type Mode, must } from '@wansurvey/schema';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectLogo } from '../routes/ProjectLogo.js';
import { OverflowTabList } from '../routes/tabs.js';
import { PageHeader } from '../routes/PageHeader.js';
import { api, ApiError } from '../api.js';
import { localiseError, useNote } from '../i18n-messages.js';
import { useMe } from '../routes/AppLayout.js';
import { Button, Card, Drawer, ErrorText, Field, FileInput, QueryState } from '../routes/ui.js';
import { ProjectCases, type CasesSub } from '../cases/ProjectCases.js';
import {
  FeedbackFields,
  FeedbackLinks,
  FeedbackResults,
  satisfied,
  useFeedbackPoints,
  type FeedbackDraft,
  type FeedbackPoint,
} from '../feedback/FeedbackParts.js';
import { FeedbackDesigner, FeedbackPanelTip } from '../feedback/FeedbackDesigner.js';
import { SettingsTab } from '../cases/SettingsTab.js';
import { ProjectPeople } from '../team/ProjectPeople.js';
import { CallsTab } from '../cati/CallsTab.js';
import { PaperTab } from '../papi/PaperTab.js';
import { CodingTab, ReviewTab, useCanCode, useCodingPending } from '../review/ReviewTab.js';
import { DashboardTab } from '../analysis/DashboardTab.js';
import { RetentionNotice } from '../analysis/RetentionNotice.js';
import { GoalsSection } from '../analysis/GoalsSection.js';
import { suggestCode } from './projectCode.js';
import { CawiTab } from '../cawi/CawiTab.js';
import { ExportsTab } from '../analysis/ExportsTab.js';
import { MetricsTab } from '../analysis/MetricsTab.js';
import { ResultsTab } from '../analysis/ResultsTab.js';
import { CheckField, FieldError, inputCls, smallBtn } from '../ui/fields.js';
import { Dialog } from '../ui/Dialog.js';
import { type MenuEntry } from '../ui/Menu.js';
import { DataTable } from '../routes/DataTable.js';
import { useCan } from '../ui/useCan.js';
import type { Project } from '../types/project.js';
import { useProject, useSaveMutation } from '../queries.js';
import { dateTime, locale } from '../format.js';
import { DeviceStatusLink } from '../device/status.js';
import { useMedia } from '../routes/SideDrawer.js';
import { SetupBanner } from '../wizard/hooks.js';
import { ProjectStateBar } from '../analysis/ProjectStateBar.js';
import { useConfirm } from '../ui/confirm.js';

export interface QuestionnaireRow {
  id: string;
  name: string;
  /** Modes it is fielded in (Q1). */
  modes: Mode[];
  draftRevision: number;
  updatedAt: string;
  latestVersion: { version: number; status: string; publishedAt: string } | null;
  publishedVersions: number;
  /** `disabled`: no new fills; `completed`: closed, maybe continued in `successorId`. */
  state: 'active' | 'disabled' | 'completed';
  successorId: string | null;
}

export function ProjectsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const canCreate = useCan('projects.create', null);
  const [creating, setCreating] = useState(false);
  const projects = useQuery({
    queryKey: ['projects', me.data?.tenantId],
    queryFn: () => api<Project[]>('/projects'),
    enabled: !!me.data,
  });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('designer.projects')}
        actions={
          canCreate ? (
            <Button onClick={() => setCreating(true)}>
              <span aria-hidden="true">+ </span>
              {t('designer.newProject.open')}
            </Button>
          ) : null
        }
      />
      {creating && <NewProjectForm onCancel={() => setCreating(false)} />}
      <Card>
        <QueryState query={projects} isEmpty={!projects.data?.length} empty={t('home.noProjects')}>
          <ul className="divide-y divide-slate-100" data-testid="projects">
            {(projects.data ?? []).map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="flex items-center gap-3">
                  <ProjectLogo project={p} className="h-7 w-auto max-w-[6rem]" />
                  <Link
                    to="/projects/$projectId"
                    params={{ projectId: p.id }}
                    className="touch-link font-medium text-indigo-ink-700 hover:underline"
                  >
                    {p.name}
                  </Link>
                </span>
                <span className="font-mono text-sm text-slate-600">
                  {p.code} · {t(`app.projectStatus.${p.status}`, { defaultValue: p.status })}
                </span>
              </li>
            ))}
          </ul>
        </QueryState>
      </Card>
    </div>
  );
}

/** A code from the name: capitals and digits, as in HH2026 (the person can change it). */
/** A new project: name, code, the modes it uses and its time zone; its setup opens at once. */
function NewProjectForm({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  // Typed by the user; until then the field shows the code proposed from the name.
  const [typed, setTyped] = useState<string | null>(null);
  // Codes the server said are taken (a project this user does not see, or made meanwhile).
  const [refused, setRefused] = useState<string[]>([]);
  // Errors show once a field is left or the form is sent, never while it is first typed.
  const [codeLeft, setCodeLeft] = useState(false);
  const [tried, setTried] = useState(false);
  // None to begin with: each mode adds its own steps to the setup (a legal basis, calling rules,
  // devices, paper), so a project takes only the ones it will use.
  const [modes, setModes] = useState<Mode[]>([]);
  // The organisation's defaults of new projects (Administration > Organisation); the browser's
  // zone only when the organisation has none. What is shown is what is sent.
  const me = useMe();
  const tenant = useQuery({
    queryKey: ['tenant', me.data?.tenantId],
    queryFn: () =>
      api<{ settings: { defaultLanguage?: string; defaultTimezone?: string } }>('/tenant'),
    enabled: !!me.data,
  });
  // The organisation's codes in view, so the proposal is not one already used.
  const known = useQuery({
    queryKey: ['projects', me.data?.tenantId],
    queryFn: () => api<Project[]>('/projects'),
    enabled: !!me.data,
  });
  const taken = useMemo(
    () =>
      new Set([...(known.data ?? []).map((p) => p.code), ...refused].map((c) => c.toLowerCase())),
    [known.data, refused],
  );
  const suggestion = suggestCode(name, taken);
  const code = typed ?? suggestion;
  const isTaken = taken.has(code.toLowerCase());
  // Until they arrive (if they can: without the user, the browser's zone is all there is).
  const waiting = tenant.isPending && !me.isError;
  const defaults = tenant.data?.settings;
  const zone =
    defaults?.defaultTimezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const language = defaults?.defaultLanguage ?? 'es';
  const create = useSaveMutation({
    mutationFn: () =>
      api<Project>('/projects', {
        method: 'POST',
        body: { name, code, modesEnabled: modes, timezone: zone, languages: [language] },
      }),
    onError: (e) => {
      // Taken by a project not in view: said at the field, and the proposal moves on.
      if (e instanceof ApiError && e.status === 409) {
        setRefused((cur) => [...cur, code]);
        setCodeLeft(true);
        document.getElementById('new-project-code')?.focus();
      }
    },
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['projects'] });
      // The setup wizard takes the new project from here to fieldwork (ADR 0003).
      await navigate({ to: '/projects/$projectId/setup', params: { projectId: p.id } });
    },
  });
  const codeOk = /^[A-Za-z0-9_-]{1,32}$/.test(code);
  const nameError = tried && !name.trim() ? t('designer.newProject.nameRequired') : '';
  const codeError =
    (tried || codeLeft) && isTaken
      ? t('designer.newProject.duplicate')
      : (tried || codeLeft) && !codeOk
        ? code.trim()
          ? t('designer.newProject.codeInvalid')
          : tried
            ? t('designer.newProject.codeRequired')
            : ''
        : '';
  const modesError = tried && !modes.length ? t('designer.newProject.modesRequired') : '';
  const formId = 'new-project-form';
  return (
    <Drawer
      title={t('designer.newProject.title')}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} busy={create.isPending} disabled={waiting}>
            {t('designer.newProject.create')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        aria-label={t('designer.newProject.title')}
        // The form says itself what is wrong, beside each field (the browser's bubble would not).
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && codeOk && !isTaken && modes.length) {
            if (!create.isPending) create.mutate();
            return;
          }
          // Says what is wrong, beside the field, and goes to the first one.
          setTried(true);
          const first = !name.trim()
            ? 'new-project-name'
            : !codeOk || isTaken
              ? 'new-project-code'
              : 'new-project-modes';
          document.getElementById(first)?.focus();
        }}
      >
        <div className="grid gap-4">
          <div className="flex flex-col gap-1">
            <Field
              id="new-project-name"
              label={t('common.name')}
              value={name}
              required
              maxLength={200}
              autoFocus
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? 'new-project-name-error' : undefined}
              onChange={(e) => setName(e.target.value)}
            />
            <FieldError id="new-project-name-error">{nameError}</FieldError>
          </div>
          <div className="flex flex-col gap-1">
            <Field
              id="new-project-code"
              label={t('designer.newProject.code')}
              value={code}
              required
              maxLength={32}
              aria-invalid={codeError ? true : undefined}
              aria-describedby={
                codeError ? 'new-project-code-error new-project-code-help' : 'new-project-code-help'
              }
              onBlur={() => setCodeLeft(true)}
              onChange={(e) => setTyped(e.target.value)}
            />
            <FieldError id="new-project-code-error">{codeError}</FieldError>
            {typed === null && refused.length && !isTaken ? (
              <p role="status" className="text-sm text-slate-600">
                {t('designer.newProject.movedOn', { code })}
              </p>
            ) : null}
            {/* Changed by hand: the proposal stays one click away. */}
            {typed !== null && suggestion && typed !== suggestion ? (
              <button
                type="button"
                className="self-start text-sm font-medium text-indigo-ink-700 underline hover:no-underline pointer-coarse:min-h-11"
                data-testid="new-project-code-suggestion"
                onClick={() => {
                  setTyped(null);
                  document.getElementById('new-project-code')?.focus();
                }}
              >
                {t('designer.newProject.useSuggestion', { code: suggestion })}
              </button>
            ) : null}
          </div>
        </div>
        <p id="new-project-code-help" className="-mt-2 text-sm text-slate-600">
          {t('designer.newProject.codeHelp')}
        </p>
        <fieldset className="flex flex-wrap gap-4">
          <legend className="mb-1 text-sm font-medium text-slate-700">
            {t('designer.newProject.modes')}
          </legend>
          <p id="new-project-modes-help" className="mb-1 w-full text-sm text-slate-600">
            {t('designer.newProject.modesHelp')}
          </p>
          {MODES.map((m, i) => (
            <label key={m} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                id={i === 0 ? 'new-project-modes' : undefined}
                aria-describedby={
                  modesError
                    ? 'new-project-modes-error new-project-modes-help'
                    : 'new-project-modes-help'
                }
                checked={modes.includes(m)}
                onChange={(e) =>
                  setModes((cur) =>
                    e.target.checked
                      ? MODES.filter((x) => x === m || cur.includes(x))
                      : cur.filter((x) => x !== m),
                  )
                }
              />
              {t(`designer.modeNames.${m}`, { defaultValue: m })}
            </label>
          ))}
        </fieldset>
        <FieldError id="new-project-modes-error">{modesError}</FieldError>
        {!waiting && (
          <p className="text-sm text-slate-600">{t('designer.newProject.zone', { zone })}</p>
        )}
        {create.isError && !(create.error instanceof ApiError && create.error.status === 409) && (
          <ErrorText>
            {create.error instanceof ApiError && create.error.status === 409
              ? t('designer.newProject.duplicate')
              : t('designer.newProject.failed')}
          </ErrorText>
        )}
      </form>
    </Drawer>
  );
}

type SourceKind = 'blank' | 'sample' | 'json';

export type QPanel = {
  kind: 'feedbackDesign' | 'feedbackLinks' | 'feedbackResults';
  name: string;
  point: FeedbackPoint;
} | null;

/** What a new item of the questionnaire list is: a questionnaire, or quick feedback (F1). */
type NewFormat = 'questionnaire' | 'feedback';

export function QuestionnairesSection({
  projectId,
  project: projectRow,
  canWeb,
  canPaper,
  panel,
  onPanel,
  onDistribution,
}: {
  projectId: string;
  project: Project | undefined;
  canWeb: boolean;
  canPaper: boolean;
  panel: QPanel;
  onPanel(p: QPanel): void;
  /** Opens the project's Distribution tab on this questionnaire's web survey or paper forms. */
  onDistribution(qid: string, sub: DistributionSub): void;
}) {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canEdit = useCan('questionnaires.edit', projectId);
  const canPublish = useCan('questionnaires.publish', projectId);
  const [completing, setCompleting] = useState<QuestionnaireRow | null>(null);
  const [reopening, setReopening] = useState<QuestionnaireRow | null>(null);
  const [status, setStatus] = useNote();
  // A questionnaire's web survey and paper forms are fieldwork: the project's Distribution tab.
  const openDistribution = onDistribution;
  const rename = useSaveMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api<{ name: string }>(`/projects/${projectId}/questionnaires/${id}`, {
        method: 'PATCH',
        body: { name },
      }),
    onSuccess: async (r) => {
      setStatus({ key: 'designer.qActions.renamed', vars: { name: r.name } });
    },
    invalidate: [['questionnaires', projectId]],
    setNote: setStatus,
  });
  const changeState = useSaveMutation({
    mutationFn: (v: {
      q: QuestionnaireRow;
      state: QuestionnaireRow['state'];
      successorId?: string | null;
      reopenCases?: boolean;
    }) =>
      api<{ casesClosed: number; casesReopened?: number }>(
        `/projects/${projectId}/questionnaires/${v.q.id}/state`,
        {
          method: 'POST',
          body: {
            state: v.state,
            successorId: v.successorId ?? null,
            ...(v.reopenCases ? { reopenCases: true } : {}),
          },
        },
      ),
    onSuccess: async (r, v) => {
      setCompleting(null);
      setReopening(null);
      setStatus(
        v.state === 'disabled'
          ? { key: 'designer.qActions.disabled', vars: { name: v.q.name } }
          : v.state === 'completed'
            ? { key: 'designer.qActions.completed', vars: { name: v.q.name, count: r.casesClosed } }
            : v.q.state === 'completed'
              ? r.casesReopened
                ? {
                    key: 'designer.qActions.reopenedWithCases',
                    vars: { name: v.q.name, count: r.casesReopened },
                  }
                : { key: 'designer.qActions.reopened', vars: { name: v.q.name } }
              : { key: 'designer.qActions.enabled', vars: { name: v.q.name } },
      );
    },
    invalidate: [
      ['questionnaires', projectId],
      ['cases', projectId],
      ['questionnaire-closing', projectId],
    ],
    setNote: setStatus,
  });
  // A copy of the questionnaire as it stands (its draft), opened in the designer: the way to start
  // a variant of a survey without retyping it.
  const duplicate = useSaveMutation({
    mutationFn: ({ q, name }: { q: QuestionnaireRow; name: string }) =>
      api<{ id: string }>(`/projects/${projectId}/questionnaires`, {
        method: 'POST',
        body: {
          name,
          // The project's modes may have changed since: the copy keeps those still in it.
          modes: projectRow?.modesEnabled.length
            ? q.modes.filter((m) => projectRow.modesEnabled.includes(m))
            : q.modes,
          source: { kind: 'draft', questionnaireId: q.id },
        },
      }),
    onSuccess: async (r) => {
      await navigate({
        to: '/projects/$projectId/questionnaires/$qid',
        params: { projectId, qid: r.id },
      });
    },
    invalidate: [['questionnaires', projectId]],
    setNote: setStatus,
  });
  const remove = useSaveMutation({
    mutationFn: (q: QuestionnaireRow) =>
      api(`/projects/${projectId}/questionnaires/${q.id}`, { method: 'DELETE' }),
    onSuccess: async (_r, q) => {
      setStatus({ key: 'designer.qActions.deleted', vars: { name: q.name } });
    },
    invalidate: [['questionnaires', projectId]],
    onError: (e) =>
      setStatus(
        e instanceof ApiError && e.code === 'IN_USE'
          ? { key: 'designer.qActions.inUse' }
          : { error: e },
      ),
  });
  const feedback = useFeedbackPoints(projectId, canWeb);
  const fbPatch = useSaveMutation({
    mutationFn: ({ p, body }: { p: FeedbackPoint; body: { name?: string; active?: boolean } }) =>
      api<FeedbackPoint>(`/projects/${projectId}/feedback/${p.id}`, { method: 'PATCH', body }),
    onSuccess: async (r, { body }) => {
      setStatus(
        body.name
          ? { key: 'designer.qActions.renamed', vars: { name: r.name } }
          : r.active
            ? { key: 'feedback.switchedOn', vars: { name: r.name } }
            : { key: 'feedback.switchedOff', vars: { name: r.name } },
      );
    },
    invalidate: [['feedback', projectId]],
    setNote: setStatus,
  });
  const fbRemove = useSaveMutation({
    mutationFn: (p: FeedbackPoint) =>
      api(`/projects/${projectId}/feedback/${p.id}`, { method: 'DELETE' }),
    onSuccess: async (_r, p) => {
      setStatus({ key: 'designer.qActions.deleted', vars: { name: p.name } });
    },
    invalidate: [['feedback', projectId]],
    onError: (e) =>
      setStatus(
        e instanceof ApiError && e.code === 'IN_USE' ? { key: 'feedback.inUse' } : { error: e },
      ),
  });
  const feedbackActions = (p: FeedbackPoint): MenuEntry[] => [
    {
      type: 'item',
      id: 'design',
      label: t('feedback.editQuestions'),
      onSelect: () => onPanel({ kind: 'feedbackDesign', name: p.name, point: p }),
    },
    {
      type: 'item',
      id: 'links',
      label: t('feedback.links'),
      onSelect: () => onPanel({ kind: 'feedbackLinks', name: p.name, point: p }),
    },
    {
      type: 'item',
      id: 'print',
      label: t('feedback.print'),
      onSelect: () =>
        void navigate({
          to: '/projects/$projectId/feedback/$pointId/print',
          params: { projectId, pointId: p.id },
        }),
    },
    {
      type: 'item',
      id: 'results',
      label: t('feedback.results'),
      onSelect: () => onPanel({ kind: 'feedbackResults', name: p.name, point: p }),
    },
    { type: 'separator' },
    {
      type: 'item',
      id: 'rename',
      label: t('designer.qActions.rename'),
      onSelect: () => {
        const name = window.prompt(t('designer.qActions.renamePrompt', { name: p.name }), p.name);
        if (name && name.trim() && name.trim() !== p.name)
          fbPatch.mutate({ p, body: { name: name.trim() } });
      },
    },
    {
      type: 'item',
      id: 'toggle',
      label: p.active ? t('feedback.switchOff') : t('feedback.switchOn'),
      onSelect: () => fbPatch.mutate({ p, body: { active: !p.active } }),
    },
    { type: 'separator' },
    {
      type: 'item',
      id: 'delete',
      label: t('designer.qActions.delete'),
      onSelect: async () => {
        if (
          await confirm({
            message: t('designer.qActions.confirmDelete', { name: p.name }),
            danger: true,
          })
        )
          fbRemove.mutate(p);
      },
    },
  ];
  const pct = (v: number | null) =>
    v === null
      ? '–'
      : new Intl.NumberFormat(locale(i18n.language), {
          style: 'percent',
          maximumFractionDigits: 0,
        }).format(v);
  const actionsFor = (q: QuestionnaireRow): MenuEntry[] => [
    {
      type: 'item',
      id: 'open',
      label: t('designer.qActions.open'),
      onSelect: () =>
        void navigate({
          to: '/projects/$projectId/questionnaires/$qid',
          params: { projectId, qid: q.id },
        }),
    },
    ...(canEdit
      ? [
          {
            type: 'item' as const,
            id: 'rename',
            label: t('designer.qActions.rename'),
            onSelect: () => {
              const name = window.prompt(
                t('designer.qActions.renamePrompt', { name: q.name }),
                q.name,
              );
              if (name && name.trim() && name.trim() !== q.name)
                rename.mutate({ id: q.id, name: name.trim() });
            },
          },
          {
            type: 'item' as const,
            id: 'duplicate',
            label: t('designer.qActions.duplicate'),
            onSelect: async () => {
              const copy = t('designer.qActions.duplicateName', { name: q.name });
              if (
                await confirm({
                  title: t('designer.qActions.duplicateTitle', { name: q.name }),
                  message: t('designer.qActions.confirmDuplicate', { name: q.name, copy }),
                  confirmLabel: t('designer.qActions.duplicateConfirm'),
                })
              )
                duplicate.mutate({ q, name: copy });
            },
          },
        ]
      : []),
    ...(canWeb || canPaper ? [{ type: 'separator' as const }] : []),
    ...(canWeb
      ? [
          {
            type: 'item' as const,
            id: 'web',
            label: t('designer.qActions.web'),
            disabled: !q.modes.includes('CAWI'),
            onSelect: () => openDistribution(q.id, 'web'),
          },
        ]
      : []),
    ...(canPaper
      ? [
          {
            type: 'item' as const,
            id: 'paper',
            label: t('designer.qActions.paper'),
            disabled: !q.modes.includes('PAPI'),
            onSelect: () => openDistribution(q.id, 'paper'),
          },
        ]
      : []),
    ...(canPublish
      ? [
          { type: 'separator' as const },
          q.state === 'active'
            ? {
                type: 'item' as const,
                id: 'disable',
                label: t('designer.qActions.disable'),
                onSelect: async () => {
                  if (
                    await confirm({
                      message: t('designer.qActions.confirmDisable', { name: q.name }),
                      danger: true,
                    })
                  )
                    changeState.mutate({ q, state: 'disabled' });
                },
              }
            : {
                type: 'item' as const,
                id: q.state === 'completed' ? 'reopen' : 'enable',
                label: q.state === 'completed' ? t('common.reopen') : t('designer.qActions.enable'),
                // Reopening fieldwork asks what to do with the cases its closing closed.
                onSelect: () =>
                  q.state === 'completed'
                    ? setReopening(q)
                    : changeState.mutate({ q, state: 'active' }),
              },
          ...(q.state !== 'completed'
            ? [
                {
                  type: 'item' as const,
                  id: 'complete',
                  label: t('designer.qActions.complete'),
                  onSelect: () => setCompleting(q),
                },
              ]
            : []),
        ]
      : []),
    ...(canEdit
      ? [
          { type: 'separator' as const },
          {
            type: 'item' as const,
            id: 'delete',
            label: t('designer.qActions.delete'),
            onSelect: async () => {
              if (
                await confirm({
                  message: t('designer.qActions.confirmDelete', { name: q.name }),
                  danger: true,
                })
              )
                remove.mutate(q);
            },
          },
        ]
      : []),
  ];
  const list = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () => api<QuestionnaireRow[]>(`/projects/${projectId}/questionnaires`),
  });
  // The new questionnaire's form, in a side panel opened by "+ New questionnaire".
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<SourceKind>('blank');
  const [sample, setSample] = useState(() => must(SAMPLES[0], 'a sample questionnaire').id);
  const [json, setJson] = useState<{ name: string; definition: unknown } | null>(null);
  const [error, setError] = useNote();
  // The modes the questionnaire is fielded in, chosen now (Q1) among the project's: those the
  // project was created with are ticked, to untick the ones this questionnaire is not for.
  const project = useProject(projectId);
  const offered: readonly Mode[] = project.data?.modesEnabled.length
    ? MODES.filter((m) => project.data.modesEnabled.includes(m))
    : MODES;
  const [modes, setModes] = useState<Mode[] | null>(null);
  const chosen = modes ?? [...offered];

  const [format, setFormat] = useState<NewFormat>('questionnaire');
  const [draft, setDraft] = useState<FeedbackDraft>({
    question: '',
    faces: 3,
    askComment: true,
  });
  // Closed without creating: the next one starts from a blank form.
  const closeCreate = () => {
    setCreating(false);
    setName('');
    setKind('blank');
    setJson(null);
    setModes(null);
    setFormat('questionnaire');
    setDraft({ question: '', faces: 3, askComment: true });
  };
  const createFeedback = useSaveMutation({
    mutationFn: () =>
      api<FeedbackPoint>(`/projects/${projectId}/feedback`, {
        method: 'POST',
        body: {
          name: name.trim(),
          question: {
            [projectRow?.languages[0] ?? 'es']:
              draft.question.trim() || t('feedback.questionDefault'),
          },
          faces: draft.faces,
          askComment: draft.askComment,
        },
      }),
    onSuccess: async (p) => {
      setName('');
      setCreating(false);
      setDraft({ question: '', faces: 3, askComment: true });
      await qc.invalidateQueries({ queryKey: ['feedback', projectId] });
      onPanel({ kind: 'feedbackDesign', name: p.name, point: p });
    },
    setNote: setError,
  });
  const create = useSaveMutation({
    mutationFn: () =>
      api<{ id: string }>(`/projects/${projectId}/questionnaires`, {
        method: 'POST',
        body: {
          name: name.trim(),
          modes: chosen,
          source:
            kind === 'sample'
              ? { kind, id: sample }
              : kind === 'json'
                ? { kind, definition: json?.definition }
                : { kind },
        },
      }),
    onSuccess: async (q) => {
      await qc.invalidateQueries({ queryKey: ['questionnaires', projectId] });
      await navigate({
        to: '/projects/$projectId/questionnaires/$qid',
        params: { projectId, qid: q.id },
      });
    },
    setNote: setError,
  });

  if (panel)
    return (
      <div className="flex flex-col gap-4" data-testid={`q-panel-${panel.kind}`}>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50"
            onClick={() => onPanel(null)}
          >
            ← {t('designer.qActions.back')}
          </button>
          <h2 className="text-lg font-semibold">
            {panel.name
              ? t('designer.qActions.panelTitle', {
                  what:
                    panel.kind === 'feedbackDesign'
                      ? t('feedback.editQuestions')
                      : panel.kind === 'feedbackLinks'
                        ? t('feedback.links')
                        : t('feedback.results'),
                  name: panel.name,
                })
              : null}
          </h2>
          {panel.name && (panel.kind === 'feedbackDesign' || panel.kind === 'feedbackLinks') ? (
            <FeedbackPanelTip
              kind={panel.kind === 'feedbackDesign' ? 'design' : 'links'}
              term={t(
                panel.kind === 'feedbackDesign' ? 'feedback.editQuestions' : 'feedback.links',
              )}
            />
          ) : null}
        </div>
        {panel.kind === 'feedbackDesign' ? (
          <Card>
            <FeedbackDesigner
              projectId={projectId}
              point={panel.point}
              lang={projectRow?.languages[0] ?? 'es'}
              onSaved={(p) => onPanel({ kind: 'feedbackDesign', name: p.name, point: p })}
            />
          </Card>
        ) : panel.kind === 'feedbackLinks' ? (
          <Card>
            <FeedbackLinks point={panel.point} />
          </Card>
        ) : (
          <Card>
            <FeedbackResults projectId={projectId} point={panel.point} />
          </Card>
        )}
      </div>
    );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{t('designer.questionnaires')}</h2>
          {canEdit ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setError(null);
                setCreating(true);
              }}
            >
              <span aria-hidden="true">+ </span>
              {t('designer.create.title')}
            </Button>
          ) : null}
        </div>
        <p role="status" aria-live="polite" className="mb-2 text-sm text-slate-700 empty:hidden">
          {status}
        </p>
        {/* The questionnaires and the feedback points, one list (DataTable): one card each on
        a phone, the name and the actions fixed on a tablet. */}
        <DataTable<ListedRow>
          label={t('designer.questionnaires')}
          data-testid="questionnaires"
          className=""
          // Tighter than the default, the headings on two lines if need be: on a computer every
          // column fits beside the side panel, the last edit included.
          tableClassName="[&_td]:px-2 [&_th]:px-2 [&_th]:align-bottom [&_th]:whitespace-normal"
          rows={[
            ...(list.data ?? []).map((q) => ({ kind: 'q' as const, q })),
            ...(feedback.data ?? []).map((p) => ({ kind: 'fb' as const, p })),
          ]}
          rowKey={(r) => (r.kind === 'q' ? `q-${r.q.id}` : `fb-${r.p.id}`)}
          rowLabel={(r) => (r.kind === 'q' ? r.q.name : r.p.name)}
          rowProps={(r) => (r.kind === 'fb' ? { 'data-feedback': r.p.name } : { 'data-q': r.q.id })}
          moreLabel={(r) =>
            t('designer.qActions.menu', { name: r.kind === 'q' ? r.q.name : r.p.name })
          }
          moreActions={(r) => (r.kind === 'q' ? actionsFor(r.q) : feedbackActions(r.p))}
          // On a phone each card opens what it lists, in view; the rest stays in «⋯».
          cardAction={(r) =>
            r.kind === 'q' ? (
              <Link
                to="/projects/$projectId/questionnaires/$qid"
                params={{ projectId, qid: r.q.id }}
                className={`${smallBtn} inline-flex items-center`}
                aria-label={t('designer.qActions.openFor', { name: r.q.name })}
              >
                {t('designer.qActions.open')}
              </Link>
            ) : (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-label={t('designer.qActions.editFeedbackFor', { name: r.p.name })}
                onClick={() => onPanel({ kind: 'feedbackDesign', name: r.p.name, point: r.p })}
              >
                {t('feedback.editQuestions')}
              </Button>
            )
          }
          columns={[
            {
              id: 'name',
              header: t('designer.name'),
              sticky: 'start',
              maxWidth: '14rem',
              title: (r) => (r.kind === 'q' ? r.q.name : r.p.name),
              cell: (r) =>
                r.kind === 'q' ? (
                  <Link
                    to="/projects/$projectId/questionnaires/$qid"
                    params={{ projectId, qid: r.q.id }}
                    className="font-medium text-indigo-ink-700 hover:underline"
                  >
                    {r.q.name}
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="text-left font-medium text-indigo-ink-700 hover:underline"
                    onClick={() => onPanel({ kind: 'feedbackDesign', name: r.p.name, point: r.p })}
                  >
                    {r.p.name}
                  </button>
                ),
            },
            {
              id: 'modes',
              header: t('designer.modes'),
              priority: 2,
              cell: (r) => <ModeChips modes={r.kind === 'q' ? r.q.modes : ['LIKERT']} />,
            },
            {
              id: 'version',
              header: t('designer.latestVersion'),
              priority: 2,
              className: 'whitespace-nowrap',
              cell: (r) => (
                <span className="font-mono">
                  {r.kind === 'fb'
                    ? `v${r.p.version}`
                    : r.q.latestVersion
                      ? `v${r.q.latestVersion.version}`
                      : '—'}
                </span>
              ),
            },
            {
              id: 'state',
              header: t('common.status'),
              card: 'status',
              className: 'min-w-[12rem]',
              cell: (r) => {
                if (r.kind === 'fb') {
                  const p = r.p;
                  const total = Object.values(p.counts).reduce((a, b) => a + b, 0);
                  return (
                    <>
                      {p.active ? t('feedback.active') : t('feedback.inactive')} ·{' '}
                      {t('feedback.answers', { count: total })}
                      {total ? ` · ${t('feedback.satisfied', { pct: pct(satisfied(p)) })}` : ''}
                    </>
                  );
                }
                const q = r.q;
                return (
                  <div data-testid="q-state">
                    {/* The state on one line; the successor, if any, on a second one. */}
                    <span className="whitespace-nowrap">
                      {q.state !== 'active' ? (
                        <span
                          className={`mr-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                            q.state === 'completed'
                              ? 'bg-emerald-100 text-emerald-ink-900'
                              : 'bg-slate-200 text-slate-800'
                          }`}
                        >
                          {t(`designer.qActions.states.${q.state}`)}
                        </span>
                      ) : null}
                      {/* A disabled or closed questionnaire says only that: «In use» beside
                          «Fieldwork closed» read as a contradiction. Published, it is in the
                          field once the project is. */}
                      {q.state !== 'active'
                        ? null
                        : !q.latestVersion
                          ? t('designer.unpublished')
                          : q.latestVersion.status === 'published' &&
                              projectRow?.status === 'active'
                            ? t('designer.versions.inField')
                            : t(`designer.versions.${q.latestVersion.status}`)}
                    </span>
                    {q.state === 'completed' && q.successorId
                      ? (() => {
                          // One line, cut with "…": the whole text is in the title.
                          const next = t('designer.qActions.continuesIn', {
                            name: list.data?.find((x) => x.id === q.successorId)?.name ?? '…',
                          });
                          return (
                            <span
                              className="block max-w-[14rem] truncate text-xs text-slate-600"
                              title={next}
                              data-testid="q-continues"
                            >
                              → {next}
                            </span>
                          );
                        })()
                      : null}
                  </div>
                );
              },
            },
            {
              id: 'edited',
              header: t('designer.lastEdited'),
              priority: 3,
              className: 'whitespace-nowrap',
              cell: (r) =>
                dateTime(r.kind === 'q' ? r.q.updatedAt : (r.p.updatedAt ?? r.p.createdAt ?? '')),
            },
          ]}
          empty={
            <p className="text-slate-600">
              {list.isLoading ? '…' : t('designer.noQuestionnaires')}
            </p>
          }
        />
        {completing ? (
          <CompleteDialog
            projectId={projectId}
            q={completing}
            others={(list.data ?? []).filter((x) => x.id !== completing.id && x.state === 'active')}
            pending={changeState.isPending}
            onClose={() => setCompleting(null)}
            onConfirm={(successorId) =>
              changeState.mutate({ q: completing, state: 'completed', successorId })
            }
          />
        ) : null}
        {reopening ? (
          <ReopenDialog
            projectId={projectId}
            q={reopening}
            pending={changeState.isPending}
            onClose={() => setReopening(null)}
            onConfirm={(reopenCases) =>
              changeState.mutate({ q: reopening, state: 'active', reopenCases })
            }
          />
        ) : null}
      </Card>
      {canEdit && creating ? (
        <Drawer
          wide
          title={t('designer.create.title')}
          onClose={closeCreate}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={closeCreate}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                form="new-q-form"
                disabled={create.isPending || createFeedback.isPending}
              >
                {format === 'feedback' ? t('feedback.add') : t('designer.create.submit')}
              </Button>
            </>
          }
        >
          <form
            id="new-q-form"
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              if (!name.trim()) return setError({ key: 'designer.create.nameRequired' });
              if (format === 'feedback') return createFeedback.mutate();
              if (kind === 'json' && !json)
                return setError({ key: 'designer.create.fileRequired' });
              if (!chosen.length) return setError({ key: 'designer.create.modesRequired' });
              create.mutate();
            }}
          >
            <Field
              id="new-q-name"
              label={format === 'feedback' ? t('feedback.name') : t('designer.name')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {canWeb ? (
              <fieldset className="flex flex-col gap-2 text-sm" data-testid="new-format">
                <legend className="mb-1 font-medium text-slate-700">{t('feedback.format')}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(['questionnaire', 'feedback'] as const).map((f) => (
                    <label
                      key={f}
                      className="flex cursor-pointer gap-2 rounded-lg border border-slate-200 bg-white p-3 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50"
                    >
                      <input
                        type="radio"
                        name="new-format"
                        className="mt-0.5"
                        checked={format === f}
                        onChange={() => setFormat(f)}
                      />
                      <span>
                        <span className="flex items-center gap-2 font-medium">
                          {t(`feedback.formats.${f}`)}
                        </span>
                        <span className="block text-xs text-slate-600">
                          {t(`feedback.formatHints.${f}`)}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            {format === 'feedback' ? (
              <FeedbackFields value={draft} onChange={setDraft} />
            ) : (
              <>
                <fieldset className="flex flex-col gap-2 text-sm" data-testid="new-q-modes">
                  <legend className="mb-1 font-medium text-slate-700">
                    {t('designer.create.modes')}
                  </legend>
                  <p className="text-slate-600">{t('designer.create.modesHelp')}</p>
                  <div className="flex flex-wrap gap-2">
                    {offered.map((m) => (
                      <label
                        key={m}
                        className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50"
                      >
                        <input
                          type="checkbox"
                          checked={chosen.includes(m)}
                          onChange={(e) =>
                            setModes(
                              e.target.checked
                                ? MODES.filter((x) => x === m || chosen.includes(x))
                                : chosen.filter((x) => x !== m),
                            )
                          }
                        />
                        <span className="font-semibold">{t(`designer.modeNames.${m}`)}</span>
                        <span className="text-xs text-slate-500">{m}</span>
                      </label>
                    ))}
                  </div>
                  {chosen.length > 1 ? (
                    <p
                      role="note"
                      data-testid="new-q-mixed"
                      className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-ink-900"
                    >
                      {t('designer.create.modesMixed')}
                    </p>
                  ) : null}
                </fieldset>
                <fieldset className="flex flex-col gap-2 text-sm">
                  <legend className="mb-1 font-medium text-slate-700">
                    {t('designer.create.start')}
                  </legend>
                  {(['blank', 'sample', 'json'] as const).map((k) => (
                    <label key={k} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="source"
                        checked={kind === k}
                        onChange={() => setKind(k)}
                      />
                      {t(`designer.create.${k}`)}
                    </label>
                  ))}
                </fieldset>
                {kind === 'sample' ? (
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="font-medium text-slate-700">{t('preview.sample')}</span>
                    <select
                      className={inputCls}
                      value={sample}
                      onChange={(e) => setSample(e.target.value)}
                    >
                      {SAMPLES.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {kind === 'json' ? (
                  <FileInput
                    label={t('preview.openFile')}
                    labelClassName="font-medium text-slate-700"
                    accept="application/json,.json"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      try {
                        setJson({ name: file.name, definition: JSON.parse(await file.text()) });
                        setError(null);
                      } catch (err) {
                        setJson(null);
                        setError({
                          key: 'preview.invalidJson',
                          vars: { error: (err as Error).message },
                        });
                      }
                    }}
                  />
                ) : null}
              </>
            )}
            <ErrorText>{error}</ErrorText>
          </form>
        </Drawer>
      ) : null}
    </div>
  );
}

/** The modes of a questionnaire on one line, with their names for screen readers. */
export function ModeChips({ modes }: { modes: readonly string[] }) {
  const { t } = useTranslation();
  return (
    <span
      // On a phone's card the modes wrap between them, never inside one.
      className="inline-block whitespace-nowrap rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-ink-800 max-[599px]:whitespace-normal max-[599px]:[&>span]:whitespace-nowrap"
      // Named in words (Phone · Web), not by the codes the field team may not know.
      title={modes.map((m) => t(`designer.modeNames.${m}`)).join(' · ')}
      data-testid="mode-chips"
    >
      {modes.map((m, i) => (
        <span key={m}>
          {i ? <span aria-hidden="true"> · </span> : null}
          {t(`designer.modeShort.${m}`, { defaultValue: m })}
        </span>
      ))}
    </span>
  );
}

/** A row of the project's list of questionnaires: a questionnaire or a feedback point. */
type ListedRow = { kind: 'q'; q: QuestionnaireRow } | { kind: 'fb'; p: FeedbackPoint };

type ProjectTab =
  | 'overview'
  | 'cases'
  | 'questionnaires'
  | 'calls'
  | 'distribution'
  | 'review'
  | 'results'
  | 'exports'
  | 'people'
  | 'settings';
type DistributionSub = 'web' | 'paper';
/** Field supervision: the review queue, the interviewers' metrics, the coding of "other". */
type ReviewSub = 'queue' | 'metrics' | 'coding';

/** Old and current `?tab=` values: each lands in its tab and sub-tab. */
const FROM_SEARCH: Record<
  string,
  { tab: ProjectTab; cases?: CasesSub; review?: ReviewSub; distribution?: DistributionSub }
> = {
  overview: { tab: 'overview' },
  // The live dashboard is the project's overview.
  dashboard: { tab: 'overview' },
  cases: { tab: 'cases' },
  import: { tab: 'cases', cases: 'sampling' },
  sampling: { tab: 'cases', cases: 'sampling' },
  assignments: { tab: 'cases' },
  questionnaires: { tab: 'questionnaires' },
  // Web surveys and paper forms of every questionnaire, with the questionnaire in `?q=`.
  distribution: { tab: 'distribution' },
  web: { tab: 'distribution', distribution: 'web' },
  paper: { tab: 'distribution', distribution: 'paper' },
  calls: { tab: 'calls' },
  review: { tab: 'review', review: 'queue' },
  metrics: { tab: 'review', review: 'metrics' },
  coding: { tab: 'review', review: 'coding' },
  results: { tab: 'results' },
  exports: { tab: 'exports' },
  people: { tab: 'people' },
  settings: { tab: 'settings' },
};

/**
 * A project, in the order work happens: its overview, the questionnaires, cases (list,
 * sampling selector, assignments), calls, distribution (web surveys and paper forms),
 * supervision (review, metrics), results, exports and settings; each as allowed by role.
 */
export function ProjectPage() {
  const { projectId } = useParams({ from: '/app/projects/$projectId' });
  const search = useSearch({ from: '/app/projects/$projectId' });
  const { t } = useTranslation();
  const project = useProject(projectId);
  const canQuestionnaires = useCan('questionnaires.read', projectId);
  const canDesign = useCan('questionnaires.edit', projectId);
  const canComment = useCan('questionnaires.comment', projectId);
  const canPublish = useCan('questionnaires.publish', projectId);
  // Who only reads the questionnaires to fill them in (interviewers, clerks) works from cases,
  // calls and paper forms: no list of questionnaires, drafts included, to choose from.
  const showQuestionnaires = canQuestionnaires && (canDesign || canComment || canPublish);
  const canCasesAll = useCan('cases.read_all', projectId);
  const canCasesOwn = useCan('cases.read_assigned', projectId);
  const canImport = useCan('cases.import', projectId);
  const canSettings = useCan('projects.update', projectId);
  const canPeople = useCan('users.read', projectId) || canSettings;
  // Goals are set in the settings, also by supervisors who do not configure the project.
  const canGoals = useCan('cases.assign', projectId);
  const canWeb =
    useCan('cawi.waves', projectId) &&
    (!project.data?.modesEnabled.length || project.data.modesEnabled.includes('CAWI'));
  const canKeyForms = useCan('dataentry.key', projectId);
  const canReview = useCan('interviews.review', projectId);
  const canApprove = useCan('interviews.approve', projectId);
  const canDashboard = useCan('dashboards.read', projectId);
  const canMetricsTeam = useCan('metrics.team', projectId);
  const canMetricsOwn = useCan('metrics.own', projectId);
  const canMetrics = canMetricsTeam || canMetricsOwn;
  const canExport = useCan('exports.run', projectId);
  const canCode = useCanCode(projectId);
  const canPaperRole = canKeyForms || canReview || canCasesAll;
  const canPaper =
    canPaperRole &&
    (!project.data?.modesEnabled.length || project.data.modesEnabled.includes('PAPI'));
  const canDevice =
    useCan('interviews.conduct', projectId) &&
    (!project.data?.modesEnabled.length || project.data.modesEnabled.includes('CAPI'));
  // The device's state: at the tabs' right end from 1024 px; below, on the breadcrumb's line
  // (a tablet) or as an icon in the phone's bar.
  const deviceInTabs = useMedia('(min-width: 1024px)');
  // Only once the project is read: without it (no connection) a project without telephone work
  // showed a Calls tab.
  const canCall =
    useCan('interviews.conduct', projectId) &&
    !!project.data &&
    (!project.data.modesEnabled.length || project.data.modesEnabled.includes('CATI'));

  const casesSubs: CasesSub[] = [
    ...(canImport ? (['sampling'] as const) : []),
    ...(canCasesAll || canCasesOwn ? (['list'] as const) : []),
  ];
  const reviewSubs: ReviewSub[] = [
    ...(canReview || canApprove ? (['queue'] as const) : []),
    ...(canMetrics ? (['metrics'] as const) : []),
    // The coding of "other" answers, beside the queue it used to sit under.
    ...(canCode && (canReview || canApprove) ? (['coding'] as const) : []),
  ];
  const codingPending = useCodingPending(projectId, reviewSubs.includes('coding'));
  // Web surveys for who sends them; paper forms for who keys, scans or reviews them.
  const distributionSubs: DistributionSub[] = [
    ...(canWeb && showQuestionnaires ? (['web'] as const) : []),
    ...(canPaper ? (['paper'] as const) : []),
  ];
  const tabs: ProjectTab[] = [
    // Where fieldwork stands: progress against the target, quotas and goals.
    ...(canDashboard ? (['overview'] as const) : []),
    ...(canCall && !canDesign ? (['calls'] as const) : []),
    // The questionnaires are defined first; then the sample says who answers them.
    ...(showQuestionnaires ? (['questionnaires'] as const) : []),
    ...(casesSubs.length ? (['cases'] as const) : []),
    ...(canCall && canDesign ? (['calls'] as const) : []),
    ...(distributionSubs.length ? (['distribution'] as const) : []),
    ...(reviewSubs.length ? (['review'] as const) : []),
    ...(canDashboard ? (['results'] as const) : []),
    ...(canExport ? (['exports'] as const) : []),
    ...(canPeople ? (['people'] as const) : []),
    ...(canSettings || canGoals ? (['settings'] as const) : []),
  ];
  const initial = search.tab ? FROM_SEARCH[search.tab] : undefined;
  const [tab, setTab] = useState<ProjectTab | null>(initial?.tab ?? null);
  const [casesSub, setCasesSub] = useState<CasesSub>(initial?.cases ?? 'list');
  const [reviewSub, setReviewSub] = useState<ReviewSub>(initial?.review ?? 'queue');
  const [distributionSub, setDistributionSub] = useState<DistributionSub>(
    initial?.distribution ?? 'web',
  );
  const navigate = useNavigate();
  const [panel, setPanel] = useState<QPanel>(null);
  // The settings topic to open (the goals, from the overview; or `?topic=` in a link).
  const [settingsTopic, setSettingsTopic] = useState<string | undefined>(search.topic);
  // Who designs starts at the overview once a questionnaire is out (at the questionnaires
  // before); callers at their calls, other interviewers and clerks at their cases.
  const qList = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () => api<QuestionnaireRow[]>(`/projects/${projectId}/questionnaires`),
    enabled: canDesign && canDashboard,
  });
  const fielded = qList.data?.some((q) => q.publishedVersions > 0);
  const firstWork = tabs.find((x) => x !== 'overview') ?? null;
  // Not while the project is being read: its modes add or take away tabs (Calls), and a tab
  // chosen on the tabs of the moment jumped to another once they settled (My cases to Calls).
  // Offline the read waits ("paused") and the tabs come at once, My cases first.
  const start: ProjectTab | null =
    !project.data && project.fetchStatus === 'fetching'
      ? null
      : canDesign
        ? tabs.includes('overview')
          ? fielded === undefined && !qList.isError
            ? null
            : fielded
              ? 'overview'
              : firstWork
          : firstWork
        : tabs.includes('calls')
          ? 'calls'
          : tabs.includes('cases')
            ? 'cases'
            : (tabs[0] ?? null);
  const current = tab && tabs.includes(tab) ? tab : start;
  // Each is undefined when the person may see none of its sections (its tab is not shown then).
  const cases = casesSubs.includes(casesSub) ? casesSub : casesSubs.at(-1);
  const review = reviewSubs.includes(reviewSub) ? reviewSub : reviewSubs[0];
  const distribution = distributionSubs.includes(distributionSub)
    ? distributionSub
    : distributionSubs[0];
  // The place in the page is kept in the address (?tab=…), so Back and reload return to it.
  const place =
    current === 'cases'
      ? cases === 'list'
        ? 'cases'
        : cases
      : current === 'review'
        ? review === 'queue'
          ? 'review'
          : review
        : current === 'distribution'
          ? distribution
          : current === 'questionnaires' && panel
            ? panel.kind
            : current;
  // The tabs this page wrote to the address and has not seen come back yet.
  const written = useRef(new Set<string>());
  useEffect(() => {
    if (!place || place === search.tab) return;
    written.current.add(place);
    void navigate({
      to: '/projects/$projectId',
      params: { projectId },
      // An open case belongs to the case list; a settings topic to the settings.
      search: ({ case: open, topic, ...s }: Record<string, unknown>) => ({
        ...s,
        ...(place === 'cases' && typeof open === 'string' ? { case: open } : {}),
        ...(place === 'settings' && typeof topic === 'string' ? { topic } : {}),
        tab: place,
      }),
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the tab only when it changes
  }, [place]);
  // A link within the page (from Metrics to the review queue, to a settings topic) changes the
  // address: the tab follows it, not only when the page opens.
  useEffect(() => {
    // The page's own change coming back (perhaps after a quicker second click): not a link.
    if (search.tab && written.current.has(search.tab)) {
      written.current.clear();
      return;
    }
    const to = search.tab ? FROM_SEARCH[search.tab] : undefined;
    if (!to || search.tab === place) return;
    setTab(to.tab);
    if (to.cases) setCasesSub(to.cases);
    if (to.review) setReviewSub(to.review);
    if (to.distribution) setDistributionSub(to.distribution);
    if (search.topic) setSettingsTopic(search.topic);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the address only when it changes
  }, [search.tab, search.topic]);
  const openDistribution = (qid: string, sub: DistributionSub) => {
    setDistributionSub(sub);
    setTab('distribution');
    void navigate({
      to: '/projects/$projectId',
      params: { projectId },
      search: (s: Record<string, unknown>) => ({ ...s, q: qid, tab: sub }),
      // Like the other tabs, kept in place of the address (the page does not read it back).
      replace: true,
    });
  };
  const tabLabel = (x: ProjectTab) =>
    x === 'cases' && !canCasesAll
      ? t('cases.list.mine')
      : x === 'review'
        ? reviewSubs.length > 1
          ? t('cases.tabs.supervision')
          : reviewSubs[0] === 'coding'
            ? t('review.coding.tab')
            : t(`cases.tabs.${reviewSubs[0] === 'queue' ? 'review' : 'metrics'}`)
        : x === 'distribution' && distributionSubs.length === 1 && distributionSubs[0]
          ? t(`cases.tabs.${distributionSubs[0]}`)
          : t(`cases.tabs.${x}`);

  return (
    <div className="flex flex-col gap-6">
      {/* The breadcrumb is the title, on the top row beside the account. */}
      <PageHeader
        parents={[
          <Link key="projects" to="/projects" className="hover:underline">
            {t('designer.projects')}
          </Link>,
        ]}
        icon={
          project.data ? (
            <ProjectLogo project={project.data} className="h-7 w-auto max-w-[6rem]" />
          ) : null
        }
        title={
          project.data ? (
            <Link
              to="/projects/$projectId"
              params={{ projectId }}
              className="hover:underline"
              // A long name is cut short ("…"), whole on hover.
              title={project.data.name}
              onClick={() => {
                setTab(null);
                setPanel(null);
              }}
            >
              {project.data.name}
            </Link>
          ) : (
            '…'
          )
        }
        current={current ? tabLabel(current) : undefined}
        actions={canDevice && !deviceInTabs ? <DeviceStatusLink projectId={projectId} /> : null}
        phoneActions={canDevice ? <DeviceStatusLink projectId={projectId} icon /> : null}
      />
      {/* The project cannot be opened (closed for field roles, or not theirs): said in words,
          with the way back, rather than an empty page. */}
      {project.error ? (
        <div
          role="alert"
          className="flex max-w-prose flex-col gap-2 rounded-md border-l-4 border-amber-400 bg-amber-50 px-3 py-2"
          data-testid="project-unavailable"
        >
          <p>
            {project.error instanceof ApiError && project.error.code === 'PROJECT_CLOSED'
              ? t('designer.projectClosed')
              : localiseError(t, project.error)}
          </p>
          <Link to="/projects" className="touch-link self-start font-semibold underline">
            {t('designer.backToProjects')}
          </Link>
        </div>
      ) : null}
      {/* The project's state on every tab; a draft's setup steps left, or that fieldwork still
          has to be opened (ADR 0003). */}
      {project.data ? <ProjectStateBar project={project.data} manage={canSettings} /> : null}
      {project.data && canSettings ? (
        <SetupBanner projectId={projectId} status={project.data.status} />
      ) : null}
      {current ? (
        <Tabs.Root
          value={current}
          onValueChange={(v) => {
            setTab(v as ProjectTab);
            if (v !== 'questionnaires') setPanel(null);
          }}
          className="flex flex-col gap-4"
        >
          {/* One line: People and the settings (and what does not fit) under "More"; the
              device's state at its right end, out of the breadcrumb's line. */}
          <OverflowTabList
            label={t('cases.tabs.label')}
            value={current}
            end={canDevice && deviceInTabs ? <DeviceStatusLink projectId={projectId} /> : undefined}
            onSelect={(v) => {
              setTab(v as ProjectTab);
              if (v !== 'questionnaires') setPanel(null);
            }}
            items={tabs.map((x) => ({
              value: x,
              label: tabLabel(x),
              rarely: x === 'people' || x === 'settings',
              // The Cases tab always opens on the case list; the questionnaires on their list.
              onClick: () => {
                if (x === 'cases') setCasesSub('list');
                if (x === 'questionnaires') setPanel(null);
              },
            }))}
          />
          <Tabs.Content value="overview">
            {current === 'overview' ? (
              <ProjectOverview
                projectId={projectId}
                status={project.data?.status}
                goals={canMetrics}
                onGoals={
                  canGoals || canSettings
                    ? () => {
                        setSettingsTopic('fieldwork');
                        setTab('settings');
                      }
                    : undefined
                }
              />
            ) : null}
          </Tabs.Content>
          <Tabs.Content value="cases">
            {cases ? <ProjectCases projectId={projectId} sub={cases} onSub={setCasesSub} /> : null}
          </Tabs.Content>
          <Tabs.Content value="questionnaires">
            <QuestionnairesSection
              projectId={projectId}
              project={project.data}
              canWeb={canWeb}
              canPaper={canPaper}
              panel={panel}
              onPanel={setPanel}
              onDistribution={openDistribution}
            />
          </Tabs.Content>
          <Tabs.Content value="calls">
            <CallsTab projectId={projectId} notice={search.notice} call={search.call} />
          </Tabs.Content>
          <Tabs.Content value="distribution">
            {distribution ? (
              <ProjectDistribution
                projectId={projectId}
                subs={distributionSubs}
                sub={distribution}
                onSub={setDistributionSub}
                notice={search.notice}
                drafts={canDesign}
              />
            ) : null}
          </Tabs.Content>
          <Tabs.Content value="review">
            <Tabs.Root
              value={review}
              onValueChange={(v) => setReviewSub(v as ReviewSub)}
              className="flex flex-col gap-4"
            >
              {review && reviewSubs.length > 1 ? (
                <div className="flex min-w-0">
                  <OverflowTabList
                    sub
                    label={t('cases.tabs.supervisionSections')}
                    value={review}
                    onSelect={(v) => setReviewSub(v as ReviewSub)}
                    items={reviewSubs.map((x) =>
                      x === 'coding'
                        ? {
                            value: x,
                            label: t('review.coding.tab'),
                            // The texts still to code, also in its entry of "More".
                            menuLabel: codingPending
                              ? `${t('review.coding.tab')} · ${codingPending}`
                              : undefined,
                            badge: codingPending ? (
                              <span className="tabular-nums">
                                {' · '}
                                {codingPending}
                              </span>
                            ) : null,
                          }
                        : { value: x, label: t(`cases.tabs.${x}`) },
                    )}
                  />
                </div>
              ) : null}
              <Tabs.Content value="coding">
                {review === 'coding' ? <CodingTab projectId={projectId} /> : null}
              </Tabs.Content>
              <Tabs.Content value="queue">
                <ReviewTab projectId={projectId} />
              </Tabs.Content>
              <Tabs.Content value="metrics">
                <MetricsTab projectId={projectId} />
              </Tabs.Content>
            </Tabs.Root>
          </Tabs.Content>
          <Tabs.Content value="results">
            <ResultsTab projectId={projectId} />
          </Tabs.Content>
          <Tabs.Content value="exports">
            <ExportsTab projectId={projectId} />
          </Tabs.Content>
          <Tabs.Content value="people">
            <ProjectPeople projectId={projectId} />
          </Tabs.Content>
          <Tabs.Content value="settings">
            {project.data ? <SettingsTab project={project.data} topic={settingsTopic} /> : null}
          </Tabs.Content>
        </Tabs.Root>
      ) : null}
    </div>
  );
}

/**
 * The project's overview, where a manager starts the day: the live progress against the
 * target with its quotas and fieldwork, and how the goals stand.
 */
function ProjectOverview({
  projectId,
  status,
  goals,
  onGoals,
}: {
  projectId: string;
  /** The project's status: the dashboard measures only open fieldwork against its pace. */
  status?: string;
  /** Whether the goals can be read (metrics). */
  goals: boolean;
  onGoals?: () => void;
}) {
  const { t } = useTranslation();
  // Who follows the team sees the goals on the dashboard (its goals card); the others, theirs.
  const teamGoals = useCan('metrics.team', projectId);
  return (
    <div className="flex flex-col gap-6" data-testid="project-overview">
      <RetentionNotice projectId={projectId} />
      <DashboardTab projectId={projectId} status={status} onGoals={goals ? onGoals : undefined} />
      {goals && !teamGoals ? (
        <div className="flex flex-col gap-2">
          <GoalsSection projectId={projectId} />
          {onGoals ? (
            <p>
              <button
                type="button"
                className="text-sm font-medium text-indigo-ink-700 hover:underline"
                onClick={onGoals}
              >
                {t('cases.overview.setGoals')}
              </button>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Web surveys and paper forms of every questionnaire, out of the questionnaire's editor: a
 * choice of questionnaire (kept in `?q=`), then its channels.
 */
function ProjectDistribution({
  projectId,
  subs,
  sub,
  onSub,
  notice,
  drafts,
}: {
  projectId: string;
  subs: DistributionSub[];
  sub: DistributionSub;
  onSub(s: DistributionSub): void;
  notice?: string;
  /** Also questionnaires not published yet (who designs them). */
  drafts: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const search = useSearch({ from: '/app/projects/$projectId' });
  const list = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () => api<QuestionnaireRow[]>(`/projects/${projectId}/questionnaires`),
  });
  const mode = { web: 'CAWI', paper: 'PAPI' } as const;
  const qs = (list.data ?? []).filter(
    (q) =>
      // The one asked for (from its actions) is always there.
      (q.id === search.q || ((drafts || q.publishedVersions > 0) && q.state !== 'completed')) &&
      subs.some((s) => q.modes.includes(mode[s])),
  );
  const current = qs.find((q) => q.id === search.q) ?? qs[0];
  const here = subs.filter((s) => current?.modes.includes(mode[s]));
  const active = here.includes(sub) ? sub : here[0];
  if (list.isPending) return <p aria-busy="true">…</p>;
  if (!current || !active)
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-slate-600">{t('cases.distribution.none')}</p>
        {/* Scans and double-entry differences do not wait for a questionnaire. */}
        {subs.includes('paper') ? <PaperTab projectId={projectId} notice={notice} /> : null}
      </div>
    );
  return (
    <div className="flex flex-col gap-4">
      {qs.length > 1 ? (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium text-slate-600">{t('cases.tabs.questionnaire')}</span>
          <select
            className={`${inputCls} w-auto`}
            value={current.id}
            onChange={(e) =>
              void navigate({
                to: '.',
                search: (s: Record<string, unknown>) => ({
                  ...s,
                  q: e.target.value,
                  case: undefined,
                }),
                replace: true,
              })
            }
          >
            {qs.map((q) => (
              <option key={q.id} value={q.id}>
                {q.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <Tabs.Root
        value={active}
        onValueChange={(v) => onSub(v as DistributionSub)}
        className="flex flex-col gap-4"
      >
        {here.length > 1 ? (
          <div className="flex min-w-0">
            <OverflowTabList
              sub
              label={t('cases.tabs.distributionSections')}
              value={active}
              onSelect={(v) => onSub(v as DistributionSub)}
              items={here.map((x) => ({ value: x, label: t(`cases.tabs.${x}`) }))}
            />
          </div>
        ) : null}
        {/* Keyed by questionnaire, so each one's forms start from its own data. */}
        <Tabs.Content value="web">
          <CawiTab key={current.id} projectId={projectId} questionnaireId={current.id} />
        </Tabs.Content>
        <Tabs.Content value="paper">
          <PaperTab
            key={current.id}
            projectId={projectId}
            questionnaireId={current.id}
            notice={notice}
          />
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

/** What closing a questionnaire's fieldwork does to its cases (`GET …/closing`). */
interface Closing {
  /** Pending cases that close now. */
  closable: number;
  /** Open cases left open: on a device or being interviewed. */
  keptOpen: number;
  /** Cases an earlier closing closed and are still closed. */
  closedCases: number;
}

const useClosing = (projectId: string, qid: string) =>
  useQuery({
    queryKey: ['questionnaire-closing', projectId, qid],
    queryFn: () => api<Closing>(`/projects/${projectId}/questionnaires/${qid}/closing`),
  });

/**
 * Reopening a questionnaire's fieldwork: the cases its closing closed stay closed unless they
 * are asked back too (to whoever held them); said before, with how many.
 */
function ReopenDialog({
  projectId,
  q,
  pending,
  onClose,
  onConfirm,
}: {
  projectId: string;
  q: QuestionnaireRow;
  pending: boolean;
  onClose(): void;
  onConfirm(reopenCases: boolean): void;
}) {
  const { t } = useTranslation();
  const closing = useClosing(projectId, q.id);
  const closed = closing.data?.closedCases ?? 0;
  const [withCases, setWithCases] = useState(true);
  return (
    <Dialog
      title={t('designer.qActions.reopenTitle', { name: q.name })}
      onClose={onClose}
      stackFooter
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            disabled={pending || closing.isPending}
            onClick={() => onConfirm(closed > 0 && withCases)}
          >
            {t('common.reopen')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm" data-testid="reopen-questionnaire">
        <p className="text-slate-700">{t('designer.qActions.reopenHelp')}</p>
        <QueryState query={closing}>
          {closed > 0 ? (
            <CheckField
              label={t('designer.qActions.reopenCases', { count: closed })}
              checked={withCases}
              onChange={setWithCases}
              hint={t('designer.qActions.reopenCasesHint', { count: closed })}
            />
          ) : (
            <p className="text-slate-600">{t('designer.qActions.reopenNoCases')}</p>
          )}
        </QueryState>
      </div>
    </Dialog>
  );
}

/** Completing a questionnaire: what closes, and where its web links continue. */
function CompleteDialog({
  projectId,
  q,
  others,
  pending,
  onClose,
  onConfirm,
}: {
  projectId: string;
  q: QuestionnaireRow;
  others: QuestionnaireRow[];
  pending: boolean;
  onClose(): void;
  onConfirm(successorId: string | null): void;
}) {
  const { t } = useTranslation();
  const [successor, setSuccessor] = useState('');
  const formId = useId();
  const closing = useClosing(projectId, q.id);
  return (
    <Dialog
      title={t('designer.qActions.completeTitle', { name: q.name })}
      onClose={onClose}
      stackFooter
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={pending}>
            {t('designer.qActions.completeConfirm')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(successor || null);
        }}
      >
        <p className="text-slate-700">{t('designer.qActions.completeHelp')}</p>
        {/* How many cases close, and that reopening does not bring them back by itself. */}
        <QueryState query={closing}>
          {closing.data ? (
            <div className="flex flex-col gap-1" data-testid="complete-cases">
              <p className="font-medium">
                {t('designer.qActions.completeCases', { count: closing.data.closable })}
              </p>
              {closing.data.keptOpen ? (
                <p className="text-slate-700">
                  {t('designer.qActions.completeKeptOpen', { count: closing.data.keptOpen })}
                </p>
              ) : null}
              {closing.data.closable ? (
                <p className="text-slate-700">{t('designer.qActions.completeReopen')}</p>
              ) : null}
            </div>
          ) : null}
        </QueryState>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('designer.qActions.successor')}</span>
          <select
            className={inputCls}
            value={successor}
            onChange={(e) => setSuccessor(e.target.value)}
            aria-describedby="successor-help"
          >
            <option value="">{t('designer.qActions.noSuccessor')}</option>
            {others
              // Any questionnaire with a version in use: its latest one may be retired.
              .filter((o) => o.publishedVersions > 0)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
          </select>
          <span id="successor-help" className="text-xs text-slate-600">
            {t('designer.qActions.successorHelp')}
          </span>
        </label>
      </form>
    </Dialog>
  );
}
