import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The request a piece of work belongs to, for everything it does along the way (log lines,
 * statements, telemetry), without passing it down by hand: the request id (`x-request-id`, which
 * the response carries back), a W3C trace id (that of a `traceparent` header the caller sent, else
 * a new one) and whether this request's telemetry is kept (`sampled`, decided once at its start).
 *
 * The log lines written during a request carry `requestId` and `traceId`, and Application Insights
 * files its telemetry under the same trace id (its operation id): a line of the log stream and a
 * request in Application Insights are found from one another.
 */
export interface TraceContext {
  requestId: string;
  /** 32 hex digits. */
  traceId: string;
  /** This request's own span (16 hex digits): the parent of what it calls. */
  spanId: string;
  /** The caller's span, from `traceparent`. */
  parentId?: string;
  /** Whether the request's own telemetry (and that of its statements) is sent. */
  sampled: boolean;
}

const storage = new AsyncLocalStorage<TraceContext>();
/** Each request's context, for what runs outside it (its response's `finish` event). */
const byRequest = new WeakMap<object, TraceContext>();

/** The context `traceOf` gave a request. */
export function requestTrace(req: object): TraceContext | undefined {
  return byRequest.get(req);
}

/** The request under way here, if any (none in a background job). */
export function currentTrace(): TraceContext | undefined {
  return storage.getStore();
}

/** Runs `fn` as part of the request `ctx`. */
export function runWithTrace<T>(ctx: TraceContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/** A sound request id from the front (letters, digits, `_.-`, up to 100), else a new one. */
export function requestIdFrom(header: unknown): string {
  return typeof header === 'string' && /^[\w.-]{1,100}$/.test(header) ? header : randomUUID();
}

/**
 * The trace and parent span of a W3C `traceparent` (`00-<32 hex>-<16 hex>-<2 hex>`), or null when
 * there is none or it is not sound (all zeros is invalid too).
 */
export function parseTraceparent(header: unknown): { traceId: string; parentId: string } | null {
  if (typeof header !== 'string') return null;
  const [, version, traceId, parentId] =
    /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(header.trim()) ?? [];
  if (!traceId || !parentId || version === 'ff') return null;
  if (/^0+$/.test(traceId) || /^0+$/.test(parentId)) return null;
  return { traceId, parentId };
}

/** A new span id: 16 hex digits. */
export const newSpanId = () => randomBytes(8).toString('hex');

/**
 * The context of a request, from its headers: `samplePercent` of them are `sampled`. The request id
 * is also set on `req.id`, where the request logger (pino-http) takes it instead of making one, and
 * in the response's `x-request-id`.
 */
export function traceOf(
  req: IncomingMessage & { id?: unknown },
  res: ServerResponse,
  samplePercent: number,
): TraceContext {
  const requestId = requestIdFrom(req.headers['x-request-id']);
  const parent = parseTraceparent(req.headers.traceparent);
  req.id = requestId;
  res.setHeader('x-request-id', requestId);
  const ctx: TraceContext = {
    requestId,
    traceId: parent?.traceId ?? randomBytes(16).toString('hex'),
    spanId: newSpanId(),
    ...(parent ? { parentId: parent.parentId } : {}),
    sampled: samplePercent > 0 && Math.random() * 100 < samplePercent,
  };
  byRequest.set(req, ctx);
  return ctx;
}
