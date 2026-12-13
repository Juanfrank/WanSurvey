import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JobsService } from '../../src/jobs/jobs.service.js';
import {
  PASSWORD,
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  login,
  type MssqlTestApp,
} from './harness.js';

/** Invitations, password reset, deactivation, roles and accounts in several organisations over HTTP on SQL Server (test/auth.test.ts). */
describe.skipIf(!configured)('SQL Server: account lifecycle over HTTP', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  const http = () => request(t.app.getHttpServer());
  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
  });
  afterAll(async () => {
    await t?.close();
  });

  /**
   * The reset link e-mailed to an address: sent by a background job after the request answered
   * (so its timing tells nothing), hence waited for. `after`: mails already there before.
   */
  const resetToken = (email: string, after = 0) =>
    vi.waitFor(
      () => {
        const mails = t.mailer.sent.filter((m) => m.to === email && /Reset/.test(m.subject));
        if (mails.length <= after) throw new Error(`no reset e-mail to ${email} yet`);
        return decodeURIComponent(/token=([^\s&]+)/.exec(mails[mails.length - 1]!.text)![1]!);
      },
      { timeout: 5000, interval: 25 },
    );

  const auditActions = async (userId: string) =>
    (
      await rows(
        sql`SELECT action FROM audit_log WHERE tenant_id = ${tenant.id} AND (actor_user_id = ${userId} OR target_id = ${userId}) ORDER BY at, id`,
      )
    ).map((r) => r.action as string);

  describe('account lifecycle', () => {
    it('the invitation e-mail is in the organisation’s language and says who invites, where and as what', async () => {
      const org = await createTenant(t.owner);
      const project = await createProject(t.owner, org.id, `ENC-${Date.now()}`);
      const admin = await createUser(t.owner, org.id, [{ role: 'admin' }]);
      await sql`UPDATE users SET name = 'Marta Díaz' WHERE id = ${admin.id}`.execute(t.owner);
      const s = await login(t, admin, org.slug);
      const invite = (email: string) =>
        s.agent
          .post('/api/v1/users/invite')
          .set('x-csrf-token', s.csrf)
          .send({
            email,
            name: 'Ana Torres',
            memberships: [{ role: 'interviewer', projectId: project }],
          });
      // Spanish unless the organisation works in English.
      const es = `es-${Date.now()}@example.org`;
      expect((await invite(es)).status).toBe(201);
      const mail = t.mailer.last(es)!;
      expect(mail.subject).toBe(`Invitación a ${org.slug} en WanSurvey`);
      expect(mail.text).toContain('Hola, Ana Torres:');
      expect(mail.text).toContain(`Marta Díaz le invitó a ${org.slug}`);
      const [p] = await rows(sql`SELECT name FROM projects WHERE id = ${project}`);
      expect(mail.text).toContain(`Entrevistador en el proyecto «${p!.name as string}»`);
      expect(mail.text).toMatch(/antes de 7 días/);
      expect(mail.text).toMatch(/token=/);

      await sql`UPDATE tenants SET settings = ${JSON.stringify({ defaultLanguage: 'en' })} WHERE id = ${org.id}`.execute(
        t.owner,
      );
      const en = `en-${Date.now()}@example.org`;
      expect((await invite(en)).status).toBe(201);
      const english = t.mailer.last(en)!;
      expect(english.subject).toBe(`Invitation to ${org.slug} on WanSurvey`);
      expect(english.text).toContain('Marta Díaz has invited you');
      expect(english.text).toContain('Interviewer in the project');
    });

    it('invitation → accept → login', async () => {
      const admin = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
      const s = await login(t, admin, tenant.slug);
      const email = `new-${Date.now()}@example.org`;
      const inv = await s.agent
        .post('/api/v1/users/invite')
        .set('x-csrf-token', s.csrf)
        .send({
          email,
          name: 'New Interviewer',
          firstName: 'Nia',
          memberships: [{ role: 'interviewer' }],
        });
      expect(inv.status).toBe(201);
      const mail = t.mailer.last(email)!;
      const token = decodeURIComponent(/token=([^\s&]+)/.exec(mail.text)![1]!);
      const stored = (
        await rows(sql`SELECT token_hash FROM user_tokens WHERE user_id = ${inv.body.id}`)
      )[0]!;
      expect(stored.token_hash).not.toBe(token); // only the hash is stored
      expect(stored.token_hash).toBe(createHash('sha256').update(token).digest('hex'));

      expect(
        (await http().post('/api/v1/auth/invitations/accept').send({ token, password: 'short' }))
          .status,
      ).toBe(400);
      expect(
        (await http().post('/api/v1/auth/invitations/accept').send({ token, password: PASSWORD }))
          .status,
      ).toBe(204);
      expect(
        (await http().post('/api/v1/auth/invitations/accept').send({ token, password: PASSWORD }))
          .status,
      ).toBe(400); // single use
      await login(t, { id: inv.body.id, email, totpSecret: null }, tenant.slug);
    });

    it('password reset revokes existing sessions', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const s = await login(t, user, tenant.slug);
      expect(
        (await http().post('/api/v1/auth/password/forgot').send({ email: 'nobody@example.org' }))
          .status,
      ).toBe(204);
      expect(
        (await http().post('/api/v1/auth/password/forgot').send({ email: user.email })).status,
      ).toBe(204);
      const token = await resetToken(user.email);
      expect(
        (
          await http()
            .post('/api/v1/auth/password/reset')
            .send({ token, password: 'a brand new passphrase' })
        ).status,
      ).toBe(204);
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(401);
      const relog = await http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: 'a brand new passphrase' });
      expect(relog.status).toBe(200);
    });

    it('deactivation and forced logout', async () => {
      const admin = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
      const a = await login(t, admin, tenant.slug);
      const victim = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const v = await login(t, victim, tenant.slug);

      expect(
        (await a.agent.post(`/api/v1/users/${victim.id}/force-logout`).set('x-csrf-token', a.csrf))
          .status,
      ).toBe(204);
      expect((await v.agent.get('/api/v1/auth/me')).status).toBe(401);

      const v2 = await login(t, victim, tenant.slug);
      expect(
        (await a.agent.post(`/api/v1/users/${victim.id}/deactivate`).set('x-csrf-token', a.csrf))
          .status,
      ).toBe(204);
      expect((await v2.agent.get('/api/v1/auth/me')).status).toBe(401);
      const res = await http()
        .post('/api/v1/auth/login')
        .send({ email: victim.email, password: PASSWORD });
      expect(res.status).toBe(401);
      const row = (
        await rows(
          sql`SELECT status, deactivated_at FROM tenant_members WHERE user_id = ${victim.id} AND tenant_id = ${tenant.id}`,
        )
      )[0]!;
      expect(row.status).toBe('deactivated'); // kept for attribution
      expect(await auditActions(victim.id)).toEqual(
        expect.arrayContaining(['user.forced_logout', 'user.deactivated']),
      );
    });

    it('a lost invitation is sent again; a deactivated member is let back in', async () => {
      const admin = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
      const a = await login(t, admin, tenant.slug);
      const post = (path: string, body?: object) =>
        a.agent.post(`/api/v1${path}`).set('x-csrf-token', a.csrf).send(body);
      const email = `again-${Date.now()}@example.org`;
      const inv = await post('/users/invite', {
        email,
        name: 'Rita Resend',
        memberships: [{ role: 'interviewer' }],
      });
      const tokenOf = () =>
        decodeURIComponent(/token=([^\s&]+)/.exec(t.mailer.last(email)!.text)![1]!);
      const first = tokenOf();
      {
        const r = await post(`/users/${inv.body.id}/resend-invitation`);
        expect(r.status).toBe(200);
        expect(r.body.invitationLink).toMatch(/\/accept-invitation\?/);
      }
      const second = tokenOf();
      expect(second).not.toBe(first);
      // The first link no longer works; the new one does.
      expect(
        (
          await http()
            .post('/api/v1/auth/invitations/accept')
            .send({ token: first, password: PASSWORD })
        ).status,
      ).toBe(400);
      expect(
        (
          await http()
            .post('/api/v1/auth/invitations/accept')
            .send({ token: second, password: PASSWORD })
        ).status,
      ).toBe(204);
      expect((await post(`/users/${inv.body.id}/resend-invitation`)).body.code).toBe('NOT_INVITED');

      expect((await post(`/users/${inv.body.id}/deactivate`)).status).toBe(204);
      expect(
        (await http().post('/api/v1/auth/login').send({ email, password: PASSWORD })).status,
      ).toBe(401);
      expect((await post(`/users/${inv.body.id}/reactivate`)).status).toBe(204);
      await login(t, { id: inv.body.id, email, totpSecret: null }, tenant.slug);
      expect((await post(`/users/${inv.body.id}/reactivate`)).body.code).toBe('NOT_DEACTIVATED');
      expect(await auditActions(inv.body.id)).toEqual(
        expect.arrayContaining(['user.invitation_resent', 'user.reactivated']),
      );
    });

    it('role changes follow rank rules and are audited', async () => {
      const admin = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
      const a = await login(t, admin, tenant.slug);
      const target = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const put = (id: string, memberships: unknown) =>
        a.agent
          .put(`/api/v1/users/${id}/memberships`)
          .set('x-csrf-token', a.csrf)
          .send({ memberships });

      expect((await put(target.id, [{ role: 'owner' }])).status).toBe(403);
      expect((await put(admin.id, [{ role: 'interviewer' }])).status).toBe(403); // not yourself
      const owner = await createUser(t.owner, tenant.id, [{ role: 'owner' }]);
      expect((await put(owner.id, [{ role: 'interviewer' }])).status).toBe(403); // cannot demote an owner
      const ok = await put(target.id, [{ role: 'supervisor' }]);
      expect(ok.status).toBe(200);
      const log = (
        await rows(
          sql`SELECT details FROM audit_log WHERE action = 'user.role_changed' AND target_id = ${target.id}`,
        )
      )[0]!;
      expect(JSON.parse(log.details as string)).toMatchObject({
        before: [{ role: 'interviewer' }],
        after: [{ role: 'supervisor' }],
      });
    });
  });

  describe('accounts in several organisations', () => {
    it('logs in with e-mail only, lists organisations and switches between them', async () => {
      const other = await createTenant(t.owner);
      const pA = await createProject(t.owner, tenant.id);
      const pB = await createProject(t.owner, other.id);
      const user = await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]);
      await createUser(t.owner, other.id, [{ role: 'supervisor' }], { existing: user });

      // Explicit organisation, then the last-used one is the default.
      const first = await login(t, user, other.slug);
      expect(first.tenantId.toLowerCase()).toBe(other.id);
      const s = await login(t, user);
      expect(s.tenantId.toLowerCase()).toBe(other.id);

      const tenants = await s.agent.get('/api/v1/auth/tenants');
      expect(tenants.body.map((x: { id: string }) => x.id).sort()).toEqual(
        [tenant.id, other.id].sort(),
      );
      const projectsIn = async (sess: { agent: typeof s.agent }) =>
        (await sess.agent.get('/api/v1/projects')).body.map((p: { id: string }) => p.id);
      expect(await projectsIn(s)).toEqual([pB]);

      const sw = await s.agent
        .post('/api/v1/auth/switch-tenant')
        .set('x-csrf-token', s.csrf)
        .send({ tenantId: tenant.id });
      expect(sw.status).toBe(200);
      expect(sw.body.tenant.id).toBe(tenant.id);
      const switched = { agent: s.agent, csrf: sw.body.csrfToken as string };
      expect(await projectsIn(switched)).toContain(pA);
      expect(await projectsIn(switched)).not.toContain(pB);
      // Roles follow the organisation: project manager here, supervisor there.
      const me = await switched.agent.get('/api/v1/auth/me');
      expect(me.body.memberships).toMatchObject([{ role: 'project_manager', projectId: null }]);

      const stranger = await createTenant(t.owner);
      const denied = await s.agent
        .post('/api/v1/auth/switch-tenant')
        .set('x-csrf-token', switched.csrf)
        .send({ tenantId: stranger.id });
      expect(denied.status).toBe(403);
    });

    it('2FA verified once carries over when switching organisation', async () => {
      const other = await createTenant(t.owner);
      const owner = await createUser(t.owner, tenant.id, [{ role: 'owner' }]);
      await createUser(t.owner, other.id, [{ role: 'admin' }], { existing: owner });
      const s = await login(t, owner, tenant.slug);
      const sw = await s.agent
        .post('/api/v1/auth/switch-tenant')
        .set('x-csrf-token', s.csrf)
        .send({ tenantId: other.id });
      expect(sw.body.mfaState).toBe('ok');
      expect((await s.agent.get('/api/v1/users')).status).toBe(200);
    });

    it('a session that needed no second factor does not skip it in another organisation', async () => {
      // An interviewer here (no code needed) who is an admin there, never enrolled.
      const other = await createTenant(t.owner);
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      await createUser(t.owner, other.id, [{ role: 'admin' }], { existing: user });
      const s = await login(t, user, tenant.slug);
      const sw = await s.agent
        .post('/api/v1/auth/switch-tenant')
        .set('x-csrf-token', s.csrf)
        .send({ tenantId: other.id });
      expect(sw.status).toBe(200);
      expect(sw.body.mfaState).toBe('enroll');
      const blocked = await s.agent.get('/api/v1/users');
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('MFA_ENROLLMENT_REQUIRED');
    });

    it('deactivation in one organisation leaves the others usable', async () => {
      const other = await createTenant(t.owner);
      const admin = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
      const a = await login(t, admin, tenant.slug);
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      await createUser(t.owner, other.id, [{ role: 'interviewer' }], { existing: user });
      const inA = await login(t, user, tenant.slug);
      expect(
        (await a.agent.post(`/api/v1/users/${user.id}/deactivate`).set('x-csrf-token', a.csrf))
          .status,
      ).toBe(204);
      expect((await inA.agent.get('/api/v1/auth/me')).status).toBe(401);
      const res = await http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.tenant.id).toBe(other.id);
      expect(res.body.tenants.map((x: { id: string }) => x.id)).toEqual([other.id]);
    });

    it('inviting an existing account links it after confirming the current password', async () => {
      const other = await createTenant(t.owner);
      const admin = await createUser(t.owner, other.id, [{ role: 'admin' }]);
      const a = await login(t, admin, other.slug);
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      const inv = await a.agent
        .post('/api/v1/users/invite')
        .set('x-csrf-token', a.csrf)
        .send({
          email: user.email.toUpperCase(),
          name: 'Ignored',
          memberships: [{ role: 'supervisor' }],
        });
      expect(inv.status).toBe(201);
      expect(inv.body).toMatchObject({ id: user.id, existingAccount: true, status: 'invited' });
      const again = await a.agent
        .post('/api/v1/users/invite')
        .set('x-csrf-token', a.csrf)
        .send({ email: user.email, name: 'x', memberships: [{ role: 'supervisor' }] });
      expect(again.status).toBe(409);

      const token = decodeURIComponent(
        /token=([^\s&]+)/.exec(t.mailer.last(user.email)!.text)![1]!,
      );
      // Nothing secret goes back to whoever invited an existing account: the link is e-mailed.
      expect(inv.body.invitationLink).toBeUndefined();
      expect(t.mailer.last(user.email)!.text).toMatch(/&existing=1/);
      const wrong = await http()
        .post('/api/v1/auth/invitations/accept')
        .send({ token, password: 'not my password' });
      expect(wrong.status).toBe(401);
      // A wrong password counts as a failed sign-in and uses the link up.
      const [counted] = await rows(sql`SELECT failed_logins FROM users WHERE id = ${user.id}`);
      expect(counted!.failed_logins).toBe(1);
      expect(
        (await http().post('/api/v1/auth/invitations/accept').send({ token, password: PASSWORD }))
          .status,
      ).toBe(400);
      expect(
        (
          await a.agent
            .post(`/api/v1/users/${user.id}/resend-invitation`)
            .set('x-csrf-token', a.csrf)
        ).body,
      ).toEqual({});
      const fresh = decodeURIComponent(
        /token=([^\s&]+)/.exec(t.mailer.last(user.email)!.text)![1]!,
      );
      expect(
        (
          await http()
            .post('/api/v1/auth/invitations/accept')
            .send({ token: fresh, password: PASSWORD })
        ).status,
      ).toBe(204);
      const [cleared] = await rows(sql`SELECT failed_logins FROM users WHERE id = ${user.id}`);
      expect(cleared!.failed_logins).toBe(0);
      // Password unchanged, and both organisations are now available.
      const s = await login(t, user, other.slug);
      expect(s.tenantId.toLowerCase()).toBe(other.id);
    });

    it('an e-mail belongs to one account across organisations', async () => {
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      await expect(
        createUser(t.owner, tenant.id, [], { email: user.email.toUpperCase() }),
      ).rejects.toThrow(/users_email_uq|duplicate key/i);
    });

    it('a password reset ends sessions in every organisation', async () => {
      const other = await createTenant(t.owner);
      const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
      await createUser(t.owner, other.id, [{ role: 'interviewer' }], { existing: user });
      const inA = await login(t, user, tenant.slug);
      const inB = await login(t, user, other.slug);
      await http().post('/api/v1/auth/password/forgot').send({ email: user.email });
      const token = await resetToken(user.email);
      expect(
        (
          await http()
            .post('/api/v1/auth/password/reset')
            .send({ token, password: 'another long passphrase' })
        ).status,
      ).toBe(204);
      expect((await inA.agent.get('/api/v1/auth/me')).status).toBe(401);
      expect((await inB.agent.get('/api/v1/auth/me')).status).toBe(401);
      for (const tid of [tenant.id, other.id]) {
        const found = await rows(
          sql`SELECT 1 AS x FROM audit_log WHERE tenant_id = ${tid} AND action = 'auth.password_reset' AND target_id = ${user.id}`,
        );
        expect(found).toHaveLength(1);
      }
    });

    describe('security of invitations and password resets', () => {
      const invite = (a: Awaited<ReturnType<typeof login>>, email: string) =>
        a.agent
          .post('/api/v1/users/invite')
          .set('x-csrf-token', a.csrf)
          .send({ email, name: 'Someone', memberships: [{ role: 'interviewer' }] });
      const tokenIn = (text: string) => decodeURIComponent(/token=([^\s&]+)/.exec(text)![1]!);

      it('an account pending in two organisations chooses its password by a reset e-mail, not a link an inviter saw', async () => {
        const orgA = await createTenant(t.owner);
        const orgB = await createTenant(t.owner);
        const a = await login(
          t,
          await createUser(t.owner, orgA.id, [{ role: 'admin' }]),
          orgA.slug,
        );
        const b = await login(
          t,
          await createUser(t.owner, orgB.id, [{ role: 'admin' }]),
          orgB.slug,
        );
        const email = `twice-${Date.now()}@example.org`;
        // A new account: the inviter of A gets its link (to pass on).
        const first = await invite(a, email);
        expect(first.status).toBe(201);
        expect(first.body.invitationLink).toMatch(/token=/);
        const linkOfA = tokenIn(first.body.invitationLink as string);
        // B invites the same, still pending, account: B's inviter gets no token.
        const second = await invite(b, email);
        expect(second.status).toBe(201);
        expect(second.body.existingAccount).toBe(true);
        expect(second.body.invitationLink).toBeUndefined();
        const mailOfB = tokenIn(t.mailer.last(email)!.text);
        // The link of A, which its inviter saw, cannot choose the password of an account that
        // another organisation invited too (nor can any invitation link: the e-mail does it).
        for (const token of [linkOfA, mailOfB]) {
          const r = await http()
            .post('/api/v1/auth/invitations/accept')
            .send({ token, password: 'an attacker passphrase' });
          expect(r.status).toBe(409);
          expect(r.body.code).toBe('PASSWORD_BY_EMAIL');
        }
        // And A's inviter, resending, no longer gets one either (the account is in B too).
        const resent = await a.agent
          .post(`/api/v1/users/${first.body.id}/resend-invitation`)
          .set('x-csrf-token', a.csrf);
        expect(resent.status).toBe(200);
        expect(resent.body.invitationLink).toBeUndefined();
        const [pending] = await rows(
          sql`SELECT status, password_hash FROM users WHERE email = ${email}`,
        );
        expect(pending).toMatchObject({ status: 'pending', password_hash: null });
        // The person's way: a reset link to their mailbox, then the invitation with that password.
        expect((await http().post('/api/v1/auth/password/forgot').send({ email })).status).toBe(
          204,
        );
        const reset = await resetToken(email);
        expect(
          (
            await http()
              .post('/api/v1/auth/password/reset')
              .send({ token: reset, password: 'my own passphrase' })
          ).status,
        ).toBe(204);
        expect(
          (
            await http()
              .post('/api/v1/auth/invitations/accept')
              .send({ token: mailOfB, password: 'my own passphrase' })
          ).status,
        ).toBe(204);
        const [active] = await rows(sql`SELECT status FROM users WHERE email = ${email}`);
        expect(active!.status).toBe('active');
      });

      it('an invitation to a locked account is refused without checking the password', async () => {
        const other = await createTenant(t.owner);
        const a = await login(
          t,
          await createUser(t.owner, other.id, [{ role: 'admin' }]),
          other.slug,
        );
        const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
        expect((await invite(a, user.email)).status).toBe(201);
        const token = tokenIn(t.mailer.last(user.email)!.text);
        await sql`UPDATE users SET locked_until = DATEADD(minute, 5, SYSDATETIMEOFFSET()) WHERE id = ${user.id}`.execute(
          t.owner,
        );
        const locked = await http()
          .post('/api/v1/auth/invitations/accept')
          .send({ token, password: PASSWORD });
        expect(locked.status).toBe(429);
        expect(locked.body.code).toBe('ACCOUNT_LOCKED');
      });

      it('a retried reset job sends the link it made already, not a new one', async () => {
        const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
        const jobs = t.app.get(JobsService);
        const data = { email: user.email, ip: null, userAgent: null, request: randomUUID() };
        // The first try stores the token, then the mail server fails: the job is tried again.
        const texts: string[] = [];
        const original = t.mailer.send;
        t.mailer.send = async (m) => {
          texts.push(m.text);
          if (texts.length === 1) throw new Error('421 try later');
        };
        try {
          await jobs.run('auth.password_reset_mail', data);
          await jobs.run('auth.password_reset_mail', data);
        } finally {
          t.mailer.send = original;
        }
        expect(texts).toHaveLength(2);
        expect(texts[1]).toBe(texts[0]);
        const token = decodeURIComponent(/token=([^\s&]+)/.exec(texts[1]!)![1]!);
        const live = await rows(
          sql`SELECT token_hash FROM user_tokens WHERE user_id = ${user.id} AND purpose = 'password_reset' AND used_at IS NULL`,
        );
        expect(live).toEqual([{ token_hash: createHash('sha256').update(token).digest('hex') }]);
        // Requested once, as far as the activity log goes.
        expect(
          (await auditActions(user.id)).filter((a) => a === 'auth.password_reset_requested'),
        ).toHaveLength(1);
        expect(
          (
            await http()
              .post('/api/v1/auth/password/reset')
              .send({ token, password: 'a retried new passphrase' })
          ).status,
        ).toBe(204);
        // Once used, a late retry of the same request sends nothing.
        const before = t.mailer.sent.length;
        await jobs.run('auth.password_reset_mail', data);
        expect(t.mailer.sent.length).toBe(before);
      });

      it('a password reset link voids the others, when issued and when used', async () => {
        const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
        await http().post('/api/v1/auth/password/forgot').send({ email: user.email });
        const first = await resetToken(user.email);
        await http().post('/api/v1/auth/password/forgot').send({ email: user.email });
        const second = await resetToken(user.email, 1);
        expect(second).not.toBe(first);
        // A newer link replaces the older one.
        const old = await http()
          .post('/api/v1/auth/password/reset')
          .send({ token: first, password: 'a first new passphrase' });
        expect(old.status).toBe(400);
        // A link issued some other way, still open, stops working when one is used.
        const stray = `stray-reset-token-${user.id}`;
        await sql`INSERT INTO user_tokens (id, tenant_id, user_id, purpose, token_hash, expires_at)
                VALUES (NEWID(), NULL, ${user.id}, 'password_reset',
                        ${createHash('sha256').update(stray).digest('hex')},
                        DATEADD(hour, 1, SYSDATETIMEOFFSET()))`.execute(t.owner);
        expect(
          (
            await http()
              .post('/api/v1/auth/password/reset')
              .send({ token: second, password: 'a second new passphrase' })
          ).status,
        ).toBe(204);
        expect(
          (
            await http()
              .post('/api/v1/auth/password/reset')
              .send({ token: stray, password: 'a third new passphrase' })
          ).status,
        ).toBe(400);
      });

      it('answers a reset request the same for every address, and mails only accounts', async () => {
        const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
        const nobody = `nobody-${Date.now()}@example.org`;
        const known = await http().post('/api/v1/auth/password/forgot').send({ email: user.email });
        const unknown = await http().post('/api/v1/auth/password/forgot').send({ email: nobody });
        expect([known.status, unknown.status]).toEqual([204, 204]);
        expect(known.text).toBe(unknown.text);
        await resetToken(user.email);
        expect(t.mailer.last(nobody)).toBeUndefined();
      });

      it('refuses the public sign-in forms unless they come as JSON (login CSRF)', async () => {
        const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
        const form = await http()
          .post('/api/v1/auth/login')
          .type('form')
          .send({ email: user.email, password: PASSWORD });
        expect(form.status).toBe(415);
        expect(form.body.code).toBe('JSON_REQUIRED');
        expect(form.headers['set-cookie']).toBeUndefined();
        const plain = await http()
          .post('/api/v1/auth/login')
          .set('content-type', 'text/plain')
          .send(JSON.stringify({ email: user.email, password: PASSWORD }));
        expect(plain.status).not.toBe(200);
        for (const path of ['invitations/accept', 'password/reset']) {
          const r = await http()
            .post(`/api/v1/auth/${path}`)
            .type('form')
            .send({ token: 'x'.repeat(32), password: 'a long enough passphrase' });
          expect(r.status, path).toBe(415);
        }
        const forgot = await http()
          .post('/api/v1/auth/password/forgot')
          .type('form')
          .send({ email: user.email });
        expect(forgot.status).toBe(415);
        // The web app's JSON still signs in.
        expect(
          (await http().post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD }))
            .status,
        ).toBe(200);
      });
    });
  });
});
