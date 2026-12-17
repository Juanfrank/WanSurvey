import { describe, expect, it } from 'vitest';
import {
  INSTALLATION_KEYS,
  INSTALLATION_SETTINGS,
  InstallationSettingsPatch,
  InstallationValueSchemas,
  isInstallationKey,
} from '../src/index.js';

const ok = (body: unknown) => InstallationSettingsPatch.safeParse(body).success;

describe('installation settings', () => {
  it('lists the twenty settings, each with its environment variable', () => {
    expect(INSTALLATION_KEYS).toHaveLength(20);
    expect(new Set(INSTALLATION_KEYS.map((k) => INSTALLATION_SETTINGS[k].env)).size).toBe(20);
    expect(Object.keys(InstallationValueSchemas).sort()).toEqual([...INSTALLATION_KEYS].sort());
    expect(isInstallationKey('orgName')).toBe(true);
    expect(isInstallationKey('__proto__')).toBe(false);
    expect(isInstallationKey('DATABASE_URL')).toBe(false);
  });

  it('keeps each number within its bounds', () => {
    for (const k of INSTALLATION_KEYS) {
      const spec = INSTALLATION_SETTINGS[k] as { kind: string; min?: number; max?: number };
      if (spec.kind === 'text') continue;
      const schema = InstallationValueSchemas[k];
      expect(schema.safeParse(spec.min).success, k).toBe(true);
      expect(schema.safeParse((spec.min ?? 0) - 1).success, k).toBe(false);
      if (spec.max !== undefined) {
        expect(schema.safeParse(spec.max).success, k).toBe(true);
        expect(schema.safeParse(spec.max + 1).success, k).toBe(false);
      }
      if (spec.kind === 'int')
        expect(schema.safeParse((spec.min ?? 0) + 0.5).success, k).toBe(false);
    }
    expect(ok({ exportRetentionDays: 0 })).toBe(false);
    expect(ok({ sessionIdleMinutes: 4 })).toBe(false);
    expect(ok({ offlineSigninDays: 31 })).toBe(false);
    expect(ok({ reauthMaxAgeMinutes: 61 })).toBe(false);
    expect(ok({ loginLockAfter: 2 })).toBe(false);
    expect(ok({ smsPricePerSegment: 0.075 })).toBe(true);
    expect(ok({ importMaxRows: '10' })).toBe(false);
  });

  it('checks the addresses and the texts', () => {
    expect(ok({ mailFrom: 'Encuestas <encuestas@example.org>' })).toBe(true);
    expect(ok({ mailFrom: 'encuestas@example.org' })).toBe(true);
    expect(ok({ mailFrom: 'Encuestas' })).toBe(false);
    expect(ok({ geocoderEmail: 'ops@example.org' })).toBe(true);
    expect(ok({ geocoderEmail: 'not an address' })).toBe(false);
    expect(ok({ vapidSubject: 'mailto:ops@example.org' })).toBe(true);
    expect(ok({ vapidSubject: 'https://example.org/contact' })).toBe(true);
    expect(ok({ vapidSubject: 'ops@example.org' })).toBe(false);
    expect(ok({ orgName: 'x'.repeat(201) })).toBe(false);
    expect(ok({ privacyContact: 'x'.repeat(200) })).toBe(true);
  });

  it('clears with null or empty text, and refuses any other key', () => {
    expect(InstallationSettingsPatch.parse({ orgName: '  ', geocodeMax: null })).toEqual({
      orgName: null,
      geocodeMax: null,
    });
    expect(InstallationSettingsPatch.parse({ orgName: ' Instituto ' })).toEqual({
      orgName: 'Instituto',
    });
    expect(ok({ DATABASE_URL: 'x' })).toBe(false);
    expect(ok({ orgName: 'A', extra: 1 })).toBe(false);
    expect(ok({})).toBe(true);
  });
});
