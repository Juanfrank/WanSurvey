import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SsoConfigs } from '../../src/auth/sso-config.js';
import type { SecretResolver } from '../../src/common/key-vault.js';
import { CONFIG, loadConfig, resetConfigCache, type AppConfig } from '../../src/config.js';
import { ownerQuery } from './fixtures.js';
import {
  bootstrap,
  configured,
  createTenant,
  createUser,
  login,
  PASSWORD,
  type MssqlTestApp,
} from './harness.js';
import { MockEntra } from '../mock-entra.js';

const WEB = 'http://localhost:5173';
const CLIENT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
// Domains of this run: a domain belongs to one organisation, and those of earlier runs stay in
// the database (a fixed one would make the e-mail sign-in ambiguous on the next run).
const RUN = Date.now().toString(36);
const COURT = `court-${RUN}.gov`;
const ELSEWHERE = `elsewhere-${RUN}.org`;

/**
 * Production with Microsoft only (LOCAL_LOGIN_ENABLED=false): the sign-in asks for the e-mail, finds the
 * organisation from its domain and uses the deployment's directory, no password route, and
 * sessions bound to the directory that issued them.
 */
describe.skipIf(!configured)('SQL Server: Microsoft-only sign-in', () => {
  const entra = new MockEntra();
  const slug = `ad-${Date.now().toString(36)}`;
  const entraTenantId = randomUUID();
  let t: MssqlTestApp;
  let q: ReturnType<typeof ownerQuery>;
  let org: { id: string; slug: string };

  beforeAll(async () => {
    await entra.start();
    Object.assign(process.env, {
      ENTRA_AUTHORITY_HOST: entra.host,
      PUBLIC_URL: WEB,
      LOCAL_LOGIN_ENABLED: 'false',
      ENTRA_TENANT_ID: entraTenantId,
      ENTRA_CLIENT_ID: CLIENT_ID,
      ENTRA_CLIENT_SECRET: 'deploy-secret',
      ENTRA_REDIRECT_URI: 'http://localhost:5173/api/auth/entra/callback',
      ENTRA_ALLOWED_DOMAINS: COURT,
    });
    resetConfigCache();
    t = await bootstrap();
    q = ownerQuery(t.owner);
    org = await createTenant(t.owner, slug);
    // The organisation turns Microsoft on and lists its domain; the directory is the deployment's.
    await q`
      INSERT INTO tenant_sso (tenant_id, entra_tenant_id, client_id, client_secret_enc, enabled, allowed_domains)
      VALUES (${org.id}, ${entraTenantId}, ${CLIENT_ID}, NULL, 1, ${JSON.stringify([COURT])})`;
  });
  afterAll(async () => {
    await t.close();
    await entra.stop();
    for (const k of [
      'ENTRA_AUTHORITY_HOST',
      'PUBLIC_URL',
      'ENTRA_TENANT_ID',
      'ENTRA_CLIENT_ID',
      'ENTRA_CLIENT_SECRET',
      'ENTRA_REDIRECT_URI',
      'ENTRA_ALLOWED_DOMAINS',
    ])
      delete process.env[k];
    // Back to the tests' own setting (vitest.mssql.config.ts).
    process.env.LOCAL_LOGIN_ENABLED = 'true';
    resetConfigCache();
  });

  /** The sign-in: start with the e-mail (its domain finds the organisation), Microsoft, callback. */
  async function button(
    claims: Record<string, unknown>,
    agent = request.agent(t.app.getHttpServer()),
  ) {
    const start = await agent.get('/api/v1/auth/sso/start').query({ email: String(claims.email) });
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.location!);
    const p = authorize.searchParams;
    const code = entra.issueCode({
      claims: { nonce: p.get('nonce'), ...claims },
      codeChallenge: p.get('code_challenge')!,
      clientId: p.get('client_id')!,
    });
    const callback = await agent
      .get('/api/auth/entra/callback')
      .query({ code, state: p.get('state') });
    return { agent, authorize, callback };
  }

  it('tells the sign-in page to show the Microsoft button alone, asking for the e-mail first', async () => {
    const res = await request(t.app.getHttpServer()).get('/api/v1/auth/methods').expect(200);
    expect(res.body).toMatchObject({
      password: false,
      microsoftNeedsEmail: true,
      singleTenant: false,
    });
  });

  it('offers no two-step code of its own: Microsoft’s MFA applies', async () => {
    // A role ENTRA_REQUIRE_MFA=admins lets in without Microsoft's proof of MFA.
    const user = await createUser(t.owner, org.id, [{ role: 'project_manager' }], {
      email: `owner2fa.${Date.now()}@${COURT}`,
    });
    // A code set up while passwords were on is not asked any more.
    await q`UPDATE users SET totp_enabled = 1 WHERE id = ${user.id}`;
    const { agent } = await button({ oid: randomUUID(), email: user.email, amr: ['pwd'] });
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.mfaState).toBe('ok');
    const csrf = me.body.csrfToken as string;
    const setup = await agent.post('/api/v1/auth/2fa/setup').set('x-csrf-token', csrf);
    expect(setup.status).toBe(403);
    expect(setup.body.code).toBe('LOCAL_LOGIN_DISABLED');
  });

  it('refuses every password route', async () => {
    const http = request(t.app.getHttpServer());
    for (const [path, body] of [
      ['/api/v1/auth/login', { email: `a@${COURT}`, password: 'whatever-123' }],
      ['/api/v1/auth/password/forgot', { email: `a@${COURT}` }],
      ['/api/v1/auth/password/reset', { token: 'x'.repeat(30), password: 'long-enough-pass' }],
      ['/api/v1/auth/invitations/accept', { token: 'x'.repeat(30), password: 'long-enough-pass' }],
    ] as const) {
      const res = await http.post(path).send(body);
      expect(res.status, path).toBe(403);
      expect(res.body.code, path).toBe('LOCAL_LOGIN_DISABLED');
    }
  });

  it('signs in through the deployment’s directory, the same way every morning', async () => {
    const user = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
      email: `ana.${Date.now()}@${COURT}`,
    });
    const claims = { oid: randomUUID(), email: user.email, name: 'Ana', amr: ['pwd', 'mfa'] };
    const first = await button(claims);
    expect(first.authorize.origin + first.authorize.pathname).toBe(
      `${entra.host}/${entraTenantId}/oauth2/v2.0/authorize`,
    );
    expect(first.authorize.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(entra.tokenRequests.at(-1)!.get('client_secret')).toBe('deploy-secret');
    expect(first.callback.headers.location).toBe(`${WEB}/`);
    expect((await first.agent.get('/api/v1/auth/me')).status).toBe(200);
    // Linked on the first sign-in; the next ones take the short path to the same account.
    const ids = await q`SELECT COUNT(*) as n FROM user_identities WHERE user_id = ${user.id}`;
    expect(Number(ids[0]!.n)).toBe(1);
    const again = await button(claims);
    const me = await again.agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.user.id).toBe(user.id);
    const logins = await q`
      SELECT COUNT(*) as n from audit_log where actor_user_id = ${user.id} and action = 'auth.login'`;
    expect(Number(logins[0]!.n)).toBe(2);
  });

  it('reads a rotated Key Vault secret again when Microsoft refuses the one it kept', async () => {
    const user = await createUser(t.owner, org.id, [{ role: 'interviewer' }], {
      email: `rota.${Date.now()}@${COURT}`,
    });
    // The setting is a Key Vault reference; the vault's secret was rotated after this process
    // read it, and Microsoft takes only the new one.
    const config = t.app.get<AppConfig>(CONFIG);
    const setting = config.ENTRA_CLIENT_SECRET;
    config.ENTRA_CLIENT_SECRET = '@Microsoft.KeyVault(VaultName=wansurvey-test;SecretName=entra)';
    const configs = t.app.get(SsoConfigs) as unknown as { secrets: SecretResolver };
    const resolver = configs.secrets;
    const reads: boolean[] = [];
    configs.secrets = {
      resolve: async (_value: string, opts: { fresh?: boolean } = {}) => {
        reads.push(!!opts.fresh);
        return opts.fresh ? 'rotated-secret' : 'old-secret';
      },
    } as unknown as SecretResolver;
    entra.acceptedSecrets = new Set(['rotated-secret']);
    try {
      const claims = { oid: randomUUID(), email: user.email, name: 'Rota', amr: ['pwd', 'mfa'] };
      const before = entra.tokenRequests.length;
      const { agent, callback } = await button(claims);
      expect(callback.headers.location).toBe(`${WEB}/`);
      expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
      expect(entra.tokenRequests.slice(before).map((f) => f.get('client_secret'))).toEqual([
        'old-secret',
        'rotated-secret',
      ]);
      expect(reads).toEqual([false, true]);
      // A secret still refused after reading it again ends the sign-in, without a third try.
      entra.acceptedSecrets = new Set(['another-secret']);
      const n = entra.tokenRequests.length;
      const refused = await button(claims);
      expect(refused.callback.headers.location).toMatch(/sso_error=token_exchange_failed/);
      expect(entra.tokenRequests.length - n).toBe(2);
    } finally {
      entra.acceptedSecrets = null;
      configs.secrets = resolver;
      config.ENTRA_CLIENT_SECRET = setting;
    }
  });

  it('asks for the e-mail when there is none, and refuses one whose domain no organisation claims', async () => {
    const http = request(t.app.getHttpServer());
    expect((await http.get('/api/v1/auth/sso/start')).headers.location).toBe(
      `${WEB}/login?sso_error=choose_organisation`,
    );
    const res = await http
      .get('/api/v1/auth/sso/start')
      .query({ email: `x@unclaimed-${Date.now()}.net` });
    expect(res.headers.location).toBe(`${WEB}/login?sso_error=sso_not_configured`);
  });

  it('invites to sign in with Microsoft, and the sign-in accepts the invitation', async () => {
    const admin = await createUser(t.owner, org.id, [{ role: 'admin' }], {
      email: `admin.${Date.now()}@${COURT}`,
    });
    const { agent } = await button({ oid: randomUUID(), email: admin.email, amr: ['mfa'] });
    const csrf = (await agent.get('/api/v1/auth/me').expect(200)).body.csrfToken as string;
    // Only the organisation's addresses: another could never sign in.
    const outside = await agent
      .post('/api/v1/users/invite')
      .set('x-csrf-token', csrf)
      .send({ email: `x.${Date.now()}@${ELSEWHERE}`, memberships: [{ role: 'interviewer' }] })
      .expect(400);
    expect(outside.body).toMatchObject({ code: 'DOMAIN_NOT_ALLOWED', domains: [COURT] });
    // No name: the directory gives it at the first sign-in.
    const email = `nuevo.${Date.now()}@${COURT}`;
    const invited = await agent
      .post('/api/v1/users/invite')
      .set('x-csrf-token', csrf)
      .send({ email, memberships: [{ role: 'interviewer' }] })
      .expect(201);
    expect(invited.body.invitationLink).toBe(`${WEB}/accept-invitation?org=${slug}`);
    const mail = t.mailer.last(email)!;
    expect(mail.text).toContain('Ingresar con Microsoft');
    expect(mail.text).toContain(`${WEB}/accept-invitation?org=${slug}`);
    expect(mail.text).not.toMatch(/token=|password/i);
    const back = await button({ oid: randomUUID(), email, name: 'Nuevo Pérez', amr: ['mfa'] });
    expect(back.callback.headers.location).toBe(`${WEB}/`);
    const me = await back.agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.memberships).toMatchObject([{ role: 'interviewer' }]);
    expect(me.body.user.name).toBe('Nuevo Pérez');
    const [m] = await q`
      SELECT m.status FROM tenant_members m JOIN users u ON u.id = m.user_id
      WHERE u.email = ${email} AND m.tenant_id = ${org.id}`;
    expect(m!.status).toBe('active');
  });

  it('links an account that also belongs to another organisation (no password to prove it)', async () => {
    const other = await createTenant(t.owner);
    const user = await createUser(t.owner, other.id, [{ role: 'interviewer' }], {
      email: `luis.${Date.now()}@${COURT}`,
    });
    await createUser(t.owner, org.id, [{ role: 'interviewer' }], { existing: user });
    const { callback, agent } = await button({
      oid: randomUUID(),
      email: user.email,
      amr: ['mfa'],
    });
    expect(callback.headers.location).toBe(`${WEB}/`);
    expect((await agent.get('/api/v1/auth/me')).body.user.id).toBe(user.id);

    // That session opens the other organisation only through the other one's own directory.
    const csrf = (await agent.get('/api/v1/auth/me')).body.csrfToken as string | undefined;
    const res = await agent
      .post('/api/v1/auth/switch-tenant')
      .set('x-csrf-token', csrf ?? '')
      .send({ tenantId: other.id });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SSO_REQUIRED');
  });

  it('lets in only the domains both the deployment and the organisation list', async () => {
    const other = await createTenant(t.owner);
    await q`
      INSERT INTO tenant_sso (tenant_id, entra_tenant_id, client_id, client_secret_enc, enabled, allowed_domains)
      VALUES (${other.id}, ${randomUUID()}, ${CLIENT_ID}, NULL, 1, ${JSON.stringify([ELSEWHERE])})`;
    // ELSEWHERE is the organisation's, but the deployment's directory does not serve it.
    const res = await request(t.app.getHttpServer())
      .get('/api/v1/auth/sso/start')
      .query({ email: `a@${ELSEWHERE}` });
    expect(res.headers.location).toBe(`${WEB}/login?sso_error=sso_not_configured`);
  });

  it('shows the deployment’s directory, and saves what is the organisation’s own', async () => {
    const owner = await createUser(t.owner, org.id, [{ role: 'owner' }], {
      email: `jefa.${Date.now()}@${COURT}`,
    });
    // Microsoft says when the person entered their credentials: saving the settings (a sensitive
    // action) needs no second sign-in right after.
    const { agent } = await button({
      oid: randomUUID(),
      email: owner.email,
      amr: ['pwd', 'mfa'],
      auth_time: Math.floor(Date.now() / 1000),
    });
    const me = await agent.get('/api/v1/auth/me').expect(200);
    const view = await agent.get('/api/v1/tenant/sso').expect(200);
    expect(view.body).toMatchObject({
      managedByDeployment: true,
      entraTenantId: entraTenantId,
      clientId: CLIENT_ID,
      hasClientSecret: true,
      enabled: true,
      allowedDomains: [COURT],
      deploymentDomains: [COURT],
    });
    expect(JSON.stringify(view.body)).not.toContain('deploy-secret');
    const csrf = me.body.csrfToken as string;
    // A directory and secret sent along are not used: the deployment's are.
    const put = await agent
      .put('/api/v1/tenant/sso')
      .set('x-csrf-token', csrf)
      .send({
        entraTenantId: randomUUID(),
        clientId: CLIENT_ID,
        clientSecret: 'other',
        enabled: true,
        enforceSso: false,
        allowedDomains: [COURT],
      });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ entraTenantId, managedByDeployment: true });
    const [row] = await q`
      SELECT entra_tenant_id, client_secret_enc FROM tenant_sso WHERE tenant_id = ${org.id}`;
    expect(String(row!.entra_tenant_id).toLowerCase()).toBe(entraTenantId.toLowerCase());
    expect(row!.client_secret_enc).toBeNull();
    // A domain the deployment's directory does not serve cannot be listed.
    const outside = await agent
      .put('/api/v1/tenant/sso')
      .set('x-csrf-token', csrf)
      .send({ enabled: true, enforceSso: false, allowedDomains: [COURT, 'other.net'] });
    expect(outside.status).toBe(400);
    expect(outside.body.code).toBe('DOMAIN_NOT_ALLOWED');
    // Microsoft is the only way in: turned off, nobody could sign in again.
    const off = await agent
      .put('/api/v1/tenant/sso')
      .set('x-csrf-token', csrf)
      .send({ enabled: false, enforceSso: false, allowedDomains: [COURT] });
    expect(off.status).toBe(400);
    expect(off.body.code).toBe('SSO_ONLY_WAY_IN');
    const [still] = await q`SELECT enabled FROM tenant_sso WHERE tenant_id = ${org.id}`;
    expect(!!still!.enabled).toBe(true);
  });
});

describe.skipIf(!configured).each([false, true])(
  'SQL Server: the deployment’s Microsoft directory, with passwords on (the organisation requires Microsoft: %s)',
  (enforce) => {
    const entra = new MockEntra();
    const slug = `adp-${enforce ? 'e' : 'o'}-${Date.now().toString(36)}`;
    const entraTenantId = randomUUID();
    let t: MssqlTestApp;
    let org: { id: string; slug: string };

    beforeAll(async () => {
      await entra.start();
      Object.assign(process.env, {
        ENTRA_AUTHORITY_HOST: entra.host,
        // On here (off unless set; another block of this file takes it away when done).
        LOCAL_LOGIN_ENABLED: 'true',
        ENTRA_TENANT_ID: entraTenantId,
        ENTRA_CLIENT_ID: CLIENT_ID,
        ENTRA_CLIENT_SECRET: 'deploy-secret',
        ENTRA_REDIRECT_URI: 'http://localhost:5173/api/auth/entra/callback',
        ENTRA_ALLOWED_DOMAINS: COURT,
      });
      resetConfigCache();
      t = await bootstrap();
      org = await createTenant(t.owner, slug);
      await ownerQuery(t.owner)`
        INSERT INTO tenant_sso (tenant_id, entra_tenant_id, client_id, client_secret_enc, enabled, enforce_sso, allowed_domains)
        VALUES (${org.id}, ${entraTenantId}, ${CLIENT_ID}, NULL, 1, ${enforce ? 1 : 0}, ${JSON.stringify([COURT])})`;
    });
    afterAll(async () => {
      await t.close();
      await entra.stop();
      for (const k of [
        'ENTRA_AUTHORITY_HOST',
        'ENTRA_TENANT_ID',
        'ENTRA_CLIENT_ID',
        'ENTRA_CLIENT_SECRET',
        'ENTRA_REDIRECT_URI',
        'ENTRA_ALLOWED_DOMAINS',
      ])
        delete process.env[k];
      resetConfigCache();
    });

    it(
      enforce
        ? 'requires Microsoft for the organisation, except for its owners'
        : 'still accepts passwords in the organisation unless it requires Microsoft',
      async () => {
        const interviewer = await createUser(t.owner, org.id, [{ role: 'interviewer' }]);
        const res = await request(t.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ email: interviewer.email, password: PASSWORD });
        if (enforce) {
          expect(res.status).toBe(403);
          expect(res.body.code).toBe('SSO_REQUIRED');
        } else expect(res.status).toBe(200);
        const owner = await createUser(t.owner, org.id, [{ role: 'owner' }]);
        const s = await login(t, owner);
        const view = await s.agent.get('/api/v1/tenant/sso').expect(200);
        expect(view.body).toMatchObject({ managedByDeployment: true, enforceSso: enforce });
      },
    );
  },
);

describe('configuration of Microsoft-only sign-in', () => {
  const base = () => ({ ...process.env, LOCAL_LOGIN_ENABLED: 'true' }) as NodeJS.ProcessEnv;
  const deployment = {
    ENTRA_TENANT_ID: randomUUID(),
    ENTRA_CLIENT_ID: CLIENT_ID,
    ENTRA_CLIENT_SECRET: 'x',
    ENTRA_REDIRECT_URI: 'http://localhost:5173/api/auth/entra/callback',
  };

  it('refuses to start without passwords and without the deployment’s directory', () => {
    expect(() => loadConfig({ ...base(), LOCAL_LOGIN_ENABLED: 'false' })).toThrow(
      /LOCAL_LOGIN_ENABLED: sign-in with e-mail and password is off/,
    );
    expect(
      loadConfig({ ...base(), ...deployment, LOCAL_LOGIN_ENABLED: 'false' }).LOCAL_LOGIN_ENABLED,
    ).toBe(false);
  });

  it('refuses Entra ids that are not GUIDs', () => {
    expect(() =>
      loadConfig({ ...base(), ...deployment, ENTRA_TENANT_ID: 'contoso.onmicrosoft.com' }),
    ).toThrow(/ENTRA_TENANT_ID: Directory \(tenant\) ID, a GUID/);
    expect(() => loadConfig({ ...base(), ...deployment, ENTRA_CLIENT_ID: 'my-app' })).toThrow(
      /ENTRA_CLIENT_ID/,
    );
  });

  it('takes empty settings as not set, and the directory whole or not at all', () => {
    const empty = {
      ENTRA_TENANT_ID: '',
      ENTRA_CLIENT_ID: '',
      ENTRA_CLIENT_SECRET: '',
      ENTRA_REDIRECT_URI: '',
    };
    expect(loadConfig({ ...base(), ...empty }).ENTRA_CLIENT_SECRET).toBeUndefined();
    expect(() => loadConfig({ ...base(), ...deployment, ENTRA_CLIENT_SECRET: '' })).toThrow(
      /ENTRA_CLIENT_SECRET: required with/,
    );
  });

  it('takes the redirect URI with the rest of the directory, https and ending at the callback', () => {
    expect(() => loadConfig({ ...base(), ...deployment, ENTRA_REDIRECT_URI: '' })).toThrow(
      /ENTRA_REDIRECT_URI: required with/,
    );
    for (const bad of [
      'https://app.example.org/auth/callback',
      'http://app.example.org/api/auth/entra/callback',
      'not a url',
    ])
      expect(() => loadConfig({ ...base(), ...deployment, ENTRA_REDIRECT_URI: bad })).toThrow(
        /ENTRA_REDIRECT_URI/,
      );
    const ok = 'https://app.example.org/api/auth/entra/callback';
    expect(
      loadConfig({ ...base(), ...deployment, ENTRA_REDIRECT_URI: ok }).ENTRA_REDIRECT_URI,
    ).toBe(ok);
  });

  it('stops at a setting that no longer exists: the organisation is found from the e-mail', () => {
    expect(() => loadConfig({ ...base(), ...deployment, SSO_DEFAULT_ORG: 'pj' })).toThrow(
      /SSO_DEFAULT_ORG: removed or renamed/,
    );
    expect(() => loadConfig({ ...base(), ...deployment, ENTRA_ENFORCE: 'true' })).toThrow(
      /ENTRA_ENFORCE: removed or renamed/,
    );
  });

  it('takes the secret written in the setting or a Key Vault reference to it', () => {
    expect(loadConfig({ ...base(), ...deployment }).ENTRA_CLIENT_SECRET).toBe('x');
    const reference =
      '@Microsoft.KeyVault(SecretUri=https://vault.vault.azure.net/secrets/entra-client-secret/)';
    expect(
      loadConfig({ ...base(), ...deployment, ENTRA_CLIENT_SECRET: reference }).ENTRA_CLIENT_SECRET,
    ).toBe(reference);
  });
});
