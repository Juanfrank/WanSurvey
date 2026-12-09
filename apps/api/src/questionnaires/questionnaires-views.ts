import type { Selectable } from 'kysely';
import type { MssqlSchema } from '../db/mssql/schema.js';

const low = (s: string) => s.toLowerCase();
const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());

export interface QuestionnaireView {
  id: string;
  projectId: string;
  name: string;
  draft: Record<string, unknown>;
  draftRevision: number;
  updatedAt: Date;
  updatedBy: string | null;
  state: string;
  stateChangedAt: Date | null;
  successorId: string | null;
  createdAt: Date;
}

export interface VersionView {
  id: string;
  tenantId: string;
  questionnaireId: string;
  version: number;
  status: string;
  definition: unknown;
  compiled: unknown;
  hash: string;
  mapping: unknown;
  publishedBy: string | null;
  publishedAt: Date;
  retiredAt: Date | null;
}

export interface CommentView {
  id: string;
  tenantId: string;
  questionnaireId: string;
  itemId: string | null;
  parentId: string | null;
  authorId: string;
  body: string;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LibraryItemView {
  id: string;
  tenantId: string;
  name: string;
  description: string | null;
  tags: string[];
  languages: string[];
  content: unknown;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A request to publish a draft (a questionnaire's approval before publishing). */
export interface ApprovalView {
  id: string;
  questionnaireId: string;
  draftRevision: number;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'consumed';
  note: string | null;
  requestedBy: string;
  requestedByName: string | null;
  requestedAt: Date;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
}

export type ApprovalRow = Selectable<MssqlSchema['publish_requests']> & {
  requested_by_name: string | null;
  decided_by_name: string | null;
};

export function toQuestionnaireView(r: {
  id: string;
  project_id: string;
  name: string;
  draft: Record<string, unknown>;
  draft_revision: number;
  updated_at: Date;
  updated_by: string | null;
  state: string;
  state_changed_at: Date | null;
  successor_id: string | null;
  created_at: Date;
}): QuestionnaireView {
  return {
    id: low(r.id),
    projectId: low(r.project_id),
    name: r.name,
    draft: r.draft,
    draftRevision: r.draft_revision,
    updatedAt: r.updated_at,
    updatedBy: lowOrNull(r.updated_by),
    state: r.state,
    stateChangedAt: r.state_changed_at,
    successorId: lowOrNull(r.successor_id),
    createdAt: r.created_at,
  };
}

export function toCommentView(r: {
  id: string;
  tenant_id: string;
  questionnaire_id: string;
  item_id: string | null;
  parent_id: string | null;
  author_id: string;
  body: string;
  resolved_at: Date | null;
  resolved_by: string | null;
  created_at: Date;
  updated_at: Date;
}): CommentView {
  return {
    id: low(r.id),
    tenantId: low(r.tenant_id),
    questionnaireId: low(r.questionnaire_id),
    itemId: r.item_id,
    parentId: lowOrNull(r.parent_id),
    authorId: low(r.author_id),
    body: r.body,
    resolvedAt: r.resolved_at,
    resolvedBy: lowOrNull(r.resolved_by),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toApprovalView(r: ApprovalRow): ApprovalView {
  return {
    id: r.id.toLowerCase(),
    questionnaireId: r.questionnaire_id.toLowerCase(),
    draftRevision: r.draft_revision,
    status: r.status as ApprovalView['status'],
    note: r.note,
    requestedBy: r.requested_by.toLowerCase(),
    requestedByName: r.requested_by_name,
    requestedAt: r.requested_at,
    decidedBy: r.decided_by ? r.decided_by.toLowerCase() : null,
    decidedByName: r.decided_by_name,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
  };
}
