import { randomUUID } from 'node:crypto';
import { readJson } from '../db/mssql/json.js';
import { sql, type Selectable } from 'kysely';
import { isClosedStatus, must } from '@wansurvey/schema';
import type { MssqlTx } from '../db/mssql/database.js';
import { instant } from '../db/mssql/instant.js';
import type { MssqlSchema } from '../db/mssql/schema.js';

/**
 * Organisations and projects on SQL Server (Kysely), for `tenants.controller.ts` and
 * `projects.controller.ts`. Takes the transaction of `MssqlDatabase.withTenant`.
 */
export type TenantRow = Omit<
  Selectable<MssqlSchema['tenants']>,
  'settings' | 'branding' | 'role_permissions'
> & {
  settings: Record<string, unknown>;
  branding: Record<string, unknown>;
  role_permissions: Record<string, unknown>;
};

export type ProjectRow = Omit<
  Selectable<MssqlSchema['projects']>,
  'modes_enabled' | 'languages' | 'settings'
> & { modes_enabled: string[]; languages: string[]; settings: Record<string, unknown> };

/** A project row with its JSON columns read. */
export const parseProject = (r: Selectable<MssqlSchema['projects']>): ProjectRow => ({
  ...r,
  modes_enabled: readJson<string[]>(r.modes_enabled),
  languages: readJson<string[]>(r.languages),
  settings: readJson<Record<string, unknown>>(r.settings),
});

/** What is still open in a project (see `ProjectsStore.closeout`). */
export interface Closeout {
  /** Cases not yet finalised or withdrawn. */
  openCases: number;
  /** Interviews started and not submitted, or returned to be fixed. */
  openInterviews: number;
  /** Submitted interviews nobody has approved, returned or rejected yet. */
  pendingReview: number;
  exportsDone: number;
  lastExportAt: Date | null;
  /** Client links not revoked nor expired. */
  activeShareLinks: number;
  /** People with a role in this project only (organisation-wide roles are not counted). */
  projectMembers: number;
  /** Cases downloaded to a device (offline work), not yet given back. */
  casesOnDevices: number;
  /** The roles that reach this project (its own and the organisation-wide ones), per person. */
  grants: { userId: string; role: string; projectId: string | null }[];
}

/** What the setup wizard's computed steps read of a project (ADR 0003, `setup.ts`). */
export interface SetupFacts {
  /** The roles that reach the project (its own and the organisation-wide ones) of active people. */
  roles: string[];
  /** Of those, the ones given in the project itself (not organisation-wide). */
  projectRoles: string[];
  /**
   * The latest published version of each active questionnaire: the modes it is fielded in
   * (null: written before modes were chosen, every mode).
   */
  published: { modes: string[] | null }[];
  cases: number;
  /** Open cases (not finished nor withdrawn) that nobody holds. */
  unassigned: number;
  waves: number;
  /** Waves prepared and not sent (or, links only, whose links are not made). */
  unsentWaves: number;
  activeOpenLinks: number;
}

export class ProjectsStore {
  // ─── The organisation in context ──────────────────────────────────────────────────

  async tenant(tx: MssqlTx, id: string): Promise<TenantRow | null> {
    const t = await tx.selectFrom('tenants').selectAll().where('id', '=', id).executeTakeFirst();
    return t
      ? {
          ...t,
          settings: readJson<Record<string, unknown>>(t.settings),
          branding: readJson<Record<string, unknown>>(t.branding),
          role_permissions: readJson<Record<string, unknown>>(t.role_permissions),
        }
      : null;
  }

  /**
   * Changes name, branding or regional format, and merges `settings` into the ones there are.
   */
  async updateTenant(
    tx: MssqlTx,
    id: string,
    v: {
      name?: string;
      branding?: Record<string, unknown>;
      settings?: Record<string, unknown>;
      formatLocale?: string | null;
      logoAlt?: string;
    },
  ): Promise<TenantRow | null> {
    const current = await this.tenant(tx, id);
    if (!current) return null;
    await tx
      .updateTable('tenants')
      .set({
        // The description belongs to a logo: without one there is nothing to describe.
        ...(v.logoAlt !== undefined && current.logo_updated_at ? { logo_alt: v.logoAlt } : {}),
        ...(v.name !== undefined ? { name: v.name } : {}),
        ...(v.branding !== undefined ? { branding: JSON.stringify(v.branding) } : {}),
        ...(v.settings ? { settings: JSON.stringify({ ...current.settings, ...v.settings }) } : {}),
        ...(v.formatLocale !== undefined ? { format_locale: v.formatLocale } : {}),
      })
      .where('id', '=', id)
      .execute();
    return this.tenant(tx, id);
  }

  /** Locks the organisation's row until the end of the transaction. */
  async lockTenant(tx: MssqlTx, id: string): Promise<void> {
    await sql`SELECT 1 FROM tenants WITH (UPDLOCK, ROWLOCK) WHERE id = ${id}`.execute(tx);
  }

  /** Replaces the organisation's changes to what each role may do. */
  async setRolePermissions(
    tx: MssqlTx,
    id: string,
    kept: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const before = (await this.tenant(tx, id))?.role_permissions ?? {};
    await tx
      .updateTable('tenants')
      .set({ role_permissions: JSON.stringify(kept) })
      .where('id', '=', id)
      .execute();
    return before;
  }

  // ─── Projects ─────────────────────────────────────────────────────────────────────

  /** Every project by name, or only the ones given. */
  async list(tx: MssqlTx, only?: string[]): Promise<ProjectRow[]> {
    if (only && !only.length) return [];
    let q = tx.selectFrom('projects').selectAll();
    if (only) q = q.where('id', 'in', only);
    return (await q.orderBy('name').execute()).map(parseProject);
  }

  async get(tx: MssqlTx, id: string): Promise<ProjectRow | null> {
    const p = await tx.selectFrom('projects').selectAll().where('id', '=', id).executeTakeFirst();
    return p ? parseProject(p) : null;
  }

  async codeTaken(tx: MssqlTx, code: string): Promise<boolean> {
    return !!(await tx
      .selectFrom('projects')
      .select('id')
      .where('code', '=', code)
      .executeTakeFirst());
  }

  async create(
    tx: MssqlTx,
    v: {
      tenantId: string;
      name: string;
      code: string;
      status?: string;
      modesEnabled?: string[];
      timezone?: string;
      languages?: string[];
      settings?: Record<string, unknown>;
    },
  ): Promise<ProjectRow> {
    const id = randomUUID();
    await tx
      .insertInto('projects')
      .values({
        id,
        tenant_id: v.tenantId,
        name: v.name,
        code: v.code,
        ...(v.status ? { status: v.status } : {}),
        modes_enabled: JSON.stringify(v.modesEnabled ?? []),
        ...(v.timezone ? { timezone: v.timezone } : {}),
        languages: JSON.stringify(v.languages ?? ['es']),
        settings: JSON.stringify(v.settings ?? {}),
      })
      .execute();
    return must(await this.get(tx, id), 'the project just created');
  }

  /** Changes fields; `settings` merges into the current ones. */
  /** Locks the project's row until the end of the transaction. */
  async lock(tx: MssqlTx, id: string): Promise<void> {
    await sql`SELECT 1 FROM projects WITH (UPDLOCK, ROWLOCK) WHERE id = ${id}`.execute(tx);
  }

  async update(
    tx: MssqlTx,
    id: string,
    v: {
      name?: string;
      code?: string;
      status?: string;
      modesEnabled?: string[];
      timezone?: string;
      languages?: string[];
      settings?: Record<string, unknown>;
    },
  ): Promise<ProjectRow | null> {
    // The row is locked before it is read: settings are written back whole, and a change made
    // meanwhile (a setup step confirmed, `changeSetup`) must not be lost.
    await this.lock(tx, id);
    const current = await this.get(tx, id);
    if (!current) return null;
    await tx
      .updateTable('projects')
      .set({
        ...(v.name !== undefined ? { name: v.name } : {}),
        ...(v.code !== undefined ? { code: v.code } : {}),
        ...(v.status !== undefined ? { status: v.status } : {}),
        // Closing keeps the first moment fieldwork stopped (archiving a closed project, or
        // restoring it to closed, does not move it); reopening clears it.
        ...(v.status !== undefined
          ? {
              closed_at: isClosedStatus(v.status)
                ? (current.closed_at ?? instant(new Date()))
                : null,
            }
          : {}),
        ...(v.modesEnabled !== undefined ? { modes_enabled: JSON.stringify(v.modesEnabled) } : {}),
        ...(v.timezone !== undefined ? { timezone: v.timezone } : {}),
        ...(v.languages !== undefined ? { languages: JSON.stringify(v.languages) } : {}),
        ...(v.settings ? { settings: JSON.stringify({ ...current.settings, ...v.settings }) } : {}),
      })
      .where('id', '=', id)
      .execute();
    return this.get(tx, id);
  }

  /** What the setup wizard computes its steps from (ADR 0003). */
  async setupFacts(tx: MssqlTx, projectId: string): Promise<SetupFacts> {
    const counts = await sql<{
      cases: number;
      unassigned: number;
      waves: number;
      unsentWaves: number;
      activeOpenLinks: number;
    }>`
      SELECT
        (SELECT COUNT(*) FROM cases WHERE project_id = ${projectId}) AS cases,
        (SELECT COUNT(*) FROM cases WHERE project_id = ${projectId}
          AND status IN ('fresh', 'assigned', 'in_progress') AND assigned_to IS NULL) AS unassigned,
        (SELECT COUNT(*) FROM waves WHERE project_id = ${projectId}) AS waves,
        (SELECT COUNT(*) FROM waves WHERE project_id = ${projectId}
          AND status = 'draft') AS unsentWaves,
        (SELECT COUNT(*) FROM open_links WHERE project_id = ${projectId}
          AND active = 1) AS activeOpenLinks`.execute(tx);
    const roles = await sql<
      Pick<Selectable<MssqlSchema['memberships']>, 'role'> & { inProject: number }
    >`
      SELECT DISTINCT g.role, CASE WHEN g.project_id IS NULL THEN 0 ELSE 1 END AS inProject
      FROM memberships g
      JOIN tenant_members m ON m.user_id = g.user_id AND m.tenant_id = g.tenant_id
      WHERE (g.project_id = ${projectId} OR g.project_id IS NULL) AND m.status = 'active'`.execute(
      tx,
    );
    // The modes of the latest published version, read in the database (the version is large).
    const published = await sql<{ modes: string | null }>`
      SELECT v.modes FROM questionnaires q
      CROSS APPLY (
        SELECT TOP 1 JSON_QUERY(compiled, '$.questionnaire.modes') AS modes
        FROM questionnaire_versions
        WHERE questionnaire_id = q.id AND status = 'published' ORDER BY version DESC
      ) v
      WHERE q.project_id = ${projectId} AND q.state = 'active'`.execute(tx);
    const c = must(counts.rows[0], 'the row of the setup counts');
    return {
      roles: [...new Set(roles.rows.map((r) => r.role))],
      projectRoles: [...new Set(roles.rows.filter((r) => Number(r.inProject)).map((r) => r.role))],
      published: published.rows.map((r) => ({
        modes: readJson<string[]>(r.modes),
      })),
      cases: Number(c.cases),
      unassigned: Number(c.unassigned),
      waves: Number(c.waves),
      unsentWaves: Number(c.unsentWaves),
      activeOpenLinks: Number(c.activeOpenLinks),
    };
  }

  /**
   * Changes the setup wizard's progress (`settings.setup`) under a lock on the project's row,
   * so two confirmations at once both stay. Returns false when there is no such project.
   */
  async changeSetup(
    tx: MssqlTx,
    projectId: string,
    change: (setup: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<boolean> {
    const r = await sql<Pick<Selectable<MssqlSchema['projects']>, 'settings'>>`
      SELECT settings FROM projects WITH (UPDLOCK, ROWLOCK) WHERE id = ${projectId}`.execute(tx);
    const row = r.rows[0];
    if (!row) return false;
    const settings = readJson<Record<string, unknown>>(row.settings);
    const setup = (settings.setup ?? {}) as Record<string, unknown>;
    await tx
      .updateTable('projects')
      .set({ settings: JSON.stringify({ ...settings, setup: change(setup) }) })
      .where('id', '=', projectId)
      .execute();
    return true;
  }

  /** What is still open in a project, for the checklist before closing or archiving it. */
  async closeout(tx: MssqlTx, projectId: string): Promise<Closeout> {
    // MAX over no exports is NULL: lastExportAt is null then.
    const r = await sql<Omit<Closeout, 'grants'>>`
      SELECT
        (SELECT COUNT(*) FROM cases WHERE project_id = ${projectId}
          AND status IN ('fresh', 'assigned', 'in_progress')) AS openCases,
        (SELECT COUNT(*) FROM interviews WHERE project_id = ${projectId}
          AND status IN ('in_progress', 'returned')) AS openInterviews,
        (SELECT COUNT(*) FROM interviews WHERE project_id = ${projectId}
          AND status IN ('submitted', 'in_review', 'resubmitted')) AS pendingReview,
        (SELECT COUNT(*) FROM exports WHERE project_id = ${projectId}
          AND status = 'done') AS exportsDone,
        (SELECT MAX(finished_at) FROM exports WHERE project_id = ${projectId}
          AND status = 'done') AS lastExportAt,
        (SELECT COUNT(*) FROM share_links WHERE project_id = ${projectId} AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > SYSDATETIMEOFFSET())) AS activeShareLinks,
        (SELECT COUNT(DISTINCT user_id) FROM memberships
          WHERE project_id = ${projectId}) AS projectMembers,
        (SELECT COUNT(*) FROM cases WHERE project_id = ${projectId}
          AND checked_out_device IS NOT NULL) AS casesOnDevices`.execute(tx);
    const row = must(r.rows[0], 'the row of the closing counts');
    // Active members only: someone deactivated reaches nothing anyway.
    const grants = await sql<
      Pick<Selectable<MssqlSchema['memberships']>, 'user_id' | 'role' | 'project_id'>
    >`
      SELECT g.user_id, g.role, g.project_id FROM memberships g
      JOIN tenant_members m ON m.user_id = g.user_id AND m.tenant_id = g.tenant_id
      WHERE (g.project_id = ${projectId} OR g.project_id IS NULL) AND m.status = 'active'`.execute(
      tx,
    );
    return {
      ...row,
      lastExportAt: row.lastExportAt ? new Date(row.lastExportAt) : null,
      grants: grants.rows.map((g) => ({
        userId: g.user_id.toLowerCase(),
        role: g.role,
        projectId: g.project_id?.toLowerCase() ?? null,
      })),
    };
  }

  // ─── Logo ─────────────────────────────────────────────────────────────────────────

  /** Sets the logo, replacing any other; returns when it changed. */
  async setLogo(
    tx: MssqlTx,
    v: { projectId: string; tenantId: string; contentType: string; image: Buffer },
  ): Promise<Date> {
    const at = new Date();
    await tx.deleteFrom('project_logos').where('project_id', '=', v.projectId).execute();
    await tx
      .insertInto('project_logos')
      .values({
        project_id: v.projectId,
        tenant_id: v.tenantId,
        content_type: v.contentType,
        image: v.image,
        updated_at: at,
      })
      .execute();
    await tx
      .updateTable('projects')
      .set({ logo_updated_at: at })
      .where('id', '=', v.projectId)
      .execute();
    return at;
  }

  async logo(
    tx: MssqlTx,
    projectId: string,
  ): Promise<{ contentType: string; image: Buffer; updatedAt: Date } | null> {
    const l = await tx
      .selectFrom('project_logos')
      .select(['content_type', 'image', 'updated_at'])
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return l ? { contentType: l.content_type, image: l.image, updatedAt: l.updated_at } : null;
  }

  // ─── The organisation's logo ──────────────────────────────────────────────────────

  /** Sets the organisation's logo and its description, replacing any other. */
  async setTenantLogo(
    tx: MssqlTx,
    v: { tenantId: string; contentType: string; image: Buffer; alt: string },
  ): Promise<void> {
    const at = new Date();
    await tx.deleteFrom('tenant_logos').where('tenant_id', '=', v.tenantId).execute();
    await tx
      .insertInto('tenant_logos')
      .values({
        tenant_id: v.tenantId,
        content_type: v.contentType,
        image: v.image,
        updated_at: at,
      })
      .execute();
    await tx
      .updateTable('tenants')
      .set({ logo_updated_at: at, logo_alt: v.alt })
      .where('id', '=', v.tenantId)
      .execute();
  }

  async tenantLogo(
    tx: MssqlTx,
    tenantId: string,
  ): Promise<{ contentType: string; image: Buffer } | null> {
    const l = await tx
      .selectFrom('tenant_logos')
      .select(['content_type', 'image'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    return l ? { contentType: l.content_type, image: l.image } : null;
  }

  async removeTenantLogo(tx: MssqlTx, tenantId: string): Promise<void> {
    await tx.deleteFrom('tenant_logos').where('tenant_id', '=', tenantId).execute();
    await tx
      .updateTable('tenants')
      .set({ logo_updated_at: null, logo_alt: null })
      .where('id', '=', tenantId)
      .execute();
  }

  async removeLogo(tx: MssqlTx, projectId: string): Promise<void> {
    await tx.deleteFrom('project_logos').where('project_id', '=', projectId).execute();
    await tx
      .updateTable('projects')
      .set({ logo_updated_at: null })
      .where('id', '=', projectId)
      .execute();
  }
}
