import type { Selectable } from 'kysely';
import { contactSeal } from '../common/keys.js';
import { readJson } from '../db/mssql/json.js';
import type { MssqlSchema } from '../db/mssql/schema.js';

const low = (s: string) => s.toLowerCase();
const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());

export interface PlanView {
  id: string;
  projectId: string;
  questionnaireId: string | null;
  source: unknown;
  design: unknown;
  size: unknown;
  eligibility: string | null;
  exclusions: string | null;
  quotas: unknown;
  substitution: unknown;
  crossChecks: unknown;
  seed: string;
  status: string;
  result: unknown;
  selectedAt: Date | null;
}

export interface UnitView {
  id: string;
  projectId: string;
  questionnaireId: string | null;
  externalId: string;
  sourceLabel: string | null;
  sample: Record<string, unknown>;
  samplePii: string | null;
  contacts: { type: string; value: string; label: string | null }[];
  importId: string | null;
  eligible: boolean | null;
  exclusion: string | null;
  role: string | null;
  releaseOrder: number | null;
  releasedAt: Date | null;
  inclusionProb: number | null;
  baseWeight: number | null;
  stratum: string | null;
  caseId: string | null;
}

export interface ImportView {
  id: string;
  projectId: string;
  questionnaireId: string | null;
  fileName: string;
  size: number;
  sha256: string;
  headers: unknown;
  mapping: unknown;
  status: string;
  report: unknown;
  rows: number;
  target: string;
  sourceLabel: string | null;
  createdAt: Date;
  committedAt: Date | null;
}

export function toPlanView(r: Selectable<MssqlSchema['sampling_plans']>): PlanView {
  return {
    id: low(r.id),
    projectId: low(r.project_id),
    questionnaireId: lowOrNull(r.questionnaire_id),
    source: readJson(r.source),
    design: readJson(r.design),
    size: readJson(r.size),
    eligibility: r.eligibility,
    exclusions: r.exclusions,
    quotas: readJson(r.quotas),
    substitution: readJson(r.substitution),
    crossChecks: readJson(r.cross_checks),
    seed: r.seed,
    status: r.status,
    result: readJson(r.result),
    selectedAt: r.selected_at,
  };
}

export function toUnitView(
  r: {
    id: string;
    project_id: string;
    questionnaire_id: string | null;
    external_id: string;
    source_label: string | null;
    sample: string;
    sample_pii: string | null;
    contacts: string;
    import_id: string | null;
    eligible: boolean;
    exclusion: string | null;
    role: string | null;
    release_order: number | null;
    released_at: Date | null;
    inclusion_prob: number | null;
    base_weight: number | null;
    stratum: string | null;
    case_id: string | null;
  },
  tenantId: string,
): UnitView {
  return {
    id: low(r.id),
    projectId: low(r.project_id),
    questionnaireId: lowOrNull(r.questionnaire_id),
    externalId: r.external_id,
    sourceLabel: r.source_label,
    sample: readJson(r.sample),
    samplePii: r.sample_pii,
    contacts: contactSeal.openJson('frame_units.contacts', tenantId, r.contacts),
    importId: lowOrNull(r.import_id),
    eligible: !!r.eligible,
    exclusion: r.exclusion,
    role: r.role,
    releaseOrder: r.release_order,
    releasedAt: r.released_at,
    inclusionProb: r.inclusion_prob,
    baseWeight: r.base_weight,
    stratum: r.stratum,
    caseId: lowOrNull(r.case_id),
  };
}

export function toImportView(r: Selectable<MssqlSchema['sample_imports']>): ImportView {
  return {
    id: low(r.id),
    projectId: low(r.project_id),
    questionnaireId: lowOrNull(r.questionnaire_id),
    fileName: r.file_name,
    size: r.size,
    sha256: r.sha256,
    headers: readJson(r.headers),
    mapping: readJson(r.mapping),
    status: r.status,
    report: readJson(r.report),
    rows: r.rows,
    target: r.target,
    sourceLabel: r.source_label,
    createdAt: r.created_at,
    committedAt: r.committed_at,
  };
}
