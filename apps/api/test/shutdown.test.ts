import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HttpShutdown,
  armShutdownWatchdog,
  httpDrainMs,
  jobsDrainMs,
  within,
} from '../src/common/shutdown.js';

describe('shutdown watchdog', () => {
  afterEach(() => vi.useRealTimers());

  it('exits with 0 at the timeout after SIGTERM, and not before', () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    // A signal of its own, so the test process's real handlers are left alone.
    const disarm = armShutdownWatchdog(25_000, exit, ['SIGUSR2']);
    try {
      vi.advanceTimersByTime(60_000);
      expect(exit).not.toHaveBeenCalled();
      process.emit('SIGUSR2', 'SIGUSR2');
      vi.advanceTimersByTime(24_999);
      expect(exit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledWith(0);
      vi.advanceTimersByTime(60_000);
      expect(exit).toHaveBeenCalledTimes(1);
    } finally {
      disarm();
    }
  });

  it('exits at once on a second signal', () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const disarm = armShutdownWatchdog(25_000, exit, ['SIGUSR2']);
    try {
      process.emit('SIGUSR2', 'SIGUSR2');
      expect(exit).not.toHaveBeenCalled();
      process.emit('SIGUSR2', 'SIGUSR2');
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      disarm();
    }
  });

  it('does not keep the process alive (the timer is unref-ed)', () => {
    const spy = vi.spyOn(globalThis, 'setTimeout');
    const disarm = armShutdownWatchdog(10, vi.fn(), ['SIGUSR2']);
    try {
      process.emit('SIGUSR2', 'SIGUSR2');
      const timer = spy.mock.results.at(-1)!.value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
      clearTimeout(timer);
    } finally {
      disarm();
      spy.mockRestore();
    }
  });

  it('splits the timeout: 40 % for requests, 40 % (API) or 80 % (worker) for jobs', () => {
    expect(httpDrainMs(25_000)).toBe(10_000);
    expect(jobsDrainMs(25_000, 'api')).toBe(10_000);
    expect(jobsDrainMs(25_000, 'worker')).toBe(20_000);
  });

  it('within: true when the promise settles in time, false after the wait', async () => {
    expect(await within(Promise.resolve(), 1_000)).toBe(true);
    expect(await within(new Promise(() => undefined), 20)).toBe(false);
  });
});

describe('HttpShutdown', () => {
  let server: Server | null = null;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = null;
  });

  const get = (port: number, path: string) =>
    new Promise<{ status: number; body: string; connection?: string }>((ok, fail) => {
      request({ port, path, agent: false }, (res) => {
        let body = '';
        res.on('data', (c: Buffer) => (body += c.toString()));
        res.on('end', () =>
          ok({ status: res.statusCode!, body, connection: res.headers.connection }),
        );
      })
        .on('error', fail)
        .end();
    });

  it('lets a request under way finish, refuses new ones with 503 BUSY, and stops listening', async () => {
    const app = express();
    server = createServer(app);
    const shutdown = new HttpShutdown(server, 5_000);
    app.use(shutdown.middleware);
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    let started!: () => void;
    const began = new Promise<void>((ok) => (started = ok));
    app.get('/slow', (_req, res) => {
      started();
      void held.then(() => res.json({ ok: true }));
    });
    app.get('/fast', (_req, res) => res.json({ ok: true }));
    await new Promise<void>((ok) => server!.listen(0, ok));
    const { port } = server.address() as AddressInfo;

    const slow = get(port, '/slow');
    await began;
    const closing = shutdown.close();
    expect(shutdown.isClosing).toBe(true);
    // Not listening any more: a new connection is refused. By its code: where localhost is both
    // ::1 and 127.0.0.1 (the CI runners), Node tries both and rejects with an AggregateError
    // whose message is empty.
    await expect(get(port, '/fast')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    let closed = false;
    void closing.then(() => (closed = true));
    await new Promise((ok) => setTimeout(ok, 50));
    expect(closed).toBe(false);
    release();
    const res = await slow;
    expect(res.status).toBe(200);
    expect(res.connection).toBe('close');
    await closing;
  });

  it('answers 503 BUSY with Connection: close to a request on a connection still open', async () => {
    server = createServer();
    const shutdown = new HttpShutdown(server, 5_000);
    await shutdown.close();
    // As a request that arrives down a keep-alive connection after closing began.
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const next = vi.fn();
    shutdown.middleware(
      { method: 'GET', path: '/fast', url: '/fast' } as never,
      res as never,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'BUSY' }));
    expect(headers.connection).toBe('close');
    expect(headers['retry-after']).toBe('2');
  });

  it('gives up waiting after the drain time', async () => {
    const app = express();
    server = createServer(app);
    const shutdown = new HttpShutdown(server, 100);
    app.use(shutdown.middleware);
    let started!: () => void;
    const began = new Promise<void>((ok) => (started = ok));
    app.get('/never', () => started());
    await new Promise<void>((ok) => server!.listen(0, ok));
    const { port } = server.address() as AddressInfo;
    get(port, '/never').catch(() => undefined);
    await began;
    const t0 = Date.now();
    await shutdown.close();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(90);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
});
