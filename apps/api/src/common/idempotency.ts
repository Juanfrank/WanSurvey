import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  UnprocessableEntityException,
  UseInterceptors,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type OnModuleInit,
} from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { CONFIG, type AppConfig } from '../config.js';
import { Engine } from '../db/engine.js';
import { instant } from '../db/mssql/instant.js';
import { JobsService } from '../jobs/jobs.service.js';
import type { AuthedRequest } from './auth-context.js';
import { decryptField, encryptField } from './crypto.js';
import { keysOf, SEALED } from './keys.js';

/** How long a key and its answer are kept (audit I9). */
export const IDEMPOTENCY_TTL_MS = 24 * 3600_000;
/** A key: 1 to 200 visible ASCII characters (the web sends a UUID). */
const KEY = /^[\x21-\x7e]{1,200}$/;
/** How long a client asked to wait before trying a key still in flight again (seconds). */
const IN_FLIGHT_RETRY_AFTER_SECONDS = 1;

/** JSON with the keys of every object in order, so the same body always reads the same. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** What a request is: its method, its path with the query, and its JSON body. */
export function requestFingerprint(method: string, url: string, body: unknown): string {
  return createHash('sha256')
    .update(`${method.toUpperCase()} ${url}\n${canonical(body)}`)
    .digest('hex');
}

/**
 * A failure that comes before the handler's work took effect: a refusal (4xx: validation,
 * permission, a conflict the handler found) or 503 BUSY (a lock or a connection not had in time,
 * or a transient error, which roll the transaction back). A 5xx error otherwise may come after a
 * commit (the outcome of COMMIT lost), so the key is not freed then.
 */
function refusedBeforeWork(e: unknown): boolean {
  if (!(e instanceof HttpException)) return false;
  const status = e.getStatus();
  return status < 500 || status === 503;
}

export type Begun =
  | { state: 'new' }
  | { state: 'running' }
  | { state: 'mismatch' }
  | { state: 'done'; response: string };

/** The `idempotency_keys` table (mssql/0045), in the caller's organisation. */
@Injectable()
export class IdempotencyStore implements OnModuleInit {
  private readonly logger = new Logger('Idempotency');

  constructor(
    private readonly engine: Engine,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit() {
    this.jobs.register('idempotency.sweep', () => this.sweep());
    this.jobs.schedule('idempotency.sweep', { cron: '50 * * * *' });
  }

  /**
   * Records the key as in flight, or tells what it already is. The row is read with an update
   * lock held to the end of the transaction (a key range lock when there is none yet), so two
   * requests with the same key sent at the same moment are taken one after the other: the
   * second finds the first's row.
   */
  begin(
    tenantId: string,
    userId: string,
    key: string,
    fingerprint: string,
    now = new Date(),
  ): Promise<Begun> {
    return this.engine.sql.withTenant(tenantId, async (tx) => {
      const found = await sql<{ fingerprint: string; response: string | null; expires_at: Date }>`
        SELECT fingerprint, response, expires_at FROM idempotency_keys WITH (UPDLOCK, HOLDLOCK)
        WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND idempotency_key = ${key}`.execute(
        tx,
      );
      const row = found.rows[0];
      if (row && new Date(row.expires_at).getTime() > now.getTime()) {
        if (row.fingerprint !== fingerprint) return { state: 'mismatch' };
        if (row.response === null) return { state: 'running' };
        try {
          return {
            state: 'done',
            response: decryptField(
              row.response,
              keysOf(this.config),
              SEALED.idempotentResponse(tenantId),
            ),
          };
        } catch {
          // Sealed under a key no longer configured (a rotation finished within the day): the
          // work was done, so it is not done again; the key answers as in flight until it expires.
          this.logger.warn('An idempotent answer could not be opened (its key is gone)');
          return { state: 'running' };
        }
      }
      // Past its day but not swept yet: forgotten, as if it had never been used.
      if (row)
        await sql`DELETE FROM idempotency_keys
          WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND idempotency_key = ${key}`.execute(
          tx,
        );
      await sql`INSERT INTO idempotency_keys
          (tenant_id, user_id, idempotency_key, fingerprint, expires_at)
        VALUES (${tenantId}, ${userId}, ${key}, ${fingerprint},
          ${instant(new Date(now.getTime() + IDEMPOTENCY_TTL_MS))})`.execute(tx);
      return { state: 'new' };
    });
  }

  /** Keeps the answer of the request that ran, sealed. */
  async finish(tenantId: string, userId: string, key: string, response: string): Promise<void> {
    const sealed = encryptField(response, keysOf(this.config), SEALED.idempotentResponse(tenantId));
    await this.engine.sql.withTenant(tenantId, (tx) =>
      sql`UPDATE idempotency_keys SET response = ${sealed}
        WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND idempotency_key = ${key}
          AND response IS NULL`.execute(tx),
    );
  }

  /** The request failed: the key is free again, so the same request can be tried once more. */
  async forget(tenantId: string, userId: string, key: string): Promise<void> {
    await this.engine.sql.withTenant(tenantId, (tx) =>
      sql`DELETE FROM idempotency_keys
        WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND idempotency_key = ${key}
          AND response IS NULL`.execute(tx),
    );
  }

  /**
   * Hourly: deletes the keys past their day in every organisation, closed ones included (their
   * answers may hold a secret).
   */
  async sweep(now = new Date()): Promise<number> {
    let n = 0;
    for (const tenantId of await this.engine.allTenantIdsForRetention()) {
      try {
        const res = await this.engine.sql.withTenantForRetention(tenantId, (tx) =>
          sql`DELETE FROM idempotency_keys
            WHERE tenant_id = ${tenantId} AND expires_at < ${instant(now)}`.execute(tx),
        );
        n += Number(res.numAffectedRows ?? 0);
      } catch (e) {
        this.logger.error(
          `Sweeping idempotency keys failed for ${tenantId}: ${(e as Error).message}`,
        );
      }
    }
    return n;
  }
}

/**
 * `Idempotency-Key` on a creation request (audit I9). Without the header the request runs as
 * always. With it, the key is recorded under the organisation and the person before the handler
 * runs, and the handler's answer once it has:
 *   - the same key and the same request again (method, path, query, body): the kept body, with
 *     the header `Idempotent-Replayed: true`; nothing runs a second time. Only the body is kept:
 *     the status is the route's own (`@HttpCode`), so a route that sets its status or headers at
 *     run time must not take a key;
 *   - the same key and another request: 422 `IDEMPOTENCY_KEY_REUSED`;
 *   - the same key while the first request still runs: 409 `IDEMPOTENCY_KEY_IN_FLIGHT`, with
 *     Retry-After (the client tries again and then gets the answer).
 * A request refused before it did anything (`refusedBeforeWork`) frees its key, so it can be
 * tried again with it; any other failure leaves the key in flight, as the work may have been
 * committed. A key is kept a day. The same holds if the process stops between the handler's
 * commit and keeping its answer: the key answers 409 until it expires. The web makes a new key
 * for each action, so only its automatic retries meet it.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Idempotency');

  constructor(private readonly store: IdempotencyStore) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const raw = req.headers['idempotency-key'];
    const auth = req.auth;
    if (raw === undefined || !auth) return next.handle();
    if (typeof raw !== 'string' || !KEY.test(raw))
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message: 'Idempotency-Key must be 1 to 200 visible ASCII characters',
      });
    const res = context.switchToHttp().getResponse<Response>();
    return from(this.run(auth.tenantId, auth.userId, raw, req, res, next));
  }

  private async run(
    tenantId: string,
    userId: string,
    key: string,
    req: AuthedRequest,
    res: Response,
    next: CallHandler,
  ): Promise<unknown> {
    const fingerprint = requestFingerprint(req.method, req.originalUrl, req.body);
    const begun = await this.store.begin(tenantId, userId, key, fingerprint);
    if (begun.state === 'mismatch')
      throw new UnprocessableEntityException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This Idempotency-Key was already used for another request',
      });
    if (begun.state === 'running') {
      res.setHeader('Retry-After', String(IN_FLIGHT_RETRY_AFTER_SECONDS));
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_IN_FLIGHT',
        message: 'This request is still being processed; try again in a moment',
      });
    }
    if (begun.state === 'done') {
      res.setHeader('Idempotent-Replayed', 'true');
      return JSON.parse(begun.response) as unknown;
    }
    let value: unknown;
    try {
      value = await lastValueFrom(next.handle(), { defaultValue: undefined });
    } catch (e) {
      if (refusedBeforeWork(e))
        await this.store
          .forget(tenantId, userId, key)
          .catch((err: unknown) =>
            this.logger.warn(`Could not free an idempotency key: ${(err as Error).message}`),
          );
      throw e;
    }
    // The work is done: if its answer cannot be kept, the key stays in flight (409 to a retry)
    // rather than free, so the work never runs twice.
    try {
      await this.store.finish(tenantId, userId, key, JSON.stringify(value ?? null));
    } catch (err) {
      this.logger.warn(`Could not keep an idempotent answer: ${(err as Error).message}`);
    }
    return value;
  }
}

/** The route takes an `Idempotency-Key` header (see `IdempotencyInterceptor`). */
export const Idempotent = () => UseInterceptors(IdempotencyInterceptor);
