import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
import { LiveService } from '../../src/dashboard/live.service.js';
import { Engine } from '../../src/db/engine.js';
import { JobsService } from '../../src/jobs/jobs.service.js';
import {
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  login,
  type MssqlTestApp,
  type Session,
} from './harness.js';

const TIMEOUT_MS = 6_000;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/**
 * The graceful shutdown (common/shutdown.ts) on a listening app: what SIGTERM runs, through
 * `app.close()`.
 */
describe.skipIf(!configured)('SQL Server: graceful shutdown', () => {
  let t: MssqlTestApp;
  let pm: Session;
  let project: string;
  let port: number;

  beforeAll(async () => {
    process.env.SHUTDOWN_TIMEOUT_MS = String(TIMEOUT_MS);
    resetConfigCache();
    t = await bootstrap();
    await t.app.listen(0, '127.0.0.1');
    port = ((t.app.getHttpServer() as Server).address() as AddressInfo).port;
    const tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: project }]),
    );
  });
  afterAll(async () => {
    // The app is closed by the test; only the owner's connection is left.
    await t?.owner.destroy();
    delete process.env.SHUTDOWN_TIMEOUT_MS;
    resetConfigCache();
  });

  it('closes HTTP first, lets requests and jobs finish, ends live streams, then closes the pool', async () => {
    const order: string[] = [];
    const server = t.app.getHttpServer() as Server;
    server.once('close', () => order.push('http closed'));
    const engine = t.app.get(Engine);
    const destroy = engine.sql.destroy.bind(engine.sql);
    engine.sql.destroy = async () => {
      order.push('pool destroyed');
      await destroy();
    };

    // A live dashboard stream, open.
    let streamText = '';
    let streamEnded!: () => void;
    const ended = new Promise<void>((ok) => (streamEnded = ok));
    let firstSnapshot!: () => void;
    const opened = new Promise<void>((ok) => (firstSnapshot = ok));
    pm.agent
      .get(`/api/v1/projects/${project}/live`)
      .buffer(false)
      .parse((res, done) => {
        res.on('data', (chunk: Buffer) => {
          streamText += chunk.toString();
          if (streamText.includes('event: snapshot')) firstSnapshot();
        });
        res.on('end', () => {
          order.push('stream ended');
          streamEnded();
          done(null, streamText);
        });
        // A reset instead of a clean end fails the order checks below, rather than hanging.
        res.on('error', () => {
          order.push('stream reset');
          streamEnded();
        });
      })
      .end(() => undefined);
    await opened;

    // A slow request: it waits 1.5 s, then reads the database.
    const live = t.app.get(LiveService);
    const snapshotOf = live.snapshotOf.bind(live);
    let entered!: () => void;
    const inside = new Promise<void>((ok) => (entered = ok));
    live.snapshotOf = async (tenantId, projectId) => {
      entered();
      await sleep(1_500);
      return snapshotOf(tenantId, projectId);
    };
    const slow = pm.agent.get(`/api/v1/projects/${project}/live/snapshot`).then((r) => {
      order.push('slow request answered');
      return r;
    });
    await inside;

    // An inline job queued just before: it reads the database too, after a while.
    const jobs = t.app.get(JobsService);
    let probed: boolean | null = null;
    jobs.register('test.slow', async () => {
      await sleep(800);
      probed = await engine.probe();
      order.push('job finished');
    });
    await jobs.enqueue('test.slow', {}, { delayMs: 60_000 });

    const started = Date.now();
    const closing = t.app.close();

    // A new connection is refused at once: the server no longer listens.
    await sleep(50);
    const refused = await new Promise<string>((ok) => {
      httpRequest({ host: '127.0.0.1', port, path: '/health', agent: false }, (res) =>
        ok(`answered ${res.statusCode}`),
      )
        .on('error', (e: NodeJS.ErrnoException) => ok(e.code ?? e.message))
        .end();
    });
    expect(refused).toBe('ECONNREFUSED');

    const res = await slow;
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('completes');
    expect(res.headers.connection).toBe('close');

    await ended;
    await closing;
    const took = Date.now() - started;
    expect(took).toBeLessThan(TIMEOUT_MS);
    expect(probed).toBe(true);
    expect(streamText).toContain('event: snapshot');

    // The stream ended cleanly; HTTP is closed before the jobs finish, and the pool is
    // destroyed last.
    expect(order).not.toContain('stream reset');
    expect(order.indexOf('slow request answered')).toBeLessThan(order.indexOf('pool destroyed'));
    expect(order.indexOf('stream ended')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('stream ended')).toBeLessThan(order.indexOf('pool destroyed'));
    expect(order.indexOf('http closed')).toBeLessThan(order.indexOf('job finished'));
    expect(order.indexOf('job finished')).toBeLessThan(order.indexOf('pool destroyed'));
    expect(order.at(-1)).toBe('pool destroyed');
  }, 30_000);
});
