import { ROLE_RANK, type Role } from '@wansurvey/schema';

export interface Grant {
  role: Role;
  projectId: string | null;
}

export interface Member {
  id: string;
  email: string;
  name: string;
  firstName: string | null;
  totpEnabled: boolean;
  status: 'active' | 'invited' | 'deactivated';
  idCode: string | null;
  memberships: Grant[];
  awaitingRole: boolean;
  /** May sign in with a password, so must set up two-step verification (from the API). */
  twoStepRequired?: boolean;
  /** Has a password; without one the person signs in with Microsoft only (its MFA applies). */
  hasPassword?: boolean;
  /** Open cases per project; `onDevice` of them are checked out to a device. */
  workload: {
    projectId: string;
    projectName: string;
    open: number;
    onDevice: number;
    deviceSince: string | null;
  }[];
}

/** A message after an action, kept as a key so it follows a change of language. */
export interface Notice {
  key: string;
  vars: Record<string, string>;
  /** Deactivated just now: the message offers to undo it. */
  undo?: Member;
  /** The invitation's link, to pass on by other means than e-mail (none set up yet). */
  link?: string;
}

export interface ProjectRow {
  id: string;
  name: string;
}

export type StatusFilter = '' | 'active' | 'invited' | 'deactivated' | 'awaiting';
export const STATUSES = ['active', 'invited', 'awaiting', 'deactivated'] as const;

/** Two-step sign-in: not set up at all, or not set up although they sign in with a password. */
export type TwoStepFilter = '' | 'off' | 'required';
export const TWO_STEP = ['off', 'required'] as const;

/** The highest organisation-wide rank among some grants (project roles do not count). */
export const rankOf = (grants: { role: string; projectId: string | null }[]) =>
  Math.max(0, ...grants.filter((g) => g.projectId === null).map((g) => ROLE_RANK[g.role as Role]));

export const statusOf = (m: Member): StatusFilter => (m.awaitingRole ? 'awaiting' : m.status);
// Active people only: an invitation or a deactivated account has nothing to set up yet.
export const twoStepOf = (m: Member, f: TwoStepFilter) =>
  !f || (m.status === 'active' && !m.totpEnabled && (f === 'off' || !!m.twoStepRequired));
