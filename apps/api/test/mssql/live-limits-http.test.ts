import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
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
import { patch } from './fixtures.js';

/** The cookies of a signed-in agent, for a request made without it. */
function cookies(s: Session) {
  const jar = (
    s.agent as unknown as { jar: { getCookies(a: object): { toValueString(): string } } }
  ).jar;
  return jar
    .getCookies({ domain: '127.0.0.1', path: '/', secure: true, script: false })
    .toValueString();
}

/**
 * A live dashboard stream, open until `close()`; `opened` resolves at its first snapshot. Plain
 * node:http, so closing it from this side raises no error.
 */
function openStream(s: Session, project: string, port: number) {
  let text = '';
  let first!: () => void;
  const opened = new Promise<void>((ok) => (first = ok));
  const req = httpRequest(
    {
      host: '127.0.0.1',
      port,
      path: `/api/v1/projects/${project}/live`,
      headers: { cookie: cookies(s), accept: 'text/event-stream' },
    },
    (res) => {
      res.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        if (text.includes('event: snapshot')) first();
      });
      res.on('error', () => undefined);
    },
  );
  req.on('error', () => undefined);
  req.end();
  return { opened, text: () => text, close: () => req.destroy() };
}

/** Live dashboard streams per person and per process (L15), through HTTP. */
describe.skipIf(!configured)('SQL Server: live dashboard stream limits', () => {
  let t: MssqlTestApp;
  let ana: Session;
  let ben: Session;
  let project: string;
  let port: number;

  beforeAll(async () => {
    process.env.LIVE_STREAMS_PER_USER = '1';
    process.env.LIVE_STREAMS_MAX = '2';
    resetConfigCache();
    t = await bootstrap();
    // Listening, as streams stay open while other requests go (supertest would listen for each).
    await t.app.listen(0, '127.0.0.1');
    port = ((t.app.getHttpServer() as Server).address() as AddressInfo).port;
    const tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    const role = [{ role: 'project_manager' as const, projectId: project }];
    ana = await login(t, await createUser(t.owner, tenant.id, role));
    ben = await login(t, await createUser(t.owner, tenant.id, role));
  });
  afterAll(async () => {
    await t?.close();
    delete process.env.LIVE_STREAMS_PER_USER;
    delete process.env.LIVE_STREAMS_MAX;
    resetConfigCache();
  });

  it('answers 429 TOO_MANY_STREAMS past the limits, and takes the stream again once one closes', async () => {
    const first = openStream(ana, project, port);
    await first.opened;

    const refused = await ana.agent.get(`/api/v1/projects/${project}/live`);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: 'TOO_MANY_STREAMS' });

    // Someone else may open one; then the process is full for everybody.
    const other = openStream(ben, project, port);
    await other.opened;
    expect((await ben.agent.get(`/api/v1/projects/${project}/live`)).status).toBe(429);

    // The snapshot endpoint is not a stream and is not limited by them.
    expect((await ana.agent.get(`/api/v1/projects/${project}/live/snapshot`)).status).toBe(200);

    // Closing a stream gives its place back.
    first.close();
    other.close();
    let again: ReturnType<typeof openStream> | null = null;
    for (let i = 0; i < 50 && !again; i++) {
      const probe = openStream(ana, project, port);
      const ok = await Promise.race([
        probe.opened.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 200)),
      ]);
      if (ok) again = probe;
      else probe.close();
    }
    expect(again).not.toBeNull();
    again?.close();
  }, 30_000);

  it('tells the open dashboards of the fieldwork dates as soon as they are saved', async () => {
    const stream = openStream(ben, project, port);
    await stream.opened;
    expect(stream.text()).toContain('"startsOn":null');

    const saved = await patch(ana, `/projects/${project}`, {
      settings: { fieldwork: { startsOn: '2026-03-02', endsOn: '2026-03-20' } },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    // Not at the next refresh, a minute later.
    await expect
      .poll(stream.text, { timeout: 5_000 })
      .toContain('"startsOn":"2026-03-02","endsOn":"2026-03-20"');
    stream.close();
  }, 30_000);
});
