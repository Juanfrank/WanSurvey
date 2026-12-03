import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import nodemailer from 'nodemailer';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { blobServiceClient, BLOB_MAX_TRIES } from '../src/exports/storage.js';
import { GeocoderBusyError, NominatimGeocoder } from '../src/geo/geocoder.js';
import { SMTP_OPTIONS, SmtpMailer } from '../src/mail/mailer.js';
import { AcsSms, SMS_TIMEOUT_MS } from '../src/sms/sms.js';
import { DEADLINE_MS, PARALLEL, post } from '../src/webhooks/webhooks.service.js';

/**
 * Every outbound call has a total time limit (audit L11, P13, P14): a slow or hung service ends
 * the call instead of holding a job lane. The services here are local servers that never answer,
 * or answer one byte every few seconds.
 */

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** A local HTTP server whose behaviour each test sets; it keeps the sockets to close them. */
let server: Server;
let base: string;
let handler: Handler = () => undefined;
const sockets = new Set<Socket>();
const drips: NodeJS.Timeout[] = [];

beforeAll(async () => {
  server = createServer((req, res) => handler(req, res));
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  drips.splice(0).forEach(clearInterval);
  for (const s of sockets) s.destroy();
  handler = () => undefined;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

/** Reads the request, then sends the status and one byte every `everyMs`, forever. */
const dripping =
  (everyMs: number): Handler =>
  (req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('.');
      drips.push(setInterval(() => res.write('.'), everyMs));
    });
  };
/** Reads the request and never answers. */
const silent: Handler = (req) => req.resume();

const target = () => ({ url: new URL(`${base}/hook`), address: '127.0.0.1', family: 4 as const });
const received = () =>
  new Promise<void>((ok) => {
    const previous = handler;
    handler = (req, res) => {
      previous(req, res);
      ok();
    };
  });

describe('webhook and push deliveries', () => {
  it('give up 15 s after they started', async () => {
    expect(DEADLINE_MS).toBe(15_000);
    // The clock of the deadline is faked; the socket is real.
    handler = silent;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const arrived = received();
    const sent = post(target(), '{}', {});
    const outcome = sent.then(
      () => 'answered',
      (e: Error) => e.message,
    );
    await arrived;
    vi.advanceTimersByTime(DEADLINE_MS - 1);
    await new Promise((r) => setImmediate(r));
    expect(sockets.size).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await outcome).toBe('Timed out after 15 s');
  });

  it('count an answer that came in time by its status, cutting a body that drips', async () => {
    // A byte every 50 ms: the socket is never idle for the 10 s of the idle timeout.
    handler = dripping(50);
    const started = Date.now();
    expect(await post(target(), '{}', {}, 400)).toBe(200);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(390);
    expect(took).toBeLessThan(3000);
  });

  it('fail at the deadline when no answer came, and leave no socket open', async () => {
    handler = silent;
    await expect(post(target(), '{}', {}, 300)).rejects.toThrow('Timed out after 0.3 s');
    await new Promise((r) => setTimeout(r, 50));
    expect(sockets.size).toBe(0);
  });

  it('leave no timer behind when the request cannot even be built', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await expect(post(target(), '{}', { 'x-bad': 'a\nb' })).rejects.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('run at most 5 at a time', () => {
    // Claimed per round and sent together (test/mssql/webhooks-http.test.ts counts them).
    expect(PARALLEL).toBe(5);
  });
});

describe('SMS (Azure Communication Services)', () => {
  const conn = `endpoint=${'https://res.communication.azure.com/'};accesskey=${Buffer.from('k').toString('base64')}`;

  it('abandons a request the provider does not answer within 10 s', async () => {
    expect(SMS_TIMEOUT_MS).toBe(10_000);
    handler = silent;
    // The 10 s signal is replaced by one the test fires; the request is real (to the local server).
    const stop = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(stop.signal);
    const sms = new AcsSms(conn, '+15555550100', (_url, init) =>
      fetch(`${base}/sms`, init).then((r) => r),
    );
    const arrived = received();
    const sent = sms.send({ to: '+51987654321', text: 'Hola' });
    await arrived;
    expect(timeout).toHaveBeenCalledWith(SMS_TIMEOUT_MS);
    stop.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    await expect(sent).rejects.toThrow(/timeout/);
  });
});

describe('Nominatim geocoder', () => {
  const answer = (q: string) =>
    new Response(JSON.stringify([{ lat: '1', lon: '2', addresstype: q }]), { status: 200 });

  it('abandons a lookup the service does not answer in time', async () => {
    handler = silent;
    const geo = new NominatimGeocoder(base, 'ops@example.org', 0, fetch, { timeoutMs: 200 });
    const started = Date.now();
    await expect(geo.geocode('Av. Arequipa 100, Lima')).rejects.toThrow(/timeout|aborted/i);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('keeps at most the configured number of addresses, dropping the least recently used', async () => {
    const asked: string[] = [];
    const fetchImpl = (async (url: URL) => {
      const q = url.searchParams.get('q')!;
      asked.push(q);
      return answer(q);
    }) as unknown as typeof fetch;
    const geo = new NominatimGeocoder(base, 'ops@example.org', 0, fetchImpl, { cacheMax: 3 });
    for (const a of ['a', 'b', 'c']) await geo.geocode(a);
    await geo.geocode('a'); // used again: now the most recent
    await geo.geocode('d'); // b, the least recently used, goes
    expect(geo.cached).toBe(3);
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
    await geo.geocode('a');
    await geo.geocode('c');
    expect(asked).toHaveLength(4);
    await geo.geocode('b');
    expect(asked).toEqual(['a', 'b', 'c', 'd', 'b']);
    expect(geo.cached).toBe(3);
  });

  it('refuses lookups beyond the waiting limit instead of queueing them', async () => {
    const release: (() => void)[] = [];
    const fetchImpl = ((url: URL) =>
      new Promise<Response>((ok) =>
        release.push(() => ok(answer(url.searchParams.get('q')!))),
      )) as unknown as typeof fetch;
    const geo = new NominatimGeocoder(base, 'ops@example.org', 0, fetchImpl, { queueMax: 2 });
    const first = geo.geocode('one');
    const second = geo.geocode('two');
    await expect(geo.geocode('three')).rejects.toBeInstanceOf(GeocoderBusyError);
    // Once the queue moves, there is room again.
    await vi.waitFor(() => expect(release).toHaveLength(1));
    release[0]!();
    await first;
    await vi.waitFor(() => expect(release).toHaveLength(2));
    const third = geo.geocode('three');
    release[1]!();
    await second;
    await vi.waitFor(() => expect(release).toHaveLength(3));
    release[2]!();
    expect(await third).toMatchObject({ quality: 'three' });
  });
});

describe('SMTP', () => {
  it('pools connections with short timeouts, and closes the pool on shutdown', () => {
    const close = vi.fn();
    const create = vi.fn(() => ({ close }) as never);
    const mailer = new SmtpMailer(
      'smtp://u:p@mail.example.org:587',
      'WanSurvey <no-reply@example.org>',
      create as never,
    );
    expect(create).toHaveBeenCalledWith({
      url: 'smtp://u:p@mail.example.org:587',
      pool: true,
      maxConnections: 3,
      maxMessages: 100,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });
    mailer.onApplicationShutdown();
    expect(close).toHaveBeenCalledOnce();
  });

  it('still sends a message that comes after shutdown, on a connection of its own', async () => {
    const pooled = { close: vi.fn(), sendMail: vi.fn() };
    const own = { close: vi.fn(), sendMail: vi.fn(async () => ({})) };
    const create = vi.fn().mockReturnValueOnce(pooled).mockReturnValueOnce(own);
    const mailer = new SmtpMailer('smtp://mail.example.org', 'a@example.org', create as never);
    mailer.onApplicationShutdown();
    await mailer.send({ to: 'b@example.org', subject: 'Reset', text: '…' });
    expect(pooled.sendMail).not.toHaveBeenCalled();
    expect(own.sendMail).toHaveBeenCalledOnce();
    expect(own.close).toHaveBeenCalledOnce();
  });

  it('lets SMTP_URL parameters win, ?pool=true included', () => {
    const options = (url: string) => {
      const t = nodemailer.createTransport({ url, ...SMTP_OPTIONS });
      const inner = t.transporter as unknown as { options: Record<string, unknown> };
      const kind = inner.constructor.name;
      t.close();
      return { kind, ...inner.options };
    };
    expect(options('smtp://u:p@mail.example.org:587')).toMatchObject({
      kind: 'SMTPPool',
      host: 'mail.example.org',
      maxConnections: 3,
      socketTimeout: 30_000,
    });
    expect(options('smtp://u:p@mail.example.org:587?pool=true')).toMatchObject({
      kind: 'SMTPPool',
      greetingTimeout: 10_000,
    });
    expect(options('smtps://u:p@mail.example.org?socketTimeout=5000')).toMatchObject({
      kind: 'SMTPPool',
      socketTimeout: 5000,
      secure: true,
    });
  });
});

describe('Blob Storage', () => {
  it('ends each try that hangs, on the client side', async () => {
    expect(BLOB_MAX_TRIES).toBe(3);
    let requests = 0;
    handler = (req) => {
      requests++;
      req.resume();
    };
    const service = blobServiceClient(`${base}/devstoreaccount1`, undefined, 200);
    const stop = new AbortController();
    const done = service
      .getContainerClient('exports')
      .exists({ abortSignal: stop.signal })
      .catch((e: Error) => e);
    // The first try is cut at 200 ms (its socket closes); the SDK then waits before the next.
    await vi.waitFor(() => expect(requests).toBe(1));
    const opened = Date.now();
    await vi.waitFor(() => expect(sockets.size).toBe(0), { timeout: 2000 });
    expect(Date.now() - opened).toBeLessThan(1500);
    stop.abort();
    expect(await done).toBeInstanceOf(Error);
  });
});
