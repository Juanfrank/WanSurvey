import type { INestApplicationContext, LoggerService } from '@nestjs/common';
import { Logger } from 'nestjs-pino';

/** Nest's start-up chatter (each module loaded, each route mapped): `debug`, not `info`. */
const QUIET = new Set(['InstanceLoader', 'RoutesResolver', 'RouterExplorer']);

/**
 * nestjs-pino's logger (with the request's id bound in a request) with Nest's start-up lines
 * moved down to `debug`: at `info` the start is a few lines, not one per route.
 */
export function appLogger(app: INestApplicationContext): LoggerService {
  const inner = app.get(Logger);
  return {
    log: (message: unknown, ...rest: unknown[]) => {
      const context = rest[rest.length - 1];
      if (typeof context === 'string' && QUIET.has(context)) inner.debug(message, ...rest);
      else inner.log(message, ...rest);
    },
    error: (message: unknown, ...rest: unknown[]) => inner.error(message, ...rest),
    warn: (message: unknown, ...rest: unknown[]) => inner.warn(message, ...rest),
    debug: (message: unknown, ...rest: unknown[]) => inner.debug(message, ...rest),
    verbose: (message: unknown, ...rest: unknown[]) => inner.verbose(message, ...rest),
    fatal: (message: unknown, ...rest: unknown[]) => inner.fatal(message, ...rest),
  };
}
