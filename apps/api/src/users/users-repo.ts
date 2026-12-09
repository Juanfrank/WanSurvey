import { Injectable } from '@nestjs/common';
import type { AuditEntry } from '../audit/audit.service.js';
import { AuditStore } from '../audit/audit-store.mssql.js';
import { SessionsStore } from '../auth/sessions-store.mssql.js';
import { randomToken, sha256Hex } from '../common/crypto.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import { MssqlTxBase } from '../db/mssql/tx-base.js';
import { PeopleStore, type Grant, type Member, type Workload } from './people-store.mssql.js';

/**
 * What the people service needs from the database (the pattern of `auth/auth-repo.ts`): the
 * implementation uses `PeopleStore` and `SessionsStore`. The rules (who may grant what, whom one may manage)
 * live once, in the service.
 */
export type { Grant, Member, Workload };
export type MemberStatus = 'invited' | 'active' | 'deactivated';

export interface UsersTx {
  members(): Promise<Member[]>;
  /** The roles of everyone in the organisation (or of one person). */
  grants(userId?: string): Promise<(Grant & { userId: string })[]>;
  setGrants(userId: string, grants: Grant[]): Promise<void>;
  /** Everyone's open cases, per person and project, and how many are on a device. */
  workload(): Promise<Workload[]>;
  /** The ids of those projects that exist in the organisation. */
  existingProjects(ids: string[]): Promise<string[]>;
  isMember(userId: string): Promise<boolean>;
  /** Gives the person this role in one project (null: takes them out of it). */
  setProjectRole(userId: string, projectId: string, role: string | null): Promise<void>;
  /** A new member (and a new pending account unless `existing`), with their roles. */
  invite(v: {
    userId: string;
    email: string;
    name: string;
    firstName?: string | null;
    idCode?: string | null;
    languages?: string[];
    grants: Grant[];
    existing: boolean;
  }): Promise<void>;
  member(userId: string): Promise<(Member & { userStatus: string }) | null>;
  setMemberStatus(userId: string, status: MemberStatus): Promise<void>;
  /** Makes the person's open invitation links stop working. */
  voidInvitations(userId: string): Promise<void>;
  /** A new invitation link token; only its hash is stored. */
  issueInvitation(userId: string, ttlHours: number): Promise<string>;
  slug(): Promise<string>;
  /** Revokes the person's live sessions; returns how many. */
  revokeSessions(userId: string): Promise<number>;
  audit(entry: AuditEntry): Promise<void>;
}

export interface UsersRepo {
  inTenant<T>(tenantId: string, fn: (t: UsersTx) => Promise<T>): Promise<T>;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

class MssqlUsersTx extends MssqlTxBase implements UsersTx {
  constructor(
    tx: MssqlTx,
    tenantId: string,
    private readonly people: PeopleStore,
    private readonly sessionStore: SessionsStore,
    private readonly auditStore: AuditStore,
  ) {
    super(tx, tenantId);
  }

  members() {
    return this.people.members(this.tx);
  }
  grants(userId?: string) {
    return this.people.grants(this.tx, userId);
  }
  setGrants(userId: string, grants: Grant[]) {
    return this.people.setGrants(this.tx, this.tenantId, userId, grants);
  }
  workload() {
    return this.people.workload(this.tx);
  }
  existingProjects(ids: string[]) {
    return this.people.existingProjects(this.tx, ids);
  }
  async isMember(userId: string) {
    return !!(await this.people.member(this.tx, userId));
  }
  async setProjectRole(userId: string, projectId: string, role: string | null) {
    const grants = (await this.people.grants(this.tx, userId)).filter(
      (g) => g.projectId !== projectId.toLowerCase(),
    );
    await this.people.setGrants(
      this.tx,
      this.tenantId,
      userId,
      role ? [...grants, { role, projectId }] : grants,
    );
  }
  invite(v: Parameters<UsersTx['invite']>[0]) {
    return this.people.invite(this.tx, { tenantId: this.tenantId, ...v });
  }
  member(userId: string) {
    return this.people.member(this.tx, userId);
  }
  setMemberStatus(userId: string, status: MemberStatus) {
    return this.people.setMemberStatus(this.tx, userId, status);
  }
  voidInvitations(userId: string) {
    // This organisation's links only: one sent by another organisation is not this one's to end.
    return this.sessionStore.voidTokens(this.tx, userId, 'invitation', this.tenantId);
  }
  async issueInvitation(userId: string, ttlHours: number) {
    const raw = randomToken();
    await this.sessionStore.issueToken(this.tx, {
      tenantId: this.tenantId,
      userId,
      purpose: 'invitation',
      tokenHash: sha256Hex(raw),
      expiresAt: new Date(Date.now() + ttlHours * 3600_000),
    });
    return raw;
  }
  async slug() {
    const t = await this.tx
      .selectFrom('tenants')
      .select('slug')
      .where('id', '=', this.tenantId)
      .executeTakeFirstOrThrow();
    return t.slug;
  }
  revokeSessions(userId: string) {
    return this.sessionStore.revokeAllOf(this.tx, userId);
  }
  audit(entry: AuditEntry) {
    return this.auditStore.record(this.tx, this.tenantId, entry);
  }
}

@Injectable()
export class MssqlUsersRepo implements UsersRepo {
  private readonly people = new PeopleStore();
  private readonly sessionStore = new SessionsStore();
  private readonly auditStore = new AuditStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: UsersTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlUsersTx(tx, tenantId, this.people, this.sessionStore, this.auditStore)),
    );
  }
}

export const USERS_REPO = Symbol('USERS_REPO');
