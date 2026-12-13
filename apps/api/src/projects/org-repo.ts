import { Injectable } from '@nestjs/common';
import type { AuditEntry } from '../audit/audit.service.js';
import { AuditStore } from '../audit/audit-store.mssql.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import { MssqlTxBase } from '../db/mssql/tx-base.js';
import {
  ProjectsStore,
  type Closeout,
  type SetupFacts,
  type TenantRow,
} from './projects-store.mssql.js';
import { refreshDue } from '../cases/due.js';
import {
  closedBy,
  closePendingCases,
  closingCounts,
  reopenClosedCases,
} from '../cases/fieldwork-closure.js';
import { toProjectView, type ProjectView } from './projects-views.js';

export type { Closeout, ProjectView, SetupFacts };

/**
 * What the organisation and project controllers need from the database (the pattern of
 * `auth/auth-repo.ts`): the implementation uses `ProjectsStore`. Rows come out in one shape
 * (camelCase, lower-case ids).
 */
export interface TenantView {
  id: string;
  name: string;
  slug: string;
  plan: string;
  settings: Record<string, unknown>;
  branding: Record<string, unknown>;
  rolePermissions: Record<string, unknown>;
  /** Regional format of dates and numbers (BCP 47); null follows the language. */
  formatLocale: string | null;
  /** The organisation's logo: its description and when it changed (null without a logo). */
  logo: { alt: string; updatedAt: Date } | null;
  createdAt: Date;
}

export interface NewProject {
  name: string;
  code: string;
  modesEnabled: string[];
  timezone: string;
  languages: string[];
}

export interface ProjectChanges {
  name?: string;
  code?: string;
  status?: string;
  modesEnabled?: string[];
  timezone?: string;
  languages?: string[];
  /** Merged into the stored settings; keys left out keep their value. */
  settings?: Record<string, unknown>;
}

export interface OrgTx {
  tenant(): Promise<TenantView | null>;
  /** Changes name, branding or regional format, and merges `settings` into the ones there are. */
  updateTenant(v: {
    name?: string;
    branding?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    formatLocale?: string | null;
    logoAlt?: string;
  }): Promise<TenantView | null>;
  /** Sets the organisation's logo (already checked) and its description. */
  setTenantLogo(v: { contentType: string; image: Buffer; alt: string }): Promise<TenantView | null>;
  tenantLogo(): Promise<{ contentType: string; image: Buffer } | null>;
  removeTenantLogo(): Promise<TenantView | null>;
  /** Replaces the organisation's changes to what each role may do; returns what was there. */
  setRolePermissions(kept: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Every project by name, or only the ones given. */
  projects(only?: string[]): Promise<ProjectView[]>;
  project(id: string): Promise<ProjectView | null>;
  codeTaken(code: string): Promise<boolean>;
  createProject(v: NewProject): Promise<ProjectView>;
  /**
   * Locks the project's row until the end of the transaction, so a change that reads its
   * settings before writing them back takes its turn with the others.
   */
  lockProject(id: string): Promise<void>;
  /**
   * Locks the organisation's row until the end of the transaction, so a change that reads its
   * branding, settings or roles before writing them back takes its turn with the others.
   */
  lockTenant(): Promise<void>;
  updateProject(id: string, v: ProjectChanges): Promise<ProjectView | null>;
  /** Brings the deadline of the project's open cases up to date (`cases/due.ts`). */
  refreshDue(id: string): Promise<number>;
  setLogo(id: string, v: { contentType: string; image: Buffer }): Promise<ProjectView | null>;
  logo(id: string): Promise<{ contentType: string; image: Buffer } | null>;
  removeLogo(id: string): Promise<ProjectView | null>;
  /** What is still open in the project, before it is closed or archived. */
  closeout(id: string): Promise<Closeout>;
  /**
   * What closing the project would do to its open cases now: how many close, how many stay
   * open (on a device or being interviewed); and how many its closing closed and are still closed.
   */
  closing(id: string): Promise<{ closable: number; keptOpen: number; closedCases: number }>;
  /** Closes the project's pending cases (`closure` project_closed); returns how many. */
  closePendingCases(id: string, actorUserId: string): Promise<number>;
  /** Reopens the cases the project's closing closed; returns how many. */
  reopenClosedCases(id: string, actorUserId: string): Promise<number>;
  /** What the setup wizard's computed steps read (ADR 0003). */
  setupFacts(id: string): Promise<SetupFacts>;
  /** Changes `settings.setup` under a lock on the project; false when there is no project. */
  changeSetup(
    id: string,
    change: (setup: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<boolean>;
  audit(entry: AuditEntry): Promise<void>;
}

export interface OrgRepo {
  inTenant<T>(tenantId: string, fn: (t: OrgTx) => Promise<T>): Promise<T>;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

const toTenant = (t: TenantRow): TenantView => ({
  id: t.id.toLowerCase(),
  name: t.name,
  slug: t.slug,
  plan: t.plan,
  settings: t.settings,
  branding: t.branding,
  rolePermissions: t.role_permissions,
  formatLocale: t.format_locale,
  logo: t.logo_updated_at ? { alt: t.logo_alt ?? '', updatedAt: t.logo_updated_at } : null,
  createdAt: t.created_at,
});

class MssqlOrgTx extends MssqlTxBase implements OrgTx {
  constructor(
    tx: MssqlTx,
    tenantId: string,
    private readonly projectsStore: ProjectsStore,
    private readonly auditStore: AuditStore,
  ) {
    super(tx, tenantId);
  }

  async tenant() {
    const t = await this.projectsStore.tenant(this.tx, this.tenantId);
    return t && toTenant(t);
  }

  async updateTenant(v: {
    name?: string;
    branding?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    formatLocale?: string | null;
    logoAlt?: string;
  }) {
    const t = await this.projectsStore.updateTenant(this.tx, this.tenantId, v);
    return t && toTenant(t);
  }

  async setTenantLogo(v: { contentType: string; image: Buffer; alt: string }) {
    await this.projectsStore.setTenantLogo(this.tx, { tenantId: this.tenantId, ...v });
    return this.tenant();
  }

  tenantLogo() {
    return this.projectsStore.tenantLogo(this.tx, this.tenantId);
  }

  async removeTenantLogo() {
    await this.projectsStore.removeTenantLogo(this.tx, this.tenantId);
    return this.tenant();
  }

  setRolePermissions(kept: Record<string, unknown>) {
    return this.projectsStore.setRolePermissions(this.tx, this.tenantId, kept);
  }

  async projects(only?: string[]) {
    return (await this.projectsStore.list(this.tx, only)).map(toProjectView);
  }

  async project(id: string) {
    const p = await this.projectsStore.get(this.tx, id);
    return p && toProjectView(p);
  }

  codeTaken(code: string) {
    return this.projectsStore.codeTaken(this.tx, code);
  }

  async createProject(v: NewProject) {
    return toProjectView(
      await this.projectsStore.create(this.tx, { tenantId: this.tenantId, ...v }),
    );
  }

  lockProject(id: string) {
    return this.projectsStore.lock(this.tx, id);
  }

  lockTenant() {
    return this.projectsStore.lockTenant(this.tx, this.tenantId);
  }

  async updateProject(id: string, v: ProjectChanges) {
    const p = await this.projectsStore.update(this.tx, id, v);
    return p && toProjectView(p);
  }

  refreshDue(id: string) {
    // A new rule or time zone changes every case's fingerprint: the index finds them.
    return refreshDue(this.tx, id, undefined, { check: 'rule' });
  }

  async setLogo(id: string, v: { contentType: string; image: Buffer }) {
    if (!(await this.project(id))) return null;
    await this.projectsStore.setLogo(this.tx, { projectId: id, tenantId: this.tenantId, ...v });
    return this.project(id);
  }

  async logo(id: string) {
    const l = await this.projectsStore.logo(this.tx, id);
    return l && { contentType: l.contentType, image: l.image };
  }

  async removeLogo(id: string) {
    if (!(await this.project(id))) return null;
    await this.projectsStore.removeLogo(this.tx, id);
    return this.project(id);
  }

  closeout(id: string) {
    return this.projectsStore.closeout(this.tx, id);
  }

  async closing(id: string) {
    const scope = { projectId: id };
    return {
      ...(await closingCounts(this.tx, scope)),
      closedCases: await closedBy(this.tx, scope, 'project_closed'),
    };
  }

  closePendingCases(id: string, actorUserId: string) {
    return closePendingCases(this.tx, {
      tenantId: this.tenantId,
      actorUserId,
      scope: { projectId: id },
      closure: 'project_closed',
    });
  }

  reopenClosedCases(id: string, actorUserId: string) {
    return reopenClosedCases(this.tx, {
      tenantId: this.tenantId,
      actorUserId,
      scope: { projectId: id },
      closure: 'project_closed',
    });
  }

  setupFacts(id: string) {
    return this.projectsStore.setupFacts(this.tx, id);
  }

  changeSetup(id: string, change: (setup: Record<string, unknown>) => Record<string, unknown>) {
    return this.projectsStore.changeSetup(this.tx, id, change);
  }

  audit(entry: AuditEntry) {
    return this.auditStore.record(this.tx, this.tenantId, entry);
  }
}

@Injectable()
export class MssqlOrgRepo implements OrgRepo {
  private readonly projectsStore = new ProjectsStore();
  private readonly auditStore = new AuditStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: OrgTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlOrgTx(tx, tenantId, this.projectsStore, this.auditStore)),
    );
  }
}

export const ORG_REPO = Symbol('ORG_REPO');
