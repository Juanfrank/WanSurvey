import type { ProjectRow } from './projects-store.mssql.js';

export interface ProjectView {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  status: string;
  modesEnabled: string[];
  timezone: string;
  languages: string[];
  settings: unknown;
  logoUpdatedAt: Date | null;
  /** When it was closed (or archived without being closed first); null while open. */
  closedAt: Date | null;
  createdAt: Date;
}

/** The one conversion of a project row (as `ProjectsStore` returns it) to its view. */
export const toProjectView = (p: ProjectRow): ProjectView => ({
  id: p.id.toLowerCase(),
  tenantId: p.tenant_id.toLowerCase(),
  name: p.name,
  code: p.code,
  status: p.status,
  modesEnabled: p.modes_enabled,
  timezone: p.timezone,
  languages: p.languages,
  settings: p.settings,
  logoUpdatedAt: p.logo_updated_at,
  closedAt: p.closed_at,
  createdAt: p.created_at,
});
