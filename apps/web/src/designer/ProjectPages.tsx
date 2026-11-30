import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { SAMPLES } from '@wansurvey/fixtures';
import { MODES, type Mode, type ProjectSettings } from '@wansurvey/schema';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectLogo } from '../routes/ProjectLogo.js';
import { OverflowTabList } from '../routes/tabs.js';
import { PageHeader } from '../routes/PageHeader.js';
import { api, ApiError } from '../api.js';
import { localiseError } from '../i18n-messages.js';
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
import { CawiTab } from '../cawi/CawiTab.js';
import { ExportsTab } from '../analysis/ExportsTab.js';
import { MetricsTab } from '../analysis/MetricsTab.js';
import { ResultsTab } from '../analysis/ResultsTab.js';
import { inputCls } from './fields.js';
import { Dialog } from './Dialog.js';
import { below, Menu, type MenuEntry } from './Menu.js';
import { useCan } from './hooks.js';
import { dateTime, locale } from '../format.js';
import { DeviceStatusLink } from '../device/status.js';
import { useMedia } from '../routes/SideDrawer.js';

export interface Project {
  id: string;
  name: string;
  code: string;
  status: string;
  languages: string[];
  modesEnabled: string[];
  settings: ProjectSettings;
  /** IANA time zone of the project (its dates and deadlines). */
  timezone?: string;
  /** When the logo last changed; null: no logo. */
  logoUpdatedAt?: string | null;
}

interface QuestionnaireRow {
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
                    className="font-medium text-indigo-ink-700 hover:underline"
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
const codeFrom = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => (/^\d+$/.test(w) ? w : w[0]!.toUpperCase()))
    .join('')
    .slice(0, 32);

/** A new project: name, code, the modes it uses and its time zone; it opens at once. */
function NewProjectForm({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const [modes, setModes] = useState<Mode[]>([...MODES]);
  // The organisation's defaults of new projects (Administration > Organisation); the browser's
  // zone only when the organisation has none. What is shown is what is sent.
  const me = useMe();
  const tenant = useQuery({
    queryKey: ['tenant', me.data?.tenantId],
    queryFn: () =>
      api<{ settings: { defaultLanguage?: string; defaultTimezone?: string } }>('/tenant'),
    enabled: !!me.data,
  });
  // Until they arrive (if they can: without the user, the browser's zone is all there is).
  const waiting = tenant.isPending && !me.isError;
  const defaults = tenant.data?.settings;
  const zone =
    defaults?.defaultTimezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const language = defaults?.defaultLanguage ?? 'es';
  const create = useMutation({
    mutationFn: () =>
      api<Project>('/projects', {
        method: 'POST',
        body: { name, code, modesEnabled: modes, timezone: zone, languages: [language] },
      }),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await navigate({ to: '/projects/$projectId', params: { projectId: p.id } });
    },
  });
  const codeOk = /^[A-Za-z0-9_-]{1,32}$/.test(code);
  const formId = 'new-project-form';
  return (
    <Drawer
      title={t('designer.newProject.title')}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('designer.newProject.cancel')}
          </Button>
          <Button
            type="submit"
            form={formId}
            busy={create.isPending}
            disabled={waiting || !name.trim() || !codeOk || !modes.length}
          >
            {t('designer.newProject.create')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        aria-label={t('designer.newProject.title')}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && codeOk && modes.length && !create.isPending) create.mutate();
        }}
      >
        <div className="grid gap-4">
          <Field
            id="new-project-name"
            label={t('designer.newProject.name')}
            value={name}
            required
            maxLength={200}
            autoFocus
            onChange={(e) => {
              setName(e.target.value);
              if (!codeTouched) setCode(codeFrom(e.target.value));
            }}
          />
          <Field
            id="new-project-code"
            label={t('designer.newProject.code')}
            value={code}
            required
            maxLength={32}
            pattern="[A-Za-z0-9_\-]{1,32}"
            aria-describedby="new-project-code-help"
            onChange={(e) => {
              setCode(e.target.value);
              setCodeTouched(true);
            }}
          />
        </div>
        <p id="new-project-code-help" className="-mt-2 text-sm text-slate-600">
          {t('designer.newProject.codeHelp')}
        </p>
        <fieldset className="flex flex-wrap gap-4">
          <legend className="mb-1 text-sm font-medium text-slate-700">
            {t('designer.newProject.modes')}
          </legend>
          {MODES.map((m) => (
            <label key={m} className="flex items-center gap-2 text-sm">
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
              {t(`designer.modeNames.${m}`, { defaultValue: m })}
            </label>
          ))}
        </fieldset>
        {!waiting && (
          <p className="text-sm text-slate-600">{t('designer.newProject.zone', { zone })}</p>
        )}
        {create.isError && (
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

type QPanel = {
  kind: 'feedbackDesign' | 'feedbackLinks' | 'feedbackResults';
  name: string;
  point: FeedbackPoint;
} | null;

/** What a new item of the questionnaire list is: a questionnaire, or quick feedback (F1). */
type NewFormat = 'questionnaire' | 'feedback';

function QuestionnairesSection({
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
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canEdit = useCan('questionnaires.edit', projectId);
  const canPublish = useCan('questionnaires.publish', projectId);
  const [completing, setCompleting] = useState<QuestionnaireRow | null>(null);
  const [status, setStatus] = useState('');
  const [menuFor, setMenuFor] = useState<{
    q: QuestionnaireRow;
    at: { x: number; y: number };
  } | null>(null);
  // A questionnaire's web survey and paper forms are fieldwork: the project's Distribution tab.
  const openDistribution = onDistribution;
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api<{ name: string }>(`/projects/${projectId}/questionnaires/${id}`, {
        method: 'PATCH',
        body: { name },
      }),
    onSuccess: async (r) => {
      setStatus(t('designer.qActions.renamed', { name: r.name }));
      await qc.invalidateQueries({ queryKey: ['questionnaires', projectId] });
    },
    onError: (e) => setStatus(localiseError(t, e)),
  });
  const changeState = useMutation({
    mutationFn: (v: {
      q: QuestionnaireRow;
      state: QuestionnaireRow['state'];
      successorId?: string | null;
    }) =>
      api<{ casesClosed: number }>(`/projects/${projectId}/questionnaires/${v.q.id}/state`, {
        method: 'POST',
        body: { state: v.state, successorId: v.successorId ?? null },
      }),
    onSuccess: async (r, v) => {
      setCompleting(null);
      setStatus(
        v.state === 'disabled'
          ? t('designer.qActions.disabled', { name: v.q.name })
          : v.state === 'completed'
            ? t('designer.qActions.completed', { name: v.q.name, count: r.casesClosed })
            : v.q.state === 'completed'
              ? t('designer.qActions.reopened', { name: v.q.name })
              : t('designer.qActions.enabled', { name: v.q.name }),
      );
      await qc.invalidateQueries({ queryKey: ['questionnaires', projectId] });
      await qc.invalidateQueries({ queryKey: ['cases', projectId] });
    },
    onError: (e) => setStatus(localiseError(t, e)),
  });
  const remove = useMutation({
    mutationFn: (q: QuestionnaireRow) =>
      api(`/projects/${projectId}/questionnaires/${q.id}`, { method: 'DELETE' }),
    onSuccess: async (_r, q) => {
      setStatus(t('designer.qActions.deleted', { name: q.name }));
      await qc.invalidateQueries({ queryKey: ['questionnaires', projectId] });
    },
    onError: (e) =>
      setStatus(
        e instanceof ApiError && e.code === 'IN_USE'
          ? t('designer.qActions.inUse')
          : localiseError(t, e),
      ),
  });
  const feedback = useFeedbackPoints(projectId, canWeb);
  const [fbMenu, setFbMenu] = useState<{
    p: FeedbackPoint;
    at: { x: number; y: number };
  } | null>(null);
  const fbPatch = useMutation({
    mutationFn: ({ p, body }: { p: FeedbackPoint; body: { name?: string; active?: boolean } }) =>
      api<FeedbackPoint>(`/projects/${projectId}/feedback/${p.id}`, { method: 'PATCH', body }),
    onSuccess: async (r, { body }) => {
      setStatus(
        body.name
          ? t('designer.qActions.renamed', { name: r.name })
          : r.active
            ? t('feedback.switchedOn', { name: r.name })
            : t('feedback.switchedOff', { name: r.name }),
      );
      await qc.invalidateQueries({ queryKey: ['feedback', projectId] });
    },
    onError: (e) => setStatus(localiseError(t, e)),
  });
  const fbRemove = useMutation({
    mutationFn: (p: FeedbackPoint) =>
      api(`/projects/${projectId}/feedback/${p.id}`, { method: 'DELETE' }),
    onSuccess: async (_r, p) => {
      setStatus(t('designer.qActions.deleted', { name: p.name }));
      await qc.invalidateQueries({ queryKey: ['feedback', projectId] });
    },
    onError: (e) =>
      setStatus(
        e instanceof ApiError && e.code === 'IN_USE' ? t('feedback.inUse') : localiseError(t, e),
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
      onSelect: () => {
        if (window.confirm(t('designer.qActions.confirmDelete', { name: p.name })))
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
                onSelect: () => {
                  if (window.confirm(t('designer.qActions.confirmDisable', { name: q.name })))
                    changeState.mutate({ q, state: 'disabled' });
                },
              }
            : {
                type: 'item' as const,
                id: q.state === 'completed' ? 'reopen' : 'enable',
                label:
                  q.state === 'completed'
                    ? t('designer.qActions.reopen')
                    : t('designer.qActions.enable'),
                onSelect: () => changeState.mutate({ q, state: 'active' }),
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
            onSelect: () => {
              if (window.confirm(t('designer.qActions.confirmDelete', { name: q.name })))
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
  const [sample, setSample] = useState(SAMPLES[0]!.id);
  const [json, setJson] = useState<{ name: string; definition: unknown } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The modes the questionnaire is fielded in, chosen now (Q1) among the project's. A mixed
  // design is a decision: nothing is ticked unless the project has a single mode.
  const project = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api<Project>(`/projects/${projectId}`),
  });
  const offered: readonly Mode[] = project.data?.modesEnabled.length
    ? MODES.filter((m) => project.data!.modesEnabled.includes(m))
    : MODES;
  const [modes, setModes] = useState<Mode[] | null>(null);
  const chosen = modes ?? (offered.length === 1 ? [...offered] : []);

  const [format, setFormat] = useState<NewFormat>('questionnaire');
  const [draft, setDraft] = useState<FeedbackDraft>({
    question: '',
    faces: 3,
    askComment: true,
  });
  const createFeedback = useMutation({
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
    onError: (e) => setError(localiseError(t, e)),
  });
  const create = useMutation({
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
    onError: (e) => setError(localiseError(t, e)),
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
        ) : panel.kind === 'feedbackResults' ? (
          <Card>
            <FeedbackResults projectId={projectId} point={panel.point} />
          </Card>
        ) : null}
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
        {list.data?.length || feedback.data?.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="questionnaires">
              <thead>
                <tr className="text-left align-bottom text-xs text-slate-600 [&>th]:pr-4">
                  <th scope="col" className="py-1">
                    {t('designer.name')}
                  </th>
                  <th scope="col">{t('designer.modes')}</th>
                  <th scope="col">{t('designer.latestVersion')}</th>
                  <th scope="col">{t('designer.statusCol')}</th>
                  <th scope="col">{t('designer.lastEdited')}</th>
                  <th scope="col">
                    <span className="sr-only">{t('designer.qActions.label')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(list.data ?? []).map((q) => (
                  <tr key={q.id} className="whitespace-nowrap [&>td]:pr-4">
                    <td className="py-2">
                      <Link
                        to="/projects/$projectId/questionnaires/$qid"
                        params={{ projectId, qid: q.id }}
                        title={q.name}
                        className="block max-w-[14rem] truncate font-medium text-indigo-ink-700 hover:underline"
                      >
                        {q.name}
                      </Link>
                    </td>
                    <td>
                      <ModeChips modes={q.modes} />
                    </td>
                    <td className="font-mono">
                      {q.latestVersion ? `v${q.latestVersion.version}` : '—'}
                    </td>
                    <td data-testid="q-state" className="min-w-[12rem] whitespace-normal">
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
                        {q.latestVersion
                          ? t(`designer.versions.${q.latestVersion.status}`)
                          : t('designer.unpublished')}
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
                    </td>
                    <td>{dateTime(q.updatedAt)}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className={rowMenuBtn}
                        aria-haspopup="menu"
                        aria-expanded={menuFor?.q.id === q.id}
                        aria-label={t('designer.qActions.menu', { name: q.name })}
                        title={t('designer.qActions.menu', { name: q.name })}
                        onClick={(e) => setMenuFor({ q, at: below(e.currentTarget) })}
                        data-testid="q-actions"
                      >
                        <span aria-hidden="true">⋯</span>
                      </button>
                    </td>
                  </tr>
                ))}
                {(feedback.data ?? []).map((p) => {
                  const total = Object.values(p.counts).reduce((a, b) => a + b, 0);
                  return (
                    <tr key={p.id} data-feedback={p.name} className="whitespace-nowrap [&>td]:pr-4">
                      <td className="py-2">
                        <button
                          type="button"
                          title={p.name}
                          className="block max-w-[14rem] truncate text-left font-medium text-indigo-ink-700 hover:underline"
                          onClick={() =>
                            onPanel({ kind: 'feedbackDesign', name: p.name, point: p })
                          }
                        >
                          {p.name}
                        </button>
                      </td>
                      <td>
                        <ModeChips modes={['LIKERT']} />
                      </td>
                      <td className="font-mono">v{p.version}</td>
                      <td className="min-w-[12rem] whitespace-normal">
                        {p.active ? t('feedback.active') : t('feedback.inactive')} ·{' '}
                        {t('feedback.answers', { count: total })}
                        {total ? ` · ${t('feedback.satisfied', { pct: pct(satisfied(p)) })}` : ''}
                      </td>
                      <td>{dateTime(p.updatedAt ?? p.createdAt ?? '')}</td>
                      <td className="text-right">
                        <button
                          type="button"
                          className={rowMenuBtn}
                          aria-haspopup="menu"
                          aria-expanded={fbMenu?.p.id === p.id}
                          aria-label={t('designer.qActions.menu', { name: p.name })}
                          title={t('designer.qActions.menu', { name: p.name })}
                          onClick={(e) => setFbMenu({ p, at: below(e.currentTarget) })}
                        >
                          <span aria-hidden="true">⋯</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-slate-600">{list.isLoading ? '…' : t('designer.noQuestionnaires')}</p>
        )}
        {completing ? (
          <CompleteDialog
            q={completing}
            others={(list.data ?? []).filter((x) => x.id !== completing.id && x.state === 'active')}
            pending={changeState.isPending}
            onClose={() => setCompleting(null)}
            onConfirm={(successorId) =>
              changeState.mutate({ q: completing, state: 'completed', successorId })
            }
          />
        ) : null}
        {menuFor ? (
          <Menu
            label={t('designer.qActions.menu', { name: menuFor.q.name })}
            entries={actionsFor(menuFor.q)}
            at={menuFor.at}
            onClose={() => setMenuFor(null)}
          />
        ) : null}
        {fbMenu ? (
          <Menu
            label={t('designer.qActions.menu', { name: fbMenu.p.name })}
            entries={feedbackActions(fbMenu.p)}
            at={fbMenu.at}
            onClose={() => setFbMenu(null)}
          />
        ) : null}
      </Card>
      {canEdit && creating ? (
        <Drawer
          wide
          title={t('designer.create.title')}
          onClose={() => {
            // Closed without creating: the next one starts from a blank form.
            setCreating(false);
            setName('');
            setKind('blank');
            setJson(null);
            setModes(null);
            setFormat('questionnaire');
            setDraft({ question: '', faces: 3, askComment: true });
          }}
          footer={
            <Button
              type="submit"
              form="new-q-form"
              disabled={create.isPending || createFeedback.isPending}
            >
              {format === 'feedback' ? t('feedback.add') : t('designer.create.submit')}
            </Button>
          }
        >
          <form
            id="new-q-form"
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              if (!name.trim()) return setError(t('designer.create.nameRequired'));
              if (format === 'feedback') return createFeedback.mutate();
              if (kind === 'json' && !json) return setError(t('designer.create.fileRequired'));
              if (!chosen.length) return setError(t('designer.create.modesRequired'));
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
                        <span className="font-semibold">{m}</span>
                        <span className="text-slate-600">{t(`designer.modeNames.${m}`)}</span>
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
                        setError(t('preview.invalidJson', { error: (err as Error).message }));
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

/** The row's "⋯" (its actions menu). */
const rowMenuBtn =
  'inline-flex size-8 items-center justify-center rounded-md border border-slate-300 bg-white text-base leading-none hover:bg-slate-50';

/** The modes of a questionnaire on one line, with their names for screen readers. */
export function ModeChips({ modes }: { modes: readonly string[] }) {
  const { t } = useTranslation();
  return (
    <span
      className="inline-block whitespace-nowrap rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-ink-800"
      title={modes.map((m) => t(`designer.modeNames.${m}`)).join(' · ')}
      data-testid="mode-chips"
    >
      {modes.map((m, i) => (
        <span key={m}>
          {i ? <span aria-hidden="true"> · </span> : null}
          {m}
          <span className="sr-only"> ({t(`designer.modeNames.${m}`)})</span>
        </span>
      ))}
    </span>
  );
}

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
  const { projectId } = useParams({ strict: false }) as { projectId: string };
  const search = useSearch({ strict: false }) as {
    tab?: string;
    notice?: string;
    call?: string;
    q?: string;
    topic?: string;
  };
  const { t } = useTranslation();
  const project = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api<Project>(`/projects/${projectId}`),
  });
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
  const canCall =
    useCan('interviews.conduct', projectId) &&
    (!project.data?.modesEnabled.length || project.data.modesEnabled.includes('CATI'));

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
  const start: ProjectTab | null = canDesign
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
  const cases = casesSubs.includes(casesSub) ? casesSub : casesSubs.at(-1)!;
  const review = reviewSubs.includes(reviewSub) ? reviewSub : reviewSubs[0]!;
  const distribution = distributionSubs.includes(distributionSub)
    ? distributionSub
    : distributionSubs[0]!;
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
        : x === 'distribution' && distributionSubs.length === 1
          ? t(`cases.tabs.${distributionSubs[0]!}`)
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
            <ProjectCases projectId={projectId} sub={cases} onSub={setCasesSub} />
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
            <ProjectDistribution
              projectId={projectId}
              subs={distributionSubs}
              sub={distribution}
              onSub={setDistributionSub}
              notice={search.notice}
              drafts={canDesign}
            />
          </Tabs.Content>
          <Tabs.Content value="review">
            <Tabs.Root
              value={review}
              onValueChange={(v) => setReviewSub(v as ReviewSub)}
              className="flex flex-col gap-4"
            >
              {reviewSubs.length > 1 ? (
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
  goals,
  onGoals,
}: {
  projectId: string;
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
      <DashboardTab projectId={projectId} onGoals={goals ? onGoals : undefined} />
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
  const search = useSearch({ strict: false }) as { q?: string };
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

/** Completing a questionnaire: what closes, and where its web links continue. */
function CompleteDialog({
  q,
  others,
  pending,
  onClose,
  onConfirm,
}: {
  q: QuestionnaireRow;
  others: QuestionnaireRow[];
  pending: boolean;
  onClose(): void;
  onConfirm(successorId: string | null): void;
}) {
  const { t } = useTranslation();
  const [successor, setSuccessor] = useState('');
  return (
    <Dialog title={t('designer.qActions.completeTitle', { name: q.name })} onClose={onClose}>
      <form
        className="flex flex-col gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(successor || null);
        }}
      >
        <p className="text-slate-700">{t('designer.qActions.completeHelp')}</p>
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
              .filter((o) => o.latestVersion?.status === 'published')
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
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('designer.qActions.cancel')}
          </Button>
          <Button type="submit" disabled={pending}>
            {t('designer.qActions.completeConfirm')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
