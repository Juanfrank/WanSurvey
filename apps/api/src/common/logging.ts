import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Options } from 'pino-http';
import { log } from './log.js';
import { maskTokens } from './mask.js';
import { requestIdFrom, requestTrace } from './trace.js';

type Req = IncomingMessage & {
  id?: unknown;
  originalUrl?: string;
  baseUrl?: string;
  route?: { path?: string };
  auth?: { userId?: string };
};

/** The route without its parameters (`/api/v1/projects/:projectId`), else the path with tokens masked. */
function routeOf(req: Req): string {
  if (req.route?.path) return `${req.baseUrl ?? ''}${req.route.path}`;
  return maskTokens((req.originalUrl ?? req.url ?? '').split('?')[0]) ?? '';
}

function fields(req: IncomingMessage, res: ServerResponse, val: Record<string, unknown>) {
  const r = req as Req;
  const { req: _q, res: _s, ...rest } = val;
  return {
    ...rest,
    method: r.method,
    route: routeOf(r),
    status: res.statusCode,
    ...(r.auth?.userId ? { userId: r.auth.userId } : {}),
  };
}

/**
 * How requests are logged (LOG_LEVEL in common/log.ts): one line per request at `debug` (method,
 * route without its parameters, status, duration, request id and user id), refused ones (401, 403,
 * 429) at `warn` and failures (5xx) at `error`. Nothing of the request or response is written
 * but that: no body, header, query, cookie or token. The request id comes from `x-request-id`
 * when the front sends a sound one (else a new one) and goes back in the same header; the line
 * also carries the request's trace id (`traceId`, common/trace.ts).
 */
export function requestLogOptions(): Options {
  return {
    logger: log(),
    quietReqLogger: true,
    // Used only where the request has no id yet: createApp gives each one its id (with its
    // trace, common/trace.ts) before this logger sees it.
    genReqId: (req, res) => {
      const id = requestIdFrom(req.headers['x-request-id']);
      res.setHeader('x-request-id', id);
      return id;
    },
    // The request's line also names its trace (the line is written once the response is done,
    // outside the request's context).
    customProps: (req) => {
      const t = requestTrace(req);
      return t ? { traceId: t.traceId } : {};
    },
    customLogLevel: (req, res, err) =>
      err || res.statusCode >= 500
        ? 'error'
        : [403, 429].includes(res.statusCode) ||
            // A 401 is a refused access, except the session check of whoever has not signed in
            // yet (every sign-in page asks it).
            (res.statusCode === 401 && routeOf(req) !== '/api/v1/auth/me')
          ? 'warn'
          : 'debug',
    customSuccessMessage: (req, res, ms) =>
      `${req.method} ${routeOf(req)} ${res.statusCode} ${Math.round(ms)} ms`,
    customErrorMessage: (req, res) => `${req.method} ${routeOf(req)} ${res.statusCode}`,
    customAttributeKeys: { reqId: 'requestId', responseTime: 'ms' },
    // The line's own fields, set when the response is done (the route is known only then).
    customSuccessObject: (req, res, val: Record<string, unknown>) => fields(req, res, val),
    customErrorObject: (req, res, _err, val: Record<string, unknown>) => fields(req, res, val),
    // Only what fields() says: not the request and response objects (headers, query).
    serializers: {
      req: () => undefined,
      res: () => undefined,
    },
  };
}
