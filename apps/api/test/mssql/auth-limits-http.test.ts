import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUTH_REPO, type AuthRepo } from '../../src/auth/auth-repo.js';
import { SESSION_COOKIE } from '../../src/common/cookies.js';
import { resetConfigCache } from '../../src/config.js';
import { Engine } from '../../src/db/engine.js';
import { JobsService } from '../../src/jobs/jobs.service.js';
import {
  PASSWORD,
  bootstrap,
  configured,
  createTenant,
  createUser,
  type MssqlTestApp,
} from './harness.js';

/**
 * Rate limits that cannot be sidestepped (out/auditoria-idempotencia-limites-pool.md, L7, L8 and
 * L16): IPv6 counted by /64, reset links and lock notices limited per account, and invented
 * cookies and API keys counted against their address.
 */
describe.skipIf(!configured)('SQL Server: limits that cannot be sidestepped', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  const http = () => request(t.app.getHttpServer());
  const from = (ip: string) => ({ 'x-forwarded-for': ip });

  beforeAll(async () => {
    process.env.LOGIN_RATE_LIMIT = '3';
    resetConfigCache();
    t = await bootstrap();
    tenant = await createTenant(t.owner);
  });
  afterAll(async () => {
    await t?.close();
    process.env.LOGIN_RATE_LIMIT = '1000';
    resetConfigCache();
  });

  it('counts two IPv6 addresses of one /64 as one for sign-in (L7)', async () => {
    const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    const attempt = (ip: string) =>
      http()
        .post('/api/v1/auth/login')
        .set(from(ip))
        .send({ email: user.email, password: PASSWORD });
    expect((await attempt('2001:db8:5:6::1')).status).toBe(200);
    expect((await attempt('2001:db8:5:6::2')).status).toBe(200);
    expect((await attempt('2001:db8:5:6:aaaa::3')).status).toBe(200);
    // A fourth address of the same /64: the same allowance, now spent.
    expect((await attempt('2001:db8:5:6:ffff:ffff:ffff:9')).status).toBe(429);
    // Another /64 has its own.
    expect((await attempt('2001:db8:5:7::1')).status).toBe(200);
  });

  it('sends at most three reset links an hour to one address, answering the same (L8)', async () => {
    const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    const offer = vi.spyOn(t.app.get(JobsService), 'offer');
    try {
      const answers = [];
      // From four addresses (each within its own limit), the address written differently.
      for (const [i, email] of [
        user.email,
        user.email.toUpperCase(),
        user.email.replace(/^./, (c) => c.toUpperCase()),
        user.email,
      ].entries())
        answers.push(
          await http()
            .post('/api/v1/auth/password/forgot')
            .set(from(`198.51.100.${40 + i}`))
            .send({ email }),
        );
      expect(answers.map((a) => a.status)).toEqual([204, 204, 204, 204]);
      expect(new Set(answers.map((a) => a.text)).size).toBe(1);
      expect(new Set(answers.map((a) => a.headers['content-length'])).size).toBe(1);
      expect(offer.mock.calls.filter(([name]) => name === 'auth.password_reset_mail')).toHaveLength(
        3,
      );
      const resets = () =>
        t.mailer.sent.filter((m) => m.to === user.email && /Reset/.test(m.subject));
      await vi.waitFor(() => expect(resets()).toHaveLength(3), { timeout: 5000, interval: 25 });
      await new Promise((r) => setTimeout(r, 200));
      expect(resets()).toHaveLength(3);
      // Another address is not affected.
      const other = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      expect(
        (
          await http()
            .post('/api/v1/auth/password/forgot')
            .set(from('198.51.100.44'))
            .send({ email: other.email })
        ).status,
      ).toBe(204);
      await vi.waitFor(
        () =>
          expect(
            t.mailer.sent.filter((m) => m.to === other.email && /Reset/.test(m.subject)),
          ).toHaveLength(1),
        { timeout: 5000, interval: 25 },
      );
    } finally {
      offer.mockRestore();
    }
  });

  it('tells the owner of a locked account at most once a day (L8)', async () => {
    const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    let n = 0;
    const wrong = () =>
      http()
        .post('/api/v1/auth/login')
        .set(from(`203.0.113.${100 + n++}`))
        .send({ email: user.email, password: 'nope nope nope' });
    const notices = () =>
      t.mailer.sent.filter((m) => m.to === user.email && /locked/.test(m.subject));
    // LOGIN_LOCK_AFTER is 3 in these tests.
    for (let i = 0; i < 3; i++) expect((await wrong()).status).toBe(401);
    expect(notices()).toHaveLength(1);
    // The lock ends, and someone locks it again at once: no second e-mail.
    await sql`UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE id = ${user.id}`.execute(
      t.owner,
    );
    for (let i = 0; i < 3; i++) expect((await wrong()).status).toBe(401);
    const [row] = (
      await sql<{ locked_until: Date | null }>`
        SELECT locked_until FROM users WHERE id = ${user.id}`.execute(t.owner)
    ).rows;
    expect(row!.locked_until).not.toBeNull();
    expect(notices()).toHaveLength(1);
  });

  it('limits two-factor setup per session like sign-in (L21)', async () => {
    const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    const agent = request.agent(t.app.getHttpServer());
    const res = await agent
      .post('/api/v1/auth/login')
      .set(from('192.0.2.78'))
      .send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++)
      statuses.push(
        (
          await agent
            .post('/api/v1/auth/2fa/setup')
            .set(from('192.0.2.78'))
            .set('x-csrf-token', res.body.csrfToken as string)
        ).status,
      );
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('turns an address away after 60 invented cookies, before asking the database (L16)', async () => {
    const ip = '192.0.2.77';
    const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    // A real session from the same address, signed in before the flood.
    const agent = request.agent(t.app.getHttpServer());
    expect(
      (
        await agent
          .post('/api/v1/auth/login')
          .set(from(ip))
          .send({ email: user.email, password: PASSWORD })
      ).status,
    ).toBe(200);

    const repo = t.app.get<AuthRepo>(AUTH_REPO);
    const lookups = vi.spyOn(repo, 'session');
    const keyLookups = vi.spyOn(t.app.get(Engine).sql, 'apiKeyLookup');
    try {
      const invented = () =>
        http()
          .get('/api/v1/auth/me')
          .set(from(ip))
          .set(
            'Cookie',
            `${SESSION_COOKIE}=${randomUUID()}.${randomBytes(24).toString('base64url')}`,
          );
      for (let i = 0; i < 60; i++) {
        const r = await invented();
        expect(r.status, `request ${i + 1}`).toBe(401);
      }
      expect(lookups).toHaveBeenCalledTimes(60);
      const refused = await invented();
      expect(refused.status).toBe(429);
      expect(refused.body.code).toBe('TOO_MANY_REQUESTS');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      for (let i = 0; i < 5; i++) expect((await invented()).status).toBe(429);
      expect(lookups).toHaveBeenCalledTimes(60);
      // An invented API key from that address is turned away the same way.
      const key = `wsk_${randomBytes(6).toString('hex')}_${randomBytes(32).toString('base64url')}`;
      const ext = await http()
        .get('/api/v1/ext/v1/projects')
        .set(from(ip))
        .set({ Authorization: `Bearer ${key}` });
      expect(ext.status).toBe(429);
      expect(keyLookups).not.toHaveBeenCalled();

      // The real session goes on.
      const me = await agent.get('/api/v1/auth/me').set(from(ip));
      expect(me.status).toBe(200);
      // Another address is not held back.
      expect((await invented().set(from('192.0.2.78'))).status).toBe(401);
      const other = await http()
        .get('/api/v1/ext/v1/projects')
        .set(from('192.0.2.78'))
        .set({ Authorization: `Bearer ${key}` });
      expect(other.status).toBe(401);
      expect(keyLookups).toHaveBeenCalledTimes(1);
    } finally {
      lookups.mockRestore();
      keyLookups.mockRestore();
    }
  });
});
