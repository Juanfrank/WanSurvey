import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { sql, type Selectable, type UpdateObject } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import { can, type AuthContext } from '../common/auth-context.js';
import { decryptField, encryptField } from '../common/crypto.js';
import { keysOf, SEALED } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { JobsService } from '../jobs/jobs.service.js';
import { renewClaim, WEBHOOK_EVENTS, type WebhookEvent } from './outbox.js';
import { newSecret, signedHeaders } from './signing.js';
import { resolveTarget, UnsafeUrlError } from './url-guard.js';
import { external } from '../common/log.js';

/** Waits before each new try: 1 min, 5 min, 30 min, 2 h, 12 h, 24 h; then the delivery fails. */
export const RETRY_MINUTES = [1, 5, 30, 120, 720, 1440];
/** Deliveries that fail in a row before the endpoint is switched off. */
export const DISABLE_AFTER = 10;
/** Silence on the socket that ends a delivery (connecting, or between two packets). */
const TIMEOUT_MS = 10_000;
/**
 * The whole delivery, answer included, ends within this time: a receiver that drips a byte every
 * few seconds would otherwise keep a job lane for as long as it likes.
 */
export const DEADLINE_MS = 15_000;
const MAX_RESPONSE = 4096;
/**
 * Deliveries claimed, and so sent in parallel, per round. Each takes two short transactions,
 * so 5 leaves room in the worker's pool; a round lasts at most one DEADLINE_MS plus the
 * database work, well inside the claim.
 */
export const PARALLEL = 5;
const BATCH = PARALLEL;
const CLAIM_MS = 60_000;
/** The old secret keeps signing for this long after a rotation. */
const ROTATION_MS = 24 * 3_600_000;

export interface EndpointBody {
  url: string;
  events: WebhookEvent[];
  projectId: string | null;
}

type Due = Pick<
  Selectable<MssqlSchema['webhook_deliveries']>,
  'id' | 'endpoint_id' | 'event_id' | 'event' | 'payload' | 'attempt'
>;

/**
 * Outgoing webhooks (ADR 0001, decision 3, phase B): the endpoints of an organisation, and the
 * dispatcher that delivers what the outbox holds. Deliveries are rows claimed like the jobs, so
 * they work without Redis and a restart loses none; the address is checked and resolved
 * before every call, no redirect is followed, and the answer read is capped.
 */
@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly engine: Engine,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.jobs.register('webhooks.deliver', () => this.deliverDue());
    this.jobs.schedule('webhooks.deliver', { everyMs: 15_000 });
  }

  private get allowPrivate() {
    return this.config.WEBHOOK_ALLOW_PRIVATE_URLS === 'true';
  }

  private key() {
    return keysOf(this.config);
  }

  // Administration

  async list(ctx: AuthContext) {
    // Who only reads (the activity log's readers) sees where each webhook goes, not its path or
    // query, which often carry a token (Slack, Teams).
    const full = can(ctx.memberships, 'apikeys.manage');
    return this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const rows = await tx
        .selectFrom('webhook_endpoints')
        .selectAll()
        .orderBy('created_at')
        .execute();
      const counts = await sql<
        Pick<Selectable<MssqlSchema['webhook_deliveries']>, 'endpoint_id' | 'status'> & {
          n: number;
        }
      >`
        SELECT endpoint_id, status, COUNT(*) AS n FROM webhook_deliveries
        WHERE created_at > DATEADD(day, -7, SYSDATETIMEOFFSET()) GROUP BY endpoint_id, status`.execute(
        tx,
      );
      return rows.map((e) => {
        const mine = counts.rows.filter((c) => c.endpoint_id.toLowerCase() === e.id.toLowerCase());
        return {
          id: e.id.toLowerCase(),
          url: full ? e.url : maskedUrl(e.url),
          events: JSON.parse(e.events) as string[],
          projectId: e.project_id ? e.project_id.toLowerCase() : null,
          enabled: !!e.enabled,
          disabledReason: e.disabled_reason,
          failureStreak: e.failure_streak,
          createdAt: new Date(e.created_at),
          lastWeek: Object.fromEntries(mine.map((c) => [c.status, c.n])),
        };
      });
    });
  }

  private async checkBody(body: EndpointBody) {
    try {
      await resolveTarget(body.url, this.allowPrivate);
    } catch (e) {
      if (e instanceof UnsafeUrlError)
        throw new BadRequestException({ code: e.code, message: e.message });
      throw e;
    }
    for (const ev of body.events)
      if (!(WEBHOOK_EVENTS as readonly string[]).includes(ev))
        throw new BadRequestException({ code: 'UNKNOWN_EVENT', message: `Unknown event ${ev}` });
  }

  /** Creates an endpoint; its secret is in the answer of this call only. */
  async create(ctx: AuthContext, body: EndpointBody) {
    await this.checkBody(body);
    const id = randomUUID();
    const secret = newSecret();
    await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      if (body.projectId) {
        const p = await tx
          .selectFrom('projects')
          .select('id')
          .where('id', '=', body.projectId)
          .executeTakeFirst();
        if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
      }
      await tx
        .insertInto('webhook_endpoints')
        .values({
          id,
          tenant_id: ctx.tenantId,
          project_id: body.projectId,
          url: body.url,
          events: JSON.stringify(body.events),
          secret_enc: encryptField(secret, this.key(), SEALED.webhookSecret(ctx.tenantId)),
          created_by: ctx.userId,
        })
        .execute();
      await this.audit.recordIn(tx, ctx, {
        action: 'webhook.created',
        targetType: 'webhook',
        targetId: id,
        details: { url: body.url, events: body.events, projectId: body.projectId },
      });
    });
    return { id, secret };
  }

  async update(
    ctx: AuthContext,
    id: string,
    patch: { enabled?: boolean; events?: WebhookEvent[]; url?: string },
  ) {
    if (patch.url || patch.events)
      await this.checkBody({
        url: patch.url ?? 'https://example.org',
        events: patch.events ?? [],
        projectId: null,
      });
    await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const set: UpdateObject<MssqlSchema, 'webhook_endpoints'> = {};
      if (patch.url) set.url = patch.url;
      if (patch.events) set.events = JSON.stringify(patch.events);
      if (patch.enabled !== undefined) {
        set.enabled = patch.enabled;
        // Switching it on again clears what switched it off.
        if (patch.enabled) {
          set.failure_streak = 0;
          set.disabled_reason = null;
        }
      }
      if (!Object.keys(set).length) return;
      const done = await tx
        .updateTable('webhook_endpoints')
        .set(set)
        .where('id', '=', id)
        .executeTakeFirst();
      if (!Number(done.numUpdatedRows))
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Webhook not found' });
      await this.audit.recordIn(tx, ctx, {
        action: 'webhook.updated',
        targetType: 'webhook',
        targetId: id,
        details: { ...patch },
      });
    });
  }

  async remove(ctx: AuthContext, id: string) {
    await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const done = await tx.deleteFrom('webhook_endpoints').where('id', '=', id).executeTakeFirst();
      if (!Number(done.numDeletedRows))
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Webhook not found' });
      await this.audit.recordIn(tx, ctx, {
        action: 'webhook.deleted',
        targetType: 'webhook',
        targetId: id,
      });
    });
  }

  /** A new secret; the old one keeps signing for a day so the receiver can change over. */
  async rotate(ctx: AuthContext, id: string) {
    const secret = newSecret();
    await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const e = await tx
        .selectFrom('webhook_endpoints')
        .select('secret_enc')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!e) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Webhook not found' });
      await tx
        .updateTable('webhook_endpoints')
        .set({
          secret_enc: encryptField(secret, this.key(), SEALED.webhookSecret(ctx.tenantId)),
          previous_secret_enc: e.secret_enc,
          previous_secret_until: new Date(Date.now() + ROTATION_MS),
        })
        .where('id', '=', id)
        .execute();
      await this.audit.recordIn(tx, ctx, {
        action: 'webhook.rotated',
        targetType: 'webhook',
        targetId: id,
      });
    });
    return { secret };
  }

  async deliveries(ctx: AuthContext, id: string) {
    const rows = await this.engine.sql.withTenant(ctx.tenantId, (tx) =>
      tx
        .selectFrom('webhook_deliveries')
        .select([
          'id',
          'event',
          'status',
          'attempt',
          'next_attempt_at',
          'last_status_code',
          'last_error',
          'duration_ms',
          'created_at',
          'delivered_at',
        ])
        .where('endpoint_id', '=', id)
        .orderBy('created_at', 'desc')
        .top(100)
        .execute(),
    );
    return rows.map((r) => ({
      id: r.id.toLowerCase(),
      event: r.event,
      status: r.status,
      attempt: r.attempt,
      nextAttemptAt: new Date(r.next_attempt_at as never),
      statusCode: r.last_status_code,
      error: r.last_error,
      durationMs: r.duration_ms,
      createdAt: new Date(r.created_at as never),
      deliveredAt: r.delivered_at ? new Date(r.delivered_at as never) : null,
    }));
  }

  /** Sends the delivery again, now, whatever became of it. */
  async redeliver(ctx: AuthContext, deliveryId: string) {
    await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const done = await tx
        .updateTable('webhook_deliveries')
        .set({
          status: 'pending',
          attempt: 0,
          next_attempt_at: new Date(),
          claimed_until: null,
        })
        .where('id', '=', deliveryId)
        .executeTakeFirst();
      if (!Number(done.numUpdatedRows))
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Delivery not found' });
    });
    void this.dispatchSoon();
  }

  /** A ping, to see that the endpoint answers and the signature checks out. */
  async test(ctx: AuthContext, id: string) {
    await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const e = await tx
        .selectFrom('webhook_endpoints')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!e) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Webhook not found' });
      const eventId = randomUUID();
      await tx
        .insertInto('webhook_deliveries')
        .values({
          id: randomUUID(),
          tenant_id: ctx.tenantId,
          endpoint_id: id,
          event_id: eventId,
          event: 'ping',
          payload: JSON.stringify({
            id: `evt_${eventId}`,
            type: 'ping',
            createdAt: new Date().toISOString(),
            data: {},
          }),
        })
        .execute();
    });
    void this.dispatchSoon();
  }

  private dispatchSoon() {
    return this.jobs.offer('webhooks.deliver', {}).catch(() => undefined);
  }

  // Delivery

  /**
   * Delivers what is due in every organisation that has something due. One run at a time in this
   * process (a schedule firing while a slow run goes on skips); between processes, the claims
   * keep runs apart: a delivery is claimed with its attempt number, which is the claim's token.
   * Right before the call the claim is checked to be still this run's (and extended), and the
   * result is recorded only while it is (I11).
   */
  async deliverDue(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let sent = 0;
      // One round per organisation in turn, so one with a slow receiver and many deliveries
      // delays the others by a round at a time, not by all of its own.
      let tenants = await this.engine.sql.tenantsWithWebhooksDue();
      while (tenants.length) {
        const more: string[] = [];
        for (const tenantId of tenants) {
          try {
            const due = await this.engine.sql.withTenant(tenantId, (tx) => this.claim(tx));
            if (!due.length) continue;
            const results = await Promise.all(due.map((d) => this.attempt(tenantId, d)));
            sent += results.filter(Boolean).length;
            more.push(tenantId);
          } catch (e) {
            this.logger.error(`Webhooks of ${tenantId}: ${(e as Error).message}`);
          }
        }
        tenants = more;
      }
      return sent;
    } finally {
      this.running = false;
    }
  }
  private running = false;

  private async claim(tx: MssqlTx): Promise<Due[]> {
    const res = await sql<Due>`
      UPDATE TOP (${BATCH}) webhook_deliveries
      SET claimed_until = DATEADD(millisecond, ${CLAIM_MS}, SYSDATETIMEOFFSET()), attempt = attempt + 1
      OUTPUT inserted.id, inserted.endpoint_id, inserted.event_id, inserted.event, inserted.payload, inserted.attempt
      WHERE status = 'pending' AND next_attempt_at <= SYSDATETIMEOFFSET()
        AND (claimed_until IS NULL OR claimed_until < SYSDATETIMEOFFSET())`.execute(tx);
    return res.rows;
  }

  private async attempt(tenantId: string, d: Due): Promise<boolean> {
    const started = Date.now();
    let code: number | null = null;
    let error: string | null = null;
    try {
      const target = await this.engine.sql.withTenant(tenantId, async (tx) => {
        // Another run took the delivery once this claim ran out: it is that run's to deliver.
        if (!(await renewClaim(tx, 'webhook_deliveries', d, CLAIM_MS))) return 'lost' as const;
        const e = await tx
          .selectFrom('webhook_endpoints')
          .select(['url', 'enabled', 'secret_enc', 'previous_secret_enc', 'previous_secret_until'])
          .where('id', '=', d.endpoint_id)
          .executeTakeFirst();
        return e;
      });
      if (target === 'lost') return false;
      if (!target) throw new Error('The endpoint no longer exists');
      const secrets = [decryptField(target.secret_enc, this.key(), SEALED.webhookSecret(tenantId))];
      if (
        target.previous_secret_enc &&
        target.previous_secret_until &&
        new Date(target.previous_secret_until) > new Date()
      )
        secrets.push(
          decryptField(target.previous_secret_enc, this.key(), SEALED.webhookSecret(tenantId)),
        );
      const resolved = await resolveTarget(target.url, this.allowPrivate);
      const ts = Math.floor(Date.now() / 1000);
      const headers = signedHeaders(secrets, `msg_${d.event_id}`, ts, d.payload);
      code = await post(resolved, d.payload, headers);
    } catch (e) {
      error = ((e as Error).message || 'Failed').slice(0, 480);
    }
    const ok = code !== null && code >= 200 && code < 300;
    if (code !== null && !ok) error = `HTTP ${code}`;
    await this.finish(tenantId, d, ok, code, error, Date.now() - started);
    return true;
  }

  private async finish(
    tenantId: string,
    d: Due,
    ok: boolean,
    code: number | null,
    error: string | null,
    ms: number,
  ) {
    await this.engine.sql.withTenant(tenantId, async (tx) => {
      const retryIn = RETRY_MINUTES[d.attempt - 1];
      const status = ok ? 'delivered' : retryIn === undefined ? 'failed' : 'pending';
      // Only while the claim is still this run's: a run that took the delivery since records it.
      const recorded = await tx
        .updateTable('webhook_deliveries')
        .set({
          status,
          last_status_code: code,
          last_error: ok ? null : error,
          duration_ms: ms,
          claimed_until: null,
          delivered_at: ok ? new Date() : null,
          ...(status === 'pending' && retryIn !== undefined
            ? { next_attempt_at: new Date(Date.now() + retryIn * 60_000) }
            : {}),
        })
        .where('id', '=', d.id)
        .where('attempt', '=', d.attempt)
        .where('status', '=', 'pending')
        .executeTakeFirst();
      if (!Number(recorded.numUpdatedRows)) {
        this.logger.warn(`Webhook delivery ${d.id}: its claim was taken over; result not recorded`);
        return;
      }
      if (ok) {
        await tx
          .updateTable('webhook_endpoints')
          .set({ failure_streak: 0 })
          .where('id', '=', d.endpoint_id)
          .execute();
        return;
      }
      // A delivery that gives up counts against the endpoint; a run of them switches it off.
      if (status !== 'failed') return;
      const e = await tx
        .updateTable('webhook_endpoints')
        .set({ failure_streak: sql<number>`failure_streak + 1` })
        .where('id', '=', d.endpoint_id)
        .output('inserted.failure_streak')
        .executeTakeFirst();
      if (e && e.failure_streak >= DISABLE_AFTER) {
        await tx
          .updateTable('webhook_endpoints')
          .set({ enabled: false, disabled_reason: `${DISABLE_AFTER} deliveries failed in a row` })
          .where('id', '=', d.endpoint_id)
          .where('enabled', '=', true)
          .execute();
        await sql`INSERT INTO audit_log (id, tenant_id, action, target_type, target_id, details)
          VALUES (NEWID(), ${tenantId}, 'webhook.disabled', 'webhook', ${d.endpoint_id},
                  ${JSON.stringify({ reason: 'failures' })})`.execute(tx);
      }
    });
  }
}

/**
 * One POST to the address already checked: no redirect followed, a capped read, and two time
 * limits: silence on the socket (TIMEOUT_MS) and the whole exchange (`deadlineMs`). A receiver
 * that answered before the deadline counts by its status code, even if its body was still coming.
 */
export function post(
  target: { url: URL; address: string; family: 4 | 6 },
  body: string | Buffer,
  headers: Record<string, string>,
  deadlineMs = DEADLINE_MS,
): Promise<number> {
  const done = external('webhook', 'post');
  return postTo(target, body, headers, deadlineMs).then(
    (status) => {
      done(status);
      return status;
    },
    (e: unknown) => {
      done('error', e);
      throw e;
    },
  );
}

function postTo(
  target: { url: URL; address: string; family: 4 | 6 },
  body: string | Buffer,
  headers: Record<string, string>,
  deadlineMs: number,
): Promise<number> {
  const { url, address, family } = target;
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolveOnce, rejectOnce) => {
    let status: number | undefined;
    const resolve = (code: number) => {
      clearTimeout(deadline);
      resolveOnce(code);
    };
    const reject = (e: Error) => {
      clearTimeout(deadline);
      rejectOnce(e);
    };
    const req = send(
      {
        host: url.hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'user-agent': 'WanSurvey-Webhooks/1',
          ...headers,
        },
        // Connect to the address that was checked, not to whatever the name says now.
        lookup: (
          _host: string,
          opts: { all?: boolean },
          cb: (
            e: Error | null,
            a: string | { address: string; family: number }[],
            f?: number,
          ) => void,
        ) => (opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
        servername: url.hostname,
        timeout: TIMEOUT_MS,
      },
      (res) => {
        status = res.statusCode ?? 0;
        let read = 0;
        res.on('data', (c: Buffer) => {
          read += c.length;
          if (read > MAX_RESPONSE) res.destroy();
        });
        res.on('end', () => resolve(res.statusCode ?? 0));
        res.on('close', () => resolve(res.statusCode ?? 0));
        res.on('error', () => resolve(res.statusCode ?? 0));
      },
    );
    // Armed once the request exists (building it can throw, which rejects with no timer left);
    // resolve and reject, which clear it, only run later, from the request's events.
    const deadline = setTimeout(() => {
      if (status !== undefined) resolve(status);
      else reject(new Error(`Timed out after ${deadlineMs / 1000} s`));
      req.destroy();
    }, deadlineMs);
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

/** An address without what may be secret in it: `https://host/…`. */
export function maskedUrl(url: string): string {
  try {
    const u = new URL(url);
    const rest = u.pathname !== '/' || u.search || u.hash;
    return `${u.protocol}//${u.host}${rest ? '/…' : ''}`;
  } catch {
    return '…';
  }
}
