import { randomUUID } from 'node:crypto';
import { readJson } from '../db/mssql/json.js';
import { CLOSED_PROJECT_STATUSES } from '@wansurvey/schema';
import { sql } from 'kysely';
import { instant } from '../db/mssql/instant.js';
import type { MssqlTx } from '../db/mssql/database.js';

/**
 * Sessions and one-time tokens on SQL Server (Kysely), for `auth.service.ts` and `auth.guard.ts`.
 * Sessions belong to
 * an organisation (the transaction of `MssqlDatabase.withTenant`); tokens are global, hashed, and
 * work once.
 */
export interface SessionRow {
  id: string;
  tenantId: string;
  userId: string;
  csrfToken: string;
  mfaState: string;
  mfaMethod: string | null;
  authMethod: string;
  idpTenant: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  /** When the person last proved who they are in this session (null: not known). */
  authenticatedAt: Date | null;
  email: string;
  userStatus: string;
  memberStatus: string;
  rolePermissions: Record<string, unknown>;
  grants: { role: string; projectId: string | null }[];
  /** The organisation's closed or archived projects, with when they were closed. */
  closedProjects: { id: string; closedAt: Date | null }[];
  /** The organisation's draft projects, which do no fieldwork yet (ADR 0003). */
  draftProjects: string[];
}

/** A live session of the person, as their list of sessions shows it (no token, no hash). */
export interface OwnSession {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  authMethod: string;
  userAgent: string | null;
}

const lower = (s: string | null) => (s === null ? null : s.toLowerCase());

export class SessionsStore {
  /**
   * The live session a cookie's token belongs to, with the person, their standing in this
   * organisation, the organisation's role changes and the roles they hold.
   */
  async byToken(tx: MssqlTx, tokenHash: string): Promise<SessionRow | null> {
    const row = await tx
      .selectFrom('sessions as s')
      .innerJoin('users as u', 'u.id', 's.user_id')
      .innerJoin('tenant_members as m', (j) =>
        j.onRef('m.user_id', '=', 's.user_id').onRef('m.tenant_id', '=', 's.tenant_id'),
      )
      .innerJoin('tenants as t', 't.id', 's.tenant_id')
      .select([
        's.id',
        's.tenant_id',
        's.user_id',
        's.csrf_token',
        's.mfa_state',
        's.mfa_method',
        's.auth_method',
        's.idp_tenant',
        's.created_at',
        's.last_seen_at',
        's.expires_at',
        's.authenticated_at',
        'u.email',
        'u.status as user_status',
        'm.status as member_status',
        't.role_permissions',
      ])
      .where('s.token_hash', '=', tokenHash)
      .where('s.revoked_at', 'is', null)
      .executeTakeFirst();
    if (!row) return null;
    const grants = await tx
      .selectFrom('memberships')
      .select(['role', 'project_id'])
      .where('user_id', '=', row.user_id)
      .execute();
    // Fieldwork is over in these: field roles no longer reach them (`withoutClosedProjects`).
    // And these are still being set up: no fieldwork until they are opened (ADR 0003).
    const shut = await tx
      .selectFrom('projects')
      .select(['id', 'status', 'closed_at'])
      .where('status', 'in', [...CLOSED_PROJECT_STATUSES, 'draft'])
      .execute();
    const closed = shut.filter((p) => p.status !== 'draft');
    return {
      id: row.id.toLowerCase(),
      tenantId: row.tenant_id.toLowerCase(),
      userId: row.user_id.toLowerCase(),
      csrfToken: row.csrf_token,
      mfaState: row.mfa_state,
      mfaMethod: row.mfa_method,
      authMethod: row.auth_method,
      idpTenant: row.idp_tenant,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: new Date(row.expires_at),
      authenticatedAt: row.authenticated_at,
      email: row.email,
      userStatus: row.user_status,
      memberStatus: row.member_status,
      rolePermissions: readJson<Record<string, unknown>>(row.role_permissions),
      grants: grants.map((g) => ({ role: g.role, projectId: lower(g.project_id) })),
      closedProjects: closed.map((p) => ({ id: p.id.toLowerCase(), closedAt: p.closed_at })),
      draftProjects: shut.filter((p) => p.status === 'draft').map((p) => p.id.toLowerCase()),
    };
  }

  async open(
    tx: MssqlTx,
    v: {
      tenantId: string;
      userId: string;
      tokenHash: string;
      csrfToken: string;
      mfaState: string;
      mfaMethod: string | null;
      authMethod: string;
      idpTenant: string | null;
      ip: string | null;
      userAgent: string | null;
      expiresAt: Date;
      /** When the person proved who they are (null or absent: not known). */
      authenticatedAt?: Date | null;
      /** The organisation the person opened last; updated when it differs. */
      lastTenantId?: string | null;
    },
  ): Promise<string> {
    const id = randomUUID();
    await tx
      .insertInto('sessions')
      .values({
        id,
        tenant_id: v.tenantId,
        user_id: v.userId,
        token_hash: v.tokenHash,
        csrf_token: v.csrfToken,
        mfa_state: v.mfaState,
        mfa_method: v.mfaMethod,
        auth_method: v.authMethod,
        idp_tenant: v.idpTenant,
        ip: v.ip,
        user_agent: v.userAgent,
        expires_at: instant(v.expiresAt),
        authenticated_at: v.authenticatedAt ? instant(v.authenticatedAt) : null,
      })
      .execute();
    if (v.lastTenantId?.toLowerCase() !== v.tenantId.toLowerCase())
      await tx
        .updateTable('users')
        .set({ last_tenant_id: v.tenantId })
        .where('id', '=', v.userId)
        .execute();
    return id;
  }

  async touch(tx: MssqlTx, id: string, at = new Date()): Promise<void> {
    await tx
      .updateTable('sessions')
      .set({ last_seen_at: instant(at) })
      .where('id', '=', id)
      .execute();
  }

  async revoke(tx: MssqlTx, id: string, at = new Date()): Promise<void> {
    await tx
      .updateTable('sessions')
      .set({ revoked_at: instant(at) })
      .where('id', '=', id)
      .execute();
  }

  /**
   * Sets the second-factor state of a session (a code entered, or enrolment done); `authenticatedAt`
   * when that completed a sign-in.
   */
  async setMfa(
    tx: MssqlTx,
    id: string,
    v: { state: string; method: string | null; authenticatedAt?: Date },
  ): Promise<void> {
    await tx
      .updateTable('sessions')
      .set({
        mfa_state: v.state,
        mfa_method: v.method,
        ...(v.authenticatedAt ? { authenticated_at: instant(v.authenticatedAt) } : {}),
      })
      .where('id', '=', id)
      .execute();
  }

  /** Records that the person proved who they are again in this session (re-authentication). */
  async authenticated(tx: MssqlTx, id: string, at: Date): Promise<void> {
    await tx
      .updateTable('sessions')
      .set({ authenticated_at: instant(at) })
      .where('id', '=', id)
      .where('revoked_at', 'is', null)
      .execute();
  }

  /**
   * The person's live sessions in the organisation in context, the most recently used first:
   * not revoked, not past their end, and used within `idleSince` (an idle one has ended, even if
   * no request has revoked it yet).
   */
  async listOf(tx: MssqlTx, userId: string, now: Date, idleSince: Date): Promise<OwnSession[]> {
    const rows = await tx
      .selectFrom('sessions')
      .select(['id', 'created_at', 'last_seen_at', 'auth_method', 'user_agent'])
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', instant(now))
      .where('last_seen_at', '>', instant(idleSince))
      .orderBy('last_seen_at', 'desc')
      .orderBy('id')
      .execute();
    return rows.map((r) => ({
      id: r.id.toLowerCase(),
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      authMethod: r.auth_method,
      userAgent: r.user_agent,
    }));
  }

  /** Revokes one of the person's live sessions here; false when there is none of theirs by that id. */
  async revokeOwn(tx: MssqlTx, userId: string, id: string, at = new Date()): Promise<boolean> {
    const res = await tx
      .updateTable('sessions')
      .set({ revoked_at: instant(at) })
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  }

  /** Revokes the person's live sessions here but `keepId`; returns how many. */
  async revokeOthers(tx: MssqlTx, userId: string, keepId: string, at = new Date()) {
    const res = await tx
      .updateTable('sessions')
      .set({ revoked_at: instant(at) })
      .where('user_id', '=', userId)
      .where('id', '<>', keepId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows);
  }

  /**
   * Revokes every live session of the organisation in context (an incident: `ops/revoke-access`);
   * returns how many. `dryRun`: only counts them.
   */
  async revokeTenant(tx: MssqlTx, dryRun: boolean, at = new Date()): Promise<number> {
    if (dryRun) {
      const r = await tx
        .selectFrom('sessions')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', instant(at))
        .executeTakeFirst();
      return Number(r?.n ?? 0);
    }
    const res = await tx
      .updateTable('sessions')
      .set({ revoked_at: instant(at) })
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', instant(at))
      .executeTakeFirst();
    return Number(res.numUpdatedRows);
  }

  /** Revokes the person's live sessions in the organisation in context; returns how many. */
  async revokeAllOf(tx: MssqlTx, userId: string, at = new Date()): Promise<number> {
    const res = await tx
      .updateTable('sessions')
      .set({ revoked_at: instant(at) })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows);
  }

  /** Revokes the person's live sessions in every organisation (password reset). */
  async revokeEverywhere(tx: MssqlTx, userId: string): Promise<number> {
    const res = await sql<{ n: number }>`EXEC revoke_user_sessions ${userId}`.execute(tx);
    return res.rows[0]?.n ?? 0;
  }

  // ─── One-time tokens ────────────────────────────────────────────────────────────────

  async issueToken(
    tx: MssqlTx,
    v: {
      tenantId: string | null;
      userId: string;
      purpose: string;
      tokenHash: string;
      expiresAt: Date;
    },
  ): Promise<void> {
    await tx
      .insertInto('user_tokens')
      .values({
        id: randomUUID(),
        tenant_id: v.tenantId,
        user_id: v.userId,
        purpose: v.purpose,
        token_hash: v.tokenHash,
        expires_at: instant(v.expiresAt),
      })
      .execute();
  }

  /** Whether a token was issued, and whether it still works. */
  async tokenState(tx: MssqlTx, tokenHash: string): Promise<'live' | 'spent' | null> {
    const r = await tx
      .selectFrom('user_tokens')
      .select(['used_at', 'expires_at'])
      .where('token_hash', '=', tokenHash)
      .executeTakeFirst();
    if (!r) return null;
    return r.used_at === null && new Date(r.expires_at).getTime() > Date.now() ? 'live' : 'spent';
  }

  /** Uses a live token once: true for the one call that gets it, even when two race. */
  async useToken(tx: MssqlTx, tokenHash: string): Promise<boolean> {
    const res = await tx
      .updateTable('user_tokens')
      .set({ used_at: instant(new Date()) })
      .where('token_hash', '=', tokenHash)
      .where('used_at', 'is', null)
      .where('expires_at', '>', instant(new Date()))
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  }

  /**
   * How many tokens of the purpose the person was given since `since`, used or not. The account's
   * row is locked first, so two requests of the same person count (and then issue) in turn.
   */
  async countRecentTokens(
    tx: MssqlTx,
    userId: string,
    purpose: string,
    since: Date,
  ): Promise<number> {
    await sql`SELECT 1 FROM users WITH (UPDLOCK, ROWLOCK) WHERE id = ${userId}`.execute(tx);
    const r = await tx
      .selectFrom('user_tokens')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('user_id', '=', userId)
      .where('purpose', '=', purpose)
      .where('created_at', '>', instant(since))
      .executeTakeFirst();
    return Number(r?.n ?? 0);
  }

  /**
   * Voids the person's unused tokens of the purpose (a new invitation replaces the last);
   * `tenantId`: only that organisation's (another organisation's invitation stays good).
   */
  async voidTokens(tx: MssqlTx, userId: string, purpose: string, tenantId?: string): Promise<void> {
    let q = tx
      .updateTable('user_tokens')
      .set({ used_at: instant(new Date()) })
      .where('user_id', '=', userId)
      .where('purpose', '=', purpose)
      .where('used_at', 'is', null);
    if (tenantId) q = q.where('tenant_id', '=', tenantId);
    await q.execute();
  }
}
