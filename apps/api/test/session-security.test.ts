import { describe, expect, it } from 'vitest';
import { crossSiteWrite } from '../src/auth/auth.guard.js';
import { authTimeOf } from '../src/auth/sso.service.js';
import { requireRecentAuth, type AuthContext } from '../src/common/auth-context.js';
import { describeDevice } from '../src/common/user-agent.js';

/** The pieces of session security that need no database (their HTTP side: test/mssql). */
describe('the time of a Microsoft sign-in', () => {
  it('reads `auth_time` (seconds), never later than now', () => {
    const now = Date.UTC(2026, 11, 12, 10);
    expect(authTimeOf({ auth_time: now / 1000 - 60 }, now)).toEqual(new Date(now - 60_000));
    expect(authTimeOf({ auth_time: now / 1000 + 600 }, now)).toEqual(new Date(now));
    expect(authTimeOf({}, now)).toBeNull();
    expect(authTimeOf({ auth_time: 'yesterday' as never }, now)).toBeNull();
  });
});

describe('a recent sign-in for the sensitive actions', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  const ctx = (over: Partial<AuthContext>) =>
    ({ authMethod: 'password', authenticatedAt: null, ...over }) as AuthContext;
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
  const refusal = (c: AuthContext) => {
    try {
      requireRecentAuth(c, 10, now);
      return null;
    } catch (e) {
      return (e as { getResponse(): unknown; getStatus(): number }).getResponse();
    }
  };

  it('lets through within the limit, refuses past it or when not known', () => {
    expect(refusal(ctx({ authenticatedAt: minutesAgo(9) }))).toBeNull();
    expect(refusal(ctx({ authenticatedAt: minutesAgo(10) }))).toBeNull();
    expect(refusal(ctx({ authenticatedAt: minutesAgo(11) }))).toMatchObject({
      code: 'REAUTH_REQUIRED',
      method: 'password',
      maxAgeMinutes: 10,
    });
    expect(refusal(ctx({}))).toMatchObject({ code: 'REAUTH_REQUIRED' });
  });

  it('says how to sign in again: Microsoft for a Microsoft session', () => {
    expect(refusal(ctx({ authMethod: 'sso' }))).toMatchObject({ method: 'microsoft' });
  });
});

describe('writes from another site', () => {
  it('only a state-changing request the browser says is cross-site', () => {
    expect(crossSiteWrite('POST', 'cross-site')).toBe(true);
    expect(crossSiteWrite('DELETE', 'cross-site')).toBe(true);
    expect(crossSiteWrite('GET', 'cross-site')).toBe(false);
    for (const site of ['same-origin', 'same-site', 'none', undefined, ['cross-site']])
      expect(crossSiteWrite('POST', site)).toBe(false);
  });
});

describe('the device of a session', () => {
  it('names the browser and the system, coarsely', () => {
    expect(
      describeDevice(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toEqual({ browser: 'Edge', os: 'Windows' });
    expect(
      describeDevice(
        'Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toEqual({ browser: 'Chrome', os: 'Android' });
    expect(
      describeDevice(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      ),
    ).toEqual({ browser: 'Safari', os: 'macOS' });
    expect(
      describeDevice('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'),
    ).toEqual({ browser: 'Firefox', os: 'Linux' });
    expect(describeDevice('curl/8.5.0')).toEqual({ browser: null, os: null });
    expect(describeDevice(null)).toEqual({ browser: null, os: null });
  });
});
