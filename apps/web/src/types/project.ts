import type { ProjectSettings } from '@wansurvey/schema';

/** A project as the API returns it (`GET /projects` and `GET /projects/:id`). */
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
  /** When it was closed (or archived without being closed first); null while open. */
  closedAt?: string | null;
}
