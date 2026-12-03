import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Request, Response } from 'express';
import { isPoolBusy } from '../db/mssql/connection.js';
import { busy } from '../db/mssql/database.js';
import { telemetry } from './app-insights.js';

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
 */
@Catch()
export class ReportingFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    if (isPoolBusy(exception)) exception = busy();
    if (isBusy(exception)) {
      if (host.getType() === 'http') {
        const res = host.switchToHttp().getResponse<Response>();
        if (!res.headersSent) res.setHeader('Retry-After', String(BUSY_RETRY_AFTER_SECONDS));
      }
      super.catch(exception, host);
      return;
    }
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500 && host.getType() === 'http') {
      const req = host.switchToHttp().getRequest<Request>();
      const route = (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
      telemetry.trackException(exception, { method: req.method, route, status: String(status) });
    }
    super.catch(exception, host);
  }
}
