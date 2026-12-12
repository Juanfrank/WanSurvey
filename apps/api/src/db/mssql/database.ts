import { HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder, type Selectable, type Transaction } from 'kysely';
import { contactSeal } from '../../common/keys.js';
import { log } from '../../common/log.js';
import { isUuid } from '../common.js';
import {
  createMssqlDb,
  DEFAULT_APP_NAME,
  discardConnection,
  isTransient,
  mssqlNumber,
  type MssqlOptions,
} from './connection.js';
import { MssqlProbe } from './probe.js';
import { inTransactionScope, outsideTransaction } from './tx-scope.js';
import type { MssqlSchema } from './schema.js';

export type MssqlTx = Transaction<MssqlSchema>;

/** A table's row as read, for the rows of the owner procedures below. */
type Row<T extends keyof MssqlSchema> = Selectable<MssqlSchema[T]>;

/** Lookups by a public key (link token, slug) that find the organisation before any context. */
export type PublicLookup =
  'invitation_by_token' | 'open_link_by_slug' | 'feedback_point_by_slug' | 'share_link_by_hash';
const LOOKUP_PARAM: Record<PublicLookup, string> = {
  invitation_by_token: 'hash',
  open_link_by_slug: 'slug',
  feedback_point_by_slug: 'slug',
  share_link_by_hash: 'hash',
};

/** Deadlock victim: the transaction rolled back entirely, so it can simply run again. */
const DEADLOCK = 1205;
/** The lock wait exceeded LOCK_TIMEOUT. */
const LOCK_TIMEOUT = 1222;
/** Tries of a transaction that keeps being chosen as the deadlock victim. */
const ATTEMPTS = 3;
/**
 * The waits before each new try after a transient error (`isTransient`: Azure SQL failing over or
 * out of resources, a connection lost), each give or take a quarter at random so that the
 * requests a failover broke do not all come back at once. Once they are spent: 503 BUSY.
 */
const TRANSIENT_BACKOFF_MS = [200, 800, 2_000];

/**
 * Whether a failure may be tried again: a transient database error (`isTransient`), unless it was
 * already answered (an HTTP error, such as the 503 BUSY of a read that spent its own tries).
 */
const mayRetry = (e: unknown) => !(e instanceof HttpException) && isTransient(e);

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const jitter = (ms: number) => Math.round(ms * (0.75 + Math.random() * 0.5));

/** The SQL Server number or driver code of an error, for the log (never its message). */
function errorKind(e: unknown): string {
  const n = mssqlNumber(e);
  if (n !== undefined) return `error ${n}`;
  type Coded = { code?: unknown; cause?: unknown } | undefined;
  for (let x = e as Coded, i = 0; x && i < 4; i++) {
    if (Array.isArray(x)) x = x[0] as Coded;
    if (typeof x?.code === 'string') return x.code;
    x = x?.cause as Coded;
  }
  return 'unknown error';
}

/**
 * Both keys of the context in one batch, to a value or to NULL. Sent first in every transaction,
 * so that what a connection carries from before (a failed clean-up) can never be seen, and again
 * at its end to clear them.
 */
function setContext(tx: MssqlTx, tenantId: string | null, userId: string | null) {
  return sql`EXEC sp_set_session_context @key = N'tenant_id', @value = ${tenantId};
    EXEC sp_set_session_context @key = N'user_id', @value = ${userId};`.execute(tx);
}

export interface MssqlLimits {
  /** How long a statement may wait for a lock (ms); -1: forever. */
  lockTimeoutMs: number;
}

/**
 * `withTenant`: a transaction whose SESSION_CONTEXT
 * carries the organisation, which the security policy (mssql/0001) filters every row by.
 * SESSION_CONTEXT belongs to the connection, not the transaction, and pooled connections are
 * reused: both keys (organisation and person) are set first thing in every transaction, to a value
 * or to NULL, and cleared before it ends; a connection whose clearing failed is closed rather than
 * pooled again (`discardConnection`). So a connection never carries one organisation's context
 * into another's work, even one that sets no organisation (`withUser`).
 */
type SsoRow = Pick<Row<'tenants'>, 'slug'> &
  Pick<Row<'tenant_sso'>, 'tenant_id' | 'entra_tenant_id' | 'client_id' | 'enabled'>;
const ssoPublic = (r: SsoRow) => ({
  tenantId: r.tenant_id.toLowerCase(),
  slug: r.slug,
  entraTenantId: r.entra_tenant_id,
  clientId: r.client_id,
  enabled: !!r.enabled,
});

/**
 * Whether an organisation may be opened by this process. Single-tenant mode (`Tenancy`) sets one:
 * every other organisation in the database is closed, computed from the configuration at run time
 * and never stored, so turning the mode off opens them all again.
 */
export type TenantFence = (tenantId: string) => Promise<boolean>;

/**
 * A closed organisation (single-tenant mode) was asked for: it answers as something that does not
 * exist, so nothing tells that it is there.
 */
export class TenantClosedError extends NotFoundException {
  constructor() {
    super({ code: 'NOT_FOUND', message: 'Not found' });
    this.name = 'TenantClosedError';
  }
}

/** The answer when the database cannot take more work right now (a lock, or a connection). */
export function busy(cause?: unknown): ServiceUnavailableException {
  return new ServiceUnavailableException(
    { code: 'BUSY', message: 'The server is busy; please try again in a moment' },
    cause === undefined ? undefined : { cause },
  );
}

export class MssqlDatabase {
  readonly db: Kysely<MssqlSchema>;
  private gate: TenantFence | null = null;
  private gateReady: (() => Promise<unknown>) | null = null;
  /** The health check's own connection (see `probe`). */
  private readonly prober: MssqlProbe;
  /** Set by `destroy`: connections that end now were closed here, and nothing is tried again. */
  private closing = false;

  constructor(url: string, opts: MssqlOptions & Partial<MssqlLimits> = {}, limits?: MssqlLimits) {
    const lockTimeoutMs = limits?.lockTimeoutMs ?? opts.lockTimeoutMs ?? 5_000;
    // `scope`: a connection asked of this pool inside one of its own transactions is reported
    // (`tx-scope.ts`).
    this.db = createMssqlDb<MssqlSchema>(url, { ...opts, lockTimeoutMs, scope: this });
    this.prober = new MssqlProbe(url, `${opts.appName ?? DEFAULT_APP_NAME}-health`);
  }

  /**
   * Closes every organisation `opens` refuses (single-tenant mode): `withTenant` answers as not
   * found, a public link of one finds nothing, and the lookups and lists that work across
   * organisations (jobs, sign-in, keys, links) leave them out. Null opens every organisation.
   * `ready`, when the fence may have to read the database to answer: called before a transaction
   * that asks the fence inside it (`withTenantOf`), so that the read does not happen there.
   */
  fence(opens: TenantFence | null, ready?: () => Promise<unknown>): void {
    this.gate = opens;
    this.gateReady = opens ? (ready ?? null) : null;
  }

  /** Whether the organisation may be opened here (always, without a fence). */
  async opens(tenantId: string): Promise<boolean> {
    return !this.gate || this.gate(tenantId.toLowerCase());
  }

  /**
   * Only to honour a person's opt-out (an SMS stop word, a hard bounce or complaint reported by the
   * mail provider), which must hold once a closed organisation opens again: the work runs in the
   * organisation whatever the fence. Never for anything that reads or sends.
   */
  async withTenantForOptOut<T>(tenantId: string, fn: (tx: MssqlTx) => Promise<T>): Promise<T> {
    if (!isUuid(tenantId)) throw new Error('Invalid tenant id');
    return this.run(
      async () => tenantId,
      (tx) => fn(tx),
    );
  }

  /**
   * Only for the retention the organisation set for itself (personal data anonymised or sealed,
   * recordings and export files deleted when their period ends): it keeps running while the
   * organisation is closed in single-tenant mode, so being closed never keeps personal data past
   * its period. Never for anything that sends, or answers a request.
   */
  async withTenantForRetention<T>(tenantId: string, fn: (tx: MssqlTx) => Promise<T>): Promise<T> {
    return this.withTenantForOptOut(tenantId, fn);
  }

  /** Every organisation whatever the fence, for the retention jobs only (`withTenantForRetention`). */
  async allTenantIdsForRetention(): Promise<string[]> {
    const res = await this.read(sql<{ tenant_id: string }>`EXEC all_tenant_ids`);
    return res.rows.map((r) => r.tenant_id.toLowerCase());
  }

  /**
   * Every organisation of the database, for an operator's command run by hand (an incident:
   * `auth/revoke-access.ts`); never for anything that answers a request.
   */
  async allTenantIdsForOperator(): Promise<string[]> {
    return this.allTenantIdsForRetention();
  }

  /** The items whose organisation may be opened here. */
  private async open<T>(items: T[], tenantOf: (item: T) => string | null): Promise<T[]> {
    if (!this.gate) return items;
    const out: T[] = [];
    for (const item of items) {
      const t = tenantOf(item);
      if (t === null || (await this.opens(t))) out.push(item);
    }
    return out;
  }

  /**
   * `userId`, when given, pins the acting person too (SESSION_CONTEXT 'user_id'), which lets them
   * change their own global account.
   */
  async withTenant<T>(
    tenantId: string,
    fn: (tx: MssqlTx) => Promise<T>,
    userId?: string,
  ): Promise<T> {
    if (!isUuid(tenantId)) throw new Error('Invalid tenant id');
    if (userId !== undefined && !isUuid(userId)) throw new Error('Invalid user id');
    if (!(await this.opens(tenantId))) throw new TenantClosedError();
    return this.run(
      async () => tenantId,
      (tx) => fn(tx),
      userId,
    );
  }

  /** User context only, for account-level changes that belong to no organisation. */
  async withUser<T>(userId: string, fn: (tx: MssqlTx) => Promise<T>): Promise<T> {
    if (!isUuid(userId)) throw new Error('Invalid user id');
    return this.run(
      async () => null,
      (tx) => fn(tx),
      userId,
    );
  }

  /**
   * Finds a link's organisation and works in it in one transaction: the lookup (a procedure that
   * runs as the owner) and the context are set before anything else. `fn` gets
   * null when nothing matches (and no context is set then, so it sees nothing).
   */
  async withTenantOf<T>(
    lookup: PublicLookup,
    key: string,
    fn: (tx: MssqlTx, found: { id: string; tenantId: string } | null) => Promise<T>,
  ): Promise<T> {
    let found: { id: string; tenantId: string } | null = null;
    // Before the transaction: the fence answers from what it knows, without a connection of its
    // own while this one is held.
    await this.gateReady?.();
    return this.run(
      async (tx) => {
        const res = await sql<{
          id: string;
          tenant_id: string;
        }>`EXEC ${sql.raw(`${lookup}`)} ${sql.raw(`@${LOOKUP_PARAM[lookup]}`)} = ${key}`.execute(
          tx,
        );
        const r = res.rows[0];
        found = r ? { id: r.id.toLowerCase(), tenantId: r.tenant_id.toLowerCase() } : null;
        // A closed organisation's link is no link at all (the same answer as an unknown one).
        // The fence was made ready before the transaction; it reads the database here only if
        // the first organisation appeared in between (single-tenant mode, `Tenancy.tenantId`):
        // that one read is let through rather than failing the request.
        const tenantId = found?.tenantId;
        if (tenantId && !(await outsideTransaction(() => this.opens(tenantId)))) found = null;
        return found?.tenantId ?? null;
      },
      (tx) => fn(tx, found),
    );
  }

  /**
   * The shared transaction: limits, then the context `prepare` decides, cleared at the end.
   *
   * Tried again when chosen as a deadlock victim, and after a transient error (`isTransient`) with
   * a growing wait (`TRANSIENT_BACKOFF_MS`), but only while COMMIT has not been sent: once the body
   * is done, a failure may have come after the commit took effect, and running the work again
   * could do it twice, so that error is reported as it is. Transient errors to the last try answer
   * 503 BUSY (Retry-After). `fn` may run more than once: it must not act outside the database in a
   * way that cannot be repeated (it already had to, for deadlocks).
   */
  private async run<T>(
    prepare: (tx: MssqlTx) => Promise<string | null>,
    fn: (tx: MssqlTx) => Promise<T>,
    userId?: string,
  ): Promise<T> {
    let deadlocks = 0;
    let transients = 0;
    for (;;) {
      // SQL Server ends the transaction itself on a deadlock or an error thrown by a trigger;
      // Kysely's own rollback then fails ("no corresponding BEGIN TRANSACTION") and hides the
      // real error. Keep the first error and report it.
      let original: unknown;
      // Set when the body is done: Kysely sends COMMIT next.
      // Set inside the transaction's callback: typed this way so the check below is not narrowed.
      let committing = false as boolean;
      try {
        // The body runs in the pool's transaction scope: asking the pool for another connection
        // meanwhile is reported (`checkNotNested`).
        return await this.db.transaction().execute((tx) =>
          inTransactionScope(this, async () => {
            let value!: T;
            try {
              const tenantId = await prepare(tx);
              await setContext(tx, tenantId, userId ?? null);
              value = await fn(tx);
            } catch (e) {
              original = e;
              throw e;
            } finally {
              // Before the commit or rollback, on the same connection. If it fails, the
              // connection may keep this context: it is closed instead of pooled again, and the
              // transaction fails (rolled back) unless it already had.
              try {
                await setContext(tx, null, null);
              } catch (cleanup) {
                await discardConnection(tx).catch(() => undefined);
                // A connection lost (a failover) cannot clear anything, nor carry anything on.
                if (!isTransient(cleanup))
                  log().warn(
                    { context: 'Database', err: cleanup },
                    'Could not clear the session context; the connection is closed',
                  );
                // eslint-disable-next-line no-unsafe-finally
                if (original === undefined) throw (original = cleanup);
              }
            }
            committing = true;
            return value;
          }),
        );
      } catch (caught) {
        const e = original !== undefined ? original : caught;
        const n = mssqlNumber(e);
        if (n === DEADLOCK && ++deadlocks < ATTEMPTS) {
          await sleep(20 * deadlocks + Math.random() * 50);
          continue;
        }
        if (n === LOCK_TIMEOUT) throw busy();
        if (!committing && mayRetry(e)) {
          await this.backOff(e, ++transients, 'a transaction');
          continue;
        }
        throw e;
      }
    }
  }

  /**
   * One statement outside any transaction (an owner procedure that only reads, or one whose
   * effect is the same however many times it runs), tried again after a transient error like a
   * transaction (`run`); 503 BUSY after the last try. Never for one that counts something.
   */
  private async retrying<T>(what: string, statement: () => Promise<T>): Promise<T> {
    for (let transients = 0; ;) {
      try {
        return await statement();
      } catch (e) {
        if (!mayRetry(e)) throw e;
        await this.backOff(e, ++transients, what);
      }
    }
  }

  /**
   * After a transient error: waits before try number `tries` + 1 (`TRANSIENT_BACKOFF_MS`), or
   * answers 503 BUSY once the tries are spent, or at once while the pool closes (its own
   * connections end then, which looks the same).
   */
  private async backOff(e: unknown, tries: number, what: string): Promise<void> {
    const wait = this.closing ? undefined : TRANSIENT_BACKOFF_MS[tries - 1];
    if (wait === undefined) {
      log().warn(
        { context: 'Database', err: e },
        `Transient database error (${errorKind(e)}) in ${what}, ${this.closing ? 'while closing' : 'on every try'}; answered busy`,
      );
      throw busy(e);
    }
    const ms = jitter(wait);
    log().warn(
      { context: 'Database', attempt: tries },
      `Transient database error (${errorKind(e)}) in ${what}; trying again in ${ms} ms`,
    );
    await sleep(ms);
  }

  /**
   * An owner procedure that only reads (or `account_succeeded`, which sets the same values
   * however many times it runs), tried again after a transient error (`retrying`, named in the
   * log by the procedure). `account_attempt` and `account_failed` count, and are never repeated.
   */
  private read<R>(query: RawBuilder<R>) {
    const what = /EXEC\s+(\w+)/.exec(query.compile(this.db).sql)?.[1] ?? 'a statement';
    return this.retrying(what, () => query.execute(this.db));
  }

  /** An organisation's id by slug, before any session (a procedure that runs as the owner). */
  async tenantIdBySlug(slug: string): Promise<string | null> {
    const res = await this.read(
      sql<Pick<Row<'tenants'>, 'id'>>`EXEC tenant_id_by_slug @slug = ${slug}`,
    );
    const id = res.rows[0]?.id.toLowerCase() ?? null;
    return id && (await this.opens(id)) ? id : null;
  }

  // Sign-in lookups run before any organisation or person is known, through owner procedures.

  async userByEmail(email: string): Promise<{
    id: string;
    password_hash: string | null;
    status: string;
    totp_enabled: boolean;
    last_tenant_id: string | null;
  } | null> {
    const res = await this.read(
      sql<
        Pick<Row<'users'>, 'id' | 'password_hash' | 'status' | 'totp_enabled' | 'last_tenant_id'>
      >`EXEC auth_user_by_email @email = ${email}`,
    );
    return res.rows[0] ?? null;
  }

  /** The organisation and id of a live share link, from the hash of its token. */
  async shareLinkByHash(hash: string): Promise<{ id: string; tenantId: string } | null> {
    const res = await this.read(sql<Pick<Row<'share_links'>, 'id' | 'tenant_id'>>`
      EXEC share_link_by_hash @hash = ${hash}`);
    const r = res.rows[0];
    if (!r || !(await this.opens(r.tenant_id))) return null;
    return { id: r.id.toLowerCase(), tenantId: r.tenant_id.toLowerCase() };
  }

  /** The organisation of an invitation (a mail provider's event carries only its id). */
  async invitationTenant(id: string, opts: { evenClosed?: boolean } = {}): Promise<string | null> {
    if (!isUuid(id)) return null;
    const res = await this.read(sql<Pick<Row<'invitations'>, 'tenant_id'>>`
      EXEC invitation_tenant @id = ${id}`);
    const t = res.rows[0]?.tenant_id.toLowerCase() ?? null;
    return t && (opts.evenClosed || (await this.opens(t))) ? t : null;
  }

  /** The organisations with invitations or reminders to send. */
  async tenantsWithMailDue(): Promise<string[]> {
    const res = await this.read(
      sql<Pick<Row<'invitations'>, 'tenant_id'>>`EXEC tenants_with_mail_due`,
    );
    return this.open(
      res.rows.map((r) => r.tenant_id.toLowerCase()),
      (t) => t,
    );
  }

  /** The organisations with web notifications due. */
  async tenantsWithPushDue(): Promise<string[]> {
    const res = await this.read(
      sql<Pick<Row<'push_outbox'>, 'tenant_id'>>`EXEC tenants_with_push_due`,
    );
    return this.open(
      res.rows.map((r) => r.tenant_id.toLowerCase()),
      (t) => t,
    );
  }

  /** The organisations that invited this address (an SMS reply carries only the number). */
  async tenantsInvitedAt(address: string, opts: { evenClosed?: boolean } = {}): Promise<string[]> {
    const res = await this.read(sql<Pick<Row<'invitations'>, 'tenant_id'>>`
      EXEC tenants_invited_at @address = ${address}, @hash = ${contactSeal.hash(address)}`);
    const all = res.rows.map((r) => r.tenant_id.toLowerCase());
    return opts.evenClosed ? all : this.open(all, (t) => t);
  }

  /** The organisations with webhook deliveries due. */
  async tenantsWithWebhooksDue(): Promise<string[]> {
    const res = await this.read(
      sql<Pick<Row<'webhook_deliveries'>, 'tenant_id'>>`EXEC tenants_with_webhooks_due`,
    );
    return this.open(
      res.rows.map((r) => r.tenant_id.toLowerCase()),
      (t) => t,
    );
  }

  /** Every organisation, for nightly jobs. */
  async allTenantIds(): Promise<string[]> {
    const res = await this.read(sql<{ tenant_id: string }>`EXEC all_tenant_ids`);
    return this.open(
      res.rows.map((r) => r.tenant_id.toLowerCase()),
      (t) => t,
    );
  }

  /**
   * Every organisation with its slug and creation time, oldest first, whatever the fence: how
   * single-tenant mode chooses the one it serves. A row is read in the organisation's own context
   * (row-level security), as nothing else may read `tenants` across organisations.
   */
  async everyTenant(): Promise<{ id: string; slug: string; createdAt: Date }[]> {
    const res = await this.read(sql<{ tenant_id: string }>`EXEC all_tenant_ids`);
    const out: { id: string; slug: string; createdAt: Date }[] = [];
    for (const { tenant_id } of res.rows) {
      const id = tenant_id.toLowerCase();
      const row = await this.run(
        async () => id,
        (tx) =>
          tx
            .selectFrom('tenants')
            .select(['slug', 'created_at'])
            .where('id', '=', id)
            .executeTakeFirst(),
      );
      if (row) out.push({ id, slug: row.slug, createdAt: new Date(row.created_at) });
    }
    return out.sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1),
    );
  }

  /** The account an external identity is linked to, in any organisation. */
  async userByIdentity(issuer: string, subject: string): Promise<string | null> {
    const res = await this.read(sql<Pick<Row<'user_identities'>, 'user_id'>>`
      EXEC user_by_identity @issuer = ${issuer}, @subject = ${subject}`);
    return res.rows[0]?.user_id.toLowerCase() ?? null;
  }

  /** Who a live one-time token belongs to (the link carries only the token). */
  async peekUserToken(
    tokenHash: string,
    purpose: string,
  ): Promise<{ user_id: string; tenant_id: string | null } | null> {
    const res = await this.read(sql<Pick<Row<'user_tokens'>, 'user_id' | 'tenant_id'>>`
      EXEC peek_user_token @token_hash = ${tokenHash}, @purpose = ${purpose}`);
    const r = res.rows[0];
    // A token for a closed organisation (an invitation to it) is no token here.
    if (!r || (r.tenant_id && !(await this.opens(r.tenant_id)))) return null;
    return r;
  }

  /** The key a request presents, before any organisation is known (the caller checks it). */
  async apiKeyLookup(keyId: string) {
    const res = await this.read(
      sql<
        Pick<
          Row<'api_keys'>,
          | 'id'
          | 'tenant_id'
          | 'secret_hash'
          | 'scopes'
          | 'project_id'
          | 'allowed_ips'
          | 'expires_at'
          | 'created_by'
          | 'revoked_at'
        >
      >`EXEC api_key_lookup @key_id = ${keyId}`,
    );
    const r = res.rows[0];
    return r && (await this.opens(r.tenant_id)) ? r : null;
  }

  /** Until when the account is locked after failed attempts; null when it is not. */
  async accountLockedUntil(userId: string): Promise<Date | null> {
    const res = await this.read(sql<{ until: Date | null }>`
      EXEC account_locked_until @user_id = ${userId}`);
    return res.rows[0]?.until ? new Date(res.rows[0].until) : null;
  }

  /** Counts a failed password or code; returns the end of the lock it caused, if any. */
  async accountFailed(userId: string, max: number, lockSeconds: number): Promise<Date | null> {
    const res = await sql<{ until: Date | null }>`
      EXEC account_failed @user_id = ${userId}, @max = ${max}, @lock_seconds = ${lockSeconds}`.execute(
      this.db,
    );
    return res.rows[0]?.until ? new Date(res.rows[0].until) : null;
  }

  /**
   * Counts an attempt before it is checked (`account_attempt`): `lockedUntil` when the account
   * was already locked (do not check it), `locksAt` when this attempt was the last one allowed.
   */
  async accountAttempt(
    userId: string,
    max: number,
    lockSeconds: number,
  ): Promise<{ lockedUntil: Date | null; locksAt: Date | null }> {
    const res = await sql<{ locked_until: Date | null; locks_at: Date | null }>`
      EXEC account_attempt @user_id = ${userId}, @max = ${max}, @lock_seconds = ${lockSeconds}`.execute(
      this.db,
    );
    const r = res.rows[0];
    return {
      lockedUntil: r?.locked_until ? new Date(r.locked_until) : null,
      locksAt: r?.locks_at ? new Date(r.locks_at) : null,
    };
  }

  async accountSucceeded(userId: string): Promise<void> {
    await this.read(sql`EXEC account_succeeded @user_id = ${userId}`);
  }

  /** Organisations the person is an active member of (or every membership). */
  /**
   * `evenClosed`: closed organisations too, for the security checks that ask where an account
   * belongs (linking a Microsoft identity), never for what opens an organisation.
   */
  async userTenants(
    userId: string,
    includeInactive = false,
    evenClosed = false,
  ): Promise<{ id: string; slug: string; name: string; memberStatus: string }[]> {
    const res = await this.read(sql<
      Pick<Row<'tenants'>, 'id' | 'slug' | 'name'> & { member_status: string }
    >`
      EXEC user_tenants @user_id = ${userId}, @include_inactive = ${includeInactive ? 1 : 0}`);
    const all = res.rows.map((r) => ({
      id: r.id.toLowerCase(),
      slug: r.slug,
      name: r.name,
      memberStatus: r.member_status,
    }));
    return evenClosed ? all : this.open(all, (t) => t.id);
  }

  /** Which of the organisations require Microsoft sign-in, and through which directory. */
  async ssoEnforcedTenants(
    tenantIds: string[],
  ): Promise<{ tenantId: string; entraTenantId: string }[]> {
    if (tenantIds.length === 0) return [];
    const res = await this.read(sql<Pick<Row<'tenant_sso'>, 'tenant_id' | 'entra_tenant_id'>>`
      EXEC sso_enforced_tenants @tenant_ids = ${JSON.stringify(tenantIds)}`);
    return this.open(
      res.rows.map((r) => ({
        tenantId: r.tenant_id.toLowerCase(),
        entraTenantId: r.entra_tenant_id,
      })),
      (t) => t.tenantId,
    );
  }

  /** Public Microsoft settings of an organisation by slug (never the secret). */
  async ssoConfigBySlug(slug: string) {
    const res = await this.read(sql<SsoRow>`EXEC sso_config_by_slug @slug = ${slug}`);
    const r = res.rows[0] ? ssoPublic(res.rows[0]) : null;
    return r && (await this.opens(r.tenantId)) ? r : null;
  }

  async ssoTenantsForDomain(domain: string) {
    const res = await this.read(sql<SsoRow>`EXEC sso_tenants_for_domain @domain = ${domain}`);
    return this.open(res.rows.map(ssoPublic), (t) => t.tenantId);
  }

  /**
   * Runs `fn` only if no other session holds the application lock `resource` (`sp_getapplock`,
   * exclusive, without waiting), so two processes on the same database (a second instance, a
   * staging slot) never run it at the same time. The lock belongs to a transaction of its own,
   * held open on one pooled connection for the whole run: it ends with the commit, and also when
   * the connection drops, so a lock is never left behind. `fn` does its work on other
   * connections; the transaction itself only holds the lock. `ran: false`: someone else holds it.
   */
  async withAppLock<T>(
    resource: string,
    fn: () => Promise<T>,
  ): Promise<{ ran: true; value: T } | { ran: false }> {
    let original: unknown;
    try {
      return await this.db.transaction().execute(async (tx) => {
        const got = await sql<{ r: number }>`
          DECLARE @r int;
          EXEC @r = sp_getapplock @Resource = ${resource}, @LockMode = 'Exclusive',
            @LockOwner = 'Transaction', @LockTimeout = 0;
          SELECT @r AS r;`.execute(tx);
        if ((got.rows[0]?.r ?? -1) < 0) return { ran: false as const };
        try {
          return { ran: true as const, value: await fn() };
        } catch (e) {
          original = e;
          throw e;
        }
      });
    } catch (caught) {
      // The rollback of a transaction SQL Server already ended would hide the real error.
      throw original !== undefined ? original : caught;
    }
  }

  /** When a scheduled job last ran in this installation (`job_schedule_runs`); null: never seen. */
  async scheduleLastRun(name: string): Promise<Date | null> {
    const row = await this.retrying('the last run of a schedule', () =>
      this.db
        .selectFrom('job_schedule_runs')
        .select('last_run_at')
        .where('name', '=', name)
        .executeTakeFirst(),
    );
    return row ? new Date(row.last_run_at) : null;
  }

  /**
   * Records that a scheduled job ran at `at`. `onlyIfNew`: only when the job has no row yet (the
   * first start that knows the schedule), never moving a recorded run.
   */
  async recordScheduleRun(name: string, at: Date, onlyIfNew = false): Promise<void> {
    await this.retrying('the run of a schedule', () =>
      sql`
        MERGE job_schedule_runs WITH (HOLDLOCK) AS t
        USING (SELECT ${name} AS name) AS s ON t.name = s.name
        WHEN NOT MATCHED THEN INSERT (name, last_run_at) VALUES (s.name, ${at})
        ${onlyIfNew ? sql`` : sql`WHEN MATCHED AND t.last_run_at < ${at} THEN UPDATE SET last_run_at = ${at}`};`.execute(
        this.db,
      ),
    );
  }

  /**
   * Whether the database answers, within 3 s, on a connection of its own: a health check never
   * waits behind the requests in the pool (`MssqlProbe`).
   */
  probe(): Promise<boolean> {
    return this.prober.probe();
  }

  async destroy(): Promise<void> {
    this.closing = true;
    await this.prober.close();
    await this.db.destroy();
  }
}
