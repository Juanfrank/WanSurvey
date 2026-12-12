import { Writable } from 'node:stream';
import { performance } from 'node:perf_hooks';
import pino, { type Logger } from 'pino';
import { webWorkerIndex } from '../cluster/worker.js';
import { scrub } from './scrub.js';
import { currentTrace } from './trace.js';

/**
 * How much the application writes to its output (the App Service log stream), from least to
 * most; each level includes everything of the ones before it:
 *
 * - `error`: errors only.
 * - `warn`: also warnings: settings ignored, retries, access refused (401, 403, 429).
 * - `info` (the default): also the start, migrations, scheduled work and security events.
 * - `debug`: also one line per HTTP request (method, route without its parameters, status,
 *   duration, request id, user id), each call to an outside service (Microsoft Entra, e-mail,
 *   SMS, webhooks, the geocoder, Key Vault, Blob Storage) with its result and time, and each SQL
 *   statement with its duration, without its values. For short diagnoses: in production the
 *   server says so when it starts.
 *
 * `silent` is for the automated tests only. Request bodies, passwords, tokens, cookies and the
 * values of queries are never written, at any level; e-mail addresses are masked, and the rest is
 * cleaned as Application Insights cleans it (`scrub`: numbers, quoted values, credentials).
 */
export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number] | 'silent';

/** The level of a setting (any case, spaces around); null when it is not one. Empty: `info`. */
export function parseLogLevel(v: string | undefined): LogLevel | null {
  const s = (v ?? '').trim().toLowerCase();
  if (s === '') return 'info';
  return (LOG_LEVELS as readonly string[]).includes(s) || s === 'silent' ? (s as LogLevel) : null;
}

/** `ana.perez@agency.org` → `a***@agency.org`: enough to tell people apart, not to write to them. */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return '';
  const at = email.lastIndexOf('@');
  return at < 1 ? '***' : `${email[0]}***${email.slice(at)}`;
}

/** Every e-mail address in a text, masked (messages that quote one). */
export function maskEmails(text: string): string {
  return text.replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[^\s@<>"'(),;:]+/g, (e) => maskEmail(e));
}

/** The longest message or error text written; a stack trace fits. */
const LOG_TEXT_MAX = 8000;

/** A text on its way to the log: e-mail addresses masked, then the rest of `scrub`. */
export function cleanLogText(text: string): string {
  return scrub(maskEmails(text), LOG_TEXT_MAX);
}

/** The fields of an object passed to the logger that carry free text: messages and errors. */
const TEXT_FIELDS = ['msg', 'message', 'error', 'reason'];

/**
 * A copy of an error with its message and stack cleaned; still an Error, so the logger writes it
 * as it writes any (type, message, stack). Its code stays: it names the failure, not the data.
 */
export function cleanError(err: Error): Error {
  const copy = new Error(cleanLogText(err.message));
  copy.name = err.name;
  copy.stack = err.stack ? cleanLogText(err.stack) : undefined;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number')
    (copy as Error & { code?: unknown }).code = code;
  return copy;
}

/**
 * The object given to the logger (`log.error({ err, context }, 'text')`) with its free text
 * cleaned: an error's message and stack, and the message-like fields. The caller's objects are not
 * changed: a copy is written.
 */
export function cleanLogObject(obj: Record<string, unknown>): Record<string, unknown> {
  // Set by `set`: typed this way so the check at the end is not narrowed to its first value.
  let out = null as Record<string, unknown> | null;
  const set = (k: string, v: unknown) => {
    out ??= { ...obj };
    out[k] = v;
  };
  for (const k of TEXT_FIELDS) if (typeof obj[k] === 'string') set(k, cleanLogText(obj[k]));
  const err = obj.err;
  if (err instanceof Error) set('err', cleanError(err));
  else if (err && typeof err === 'object')
    set('err', cleanLogObject(err as Record<string, unknown>));
  return out ?? obj;
}

/**
 * Readable lines for a terminal (development): `14:05:09 INFO  [Context] message key=value`,
 * from pino's JSON. No dependency: pino-pretty would be one more package for the deployment.
 */
function readable(out: NodeJS.WritableStream): Writable {
  return new Writable({
    write(chunk: Buffer, _enc, done) {
      for (const line of chunk.toString().split('\n')) {
        if (!line) continue;
        try {
          const {
            level,
            time,
            msg,
            context,
            worker,
            pid: _p,
            hostname: _h,
            ...rest
          } = JSON.parse(line) as Record<string, unknown>;
          // `time` is an ISO string and `level` its name (the formatters of createLogger).
          const t = new Date(String(time)).toTimeString().slice(0, 8);
          const extra = Object.entries(rest)
            .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
            .join(' ');
          out.write(
            `${t} ${String(level).toUpperCase().padEnd(5)} ${worker !== undefined ? `w${String(worker)} ` : ''}${context ? `[${String(context)}] ` : ''}${String(msg ?? '')}${extra ? `  ${extra}` : ''}\n`,
          );
        } catch {
          out.write(`${line}\n`);
        }
      }
      done();
    },
  });
}

/**
 * The application's logger: JSON lines in production (the log stream shows them as they are;
 * Application Insights and Log Analytics query them by level, request id…), readable text
 * elsewhere. Errors go to stderr and the rest to stdout, so App Service tells them apart.
 */
export function createLogger(
  level: LogLevel,
  production: boolean,
  out: { stdout: NodeJS.WritableStream; stderr: NodeJS.WritableStream } = process,
  /** Fields on every line: `worker` for the HTTP workers of one instance (WEB_CONCURRENCY). */
  base?: Record<string, unknown>,
): Logger {
  const stdout = production ? out.stdout : readable(out.stdout);
  const stderr = production ? out.stderr : readable(out.stderr);
  return pino(
    {
      level,
      base: base ?? undefined,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      // Every line written while a request is under way names it (common/trace.ts), whoever
      // writes it: the request's own logger already binds its id, so it is not written twice.
      mixin(_obj, _level, logger) {
        const t = currentTrace();
        if (!t) return {};
        const bound = logger.bindings();
        return {
          ...('requestId' in bound ? {} : { requestId: t.requestId }),
          ...('traceId' in bound ? {} : { traceId: t.traceId }),
        };
      },
      // Every message is written cleaned, whoever writes it: e-mail addresses masked, and the
      // numbers, quoted values and credentials that database and provider errors quote removed,
      // as for Application Insights. Also inside the object given first (an error, its message).
      hooks: {
        logMethod(args, method) {
          method.apply(
            this,
            args.map((a) =>
              typeof a === 'string'
                ? cleanLogText(a)
                : a && typeof a === 'object' && !Array.isArray(a)
                  ? a instanceof Error
                    ? cleanError(a)
                    : cleanLogObject(a as Record<string, unknown>)
                  : a,
            ) as Parameters<typeof method>,
          );
        },
      },
      redact: {
        paths: [
          'req.headers.cookie',
          'req.headers.authorization',
          'req.headers["x-csrf-token"]',
          'res.headers["set-cookie"]',
          'password',
          'token',
          '*.password',
          '*.token',
        ],
        censor: '[hidden]',
      },
    },
    // `dedupe`: a line goes to the one stream of the highest level it reaches (errors to stderr
    // only, not to both).
    pino.multistream(
      [
        { level: 'trace', stream: stdout },
        { level: 'error', stream: stderr },
      ],
      { dedupe: true },
    ),
  );
}

let root: Logger | null = null;

/**
 * The one logger of this process, from LOG_LEVEL and NODE_ENV as they are (also where the whole
 * configuration is not read: the installation wizard, migrations at start). An invalid
 * LOG_LEVEL is refused by the configuration (loadConfig); here it counts as `info`.
 */
export function log(): Logger {
  if (!root) {
    // Which HTTP worker wrote the line, when an instance runs several (WEB_CONCURRENCY).
    const worker = webWorkerIndex();
    root = createLogger(
      parseLogLevel(process.env.LOG_LEVEL) ?? 'info',
      process.env.NODE_ENV === 'production',
      process,
      worker === null ? undefined : { worker, pid: process.pid },
    );
  }
  return root;
}

/** For tests: the next `log()` reads the settings again. */
export function resetLog(logger: Logger | null = null) {
  root = logger;
}

/**
 * Times a call to an outside service and writes, at `debug`, its result and duration:
 * `const done = external('smtp', 'send'); …; done('ok')` (or `done('error', e)`). No content
 * of the call is written, only the service, the operation, the result and the time.
 */
export function external(service: string, op: string) {
  const start = performance.now();
  return (result: string | number, err?: unknown) => {
    const l = log();
    if (!l.isLevelEnabled('debug')) return;
    const ms = Math.round(performance.now() - start);
    l.debug(
      {
        context: 'External',
        service,
        op,
        result,
        ms,
        ...(err ? { error: cleanLogText(err instanceof Error ? err.message : String(err)) } : {}),
      },
      `${service} ${op} → ${result} (${ms} ms)`,
    );
  };
}

/**
 * Nest's own messages (start, routes, errors of the framework) through the same logger, for
 * what starts without nestjs-pino's module (the installation wizard).
 */
export class NestLog {
  private write(level: 'error' | 'warn' | 'info' | 'debug', message: unknown, rest: unknown[]) {
    const context =
      typeof rest[rest.length - 1] === 'string' ? (rest[rest.length - 1] as string) : undefined;
    const text = message instanceof Error ? (message.stack ?? message.message) : String(message);
    log()[level](context ? { context } : {}, text);
  }
  log(message: unknown, ...rest: unknown[]) {
    const context = rest[rest.length - 1];
    // Nest's start-up chatter (each module, each route): debug.
    const quiet =
      typeof context === 'string' &&
      ['InstanceLoader', 'RoutesResolver', 'RouterExplorer'].includes(context);
    this.write(quiet ? 'debug' : 'info', message, rest);
  }
  error(message: unknown, ...rest: unknown[]) {
    this.write('error', message, rest);
  }
  warn(message: unknown, ...rest: unknown[]) {
    this.write('warn', message, rest);
  }
  debug(message: unknown, ...rest: unknown[]) {
    this.write('debug', message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]) {
    this.write('debug', message, rest);
  }
}
