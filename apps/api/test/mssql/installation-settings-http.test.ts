import { sampleTable, toCsv } from '@wansurvey/fixtures';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
import { AppSettingsService } from '../../src/settings/app-settings.service.js';
import {
  INSTALLATION_KEY,
  InstallationSettings,
} from '../../src/settings/installation-settings.service.js';
import {
  auditActions,
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  login,
  PASSWORD,
  type MssqlTestApp,
  type Session,
} from './harness.js';

/** Settings of the installation edited in the app over the environment (app_settings `installation`). */
describe.skipIf(!configured)('SQL Server: the installation settings', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let operator: Session;
  let otherAdmin: Session;
  const OPERATOR = `ops-${Date.now()}@example.org`;
  const saved = process.env.INSTALLATION_OPERATORS;
  let store: AppSettingsService;

  beforeAll(async () => {
    process.env.INSTALLATION_OPERATORS = OPERATOR;
    resetConfigCache();
    t = await bootstrap();
    store = t.app.get(AppSettingsService);
    await store.set(INSTALLATION_KEY, null, null);
    await t.app.get(InstallationSettings).refresh();
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    operator = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'admin' }], { email: OPERATOR }),
      tenant.slug,
    );
    otherAdmin = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'admin' }]),
      tenant.slug,
    );
  });
  afterAll(async () => {
    // The settings are the installation's: leave them as the other suites expect them.
    await store?.set(INSTALLATION_KEY, null, null);
    await t?.close();
    if (saved === undefined) delete process.env.INSTALLATION_OPERATORS;
    else process.env.INSTALLATION_OPERATORS = saved;
    resetConfigCache();
  });

  const post = (s: Session, body: object) =>
    s.agent.post('/api/v1/app-settings/installation').set('x-csrf-token', s.csrf).send(body);
  const about = () => request(t.app.getHttpServer()).get('/api/v1/public/about');
  const upload = () =>
    operator.agent
      .post(`/api/v1/projects/${project}/imports`)
      .set('x-csrf-token', operator.csrf)
      .attach('file', Buffer.from(toCsv(sampleTable(30))), 'sample.csv');

  it('shows the environment as the default, and who may change it', async () => {
    const res = await operator.agent.get('/api/v1/app-settings/installation');
    expect(res.status).toBe(200);
    expect(res.body.canChange).toBe(true);
    expect(res.body.settings.importMaxRows).toMatchObject({
      value: null,
      env: 'IMPORT_MAX_ROWS',
      min: 1,
    });
    expect(res.body.settings.importMaxRows.max).toBe(res.body.settings.importMaxRows.default);
    const other = await otherAdmin.agent.get('/api/v1/app-settings/installation');
    expect(other.body.canChange).toBe(false);
    expect((await post(otherAdmin, { orgName: 'X' })).status).toBe(403);
  });

  it('refuses a value out of bounds or an unknown key, naming it', async () => {
    const low = await post(operator, { sessionIdleMinutes: 1 });
    expect(low.status).toBe(400);
    expect(low.body.issues[0].path).toBe('sessionIdleMinutes');
    const unknown = await post(operator, { DATABASE_URL: 'mssql://x' });
    expect(unknown.status).toBe(400);
    const cur = await operator.agent.get('/api/v1/app-settings/installation');
    const above = await post(operator, {
      importMaxRows: cur.body.settings.importMaxRows.max + 1,
    });
    expect(above.status).toBe(400);
    expect(above.body.issues[0].path).toBe('importMaxRows');
  });

  it('saves, takes effect at once, is read back and audited', async () => {
    expect((await upload()).status).toBe(201);
    const res = await post(operator, {
      orgName: 'Instituto de Prueba',
      privacyContact: 'datos@prueba.example',
      importMaxRows: 1,
      sessionAbsoluteHours: 2,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.settings.orgName).toMatchObject({
      value: 'Instituto de Prueba',
      effective: 'Instituto de Prueba',
    });
    const facts = await about();
    expect(facts.body).toMatchObject({
      organisation: 'Instituto de Prueba',
      privacyContact: 'datos@prueba.example',
    });
    const refused = await upload();
    expect(refused.status).toBe(422);
    expect(refused.body.reason).toBe('too_long');
    // A new session's cookies last the hours set.
    const user = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    const signIn = await request(t.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: PASSWORD, tenant: tenant.slug });
    expect(signIn.status).toBe(200);
    expect(([] as string[]).concat(signIn.headers['set-cookie'] ?? []).join('\n')).toMatch(
      /ws_sid=[^;]+;.*Max-Age=7200/,
    );
    // Saved in the database, as another process reads it.
    const stored = JSON.parse((await store.get(INSTALLATION_KEY))!.value) as object;
    expect(stored).toEqual({
      orgName: 'Instituto de Prueba',
      privacyContact: 'datos@prueba.example',
      importMaxRows: 1,
      sessionAbsoluteHours: 2,
    });
    expect(await auditActions(t.owner, tenant.id)).toContain('app.installation_settings_changed');
  });

  it('clears a value, so the environment applies again', async () => {
    const res = await post(operator, {
      orgName: null,
      privacyContact: '',
      importMaxRows: null,
      sessionAbsoluteHours: null,
    });
    expect(res.status).toBe(200);
    expect(res.body.settings.orgName.value).toBeNull();
    expect((await about()).body.organisation).toBe(res.body.settings.orgName.default);
    expect((await upload()).status).toBe(201);
    expect(await store.get(INSTALLATION_KEY)).toBeNull();
  });
});
