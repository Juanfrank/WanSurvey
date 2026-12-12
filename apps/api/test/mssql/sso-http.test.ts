import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { encryptField } from '../../src/common/crypto.js';
import { SEALED } from '../../src/common/keys.js';
import { SsoConfigs } from '../../src/auth/sso-config.js';
import { CONFIG, resetConfigCache } from '../../src/config.js';
import { ownerQuery } from './fixtures.js';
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
import { MockEntra, type IssuedCode } from '../mock-entra.js';

const WEB = 'http://localhost:5173';
const CLIENT_ID = '11111111-2222-3333-4444-555555555555';

/** Microsoft Entra ID sign-in over HTTP on SQL Server (test/sso.test.ts), against the same mock of Entra. */
describe.skipIf(!configured)('SQL Server: Microsoft Entra ID sign-in', () => {
  const entra = new MockEntra();
  let t: MssqlTestApp;
  let admin: ReturnType<typeof ownerQuery>;
  const uuidv7 = () => randomUUID();

  beforeAll(async () => {
    await entra.start();
    process.env.ENTRA_AUTHORITY_HOST = entra.host;
    process.env.PUBLIC_URL = WEB;
    resetConfigCache();
    t = await bootstrap();
    admin = ownerQuery(t.owner);
  });
  afterAll(async () => {
    await t?.close();
    await entra.stop();
    delete process.env.ENTRA_AUTHORITY_HOST;
    delete process.env.PUBLIC_URL;
    resetConfigCache();
  });

  /** An organisation linked to its own Entra tenant. */
  async function ssoTenant(
    opts: { enforce?: boolean; domains?: string[]; entraTenantId?: string } = {},
  ) {
    const tenant = await createTenant(t.owner);
    const entraTenantId = opts.entraTenantId ?? randomUUID();
    await admin`
      insert into tenant_sso (tenant_id, entra_tenant_id, client_id, client_secret_enc, enabled, enforce_sso, allowed_domains)
      values (${tenant.id}, ${entraTenantId}, ${CLIENT_ID}, ${encryptField('s3cret', process.env.ENCRYPTION_KEY!, SEALED.ssoClientSecret(tenant.id))},
              1, ${opts.enforce ? 1 : 0}, ${JSON.stringify(opts.domains ?? ['agency.org'])})`;
    return { ...tenant, entraTenantId };
  }

  /**
   * Drives the browser round trip: start → (Microsoft) → callback. `claims` are what Microsoft
   * puts in the ID token; `tamper` adjusts the code for negative tests.
   */
  async function signIn(
    org: string,
    claims: Record<string, unknown>,
    tamper: Partial<IssuedCode> & { state?: string; returnTo?: string; dropNonce?: boolean } = {},
    agent = request.agent(t.app.getHttpServer()),
  ) {
    const start = await agent
      .get('/api/v1/auth/sso/start')
      .query({ org, ...(tamper.returnTo ? { returnTo: tamper.returnTo } : {}) });
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.location!);
    const p = authorize.searchParams;
    const code = entra.issueCode({
      claims: { ...(tamper.dropNonce ? {} : { nonce: p.get('nonce') }), ...claims },
      codeChallenge: p.get('code_challenge')!,
      clientId: p.get('client_id')!,
      ...tamper,
    });
    const callback = await agent
      .get('/api/auth/entra/callback')
      .query({ code, state: tamper.state ?? p.get('state') });
    return { agent, start, authorize, callback };
  }

  const person = (email: string, extra: Record<string, unknown> = {}) => ({
    oid: randomUUID(),
    email,
    name: 'Ana Pérez',
    given_name: 'Ana',
    amr: ['pwd'],
    ...extra,
  });

  it('answers Microsoft at /api/auth/entra/callback only; the former address is gone', async () => {
    const old = await request(t.app.getHttpServer()).get('/api/v1/auth/sso/callback');
    expect(old.status).toBe(404);
    const now = await request(t.app.getHttpServer()).get('/api/auth/entra/callback');
    expect(now.status).toBe(302); // no state: back to the sign-in page with an error
    expect(now.headers.location).toContain('/login?sso_error=');
  });

  it('starts the authorization code flow with PKCE against the organisation’s Entra tenant', async () => {
    const org = await ssoTenant();
    const { authorize, start } = await signIn(org.slug, person(`a@agency.org`));
    expect(authorize.origin + authorize.pathname).toBe(
      `${entra.host}/${org.entraTenantId}/oauth2/v2.0/authorize`,
    );
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      response_type: 'code',
      code_challenge_method: 'S256',
      redirect_uri: `${WEB}/api/auth/entra/callback`,
      scope: 'openid profile email',
    });
    const cookie = (start.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('ws_sso='),
    )!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).not.toContain(authorize.searchParams.get('nonce')!); // encrypted, not readable
    const sent = entra.tokenRequests.at(-1)!;
    expect(sent.get('client_secret')).toBe('s3cret');
    expect(sent.get('code_verifier')).toBeTruthy();
  });

  it('first sign-in creates an account with no role and a waiting-for-access state', async () => {
    const org = await ssoTenant();
    const owner = await createUser(t.owner, org.id, [{ role: 'owner' }]);
    await createProject(t.owner, org.id);
    const email = `new-${uuidv7()}@agency.org`;
    const { agent, callback } = await signIn(org.slug, person(email), { returnTo: '/home' });
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe(`${WEB}/home`);

    const me = await agent.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.memberships).toEqual([]);
    expect(me.body.access.state).toBe('no_role');
    expect(me.body.access.message).toMatch(/no role has been assigned/);
    expect((await agent.get('/api/v1/projects')).status).toBe(403);

    expect(t.mailer.last(owner.email)!.subject).toMatch(/waiting for access/);
    const [row] =
      await admin`select status, password_hash from users where lower(email) = ${email}`;
    expect(row).toMatchObject({ status: 'active', password_hash: null });
    const audit =
      await admin`select action from audit_log where tenant_id = ${org.id} and action = 'user.provisioned_sso'`;
    expect(audit).toHaveLength(1);

    // The admin sees them as waiting for a role, assigns one, and access works.
    const a = await login(t, owner, org.slug);
    const listed = (await a.agent.get('/api/v1/users')).body.find(
      (u: { email: string }) => u.email === email,
    );
    expect(listed.awaitingRole).toBe(true);
    await a.agent
      .put(`/api/v1/users/${listed.id}/memberships`)
      .set('x-csrf-token', a.csrf)
      .send({ memberships: [{ role: 'interviewer' }] });
    const me2 = await agent.get('/api/v1/auth/me');
    expect(me2.body.access.state).toBe('ok');
    expect((await agent.get('/api/v1/projects')).status).toBe(200);
  });

  it('later sign-ins reuse the linked identity, even after the e-mail changes', async () => {
    const org = await ssoTenant();
    const claims = person(`same-${uuidv7()}@agency.org`);
    await signIn(org.slug, claims);
    const again = await signIn(org.slug, { ...claims, email: `renamed-${uuidv7()}@elsewhere.com` });
    expect(again.callback.headers.location).toBe(`${WEB}/`);
    const links = await admin`select user_id from user_identities where subject = ${claims.oid}`;
    expect(links).toHaveLength(1);
  });

  it('links an existing account and activates an invitation', async () => {
    const org = await ssoTenant();
    const user = await createUser(t.owner, org.id, [{ role: 'supervisor' }], {
      email: `invited-${uuidv7()}@agency.org`,
      memberStatus: 'invited',
    });
    const { agent, callback } = await signIn(org.slug, person(user.email.toUpperCase()));
    expect(callback.status).toBe(302);
    const me = await agent.get('/api/v1/auth/me');
    expect(me.body.user.id).toBe(user.id);
    expect(me.body.memberships).toMatchObject([{ role: 'supervisor', projectId: null }]);
    const [m] =
      await admin`select status from tenant_members where user_id = ${user.id} and tenant_id = ${org.id}`;
    expect(m!.status).toBe('active');
  });

  it('names an account still named by its address as the directory does, and keeps a chosen name', async () => {
    const org = await ssoTenant();
    const email = `named-${uuidv7()}@agency.org`;
    const user = await createUser(t.owner, org.id, [{ role: 'owner' }], {
      email,
      memberStatus: 'invited',
    });
    await admin`update users set name = email, first_name = null where id = ${user.id}`;
    const claims = person(email, { amr: ['pwd', 'mfa'] });
    const first = await signIn(org.slug, claims);
    const me = await first.agent.get('/api/v1/auth/me');
    expect(me.body.authMethod).toBe('sso');
    const [named] = await admin`select name from users where id = ${user.id}`;
    expect(named!.name).toBe('Ana Pérez');
    // A name changed in the app afterwards stays, sign-in after sign-in.
    await admin`update users set name = 'Ana P.' where id = ${user.id}`;
    await signIn(org.slug, claims);
    const [u] = await admin`select name, first_name from users where id = ${user.id}`;
    expect(u).toMatchObject({ name: 'Ana P.', first_name: 'Ana' });
  });

  it('never takes over an account of another organisation by its e-mail alone', async () => {
    // The victim works in another organisation; the attacker runs an organisation whose
    // directory can put any address in a token.
    const victimOrg = await createTenant(t.owner);
    const victim = await createUser(t.owner, victimOrg.id, [{ role: 'admin' }], {
      email: `boss-${uuidv7()}@agency.org`,
    });
    const attacker = await ssoTenant();
    const { agent, callback } = await signIn(
      attacker.slug,
      person(victim.email, { amr: ['pwd', 'mfa'] }),
    );
    expect(callback.headers.location).toBe(`${WEB}/login?sso_error=link_required`);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    expect(await admin`select 1 from user_identities where user_id = ${victim.id}`).toHaveLength(0);
    expect(
      await admin`select 1 from tenant_members where user_id = ${victim.id} and tenant_id = ${attacker.id}`,
    ).toHaveLength(0);
  });

  it('each organisation chooses whether first sign-ins create accounts; the deployment can forbid it', async () => {
    const org = await ssoTenant();
    const stranger = () => person(`new-${uuidv7()}@agency.org`);
    const setting = (v: boolean) =>
      admin`update tenant_sso set auto_provision = ${v ? 1 : 0} where tenant_id = ${org.id}`;
    const cfg = t.app.get<{ ENTRA_AUTO_PROVISION: boolean }>(CONFIG);
    const sso = t.app.get(SsoConfigs);
    const refused = async () => {
      await sso.changed(org.id);
      const p = stranger();
      expect((await signIn(org.slug, p)).callback.headers.location).toBe(
        `${WEB}/login?sso_error=not_provisioned`,
      );
      expect(await admin`select 1 from users where email = ${p.email}`).toHaveLength(0);
    };
    // The organisation turns it off: strangers are refused, members are not.
    await setting(false);
    await refused();
    const member = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
      email: `in-${uuidv7()}@agency.org`,
    });
    expect((await signIn(org.slug, person(member.email))).callback.headers.location).toBe(
      `${WEB}/`,
    );
    // On: a stranger is created. The deployment forbidding it wins over the organisation.
    await setting(true);
    await sso.changed(org.id);
    expect((await signIn(org.slug, stranger())).callback.headers.location).toBe(`${WEB}/`);
    cfg.ENTRA_AUTO_PROVISION = false;
    try {
      await refused();
    } finally {
      cfg.ENTRA_AUTO_PROVISION = true;
    }
  });

  it('links an account of several organisations when its owner is signed in with it', async () => {
    const home = await createTenant(t.owner);
    const org = await ssoTenant();
    const user = await createUser(t.owner, home.id, [{ role: 'supervisor' }], {
      email: `two-${uuidv7()}@agency.org`,
    });
    await admin`insert into tenant_members (id, tenant_id, user_id, status) values (${uuidv7()}, ${org.id}, ${user.id}, 'invited')`;
    const signedIn = await login(t, user, home.slug);
    const { agent, callback } = await signIn(org.slug, person(user.email), {}, signedIn.agent);
    expect(callback.headers.location).not.toContain('sso_error');
    expect((await agent.get('/api/v1/auth/me')).body.user.id).toBe(user.id);
    expect(await admin`select 1 from user_identities where user_id = ${user.id}`).toHaveLength(1);
  });

  it('a password session left idle does not link a Microsoft identity', async () => {
    const home = await createTenant(t.owner);
    const org = await ssoTenant();
    const user = await createUser(t.owner, home.id, [{ role: 'supervisor' }], {
      email: `idle-${uuidv7()}@agency.org`,
    });
    await admin`insert into tenant_members (id, tenant_id, user_id, status) values (${uuidv7()}, ${org.id}, ${user.id}, 'invited')`;
    const signedIn = await login(t, user, home.slug);
    await admin`update sessions set last_seen_at = dateadd(hour, -2, sysdatetimeoffset()) where user_id = ${user.id}`;
    const { callback } = await signIn(org.slug, person(user.email), {}, signedIn.agent);
    expect(callback.headers.location).toBe(`${WEB}/login?sso_error=link_required`);
    expect(await admin`select 1 from user_identities where user_id = ${user.id}`).toHaveLength(0);
  });

  describe('which address of the token links an account', () => {
    const linkAudit = async (userId: string) => {
      const [row] =
        await admin`select details from audit_log where action = 'user.identity_linked' and target_id = ${userId}`;
      return (row?.details ?? null) as Record<string, unknown> | null;
    };

    it("not the directory's unverified e-mail: no link, no second account", async () => {
      const org = await ssoTenant();
      // An invited owner, not yet signed in; someone of the directory has their address as mail.
      const owner = await createUser(t.owner, org.id, [{ role: 'owner' }], {
        email: `jefa-${uuidv7()}@agency.org`,
        memberStatus: 'invited',
      });
      await admin`update users set status = 'pending', password_hash = null where id = ${owner.id}`;
      const upn = `mallory-${uuidv7()}@agency.org`;
      const impostor = person(owner.email, { preferred_username: upn, amr: ['pwd', 'mfa'] });
      const { agent, callback } = await signIn(org.slug, impostor);
      expect(callback.headers.location).toBe(`${WEB}/login?sso_error=email_not_verified`);
      expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
      expect(await admin`select 1 from user_identities where user_id = ${owner.id}`).toHaveLength(
        0,
      );
      expect(await admin`select 1 from users where email = ${upn}`).toHaveLength(0);
      const [still] = await admin`select status from users where id = ${owner.id}`;
      expect(still!.status).toBe('pending');
    });

    it('the e-mail when the directory verified its domain (xms_edov), and says how', async () => {
      const org = await ssoTenant();
      const user = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
        email: `mail-${uuidv7()}@agency.org`,
        memberStatus: 'invited',
      });
      const claims = person(user.email, {
        preferred_username: `upn-${uuidv7()}@agency.onmicrosoft.com`,
        xms_edov: true,
      });
      expect((await signIn(org.slug, claims)).callback.headers.location).toBe(`${WEB}/`);
      expect(await linkAudit(user.id)).toMatchObject({
        matchedBy: 'email_verified',
        email: user.email,
        oid: claims.oid,
      });
    });

    it('the user principal name when the e-mail is not verified', async () => {
      const org = await ssoTenant();
      const user = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
        email: `upn-${uuidv7()}@agency.org`,
        memberStatus: 'invited',
      });
      const claims = person(`other-${uuidv7()}@agency.org`, { preferred_username: user.email });
      expect((await signIn(org.slug, claims)).callback.headers.location).toBe(`${WEB}/`);
      expect(await linkAudit(user.id)).toMatchObject({ matchedBy: 'upn', email: user.email });
      // The usual directory, where the e-mail is the UPN.
      const plain = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
        email: `same-${uuidv7()}@agency.org`,
        memberStatus: 'invited',
      });
      expect((await signIn(org.slug, person(plain.email))).callback.headers.location).toBe(
        `${WEB}/`,
      );
      expect(await linkAudit(plain.id)).toMatchObject({ matchedBy: 'email_is_upn' });
    });
  });

  it('an identity linked in another organisation on the same directory needs an allowed domain here', async () => {
    const a = await ssoTenant();
    const b = await ssoTenant({
      entraTenantId: a.entraTenantId,
      domains: [`b${uuidv7().slice(-8)}.org`],
    });
    const claims = person(`shared-${uuidv7()}@agency.org`);
    expect((await signIn(a.slug, claims)).callback.headers.location).toBe(`${WEB}/`);
    const other = await signIn(b.slug, claims);
    expect(other.callback.headers.location).toBe(`${WEB}/login?sso_error=domain_not_allowed`);
    const [u] = await admin`select user_id from user_identities where subject = ${claims.oid}`;
    expect(
      await admin`select 1 from tenant_members where user_id = ${u!.user_id} and tenant_id = ${b.id}`,
    ).toHaveLength(0);
  });

  it('a mail server that fails does not fail the first sign-in', async () => {
    const org = await ssoTenant();
    await createUser(t.owner, org.id, [{ role: 'owner' }]);
    const send = t.mailer.send;
    t.mailer.send = () => Promise.reject(new Error('SMTP down'));
    try {
      const { agent, callback } = await signIn(org.slug, person(`m-${uuidv7()}@agency.org`));
      expect(callback.status).toBe(302);
      expect(callback.headers.location).toBe(`${WEB}/`);
      expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    } finally {
      t.mailer.send = send;
    }
  });

  it('two first sign-ins of one person at once both succeed, with one account', async () => {
    const org = await ssoTenant();
    const claims = person(`twice-${uuidv7()}@agency.org`);
    const http = t.app.getHttpServer();
    // Both browsers are at Microsoft before either comes back.
    const legs = await Promise.all(
      [0, 1].map(async () => {
        const agent = request.agent(http);
        const start = await agent.get('/api/v1/auth/sso/start').query({ org: org.slug });
        const p = new URL(start.headers.location!).searchParams;
        const code = entra.issueCode({
          claims: { nonce: p.get('nonce'), ...claims },
          codeChallenge: p.get('code_challenge')!,
          clientId: p.get('client_id')!,
        });
        return { agent, code, state: p.get('state') };
      }),
    );
    const backs = await Promise.all(
      legs.map((l) =>
        l.agent.get('/api/auth/entra/callback').query({ code: l.code, state: l.state }),
      ),
    );
    for (const b of backs) expect(b.headers.location, b.text).toBe(`${WEB}/`);
    expect(await admin`select 1 from users where lower(email) = ${claims.email}`).toHaveLength(1);
  });

  it('refuses deactivated members, foreign domains and unknown organisations', async () => {
    const org = await ssoTenant();
    const gone = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
      email: `gone-${uuidv7()}@agency.org`,
      memberStatus: 'deactivated',
    });
    expect((await signIn(org.slug, person(gone.email))).callback.headers.location).toBe(
      `${WEB}/login?sso_error=membership_deactivated`,
    );
    expect(
      (await signIn(org.slug, person(`x-${uuidv7()}@gmail.com`))).callback.headers.location,
    ).toBe(`${WEB}/login?sso_error=domain_not_allowed`);
    const res = await request(t.app.getHttpServer())
      .get('/api/v1/auth/sso/start')
      .query({ org: 'no-such-org' });
    expect(res.headers.location).toBe(`${WEB}/login?sso_error=sso_not_configured`);
    const audit =
      await admin`select details from audit_log where tenant_id = ${org.id} and action = 'auth.sso_failed'`;
    expect(audit.map((a) => (a.details as { code: string }).code).sort()).toEqual([
      'domain_not_allowed',
      'membership_deactivated',
    ]);
  });

  it.each([
    ['tampered state', { state: 'not-the-state' }, 'invalid_state'],
    ['missing nonce', { dropNonce: true }, 'invalid_token'],
    ['wrong audience', { audience: '99999999-9999-9999-9999-999999999999' }, 'invalid_token'],
    ['wrong issuer', { issuer: 'https://evil.example/v2.0' }, 'invalid_token'],
    ['expired token', { expiresInSeconds: -3600 }, 'invalid_token'],
    ['bad signature', { signWithOtherKey: true }, 'invalid_token'],
  ] as const)('rejects a %s', async (_label, tamper, code) => {
    const org = await ssoTenant();
    const { callback, agent } = await signIn(org.slug, person(`t-${uuidv7()}@agency.org`), tamper);
    expect(callback.headers.location).toBe(`${WEB}/login?sso_error=${code}`);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('rejects a token issued for a different Entra tenant', async () => {
    const org = await ssoTenant();
    const { callback } = await signIn(
      org.slug,
      person(`tid-${uuidv7()}@agency.org`, { tid: randomUUID() }),
    );
    expect(callback.headers.location).toBe(`${WEB}/login?sso_error=invalid_token`);
  });

  it('never redirects off-site after sign-in', async () => {
    const org = await ssoTenant();
    for (const returnTo of ['//evil.example/x', 'https://evil.example', '/\\evil.example']) {
      const { callback } = await signIn(org.slug, person(`r-${uuidv7()}@agency.org`), { returnTo });
      expect(callback.headers.location).toBe(`${WEB}/`);
    }
  });

  it('trusts Microsoft MFA instead of asking for the WanSurvey code', async () => {
    const org = await ssoTenant();
    const owner = await createUser(t.owner, org.id, [{ role: 'owner' }], {
      email: `own-${uuidv7()}@agency.org`,
    });
    const claims = person(owner.email, { amr: ['pwd', 'mfa'] });
    const withMfa = await signIn(org.slug, claims);
    expect((await withMfa.agent.get('/api/v1/tenant')).status).toBe(200);
    expect((await withMfa.agent.get('/api/v1/auth/me')).body.mfaState).toBe('ok');
  });

  it('refuses owners and administrators without proof of MFA from Microsoft (ENTRA_REQUIRE_MFA=admins)', async () => {
    const org = await ssoTenant();
    for (const role of ['owner', 'admin'] as const) {
      const user = await createUser(t.owner, org.id, [{ role }], {
        email: `${role}-${uuidv7()}@agency.org`,
      });
      // Linked first (with MFA), then a sign-in where Microsoft did not perform it.
      const claims = person(user.email, { amr: ['pwd', 'mfa'] });
      await signIn(org.slug, claims);
      const { agent, callback } = await signIn(org.slug, { ...claims, amr: ['pwd'] });
      expect(callback.headers.location).toBe(`${WEB}/login?sso_error=mfa_required`);
      expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    }
    // The first sign-in of an invited owner too: refused once the role is known, and nothing of
    // it kept (the invitation is still to accept, the identity not linked).
    const invited = await createUser(t.owner, org.id, [{ role: 'owner' }], {
      email: `inv-${uuidv7()}@agency.org`,
      memberStatus: 'invited',
    });
    const first = await signIn(org.slug, person(invited.email));
    expect(first.callback.headers.location).toBe(`${WEB}/login?sso_error=mfa_required`);
    const [m] = await admin`select status from tenant_members where user_id = ${invited.id}`;
    expect(m!.status).toBe('invited');
    expect(await admin`select 1 from user_identities where user_id = ${invited.id}`).toEqual([]);
    const [failed] = await admin`
      select details from audit_log where tenant_id = ${org.id} and action = 'auth.sso_failed'
      order by at desc`;
    expect(failed!.details).toEqual({ code: 'mfa_required' });
    // Other roles sign in without it (MFA is the directory's to require of them).
    const field = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
      email: `int-${uuidv7()}@agency.org`,
    });
    const ok = await signIn(org.slug, person(field.email));
    expect((await ok.agent.get('/api/v1/auth/me')).body.mfaState).toBe('ok');
  });

  it('ends a Microsoft session without MFA once its person is made an administrator', async () => {
    const org = await ssoTenant();
    const user = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
      email: `prom-${uuidv7()}@agency.org`,
    });
    const { agent } = await signIn(org.slug, person(user.email));
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    await admin`update memberships set role = 'admin' where user_id = ${user.id}`;
    const me = await agent.get('/api/v1/auth/me');
    expect(me.status).toBe(401);
    expect(me.body.code).toBe('SSO_MFA_REQUIRED');
  });

  describe('signing in again for a sensitive action', () => {
    /** An owner signed in with Microsoft, and the save of the sign-in settings (sensitive). */
    async function ownerSession(signInClaims: Record<string, unknown> = {}) {
      const domain = `reauth-${uuidv7()}.org`;
      const org = await ssoTenant({ domains: [domain] });
      const user = await createUser(t.owner, org.id, [{ role: 'owner' }], {
        email: `own@${domain}`,
      });
      const claims = person(user.email, { amr: ['pwd', 'mfa'] });
      const { agent } = await signIn(org.slug, { ...claims, ...signInClaims });
      const csrf = (await agent.get('/api/v1/auth/me')).body.csrfToken as string;
      const save = () =>
        agent
          .put('/api/v1/tenant/sso')
          .set('x-csrf-token', csrf)
          .send({
            entraTenantId: org.entraTenantId,
            clientId: CLIENT_ID,
            enabled: true,
            allowedDomains: [domain],
          });
      /** Through Microsoft again, as the web app's window does; `extra` goes in the new token. */
      const reauth = async (extra: Record<string, unknown>) => {
        const start = await agent
          .get('/api/v1/auth/sso/reauth')
          .query({ returnTo: '/reauth-done' });
        expect(start.status).toBe(302);
        const p = new URL(start.headers.location!).searchParams;
        expect(p.get('prompt')).toBe('login');
        expect(p.get('max_age')).toBe('0');
        expect(p.get('login_hint')).toBe(user.email);
        const code = entra.issueCode({
          claims: { nonce: p.get('nonce'), ...claims, ...extra },
          codeChallenge: p.get('code_challenge')!,
          clientId: p.get('client_id')!,
        });
        return agent.get('/api/auth/entra/callback').query({ code, state: p.get('state') });
      };
      return { org, user, agent, save, reauth };
    }
    const now = () => Math.floor(Date.now() / 1000);

    it('without `auth_time` at sign-in, asks first; a fresh one from Microsoft lets it through', async () => {
      const s = await ownerSession();
      const refused = await s.save();
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'REAUTH_REQUIRED', method: 'microsoft' });
      const back = await s.reauth({ auth_time: now() });
      expect(back.headers.location).toBe(`${WEB}/reauth-done`);
      // The same session, not a new one: no new cookie.
      expect(String(back.headers['set-cookie'] ?? '')).not.toContain('ws_sid=');
      expect((await s.save()).status).toBe(200);
      const [entry] = await admin`
        select details from audit_log where tenant_id = ${s.org.id} and action = 'auth.reauthenticated'`;
      expect(entry!.details).toEqual({ method: 'sso' });
    });

    it('a sign-in whose `auth_time` is recent needs nothing more', async () => {
      const s = await ownerSession({ auth_time: now() });
      expect((await s.save()).status).toBe(200);
    });

    it('refuses a token without `auth_time`, or one from before it was asked, or of another account', async () => {
      const s = await ownerSession();
      for (const [extra, code] of [
        [{}, 'reauth_not_fresh'],
        [{ auth_time: now() - 3600 }, 'reauth_not_fresh'],
        [{ auth_time: now(), oid: randomUUID() }, 'reauth_wrong_account'],
        [{ auth_time: now(), amr: ['pwd'] }, 'mfa_required'],
      ] as const) {
        const back = await s.reauth(extra);
        expect(back.headers.location).toBe(`${WEB}/reauth-done?reauth_error=${code}`);
        // Still signed in, and still asked.
        expect((await s.save()).body.code).toBe('REAUTH_REQUIRED');
      }
    });

    it('is refused to a session that signed in with a password (it enters the password)', async () => {
      const org = await ssoTenant();
      const owner = await createUser(t.owner, org.id, [{ role: 'owner' }]);
      const s = await login(t, owner, org.slug);
      const r = await s.agent.get('/api/v1/auth/sso/reauth');
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('REAUTH_WITH_PASSWORD');
    });
  });

  it('does not ask a Microsoft sign-in to set up the WanSurvey code, even an owner’s', async () => {
    const org = await ssoTenant();
    const owner = await createUser(t.owner, org.id, [{ role: 'owner' }], {
      email: `own-${uuidv7()}@agency.org`,
      totp: false,
    });
    // Microsoft performed MFA, and the account has no code: no enrolment here.
    const { agent } = await signIn(org.slug, person(owner.email, { amr: ['pwd', 'mfa'] }));
    expect((await agent.get('/api/v1/auth/me')).body.mfaState).toBe('ok');
    expect((await agent.get('/api/v1/tenant')).status).toBe(200);
  });

  it('finds the organisation from the e-mail domain', async () => {
    const domain = `d${uuidv7().slice(-8)}.org`;
    const org = await ssoTenant({ domains: [domain] });
    const res = await request(t.app.getHttpServer())
      .get('/api/v1/auth/sso/start')
      .query({ email: `x@${domain}` });
    expect(res.headers.location).toContain(`/${org.entraTenantId}/oauth2/v2.0/authorize`);
  });

  describe('enforcement', () => {
    it('blocks password sign-in except for owners, and accepts Microsoft sign-in', async () => {
      const org = await ssoTenant({ enforce: true });
      const interviewer = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
        email: `i-${uuidv7()}@agency.org`,
      });
      const res = await request(t.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: interviewer.email, password: PASSWORD });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('SSO_REQUIRED');
      expect(res.body.ssoStartUrl).toContain(`/api/v1/auth/sso/start?org=${org.slug}`);

      const owner = await createUser(t.owner, org.id, [{ role: 'owner' }]);
      expect((await login(t, owner, org.slug)).tenantId).toBe(org.id); // break-glass

      const { agent } = await signIn(org.slug, person(interviewer.email));
      expect((await agent.get('/api/v1/auth/me')).body.user.id).toBe(interviewer.id);
    });

    it('password sign-in falls back to an organisation that allows it', async () => {
      const strict = await ssoTenant({ enforce: true });
      const open = await createTenant(t.owner);
      const user = await createUser(t.owner, strict.id, [{ role: 'interviewer' }]);
      await createUser(t.owner, open.id, [{ role: 'interviewer' }], { existing: user });
      const s = await login(t, user);
      expect(s.tenantId).toBe(open.id);
      const sw = await s.agent
        .post('/api/v1/auth/switch-tenant')
        .set('x-csrf-token', s.csrf)
        .send({ tenantId: strict.id });
      expect(sw.status).toBe(403);
      expect(sw.body.code).toBe('SSO_REQUIRED');
    });
  });

  describe('settings', () => {
    it('admins save settings; the secret is encrypted and never returned', async () => {
      const org = await createTenant(t.owner);
      // An owner: with several organisations, a new domain is claimed by an owner only.
      const adminUser = await createUser(t.owner, org.id, [{ role: 'owner' }]);
      const a = await login(t, adminUser, org.slug);
      const empty = await a.agent.get('/api/v1/tenant/sso');
      expect(empty.body).toMatchObject({
        configured: false,
        redirectUri: `${WEB}/api/auth/entra/callback`,
      });

      const put = (body: object) =>
        a.agent.put('/api/v1/tenant/sso').set('x-csrf-token', a.csrf).send(body);
      const base = {
        entraTenantId: randomUUID(),
        clientId: CLIENT_ID,
        enabled: true,
        allowedDomains: [`Settings-${org.slug}.org`],
      };
      expect((await put(base)).status).toBe(400); // no secret yet
      expect((await put({ ...base, clientSecret: 'x', allowedDomains: [] })).status).toBe(400);
      expect(
        (await put({ ...base, clientSecret: 'x', enabled: false, enforceSso: true })).status,
      ).toBe(400);
      const saved = await put({ ...base, clientSecret: 'super-secret-value' });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({
        configured: true,
        hasClientSecret: true,
        allowedDomains: [`settings-${org.slug}.org`],
      });
      expect(JSON.stringify(saved.body)).not.toContain('super-secret-value');
      // A domain another organisation uses is refused.
      const taken = await put({ ...base, allowedDomains: ['agency.org'] });
      expect(taken.status).toBe(409);
      expect(taken.body.code).toBe('DOMAIN_TAKEN');
      const [row] =
        await admin`select client_secret_enc from tenant_sso where tenant_id = ${org.id}`;
      expect(row!.client_secret_enc).toMatch(/^v2\./);
      // Updating without a secret keeps the stored one.
      expect((await put({ ...base, enforceSso: true })).body).toMatchObject({
        enforceSso: true,
        hasClientSecret: true,
      });
      const [log] =
        await admin`select top 1 details from audit_log where tenant_id = ${org.id} and action = 'tenant.sso_updated' order by at`;
      expect(JSON.stringify(log!.details)).not.toContain('super-secret-value');
    });

    it('with several organisations, a new domain is claimed by an owner only', async () => {
      const org = await createTenant(t.owner);
      const adm = await login(t, await createUser(t.owner, org.id, [{ role: 'admin' }]), org.slug);
      const own = await login(t, await createUser(t.owner, org.id, [{ role: 'owner' }]), org.slug);
      const put = (s: Awaited<ReturnType<typeof login>>, domains: string[], enforceSso = false) =>
        s.agent.put('/api/v1/tenant/sso').set('x-csrf-token', s.csrf).send({
          entraTenantId: randomUUID(),
          clientId: CLIENT_ID,
          clientSecret: 'x',
          enabled: true,
          enforceSso,
          allowedDomains: domains,
        });
      const mine = `claim-${uuidv7().slice(-8)}.org`;
      const refused = await put(adm, [mine]);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('DOMAIN_OWNER_ONLY');
      expect(await admin`select 1 from tenant_sso where tenant_id = ${org.id}`).toHaveLength(0);
      expect((await put(own, [mine])).status).toBe(200);
      // Domains the organisation holds already stay the administrators' to edit.
      expect((await put(adm, [mine], true)).status).toBe(200);
    });

    it('two organisations saving the same domain at once cannot both get it', async () => {
      const domain = `race-${uuidv7().slice(-8)}.org`;
      const admins = await Promise.all(
        [0, 1].map(async () => {
          const org = await createTenant(t.owner);
          return login(t, await createUser(t.owner, org.id, [{ role: 'owner' }]), org.slug);
        }),
      );
      const results = await Promise.all(
        admins.map((a) =>
          a.agent
            .put('/api/v1/tenant/sso')
            .set('x-csrf-token', a.csrf)
            .send({
              entraTenantId: randomUUID(),
              clientId: CLIENT_ID,
              clientSecret: 'x',
              enabled: true,
              allowedDomains: [domain],
            }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const owners =
        await admin`select tenant_id from tenant_sso where exists (select 1 from openjson(allowed_domains) d where d.[value] = ${domain})`;
      expect(owners).toHaveLength(1);
    });
  });
});
