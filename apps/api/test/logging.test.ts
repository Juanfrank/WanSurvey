import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { pinoHttp } from 'pino-http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLogger,
  external,
  log,
  maskEmail,
  maskEmails,
  parseLogLevel,
  resetLog,
  type LogLevel,
} from '../src/common/log.js';
import { requestLogOptions } from '../src/common/logging.js';
import { parseTraceparent, runWithTrace, traceOf } from '../src/common/trace.js';
import { loadConfig } from '../src/config.js';

/** Two sinks standing for stdout and stderr, and what each received. */
function sinks() {
  const got = { stdout: [] as string[], stderr: [] as string[] };
  const sink = (into: string[]) =>
    new Writable({
      write(chunk, _enc, done) {
        into.push(...String(chunk).split('\n').filter(Boolean));
        done();
      },
    });
  return { got, out: { stdout: sink(got.stdout), stderr: sink(got.stderr) } };
}

afterEach(() => resetLog());

/** One request through pino-http with the application's options; returns the log lines. */
async function logged(path: string, headers: Record<string, string>, status = 200) {
  const { got, out } = sinks();
  resetLog(createLogger('debug', true, out));
  const http = pinoHttp(requestLogOptions());
  const server = createServer((req, res) => {
    http(req, res);
    res.setHeader('set-cookie', 'session=secret-session-value; HttpOnly');
    res.statusCode = status;
    res.end('ok');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  let requestId: string | null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    requestId = res.headers.get('x-request-id');
    await res.text();
    await new Promise((ok) => setTimeout(ok, 50));
  } finally {
    await new Promise((ok) => server.close(ok));
  }
  return {
    lines: [...got.stdout, ...got.stderr].map((l) => JSON.parse(l) as Record<string, unknown>),
    requestId,
  };
}

describe('LOG_LEVEL', () => {
  it('is error, warn, info (the default) or debug, in any case; anything else stops the start', () => {
    expect(parseLogLevel(undefined)).toBe('info');
    expect(parseLogLevel(' DEBUG ')).toBe('debug');
    expect(parseLogLevel('Warn')).toBe('warn');
    expect(parseLogLevel('trace')).toBeNull();
    const base = {
      NODE_ENV: 'development',
      LOCAL_LOGIN_ENABLED: 'true',
      DATABASE_URL: 'mssql://u:p@localhost:1433/db',
      ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    } as NodeJS.ProcessEnv;
    expect(loadConfig(base).LOG_LEVEL).toBe('info');
    expect(loadConfig({ ...base, LOG_LEVEL: 'ERROR' }).LOG_LEVEL).toBe('error');
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'degub' })).toThrow(
      /LOG_LEVEL: One of error, warn, info, debug/,
    );
  });

  it('each level lets through what it includes, and nothing more', () => {
    const passes = (level: LogLevel) => {
      const { got, out } = sinks();
      const l = createLogger(level, true, out);
      l.debug('d');
      l.info('i');
      l.warn('w');
      l.error('e');
      return [...got.stdout, ...got.stderr].map((x) => (JSON.parse(x) as { msg: string }).msg);
    };
    expect(passes('error')).toEqual(['e']);
    expect(passes('warn')).toEqual(['w', 'e']);
    expect(passes('info')).toEqual(['i', 'w', 'e']);
    expect(passes('debug')).toEqual(['d', 'i', 'w', 'e']);
  });

  it('writes one JSON object per line in production, errors to stderr only', () => {
    const { got, out } = sinks();
    const l = createLogger('info', true, out);
    l.info({ context: 'Start' }, 'started');
    l.error({ context: 'Start' }, 'broke');
    expect(got.stdout).toHaveLength(1);
    expect(got.stderr).toHaveLength(1);
    expect(JSON.parse(got.stdout[0]!)).toMatchObject({
      level: 'info',
      msg: 'started',
      context: 'Start',
    });
    expect(JSON.parse(got.stderr[0]!)).toMatchObject({ level: 'error', msg: 'broke' });
  });

  it('writes readable text elsewhere', () => {
    const { got, out } = sinks();
    createLogger('info', false, out).warn({ context: 'Start' }, 'careful');
    expect(got.stdout[0]).toMatch(/^\d\d:\d\d:\d\d WARN {2}\[Start\] careful$/);
  });

  it('never writes passwords or tokens given to it, and masks e-mail addresses', () => {
    const { got, out } = sinks();
    const l = createLogger('info', true, out);
    l.info({ password: 'p4ss', token: 't0k' }, 'x');
    expect(got.stdout[0]).not.toMatch(/p4ss|t0k/);
    l.warn('Could not tell the administrators about ana.perez@agency.org');
    expect(JSON.parse(got.stdout[1]!).msg).toBe(
      'Could not tell the administrators about a***@agency.org',
    );
    expect(maskEmail('ana.perez@agency.org')).toBe('a***@agency.org');
    expect(maskEmails('Could not tell ana@agency.org now')).toBe(
      'Could not tell a***@agency.org now',
    );
  });

  it('cleans messages and errors as Application Insights does: numbers, quoted values, credentials', () => {
    const { got, out } = sinks();
    const l = createLogger('info', true, out);
    const sqlError = new Error(
      'Violation of UNIQUE KEY constraint. The duplicate key value is (+51987654321, Rosa).',
    );
    l.error({ err: sqlError, context: 'Jobs' }, "Import failed for 'Rosa Quispe'");
    l.warn('SMS to +51 987 654 321 refused; connect mssql://rw:Secret-1@db.example.org/x failed');
    l.error(new Error('The nvarchar value 001-1234567-8 is not a number'));
    l.info({ msg: 'ignored', error: 'call 809-555-0123 failed', message: 'id 40212345678' }, 'x');
    const text = [...got.stdout, ...got.stderr].join('\n');
    for (const secret of [
      '987654321',
      '987 654 321',
      'Rosa',
      'Secret-1',
      '1234567',
      '555-0123',
      '40212345678',
    ])
      expect(text).not.toContain(secret);
    const first = JSON.parse(got.stderr[0]!) as {
      msg: string;
      err: { message: string; type: string; stack: string };
    };
    expect(first.msg).toBe("Import failed for '[value]'");
    expect(first.err.type).toBe('Error');
    expect(first.err.message).toBe(
      'Violation of UNIQUE KEY constraint. The duplicate key value is ([value]).',
    );
    expect(first.err.stack).toContain('duplicate key value is ([value])');
    // The caller's error is not changed.
    expect(sqlError.message).toContain('+51987654321');
    // Identifiers and dates stay: they say where it happened.
    l.info('case 01a1e5e6-2a0b-7629-89ef-862e6cb3ea42 at 2026-11-18T19:48:40.871Z');
    expect(JSON.parse(got.stdout.at(-1)!).msg).toBe(
      'case 01a1e5e6-2a0b-7629-89ef-862e6cb3ea42 at 2026-11-18T19:48:40.871Z',
    );
  });

  it('times an outside call at debug only, without its content', () => {
    const { got, out } = sinks();
    resetLog(createLogger('info', true, out));
    external('smtp', 'send')('ok');
    expect(got.stdout).toHaveLength(0);
    resetLog(createLogger('debug', true, out));
    external('smtp', 'send')('error', new Error('refused for ana@agency.org'));
    const line = JSON.parse(got.stdout[0]!) as Record<string, unknown>;
    expect(line).toMatchObject({ service: 'smtp', op: 'send', result: 'error', level: 'debug' });
    expect(typeof line.ms).toBe('number');
    expect(String(line.error)).toBe('refused for a***@agency.org');
  });
});

describe('request logging', () => {
  it('one line per request at debug: method, route, status, time and request id; no headers', async () => {
    const { lines, requestId } = await logged('/api/v1/auth/me?q=secret-query', {
      cookie: 'session=abc-secret-cookie',
      'x-csrf-token': 'csrf-secret-value',
      authorization: 'Bearer wsk_0123456789ab_secret-of-a-key',
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 'debug',
      method: 'GET',
      route: '/api/v1/auth/me',
      status: 200,
      requestId,
    });
    expect(typeof lines[0]!.ms).toBe('number');
    const text = JSON.stringify(lines);
    for (const secret of [
      'abc-secret-cookie',
      'csrf-secret-value',
      'secret-of-a-key',
      'secret-session-value',
      'secret-query',
    ])
      expect(text).not.toContain(secret);
  });

  it('refused requests are warnings and failures errors', async () => {
    expect((await logged('/x', {}, 403)).lines[0]).toMatchObject({ level: 'warn', status: 403 });
    expect((await logged('/x', {}, 500)).lines[0]).toMatchObject({ level: 'error', status: 500 });
  });

  it('keeps a sound request id it is given, and masks the tokens that links carry', async () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    const { lines, requestId } = await logged(`/api/v1/public/s/${token}/submit?token=${token}`, {
      'x-request-id': 'front-123',
    });
    expect(requestId).toBe('front-123');
    const text = JSON.stringify(lines);
    expect(text).not.toContain(token);
    expect(text).toContain('/api/v1/public/s/…/submit');
  });
});

describe('lines written during a request', () => {
  it("name its request id and trace, whoever writes them; the trace is the caller's traceparent", async () => {
    const { got, out } = sinks();
    resetLog(createLogger('debug', true, out));
    const http = pinoHttp(requestLogOptions());
    const server = createServer((req, res) => {
      // As createApp does: the trace first, then the request logger, then the handler.
      runWithTrace(traceOf(req, res, 0), () => {
        http(req, res);
        // Written by code that knows nothing of the request (a service, the SQL log), later on.
        setTimeout(() => {
          log().info({ context: 'Audit' }, 'something happened');
          res.end('ok');
        }, 5);
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const { port } = server.address() as AddressInfo;
    const trace = '4bf92f3577b34da6a3ce929d0e0e4736';
    let requestId: string | null;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/x`, {
        headers: { traceparent: `00-${trace}-00f067aa0ba902b7-01`, 'x-request-id': 'front-7' },
      });
      requestId = res.headers.get('x-request-id');
      await res.text();
      await new Promise((ok) => setTimeout(ok, 50));
    } finally {
      await new Promise((ok) => server.close(ok));
    }
    log().info('outside any request');
    const lines = got.stdout.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(requestId).toBe('front-7');
    const audit = lines.find((l) => l.msg === 'something happened')!;
    const request = lines.find((l) => l.route === '/api/v1/x')!;
    for (const line of [audit, request])
      expect(line).toMatchObject({ requestId: 'front-7', traceId: trace });
    // Each field once (the request's own logger already binds its id).
    expect(got.stdout.find((l) => l.includes('/api/v1/x'))!.match(/"requestId"/g)).toHaveLength(1);
    const outside = lines.find((l) => l.msg === 'outside any request')!;
    expect(outside.requestId).toBeUndefined();
    expect(outside.traceId).toBeUndefined();
  });

  it('get a new trace when the caller sent none or an unsound one', () => {
    expect(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')).toEqual({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      parentId: '00f067aa0ba902b7',
    });
    for (const bad of [
      undefined,
      'garbage',
      '00-00000000000000000000000000000000-00f067aa0ba902b7-01',
      'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      '00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01',
    ])
      expect(parseTraceparent(bad)).toBeNull();
  });
});
