import { CasesStore } from '../../src/cases/cases-store.mssql.js';
import { MssqlCasesTx } from '../../src/cases/cases-repo.js';
import { MssqlCawiTx } from '../../src/cawi/cawi-repo.js';
import { CawiStore } from '../../src/cawi/cawi-store.mssql.js';
import { MssqlCatiTx } from '../../src/cati/cati-repo.js';
import { CatiStore } from '../../src/cati/cati-store.mssql.js';
import type { MssqlTx } from '../../src/db/mssql/database.js';
import { readJson } from '../../src/db/mssql/json.js';
import { MssqlInterviewsTx, type InterviewRow } from '../../src/interviews/interviews-repo.js';
import { InterviewsStore } from '../../src/interviews/interviews-store.mssql.js';
import { MssqlAnalysisTx } from '../../src/analysis/analysis-repo.js';
import { MssqlExportsTx } from '../../src/exports/exports-repo.js';
import { MssqlPapiTx } from '../../src/papi/papi-repo.js';
import { AuditStore } from '../../src/audit/audit-store.mssql.js';
import { MssqlQuestionnairesTx } from '../../src/questionnaires/questionnaires-repo.js';
import { QuestionnaireStore } from '../../src/questionnaires/questionnaire-store.mssql.js';
import { MssqlReviewTx } from '../../src/review/review-repo.js';
import { ReviewStore } from '../../src/review/review-store.mssql.js';
import { MssqlSampleTx } from '../../src/sampling/sampling-repo.js';

/**
 * The transaction objects of the repositories, built on a transaction of `MssqlDatabase.withTenant`,
 * so that the store-level tests run the code the services run. Also the seeding the tests share:
 * cases with contacts, and interviews on a case.
 */
const cstore = new CasesStore();
const istore = new InterviewsStore();
const catiStore = new CatiStore();
const reviewStore = new ReviewStore();
const cawiStore = new CawiStore();
const questionnaireStore = new QuestionnaireStore();
const auditStore = new AuditStore();

export const casesTx = (tx: MssqlTx, tenantId: string) => new MssqlCasesTx(tx, tenantId, cstore);
export const sampleTx = (tx: MssqlTx, tenantId: string) => new MssqlSampleTx(tx, tenantId, cstore);
export const interviewsTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlInterviewsTx(tx, tenantId, cstore, istore);
export const catiTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlCatiTx(tx, tenantId, cstore, istore, catiStore);

export const cawiTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlCawiTx(tx, tenantId, cstore, istore, cawiStore);
export const questionnairesTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlQuestionnairesTx(tx, tenantId, questionnaireStore, auditStore);
export const analysisTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlAnalysisTx(tx, tenantId, cstore);
export const exportsTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlExportsTx(tx, tenantId, cstore);
export const papiTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlPapiTx(tx, tenantId, cstore, istore);
export const reviewTx = (tx: MssqlTx, tenantId: string) =>
  new MssqlReviewTx(tx, tenantId, cstore, istore, reviewStore);

export interface SeedCase {
  externalId: string;
  questionnaireId?: string | null;
  sample?: Record<string, unknown>;
  samplePii?: string | null;
  samplePiiIndex?: string[] | null;
  priority?: number;
  contacts?: { type: string; value: string; label?: string | null }[];
}

/** Cases of a project with their contacts, as the import makes them. Returns the ids in the order given. */
export async function seedCases(
  tx: MssqlTx,
  tenantId: string,
  projectId: string,
  cases: SeedCase[],
): Promise<string[]> {
  const t = sampleTx(tx, tenantId);
  const made = await t.insertCases(
    projectId,
    cases.map((c) => ({
      externalId: c.externalId,
      questionnaireId: c.questionnaireId ?? null,
      sample: c.sample ?? {},
      samplePii: c.samplePii ?? null,
      samplePiiIndex: c.samplePiiIndex ?? null,
      priority: c.priority ?? 0,
    })),
  );
  const byExternal = new Map(made.map((m) => [m.externalId, m.id]));
  const ids = cases.map((c) => {
    const id = byExternal.get(c.externalId);
    if (!id) throw new Error(`case ${c.externalId} was not made (its external id is in use)`);
    return id;
  });
  await t.insertContacts(
    cases.flatMap((c, i) =>
      (c.contacts ?? []).map((k) => ({
        caseId: ids[i] as string,
        type: k.type,
        value: k.value,
        label: k.label ?? null,
      })),
    ),
  );
  return ids;
}

export interface SeedInterview {
  id: string;
  projectId: string;
  caseId: string | null;
  questionnaireVersionId: string;
  mode: string;
  interviewerId: string | null;
  language?: string;
  context?: Record<string, unknown>;
  deviceId?: string;
  entryPass?: number;
}

/** An interview in progress, started as an interviewer's device starts it. */
export function seedInterview(
  tx: MssqlTx,
  tenantId: string,
  v: SeedInterview,
): Promise<InterviewRow> {
  return interviewsTx(tx, tenantId).insertInterview({
    id: v.id,
    projectId: v.projectId,
    caseId: v.caseId,
    questionnaireVersionId: v.questionnaireVersionId,
    mode: v.mode,
    interviewerId: v.interviewerId,
    language: v.language ?? 'es',
    context: v.context ?? {},
    deviceId: v.deviceId ?? 'd',
    ...(v.entryPass === undefined ? {} : { entryPass: v.entryPass }),
  });
}

/** The row of an invitation as stored, for assertions. */
export function invitationRow(tx: MssqlTx, id: string) {
  return tx.selectFrom('invitations').selectAll().where('id', '=', id).executeTakeFirst();
}

/** The row of a case as stored, for assertions. */
export function caseRow(tx: MssqlTx, projectId: string, id: string) {
  return tx
    .selectFrom('cases')
    .selectAll()
    .where('project_id', '=', projectId)
    .where('id', '=', id)
    .executeTakeFirst();
}

/** The changes recorded for an interview's answers, oldest first, for assertions. */
export async function answerHistory(tx: MssqlTx, interviewId: string) {
  const rows = await tx
    .selectFrom('interview_answer_events')
    .select(['device_id', 'seq', 'variable', 'old_value', 'new_value', 'at', 'source', 'reason'])
    .where('interview_id', '=', interviewId)
    .orderBy('at')
    .orderBy('device_id')
    .orderBy('seq')
    .execute();
  return rows.map((r) => ({
    ...r,
    old_value: readJson<unknown>(r.old_value),
    new_value: readJson<unknown>(r.new_value),
  }));
}

/** The paradata recorded for an interview, oldest first, for assertions. */
export async function paradataOf(tx: MssqlTx, interviewId: string) {
  const rows = await tx
    .selectFrom('interview_paradata')
    .select(['device_id', 'seq', 'type', 'at', 'monotonic_ms', 'payload'])
    .where('interview_id', '=', interviewId)
    .orderBy('at')
    .orderBy('device_id')
    .orderBy('seq')
    .execute();
  return rows.map((r) => ({ ...r, payload: readJson<unknown>(r.payload) }));
}
