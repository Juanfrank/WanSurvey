import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totp } from '../../src/common/crypto.js';
import {
  PASSWORD,
  auditActions,
  bootstrap,
  configured,
  createTenant,
  createUser,
  login,
  type MssqlTestApp,
  type Session,
  type TestUser,
} from './harness.js';

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

interface Listed {
  id: string;
  current: boolean;
  method: string;
  device: { browser: string | null; os: string | null };
  createdAt: string;
  lastSeenAt: string;
}

/**
 * The person's own sessions (`GET /auth/sessions`, ending one or all the others), signing in again
 * before a sensitive action (`RequireRecentAuth`, `POST /auth/reauth`) and the refusal of writes
 * from another site (`Sec-Fetch-Site`), over HTTP on SQL Server.
 */
describe.skipIf(!configured)('SQL Server: own sessions, signing in again, other sites', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
  });
  afterAll(async () => {
    await t?.close();
  });

  /** Signs in from a browser that says `ua`. */
  async function loginAs(user: TestUser, ua: string, org = tenant.slug): Promise<Session> {
    const agent = request.agent(t.app.getHttpServer());
    agent.set('user-agent', ua);
    const res = await agent.post('/api/v1/auth/login').send({
      email: user.email,
      password: PASSWORD,
      tenant: org,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const sid = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .map((c) => /^ws_sid=([^;]*)/.exec(c)?.[1])
      .find((v) => v !== undefined);
    return {
      agent,
      csrf: res.body.csrfToken as string,
      tenantId: res.body.tenant.id as string,
      sid: decodeURIComponent(sid ?? ''),
    };
  }
  const list = async (s: Session) => {
    const res = await s.agent.get('/api/v1/auth/sessions');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Listed[];
  };
  /** Makes the session's last sign-in older than REAUTH_MAX_AGE_MINUTES (10 by default). */
  const age = async (s: Session) => {
    const [current] = (await list(s)).filter((x) => x.current);
    await sql`UPDATE sessions SET authenticated_at = DATEADD(minute, -11, SYSDATETIMEOFFSET())
              WHERE id = ${current!.id}`.execute(t.owner);
  };

  describe('the person’s own sessions', () => {
    it('lists the live sessions of this organisation, with their devices and which is this one', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const desk = await loginAs(user, CHROME_WINDOWS);
      const phone = await loginAs(user, SAFARI_IPHONE);
      // One in another organisation is not listed here.
      const other = await createTenant(t.owner);
      await createUser(t.owner, other.id, [{ role: 'interviewer' }], { existing: user });
      await loginAs(user, CHROME_WINDOWS, other.slug);
      // Nor one that has ended.
      const ended = await loginAs(user, CHROME_WINDOWS);
      await ended.agent.post('/api/v1/auth/logout').set('x-csrf-token', ended.csrf).expect(204);

      const seen = await list(desk);
      expect(seen).toHaveLength(2);
      expect(seen.find((s) => s.current)).toMatchObject({
        method: 'password',
        device: { browser: 'Chrome', os: 'Windows' },
      });
      expect(seen.find((s) => !s.current)).toMatchObject({
        device: { browser: 'Safari', os: 'iOS' },
      });
      // Never the token, its hash, the CSRF token or the address.
      const text = JSON.stringify(seen);
      for (const field of ['token', 'hash', 'csrf', 'ip', '10.0.0.1'])
        expect(text.toLowerCase()).not.toContain(field);
      expect((await list(phone)).filter((s) => s.current)).toHaveLength(1);
    });

    it('ends one session, which then opens nothing; somebody else’s is not found', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const desk = await loginAs(user, CHROME_WINDOWS);
      const phone = await loginAs(user, SAFARI_IPHONE);
      const target = (await list(desk)).find((s) => !s.current)!;

      const stranger = await loginAs(
        await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]),
        CHROME_WINDOWS,
      );
      const theirs = await stranger.agent
        .delete(`/api/v1/auth/sessions/${target.id}`)
        .set('x-csrf-token', stranger.csrf);
      expect(theirs.status).toBe(404);
      expect((await phone.agent.get('/api/v1/auth/me')).status).toBe(200);
      // Without the CSRF token, as every write.
      expect((await desk.agent.delete(`/api/v1/auth/sessions/${target.id}`)).status).toBe(403);

      await desk.agent
        .delete(`/api/v1/auth/sessions/${target.id}`)
        .set('x-csrf-token', desk.csrf)
        .expect(204);
      expect((await phone.agent.get('/api/v1/auth/me')).status).toBe(401);
      expect(await list(desk)).toHaveLength(1);
      const missing = await desk.agent
        .delete(`/api/v1/auth/sessions/${randomUUID()}`)
        .set('x-csrf-token', desk.csrf);
      expect(missing.status).toBe(404);
      expect(await auditActions(t.owner, tenant.id)).toContain('auth.session_revoked');
    });

    it('ending this session clears its cookies', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const desk = await loginAs(user, CHROME_WINDOWS);
      const [mine] = await list(desk);
      const res = await desk.agent
        .delete(`/api/v1/auth/sessions/${mine!.id}`)
        .set('x-csrf-token', desk.csrf);
      expect(res.status).toBe(204);
      expect(String(res.headers['set-cookie'])).toMatch(/ws_sid=;/);
      expect((await desk.agent.get('/api/v1/auth/me')).status).toBe(401);
    });

    it('signs out everywhere else, and only here', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const desk = await loginAs(user, CHROME_WINDOWS);
      const phone = await loginAs(user, SAFARI_IPHONE);
      const tablet = await loginAs(user, SAFARI_IPHONE);
      const other = await createTenant(t.owner);
      await createUser(t.owner, other.id, [{ role: 'interviewer' }], { existing: user });
      const elsewhere = await loginAs(user, CHROME_WINDOWS, other.slug);

      expect((await desk.agent.post('/api/v1/auth/sessions/revoke-others')).status).toBe(403);
      const res = await desk.agent
        .post('/api/v1/auth/sessions/revoke-others')
        .set('x-csrf-token', desk.csrf);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ revoked: 2 });
      for (const s of [phone, tablet])
        expect((await s.agent.get('/api/v1/auth/me')).status).toBe(401);
      expect((await desk.agent.get('/api/v1/auth/me')).status).toBe(200);
      expect((await elsewhere.agent.get('/api/v1/auth/me')).status).toBe(200);
      expect(await auditActions(t.owner, tenant.id)).toContain('auth.other_sessions_revoked');
    });
  });

  describe('signing in again before a sensitive action', () => {
    /** The sensitive routes, each refused (before its body is read) when the sign-in is old. */
    const SENSITIVE: [string, (s: Session) => request.Test][] = [
      ['PUT /tenant/sso', (s) => s.agent.put('/api/v1/tenant/sso')],
      ['POST /api-keys', (s) => s.agent.post('/api/v1/api-keys')],
      ['POST /webhooks', (s) => s.agent.post('/api/v1/webhooks')],
      ['PATCH /webhooks/:id', (s) => s.agent.patch(`/api/v1/webhooks/${randomUUID()}`)],
      [
        'POST /webhooks/:id/rotate-secret',
        (s) => s.agent.post(`/api/v1/webhooks/${randomUUID()}/rotate-secret`),
      ],
      [
        'PUT /users/:id/memberships',
        (s) => s.agent.put(`/api/v1/users/${randomUUID()}/memberships`),
      ],
      ['PUT /tenant/roles', (s) => s.agent.put('/api/v1/tenant/roles')],
    ];

    it('refuses the sensitive actions with REAUTH_REQUIRED once the sign-in is older than the limit', async () => {
      const owner = await login(t, await createUser(t.owner, tenant.id, [{ role: 'owner' }]));
      // Just signed in (password and code): nothing is asked.
      const fresh = await SENSITIVE[1]![1](owner).set('x-csrf-token', owner.csrf).send({});
      expect(fresh.status).toBe(400); // past the guard, the body is checked
      await age(owner);
      for (const [name, call] of SENSITIVE) {
        const res = await call(owner).set('x-csrf-token', owner.csrf).send({});
        expect(res.status, name).toBe(403);
        expect(res.body, name).toMatchObject({
          code: 'REAUTH_REQUIRED',
          method: 'password',
          maxAgeMinutes: 10,
        });
      }
      // A read is not sensitive.
      expect((await owner.agent.get('/api/v1/api-keys')).status).toBe(200);
    });

    it('asks nobody without the permission: the permission is checked first', async () => {
      const field = await login(t, await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]));
      await age(field);
      const res = await field.agent
        .post('/api/v1/api-keys')
        .set('x-csrf-token', field.csrf)
        .send({});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });

    it('takes the password and the code again; a wrong one counts as a failed sign-in', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'owner' }]);
      const owner = await login(t, user);
      await age(owner);
      const reauth = (body: object) =>
        owner.agent.post('/api/v1/auth/reauth').set('x-csrf-token', owner.csrf).send(body);

      const wrong = await reauth({ password: 'not the password' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
      const [failure] = (
        await sql<{ details: string }>`
          SELECT details FROM audit_log WHERE tenant_id = ${tenant.id} AND actor_user_id = ${user.id}
            AND action = 'auth.login_failed'`.execute(t.owner)
      ).rows;
      expect(JSON.parse(failure!.details)).toEqual({ reason: 'reauth_bad_password' });
      // The account has a code: the password alone is not enough.
      const noCode = await reauth({ password: PASSWORD });
      expect(noCode.status).toBe(401);
      expect(noCode.body.code).toBe('INVALID_CODE');
      expect((await SENSITIVE[1]![1](owner).set('x-csrf-token', owner.csrf).send({})).status).toBe(
        403,
      );

      // Each code works once: the one the sign-in used is spent.
      await sql`UPDATE users SET totp_last_step = NULL WHERE id = ${user.id}`.execute(t.owner);
      expect((await reauth({ password: PASSWORD, code: totp(user.totpSecret!) })).status).toBe(204);
      const after = await SENSITIVE[1]![1](owner).set('x-csrf-token', owner.csrf).send({});
      expect(after.status).toBe(400); // let through to the body's check
      expect(await auditActions(t.owner, tenant.id)).toContain('auth.reauthenticated');
    });

    it('a session that signed in with a password does not go through Microsoft', async () => {
      const field = await login(t, await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]));
      const res = await field.agent.get('/api/v1/auth/sso/reauth');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('REAUTH_WITH_PASSWORD');
    });
  });

  describe('writes from another site (Sec-Fetch-Site)', () => {
    it('refuses a cross-site write with the session cookie, even with the CSRF token', async () => {
      const s = await login(t, await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]));
      const write = (site?: string) => {
        const r = s.agent.post('/api/v1/auth/sessions/revoke-others').set('x-csrf-token', s.csrf);
        return site ? r.set('sec-fetch-site', site) : r;
      };
      const refused = await write('cross-site');
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('CROSS_SITE');
      // From the app itself, a sibling site, or a client that does not say: the CSRF token decides.
      for (const site of ['same-origin', 'same-site', 'none', undefined])
        expect((await write(site)).status, String(site)).toBe(200);
      // Reads are not refused.
      const read = await s.agent.get('/api/v1/auth/me').set('sec-fetch-site', 'cross-site');
      expect(read.status).toBe(200);
    });

    it('leaves the public routes alone (they take no session cookie)', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const res = await request(t.app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('sec-fetch-site', 'cross-site')
        .send({ email: user.email, password: PASSWORD, tenant: tenant.slug });
      expect(res.status).toBe(200);
    });
  });
});
