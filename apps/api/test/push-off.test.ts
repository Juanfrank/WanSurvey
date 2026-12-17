import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { Engine } from '../src/db/engine.js';
import type { JobsService } from '../src/jobs/jobs.service.js';
import { PushService } from '../src/push/push.service.js';
import type { AuthContext } from '../src/common/auth-context.js';
import { InstallationSettings } from '../src/settings/installation-settings.service.js';

describe('web notifications not set up (no VAPID keys)', () => {
  it('refuses a test notification, and leaves nothing waiting in the outbox', async () => {
    const { VAPID_PUBLIC_KEY: _p, VAPID_PRIVATE_KEY: _k, ...env } = process.env;
    const withTenant = vi.fn();
    const offer = vi.fn();
    const push = new PushService(
      { sql: { withTenant } } as unknown as Engine,
      { offer } as unknown as JobsService,
      loadConfig(env),
      InstallationSettings.of(loadConfig(env)),
    );
    expect(push.enabled).toBe(false);
    const ctx = { tenantId: 't', userId: 'u' } as AuthContext;
    const refused = await push.test(ctx).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(BadRequestException);
    expect((refused as BadRequestException).getResponse()).toEqual({
      code: 'PUSH_OFF',
      message: 'Notifications are not set up',
    });
    expect(withTenant).not.toHaveBeenCalled();
    expect(offer).not.toHaveBeenCalled();
  });
});
