import { STATUS_CODES } from 'node:http';
import type { Request, Response } from 'express';

/**
 * Whether the request is to the integration API (ADR 0001), whose errors are problem details
 * (RFC 9457). From the whole address: `req.path` is relative where a router is mounted (Nest's
 * answer to an unknown path under the global prefix).
 */
export const isExtRequest = (req: Request) =>
  (req.originalUrl || req.url).startsWith('/api/v1/ext/');

export const PROBLEM_JSON = 'application/problem+json; charset=utf-8';

/**
 * An error body as problem details (RFC 9457): `type`, `title`, `status` and `detail` first,
 * then every member the body already had (`code`, `message`, `retryAfter`...), unchanged, so a
 * client that reads them keeps working. The type is `about:blank`, whose title is the status's
 * own phrase: `code` already names the problem precisely, and a type URI of our own would have
 * to stay resolvable for ever.
 */
export function problemDetails(
  status: number,
  body: Record<string, unknown>,
): Record<string, unknown> {
  const message = body.message;
  return {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    ...(typeof message === 'string' ? { detail: message } : {}),
    ...body,
  };
}

/**
 * Answers an error the way its path expects: problem details on the integration API, the usual
 * JSON elsewhere. For the refusals that happen before the application (a flood from one address,
 * an overloaded or closing server), which no exception filter sees.
 */
export function sendError(
  req: Request,
  res: Response,
  status: number,
  body: Record<string, unknown>,
): void {
  if (!isExtRequest(req)) {
    res.status(status).json(body);
    return;
  }
  res.status(status).setHeader('Content-Type', PROBLEM_JSON);
  res.send(JSON.stringify(problemDetails(status, body)));
}
