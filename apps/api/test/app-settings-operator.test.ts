import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../src/common/auth-context.js';
import type { AppConfig } from '../src/config.js';
import { AppSettingsController } from '../src/settings/app-settings.controller.js';
import { InstallationSettings } from '../src/settings/installation-settings.service.js';

/** Who changes the installation-wide refresh of the analysis model (app_settings). */
describe('installation settings: who may change them', () => {
  const controller = (config: Partial<AppConfig>) =>
    new AppSettingsController(
      {} as never,
      {
        BI_REFRESH_CRON: 'off',
        SINGLE_TENANT: false,
        INSTALLATION_OPERATORS: [],
        ...config,
      } as AppConfig,
      {} as never,
      { refresh: async () => true } as never,
      {} as never,
      InstallationSettings.of({}),
    );
  const ctx = (email: string, role: 'admin' | 'project_manager' = 'admin') =>
    ({ email, memberships: [{ role, projectId: null }] }) as unknown as AuthContext;
  const refused = async (c: AppSettingsController, who: AuthContext) => {
    try {
      await c.refresh(who);
      return null;
    } catch (e) {
      return (e as { response?: { code?: string } }).response?.code;
    }
  };

  it('with one organisation, whoever manages it', async () => {
    const c = controller({ SINGLE_TENANT: true });
    expect(await c.refresh(ctx('ana@example.org'))).toEqual({ ran: true });
    expect(await refused(c, ctx('pm@example.org', 'project_manager'))).toBe(
      'INSTALLATION_OPERATOR',
    );
  });

  it('with several, only the people who run the installation', async () => {
    const none = controller({});
    expect(await refused(none, ctx('ana@example.org'))).toBe('INSTALLATION_OPERATOR');
    const listed = controller({ INSTALLATION_OPERATORS: ['ops@example.org'] });
    expect(await listed.refresh(ctx('Ops@Example.org'))).toEqual({ ran: true });
    expect(await refused(listed, ctx('ana@example.org'))).toBe('INSTALLATION_OPERATOR');
    // Listed, but without the right to manage their organisation.
    expect(await refused(listed, ctx('ops@example.org', 'project_manager'))).toBe(
      'INSTALLATION_OPERATOR',
    );
  });
});
