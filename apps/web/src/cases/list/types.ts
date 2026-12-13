import type { CaseRow } from '../hooks.js';
import type { VisitRow } from '../CaseInterviews.js';

export interface CaseDetail extends CaseRow {
  /** A supervisor may move the callback or give it to someone else. */
  canMoveCallback?: boolean;
  contacts: {
    id: string;
    type: string;
    value: string;
    label: string | null;
    valid: boolean;
    lat?: number | null;
    lng?: number | null;
    geocodeQuality?: string | null;
  }[];
  elsewhere?: { projectId: string; name: string; cases: number }[];
  /** Also in a project the viewer may not see (not named). */
  elsewhereHidden?: boolean;
  history: { type: string; details: Record<string, unknown>; at: string; actor: string | null }[];
  pii: { masked: boolean; canReveal: boolean; auto: boolean };
  anonymisedAt: string | null;
  canClaim: boolean;
  canRelease: boolean;
  canForceRelease?: boolean;
  checkedOutAt?: string | null;
  selectionRole?: string | null;
  inclusionProb?: number | null;
  baseWeight?: number | null;
  substitutes?: { id: string; externalId: string } | null;
  substitutedBy?: { id: string; externalId: string } | null;
  canSubstitute?: boolean;
  /** Phone attempts the project allows. */
  maxAttempts?: number;
  /** Visits without an interview, newest first, and how many the project allows. */
  visits?: VisitRow[];
  maxVisits?: number;
  /** Closed after its last call attempt, and the caller may give it a new round. */
  canReopenAttempts?: boolean;
  /**
   * A case closed without a result (expired, or with its questionnaire's or the project's
   * fieldwork) may be reopened by the caller (whoever runs the project).
   */
  canReopen?: boolean;
  /** How it closed without a result: `expired`, `fieldwork_closed`, `project_closed`, … */
  closure?: string | null;
}
