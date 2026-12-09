import type { Selectable } from 'kysely';
import { readJson } from '../db/mssql/json.js';
import type { MssqlSchema } from '../db/mssql/schema.js';

const low = (s: string) => s.toLowerCase();
const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());

export interface MismatchRow {
  id: string;
  tenantId: string;
  projectId: string;
  caseId: string;
  firstInterviewId: string;
  secondInterviewId: string;
  variable: string;
  firstValue: unknown;
  secondValue: unknown;
  status: string;
  resolvedValue: unknown;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

/**
 * The database side of paper interviewing (double entry) and scanned forms, whichever engine
 * runs (the pattern of `auth/auth-repo.ts`). A transaction here is also an `InterviewsTx`.
 */
export interface BatchView {
  id: string;
  tenantId: string;
  projectId: string;
  uploadedBy: string | null;
  fileName: string;
  pdf: Buffer | null;
  status: string;
  pages: number;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  startedAt: Date | null;
  attempts: number;
  /** The current claim of the worker reading it (see `jobs/claims.ts`); null: never taken. */
  claimToken: string | null;
}

export interface FormView {
  id: string;
  tenantId: string;
  projectId: string;
  batchId: string;
  caseId: string;
  questionnaireVersionId: string;
  lang: string;
  interviewId: string | null;
  status: string;
  pagesExpected: number;
  pagesFound: number[];
  issues: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export type Row<T extends keyof MssqlSchema> = Selectable<MssqlSchema[T]>;

export function toMismatch(r: Row<'entry_mismatches'>): MismatchRow {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    caseId: low(r.case_id),
    firstInterviewId: low(r.first_interview_id),
    secondInterviewId: low(r.second_interview_id),
    variable: r.variable,
    firstValue: readJson(r.first_value),
    secondValue: readJson(r.second_value),
    status: r.status,
    resolvedValue: readJson(r.resolved_value),
    resolvedBy: lowOrNull(r.resolved_by),
    resolvedAt: r.resolved_at,
    createdAt: r.created_at,
  };
}

export function toBatch(r: Row<'papi_scan_batches'>): BatchView {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    uploadedBy: lowOrNull(r.uploaded_by),
    fileName: r.file_name,
    pdf: r.pdf,
    status: r.status,
    pages: r.pages,
    error: r.error,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    startedAt: r.started_at,
    attempts: r.attempts,
    claimToken: r.claim_token ? low(r.claim_token) : null,
  };
}

export function toForm(r: Row<'papi_scan_forms'>): FormView {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    projectId: low(r.project_id),
    batchId: low(r.batch_id),
    caseId: low(r.case_id),
    questionnaireVersionId: low(r.questionnaire_version_id),
    lang: r.lang,
    interviewId: lowOrNull(r.interview_id),
    status: r.status,
    pagesExpected: r.pages_expected,
    pagesFound: readJson<number[]>(r.pages_found),
    issues: readJson(r.issues),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
