import { describe, expect, it } from 'vitest';
import { loadConfig, RENAMED_VARIABLES, requireNodeEnv } from '../src/config.js';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
const base = {
  NODE_ENV: 'development',
  LOCAL_LOGIN_ENABLED: 'true',
  DATABASE_URL: 'mssql://u:p@localhost:1433/db',
  ENCRYPTION_KEY: KEY,
} as NodeJS.ProcessEnv;

describe('configuration names', () => {
  it.each(Object.entries(RENAMED_VARIABLES))('%s stops the app and says: %s', (old, now) => {
    expect(() => loadConfig({ ...base, [old]: 'x' })).toThrow(
      `${old}: removed or renamed, see: ${now}`,
    );
  });

  it('says every former name found', () => {
    expect(() => loadConfig({ ...base, PUBLIC_WEB_URL: 'x', EXPORT_DIR: 'y' })).toThrow(
      /PUBLIC_WEB_URL: removed or renamed, see: PUBLIC_URL\n\s+EXPORT_DIR: removed or renamed, see: DATA_DIR/,
    );
  });

  it('a former name left empty is ignored (App Service keeps empty settings)', () => {
    expect(loadConfig({ ...base, PUBLIC_WEB_URL: '' }).PUBLIC_URL).toBe('http://localhost:5173');
  });

  it('an empty setting counts as not set', () => {
    expect(loadConfig({ ...base, GEOCODER_EMAIL: '', SMTP_URL: '', PORT: '' }).PORT).toBe(3000);
  });

  it('admits five requests at once per database connection unless told otherwise', () => {
    expect(loadConfig(base).MAX_CONCURRENT_REQUESTS).toBe(50);
    expect(loadConfig({ ...base, DB_POOL_MAX: '12' }).MAX_CONCURRENT_REQUESTS).toBe(60);
    expect(loadConfig({ ...base, DB_POOL_MAX: '12', MAX_CONCURRENT_REQUESTS: '0' })).toMatchObject({
      MAX_CONCURRENT_REQUESTS: 0,
    });
    expect(loadConfig({ ...base, MAX_CONCURRENT_REQUESTS: '' }).MAX_CONCURRENT_REQUESTS).toBe(50);
  });
});

describe('startup checks', () => {
  // Production signs in with Microsoft only (local accounts are for development).
  const prod = {
    ...base,
    LOCAL_LOGIN_ENABLED: 'false',
    ENTRA_TENANT_ID: '11111111-1111-1111-1111-111111111111',
    ENTRA_CLIENT_ID: '22222222-2222-2222-2222-222222222222',
    ENTRA_CLIENT_SECRET: 'secret',
    ENTRA_REDIRECT_URI: 'https://app.example.org/api/auth/entra/callback',
    NODE_ENV: 'production',
    EXPORT_STORAGE: 'blob',
    AZURE_STORAGE_ACCOUNT_NAME: 'acct',
    AZURE_STORAGE_CONTAINER: 'exports',
  } as NodeJS.ProcessEnv;

  it('storage account and container come together', () => {
    expect(() => loadConfig({ ...prod, AZURE_STORAGE_CONTAINER: '' })).toThrow(
      /AZURE_STORAGE_CONTAINER: required with AZURE_STORAGE_ACCOUNT_NAME/,
    );
    expect(() =>
      loadConfig({ ...base, AZURE_STORAGE_CONTAINER: 'exports', EXPORT_STORAGE: 'local' }),
    ).toThrow(/AZURE_STORAGE_ACCOUNT_NAME: required with AZURE_STORAGE_CONTAINER/);
    expect(loadConfig(prod).AZURE_STORAGE_ACCOUNT_NAME).toBe('acct');
  });

  it('local sign-in needs LOCAL_LOGIN_ENABLED=true and development; off, Microsoft sign-in', () => {
    const { LOCAL_LOGIN_ENABLED: _, ...noSetting } = base;
    expect(() => loadConfig(noSetting)).toThrow(
      /LOCAL_LOGIN_ENABLED: sign-in with e-mail and password is off/,
    );
    expect(() => loadConfig({ ...base, LOCAL_LOGIN_ENABLED: 'false' })).toThrow(/ENTRA_TENANT_ID/);
    expect(loadConfig(base).LOCAL_LOGIN_ENABLED).toBe(true);
    const entra = {
      ...noSetting,
      ENTRA_TENANT_ID: '11111111-1111-1111-1111-111111111111',
      ENTRA_CLIENT_ID: '22222222-2222-2222-2222-222222222222',
      ENTRA_CLIENT_SECRET: 'secret',
      ENTRA_REDIRECT_URI: 'http://localhost:5173/api/auth/entra/callback',
    };
    expect(loadConfig(entra).LOCAL_LOGIN_ENABLED).toBe(false);
    // Both conditions: 'true' and development. Production refuses it.
    expect(() => loadConfig({ ...prod, LOCAL_LOGIN_ENABLED: 'true' })).toThrow(
      /LOCAL_LOGIN_ENABLED: sign-in with e-mail and password is only for NODE_ENV=development/,
    );
    // The former name is not read: it stops the start, naming the new one.
    expect(() => loadConfig({ ...base, PASSWORD_LOGIN: 'true' })).toThrow(
      /PASSWORD_LOGIN: removed or renamed, see: LOCAL_LOGIN_ENABLED/,
    );
  });

  it('public addresses lose their final slash', () => {
    const c = loadConfig({
      ...base,
      PUBLIC_URL: 'https://app.example.org//',
      PUBLIC_SURVEY_URL: 'https://s.example.org/',
    });
    expect(c.PUBLIC_URL).toBe('https://app.example.org');
    expect(c.PUBLIC_SURVEY_URL).toBe('https://s.example.org');
  });

  it('the storage account is a bare name, not a URL', () => {
    expect(
      loadConfig({ ...prod, AZURE_STORAGE_ACCOUNT_NAME: ' acct ' }).AZURE_STORAGE_ACCOUNT_NAME,
    ).toBe('acct');
    for (const bad of ['my acct', 'acct.blob.core.windows.net', 'Acct_1', 'ab'])
      expect(() => loadConfig({ ...prod, AZURE_STORAGE_ACCOUNT_NAME: bad })).toThrow(
        /AZURE_STORAGE_ACCOUNT_NAME: Only the account name/,
      );
  });

  it('the redirect URI ends in the same path as every app', () => {
    const entra = {
      ...base,
      ENTRA_TENANT_ID: '00000000-0000-0000-0000-000000000002',
      ENTRA_CLIENT_ID: '00000000-0000-0000-0000-000000000003',
      ENTRA_CLIENT_SECRET: 'secret',
    };
    expect(() =>
      loadConfig({
        ...entra,
        ENTRA_REDIRECT_URI: 'https://x.example.org/api/v1/auth/sso/callback',
      }),
    ).toThrow(/Must end with \/api\/auth\/entra\/callback/);
    expect(
      loadConfig({ ...entra, ENTRA_REDIRECT_URI: 'https://x.example.org/api/auth/entra/callback' })
        .ENTRA_REDIRECT_URI,
    ).toBe('https://x.example.org/api/auth/entra/callback');
  });

  it('two-step verification for every password: on by default, relaxed only outside production', () => {
    expect(loadConfig(prod).PASSWORD_2FA_REQUIRED).toBe(true);
    expect(loadConfig(base).PASSWORD_2FA_REQUIRED).toBe(true);
    expect(loadConfig({ ...base, PASSWORD_2FA_REQUIRED: 'false' }).PASSWORD_2FA_REQUIRED).toBe(
      false,
    );
    expect(() => loadConfig({ ...prod, PASSWORD_2FA_REQUIRED: 'false' })).toThrow(
      /PASSWORD_2FA_REQUIRED: must not be false in production/,
    );
  });

  it('refuses an example secret in production', () => {
    expect(() => loadConfig({ ...prod, MAIL_WEBHOOK_SECRET: 'change-me-to-a-long-value' })).toThrow(
      /MAIL_WEBHOOK_SECRET: still has an example value/,
    );
    expect(() =>
      loadConfig({ ...prod, DATABASE_URL: 'mssql://sa:admin1234@db.example.org:1433/x' }),
    ).toThrow(/DATABASE_URL: still has an example value/);
    // The passwords of apps/api/.env.example and docker-compose.yml.
    expect(() =>
      loadConfig({
        ...prod,
        DATABASE_URL: 'mssql://wansurvey_app:Wansurvey-App1%21@db.example.org:1433/x',
      }),
    ).toThrow(/DATABASE_URL: still has an example value/);
    expect(() =>
      loadConfig({
        ...prod,
        DATABASE_ADMIN_URL: 'mssql://sa:Wansurvey_Dev1%21@db.example.org:1433/x',
      }),
    ).toThrow(/DATABASE_ADMIN_URL: still has an example value/);
    // Redis and the storage account carry secrets too.
    expect(() =>
      loadConfig({ ...prod, REDIS_URL: 'rediss://:change-me@cache.example.org:6380' }),
    ).toThrow(/REDIS_URL: still has an example value/);
    expect(() =>
      loadConfig({
        ...prod,
        AZURE_STORAGE_CONNECTION_STRING: 'DefaultEndpointsProtocol=https;AccountKey=change-me',
      }),
    ).toThrow(/AZURE_STORAGE_CONNECTION_STRING: still has an example value/);
    expect(
      loadConfig({ ...prod, DATABASE_URL: 'mssql://app:S0me-real-Secret@db.example.org/x' })
        .DATABASE_URL,
    ).toContain('S0me-real-Secret');
  });

  it('wants Redis over TLS in production, unless it is on the same machine', () => {
    expect(() => loadConfig({ ...prod, REDIS_URL: 'redis://:k3y@cache.example.org:6379' })).toThrow(
      /REDIS_URL: must use TLS in production/,
    );
    for (const url of [
      'rediss://:k3y@cache.example.org:6380',
      'redis://localhost:6379',
      'redis://127.0.0.1:6379/1',
      'redis://[::1]:6379',
    ])
      expect(loadConfig({ ...prod, REDIS_URL: url }).REDIS_URL, url).toBe(url);
    // Outside production plain redis:// stays allowed (docker compose).
    expect(loadConfig({ ...base, REDIS_URL: 'redis://redis:6379' }).REDIS_URL).toBe(
      'redis://redis:6379',
    );
  });

  it('needs NODE_ENV: it has no default', () => {
    const { NODE_ENV: _, ...none } = base;
    expect(() => loadConfig(none)).toThrow(/NODE_ENV: must be set: production on a real/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'prod' })).toThrow(/NODE_ENV: must be set/);
    expect(() => requireNodeEnv({})).toThrow(/NODE_ENV: must be set/);
    expect(() => requireNodeEnv({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV: must be set/);
    for (const v of ['development', 'test', 'production'])
      expect(() => requireNodeEnv({ NODE_ENV: v })).not.toThrow();
  });

  it('takes the first administrator as a UPN, and only with the deployment’s directory', () => {
    const entra = {
      ...base,
      ENTRA_TENANT_ID: '00000000-0000-0000-0000-000000000002',
      ENTRA_CLIENT_ID: '00000000-0000-0000-0000-000000000003',
      ENTRA_CLIENT_SECRET: 'secret',
      ENTRA_REDIRECT_URI: 'https://x.example.org/api/auth/entra/callback',
    };
    expect(
      loadConfig({ ...entra, INITIAL_ADMIN_USER: ' Ana@Example.ORG ' }).INITIAL_ADMIN_USER,
    ).toBe('ana@example.org');
    expect(() => loadConfig({ ...base, INITIAL_ADMIN_USER: 'ana@example.org' })).toThrow(
      /INITIAL_ADMIN_USER: requires ENTRA_TENANT_ID/,
    );
    expect(() => loadConfig({ ...entra, INITIAL_ADMIN_USER: 'not a upn' })).toThrow(
      /INITIAL_ADMIN_USER/,
    );
    expect(() =>
      loadConfig({
        ...entra,
        INITIAL_ADMIN_USER: 'ana@example.org',
        ENTRA_ALLOWED_DOMAINS: 'other.org',
      }),
    ).toThrow(/domain example.org is not in ENTRA_ALLOWED_DOMAINS/);
    expect(loadConfig({ ...entra, INITIAL_ADMIN_USER: '' }).INITIAL_ADMIN_USER).toBeUndefined();
  });
});

describe('the owner connection', () => {
  it('is forgotten by the process once the migrations ran', async () => {
    const { forgetOwnerConnection, resetConfigCache } = await import('../src/config.js');
    const saved = { ...process.env };
    try {
      Object.assign(process.env, {
        NODE_ENV: 'development',
        LOCAL_LOGIN_ENABLED: 'true',
        DATABASE_URL: 'mssql://u:p@localhost:1433/db',
        DATABASE_ADMIN_URL: 'mssql://owner:secret@localhost:1433/db',
        ENCRYPTION_KEY: KEY,
      });
      resetConfigCache();
      expect(loadConfig().DATABASE_ADMIN_URL).toContain('owner');
      forgetOwnerConnection();
      expect(process.env.DATABASE_ADMIN_URL).toBeUndefined();
      expect(loadConfig().DATABASE_ADMIN_URL).toBeUndefined();
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
      resetConfigCache();
    }
  });
});
