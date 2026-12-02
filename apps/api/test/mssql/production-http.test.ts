import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
import { appUserRole, ownerAsAppUser } from '../../src/setup/diagnose.js';
import { ADMIN_URL, APP_URL, bootstrap, configured, type MssqlTestApp } from './harness.js';

/** What production changes: the settings a real installation has (Microsoft only, Blob Storage). */
const PRODUCTION: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  LOCAL_LOGIN_ENABLED: 'false',
  PASSWORD_2FA_REQUIRED: 'true',
  WEBHOOK_ALLOW_PRIVATE_URLS: undefined,
  ENTRA_TENANT_ID: '11111111-1111-1111-1111-111111111111',
  ENTRA_CLIENT_ID: '22222222-2222-2222-2222-222222222222',
  ENTRA_CLIENT_SECRET: 'not-used-here',
  ENTRA_REDIRECT_URI: 'https://app.example.org/api/auth/entra/callback',
  EXPORT_STORAGE: 'blob',
  AZURE_STORAGE_CONNECTION_STRING: 'UseDevelopmentStorage=true',
  AZURE_STORAGE_CONTAINER: 'exports',
};

describe.skipIf(!configured)('SQL Server: the API in production', () => {
  let t: MssqlTestApp;
  const before: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const [k, v] of Object.entries(PRODUCTION)) {
      before[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetConfigCache();
    t = await bootstrap();
  });
  afterAll(async () => {
    await t?.close();
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetConfigCache();
  });

  it('keeps the API map to itself', async () => {
    const http = request(t.app.getHttpServer());
    expect((await http.get('/docs')).status).toBe(404);
    expect((await http.get('/docs/openapi.json')).status).toBe(404);
    // HSTS on, as production sends it.
    expect((await http.get('/api/v1/auth/me')).headers['strict-transport-security']).toMatch(
      /max-age=/,
    );
  });

  it('lets no browser or proxy keep an API answer', async () => {
    const http = request(t.app.getHttpServer());
    for (const path of ['/api/v1/auth/me', '/api/v1/auth/methods', '/health', '/api/v1/nothing'])
      expect((await http.get(path)).headers['cache-control'], path).toBe('no-store');
  });

  it('routes paths as written: /HEALTH and /API/… reach no route', async () => {
    const http = request(t.app.getHttpServer());
    expect((await http.get('/health')).status).toBe(200);
    expect((await http.get('/HEALTH')).status).toBe(404);
    expect((await http.get('/Health')).status).toBe(404);
    expect((await http.get('/API/V1/AUTH/METHODS')).status).toBe(404);
    expect((await http.get('/api/v1/auth/methods')).status).toBe(200);
  });
});

describe.skipIf(!configured)('SQL Server: the application’s database user at start', () => {
  it('tells the restricted user from the owner', async () => {
    const app = await appUserRole(APP_URL!);
    expect(app).toMatchObject({ sysadmin: false, dbOwner: false });
    expect(ownerAsAppUser(app)).toBeNull();
    // The owner as DATABASE_URL: what the start refuses in production and warns of elsewhere.
    const owner = await appUserRole(ADMIN_URL!);
    expect(owner.user).toBe('dbo');
    expect(ownerAsAppUser(owner)).toMatch(/is dbo/);
  });
});
