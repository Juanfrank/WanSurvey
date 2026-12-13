import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BreakingChange, Diagnostic, MappingProblem, ScenarioCheck } from '@wansurvey/logic';
import { Scenario } from '@wansurvey/schema';
import { api } from '../api.js';
import type { ScenarioStore } from '../preview/panels.js';
import { useProject, useSaveMutation } from '../queries.js';

export interface PublishCheckResult {
  ok: boolean;
  schemaIssues: { path: string; message: string }[];
  diagnostics: Diagnostic[];
  scenarios: {
    id: string;
    name: string;
    passed: boolean;
    checks: ScenarioCheck[];
  }[];
  breaking: BreakingChange[];
  mappingProblems: MappingProblem[];
  unchanged: boolean;
  /** The project asks for an information notice at the start and the draft has none. */
  noticeMissing?: boolean;
  /** Why: the project asks for it, or a sensitive question needs it. */
  noticeReason?: 'project' | 'sensitive' | null;
  /** The project sets a minimum age and the draft has no age screen. */
  ageScreenMissing?: boolean;
  previousVersion: number | null;
  draftRevision: number;
}

export interface VersionSummary {
  version: number;
  status: 'published' | 'retired';
  hash: string;
  hasMapping: boolean;
  publishedAt: string;
  publishedBy: string | null;
  retiredAt: string | null;
  /** Interviews started on it and not sent yet (in progress or returned): they end on it. */
  openInterviews?: number;
  /** Cases waiting on devices with it, not started there: they move on the device's next sync. */
  onDevices?: number;
}

const base = (projectId: string, qid: string) => `/projects/${projectId}/questionnaires/${qid}`;

export function useVersions(projectId: string, qid: string) {
  return useQuery({
    queryKey: ['versions', qid],
    queryFn: () => api<VersionSummary[]>(`${base(projectId, qid)}/versions`),
  });
}

/** The version new interviews get: the latest one published and not retired, or null. */
export const currentVersion = (versions: readonly VersionSummary[] | undefined) =>
  (versions ?? [])
    .filter((v) => v.status === 'published')
    .reduce<number | null>((a, v) => (a === null || v.version > a ? v.version : a), null);

/** Where a questionnaire stands in fieldwork, for the designer's header, versions and publishing. */
export interface Fieldwork {
  /** The project's status (draft, active, closed, archived); undefined while it loads. */
  projectStatus: string | undefined;
  /** The questionnaire's own state (active, disabled, completed); undefined while it loads. */
  questionnaireState: string | undefined;
  /** The version new interviews get; null before the first is published. */
  current: number | null;
  /** Interviews started and not sent yet, on any of its versions: each ends on its own. */
  inProgress: number;
  /** In the field now: the project is, the questionnaire takes new interviews, and it is out. */
  open: boolean;
}

export function useFieldwork(projectId: string, qid: string): Fieldwork {
  const project = useProject(projectId);
  const list = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () => api<{ id: string; state: string }[]>(`/projects/${projectId}/questionnaires`),
  });
  const versions = useVersions(projectId, qid);
  const current = currentVersion(versions.data);
  const questionnaireState = list.data?.find((x) => x.id === qid)?.state;
  const projectStatus = project.data?.status;
  return {
    projectStatus,
    questionnaireState,
    current,
    inProgress: (versions.data ?? []).reduce((a, v) => a + (v.openInterviews ?? 0), 0),
    open: projectStatus === 'active' && questionnaireState === 'active' && current !== null,
  };
}

export function useRetire(projectId: string, qid: string) {
  return useSaveMutation({
    mutationFn: (version: number) =>
      api(`${base(projectId, qid)}/versions/${version}/retire`, { method: 'POST' }),
    invalidate: [['versions', qid]],
  });
}

/** Scenarios saved on the server; publishing runs every one of them. */
export function useApiScenarios(projectId: string, qid: string): ScenarioStore {
  const qc = useQueryClient();
  const key = ['scenarios', qid];
  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      api<{ id: string; name: string; scenario: unknown }[]>(`${base(projectId, qid)}/scenarios`),
  });
  const rows = query.data ?? [];
  const list = rows.flatMap((r) => {
    const s = Scenario.safeParse(r.scenario);
    return s.success ? [s.data] : [];
  });
  return {
    list,
    async save(s) {
      await api(`${base(projectId, qid)}/scenarios`, { method: 'PUT', body: { scenario: s } });
      await qc.invalidateQueries({ queryKey: key });
    },
    async remove(s) {
      const row = rows.find((r) => r.name === s.name);
      if (!row) return;
      await api(`${base(projectId, qid)}/scenarios/${row.id}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: key });
    },
  };
}

export function download(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
