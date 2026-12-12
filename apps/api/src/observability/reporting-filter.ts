import { ArgumentsHost, Catch, ConflictException, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Request, Response } from 'express';
import { isUniqueViolation } from '../db/common.js';
import { isPoolBusy } from '../db/mssql/connection.js';
import { busy } from '../db/mssql/database.js';
import { telemetry } from './app-insights.js';
import { isExtRequest, sendError } from '../common/problem.js';

const unhandled = new Logger('ExceptionsHandler');

/** Seconds a client is asked to wait after 503 BUSY (as the load shedding asks). */
export const BUSY_RETRY_AFTER_SECONDS = 2;

/** Whether the answer is 503 BUSY: the server is overloaded right now, nothing is broken. */
function isBusy(e: unknown): e is HttpException {
  if (!(e instanceof HttpException) || e.getStatus() !== 503) return false;
  const body = e.getResponse();
  return typeof body === 'object' && (body as { code?: unknown }).code === 'BUSY';
}

/**
 * Gives every failure on the server's side (an error nobody handled, or an HttpException of 5xx) to
 * the error reporting, and lets Nest answer as it always did. A 4xx is the caller's fault and is not
 * reported. Only the method and the route pattern go with it, never the address, query, body or
 * headers.
 *
 * A wait for a database connection that timed out (the pool is busy) answers 503 BUSY, and every
 * 503 BUSY (that, or a lock waited for too long) carries Retry-After; neither is reported, as
 * neither is a fault (the load shedding's own 503s are not either).
 *
 * A 429 whose body says when to try again (`retryAfter`, seconds: an API key past its minute,
 * a locked account) also says it in the Retry-After header, which clients and libraries read.
 *
 * A unique index that refused a row nobody handled (two requests creating the same thing at
 * once: an invitation to the same new address, say) answers 409 DUPLICATE, not 500: the other
 * request won, and reloading shows it. It is still reported, in case it is a bug and not a race.
 *
 * On the integration API (`/api/v1/ext/`) every error is answered as problem details (RFC 9457,
 * `application/problem+json`): the same body with `type`, `title`, `status` and `detail` added.
 */
@Catch()
export class ReportingFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    if (isPoolBusy(exception)) exception = busy();
    if (!(exception instanceof HttpException) && isUniqueViolation(exception)) {
      // Still reported: a duplicate that is not a race (a bug) must not go unseen.
      if (host.getType() === 'http') {
        const req = host.switchToHttp().getRequest<Request>();
        const route = (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
        telemetry.trackException(exception, { method: req.method, route, status: '409' });
      }
      exception = new ConflictException({
        code: 'DUPLICATE',
        message: 'This was just created by another request; reload to see it',
      });
    }
    if (isBusy(exception)) {
      if (host.getType() === 'http') {
        const res = host.switchToHttp().getResponse<Response>();
        if (!res.headersSent) res.setHeader('Retry-After', String(BUSY_RETRY_AFTER_SECONDS));
      }
      this.answer(exception, host);
      return;
    }
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status === 429 && host.getType() === 'http') {
      const body = (exception as HttpException).getResponse();
      const wait = typeof body === 'object' ? (body as { retryAfter?: unknown }).retryAfter : null;
      const res = host.switchToHttp().getResponse<Response>();
      if (typeof wait === 'number' && !res.headersSent)
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(wait))));
    }
    if (status >= 500 && host.getType() === 'http') {
      const req = host.switchToHttp().getRequest<Request>();
      const route = (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
      telemetry.trackException(exception, { method: req.method, route, status: String(status) });
    }
    this.answer(exception, host);
  }

  /** Nest's answer, or on the integration API the same body as problem details. */
  private answer(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() === 'http') {
      const req = host.switchToHttp().getRequest<Request>();
      const res = host.switchToHttp().getResponse<Response>();
      if (isExtRequest(req) && !res.headersSent) {
        // The bodies Nest itself would send (BaseExceptionFilter), before they become problems.
        if (exception instanceof HttpException) {
          const status = exception.getStatus();
          const body = exception.getResponse();
          sendError(
            req,
            res,
            status,
            typeof body === 'object'
              ? (body as Record<string, unknown>)
              : { statusCode: status, message: body },
          );
        } else if (this.isHttpError(exception))
          sendError(req, res, exception.statusCode, {
            statusCode: exception.statusCode,
            message: exception.message,
          });
        else {
          sendError(req, res, 500, { statusCode: 500, message: 'Internal server error' });
          // Logged as Nest logs an error nobody handled.
          unhandled.error(exception);
        }
        return;
      }
    }
    super.catch(exception, host);
  }
}
