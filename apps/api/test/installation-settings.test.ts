import 'reflect-metadata';
import { InstallationSettingsPatch } from '@wansurvey/schema';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../src/common/auth-context.js';
import { ZodPipe } from '../src/common/zod.js';
import type { AppConfig } from '../src/config.js';
import { LocalBus } from '../src/jobs/bus.js';
import { AppSettingsController } from '../src/settings/app-settings.controller.js';
import type { AppSettingsService } from '../src/settings/app-settings.service.js';
import {
  INSTALLATION_KEY,
  InstallationSettings,
} from '../src/settings/installation-settings.service.js';

const ENV = {
  ORG_NAME: 'Instituto Demo',
  MAIL_FROM: 'WanSurvey <encuestas@localhost>',
  SMS_PRICE_PER_SEGMENT: 0.05,
  SMS_CONFIRM_ABOVE: 500,
  EXPORT_RETENTION_DAYS: 7,
  OFFLINE_SIGNIN_DAYS: 14,
  SESSION_IDLE_MINUTES: 60,
  SESSION_ABSOLUTE_HOURS: 12,
  REAUTH_MAX_AGE_MINUTES: 10,
  LOGIN_LOCK_AFTER: 10,
  LOGIN_LOCK_MINUTES: 15,
  OPEN_LINK_DAILY_STARTS: 5000,
  IMPORT_MAX_ROWS: 200_000,
  IMPORT_MAX_MB: 20,
  GEOCODE_MAX: 5000,
  SINGLE_TENANT: false,
  INSTALLATION_OPERATORS: ['ops@example.org'],
} as Partial<AppConfig>;

/** An `app_settings` row in memory, with a switch that makes reading it fail. */
function memoryStore(initial: Record<string, unknown> | string | null = null) {
  let value: string | null =
    initial === null ? null : typeof initial === 'string' ? initial : JSON.stringify(initial);
  const state = { failing: false, writes: 0 };
  const store = {
    get: vi.fn(async (key: string) => {
      if (state.failing) throw new Error('database away');
      return key === INSTALLATION_KEY && value !== null
        ? { value, updatedAt: new Date(), updatedBy: null }
        : null;
    }),
    set: vi.fn(async (_key: string, v: string | null) => {
      value = v;
      state.writes++;
    }),
  };
  return { store: store as unknown as AppSettingsService, state, raw: () => value };
}

const service = (stored: Record<string, unknown> | string | null = null, env = ENV) => {
  const m = memoryStore(stored);
  return { ...m, s: new InstallationSettings(env as AppConfig, m.store) };
};

describe('installation settings: the values in force', () => {
  it('takes the environment until something is saved', async () => {
    const { s } = service();
    await s.refresh();
    expect(s.get()).toMatchObject({
      orgName: 'Instituto Demo',
      privacyContact: null,
      mailFrom: 'WanSurvey <encuestas@localhost>',
      sessionIdleMinutes: 60,
      importMaxRows: 200_000,
      geocoderEmail: null,
    });
    expect(s.stored()).toEqual({});
  });

  it('puts a saved value over the environment', async () => {
    const { s } = service({ orgName: 'Otro', sessionIdleMinutes: 30, smsPricePerSegment: 0.1 });
    await s.refresh();
    expect(s.get()).toMatchObject({
      orgName: 'Otro',
      sessionIdleMinutes: 30,
      smsPricePerSegment: 0.1,
      loginLockAfter: 10,
    });
    expect(s.defaults().orgName).toBe('Instituto Demo');
  });

  it('keeps a limit under the environment, which may have been lowered since', async () => {
    const { s } = service({ importMaxRows: 1000, geocodeMax: 9000 }, { ...ENV, GEOCODE_MAX: 100 });
    await s.refresh();
    expect(s.get().importMaxRows).toBe(1000);
    expect(s.get().geocodeMax).toBe(100);
    expect(s.bounds('geocodeMax')).toEqual({ min: 1, max: 100 });
    expect(s.bounds('sessionIdleMinutes')).toEqual({ min: 5, max: 720 });
  });

  it('leaves out a saved value that is not valid, or unknown, and keeps the others', async () => {
    const { s } = service({ sessionIdleMinutes: 2, mailFrom: 'nobody', orgName: 'Ok', x: 1 });
    await s.refresh();
    expect(s.get().sessionIdleMinutes).toBe(60);
    expect(s.get().mailFrom).toBe('WanSurvey <encuestas@localhost>');
    expect(s.get().orgName).toBe('Ok');
    const broken = service('{not json');
    expect(await broken.s.refresh()).toBe(true);
    expect(broken.s.get().orgName).toBe('Instituto Demo');
  });

  it('keeps the last values read when reading fails', async () => {
    const { s, state } = service({ orgName: 'Guardado' });
    await s.refresh();
    state.failing = true;
    expect(await s.refresh()).toBe(false);
    expect(s.get().orgName).toBe('Guardado');
  });

  it('reads again every minute, and at once when another process saved', async () => {
    vi.useFakeTimers();
    try {
      const bus = new LocalBus();
      const m = memoryStore();
      const a = new InstallationSettings(ENV as AppConfig, m.store, bus);
      const b = new InstallationSettings(ENV as AppConfig, m.store, bus);
      await a.onModuleInit();
      await b.onModuleInit();
      await a.save({ orgName: 'Nuevo' }, null);
      await vi.advanceTimersByTimeAsync(0);
      expect(b.get().orgName).toBe('Nuevo');
      // Without the bus: the next minute.
      await m.store.set(INSTALLATION_KEY, JSON.stringify({ orgName: 'Después' }), null);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(a.get().orgName).toBe('Después');
      a.onModuleDestroy();
      b.onModuleDestroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves over the latest values, clears with null and says what changed', async () => {
    const { s, raw } = service({ orgName: 'A', geocodeMax: 10 });
    const changes = await s.save({ orgName: null, appHolder: 'Editorial', geocodeMax: 10 }, 'u1');
    expect(changes).toEqual({
      orgName: { from: 'A', to: null },
      appHolder: { from: null, to: 'Editorial' },
    });
    expect(JSON.parse(raw()!)).toEqual({ appHolder: 'Editorial', geocodeMax: 10 });
    expect(s.get().orgName).toBe('Instituto Demo');
    await s.save({ appHolder: null, geocodeMax: null }, 'u1');
    expect(raw()).toBeNull();
  });
});

describe('installation settings: the API', () => {
  const ctx = (email: string, role: 'admin' | 'project_manager' = 'admin') =>
    ({
      email,
      userId: 'u1',
      tenantId: 't1',
      memberships: [{ role, projectId: null }],
    }) as unknown as AuthContext;
  const setup = (config: Partial<AppConfig> = {}) => {
    const env = { ...ENV, ...config };
    const { s, raw } = service(null, env);
    const audited = vi.fn(async () => undefined);
    const repo = { inTenant: async (_t: string, fn: (t: unknown) => unknown) => fn({}) };
    const c = new AppSettingsController(
      repo as never,
      env as AppConfig,
      {} as never,
      {} as never,
      { audited } as never,
      s,
    );
    return { c, audited, raw };
  };
  const code = async (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: { response?: { code?: string; issues?: { path: string }[] } }) => e.response,
    );
  const parse = (body: unknown) => new ZodPipe(InstallationSettingsPatch).transform(body);

  it('shows each setting with its default, value, bounds and variable', () => {
    const { c } = setup();
    const view = c.installationSettings(ctx('ana@example.org'));
    expect(view.canChange).toBe(false);
    expect(view.settings.importMaxRows).toEqual({
      value: null,
      default: 200_000,
      effective: 200_000,
      env: 'IMPORT_MAX_ROWS',
      min: 1,
      max: 200_000,
    });
    expect(Object.keys(view.settings)).toHaveLength(20);
  });

  it('lets only who runs the installation change them', async () => {
    const { c } = setup();
    expect((await code(c.setInstallation(ctx('ana@example.org'), { orgName: 'X' })))?.code).toBe(
      'INSTALLATION_OPERATOR',
    );
    expect(
      (await code(c.setInstallation(ctx('ops@example.org', 'project_manager'), { orgName: 'X' })))
        ?.code,
    ).toBe('INSTALLATION_OPERATOR');
    const single = setup({ SINGLE_TENANT: true, INSTALLATION_OPERATORS: [] }).c;
    expect((await single.setInstallation(ctx('ana@example.org'), { orgName: 'X' })).canChange).toBe(
      true,
    );
  });

  it('refuses values out of bounds, above the ceiling or unknown, naming the key', async () => {
    const { c, raw } = setup();
    expect(() => parse({ sessionIdleMinutes: 1 })).toThrow();
    expect(() => parse({ DATABASE_URL: 'x' })).toThrow();
    const above = await code(c.setInstallation(ctx('ops@example.org'), { importMaxRows: 300_000 }));
    expect(above?.code).toBe('VALIDATION_FAILED');
    expect(above?.issues?.[0]?.path).toBe('importMaxRows');
    expect(raw()).toBeNull();
  });

  it('saves, answers with the values in force and audits the change', async () => {
    const { c, audited } = setup();
    const res = await c.setInstallation(
      ctx('ops@example.org'),
      parse({ orgName: 'Nuevo', importMaxRows: 1000 }),
    );
    expect(res.settings.orgName).toMatchObject({ value: 'Nuevo', effective: 'Nuevo' });
    expect(res.settings.importMaxRows.effective).toBe(1000);
    expect(audited).toHaveBeenCalledTimes(1);
    expect(audited.mock.calls[0]).toContainEqual(
      expect.objectContaining({
        action: 'app.installation_settings_changed',
        details: {
          before: { orgName: null, importMaxRows: null },
          after: { orgName: 'Nuevo', importMaxRows: 1000 },
        },
      }),
    );
    // Nothing changed: nothing audited.
    await c.setInstallation(ctx('ops@example.org'), parse({ orgName: 'Nuevo' }));
    expect(audited).toHaveBeenCalledTimes(1);
  });
});
