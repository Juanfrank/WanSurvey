import { describe, expect, it } from 'vitest';
import { crossSiteWrite } from '../src/auth/auth.guard.js';
import { authContextClaims, entraMfaRequired, mfaProven } from '../src/auth/sso-mfa.js';
import { authTimeOf } from '../src/auth/sso.service.js';
import { requireRecentAuth, type AuthContext } from '../src/common/auth-context.js';
import { describeDevice } from '../src/common/user-agent.js';

/** The pieces of session security that need no database (their HTTP side: test/mssql). */
describe('proof of MFA in a Microsoft sign-in', () => {
  it('is `amr` holding `mfa`, or `acrs` holding the authentication context asked for', () => {
    expect(mfaProven({ amr: ['pwd', 'mfa'] }, undefined)).toBe(true);
    expect(mfaProven({ amr: ['pwd'] }, undefined)).toBe(false);
    expect(mfaProven({}, undefined)).toBe(false);
    // acrs counts only when a context was asked for, and only that one.
    expect(mfaProven({ amr: ['pwd'], acrs: ['c1'] }, undefined)).toBe(false);
    expect(mfaProven({ amr: ['pwd'], acrs: ['c1'] }, 'c1')).toBe(true);
    expect(mfaProven({ amr: ['pwd'], acrs: 'c1' }, 'c1')).toBe(true);
    expect(mfaProven({ amr: ['pwd'], acrs: ['c2'] }, 'c1')).toBe(false);
    expect(mfaProven({ amr: 'mfa' }, undefined)).toBe(false); // not a list: not Microsoft's shape
  });

  it('asks for the authentication context with the `claims` parameter', () => {
    expect(authContextClaims(undefined)).toBeNull();
    expect(JSON.parse(authContextClaims('c3')!)).toEqual({
      id_token: { acrs: { essential: true, value: 'c3' } },
    });
  });

  it('is required of owners and administrators by default, of everyone with `all`, of nobody with `off`', () => {
    expect(entraMfaRequired('admins', ['owner'])).toBe(true);
    expect(entraMfaRequired('admins', ['interviewer', 'admin'])).toBe(true);
    expect(entraMfaRequired('admins', ['project_manager'])).toBe(false);
    expect(entraMfaRequired('admins', [])).toBe(false);
    expect(entraMfaRequired('all', [])).toBe(true);
    expect(entraMfaRequired('off', ['owner'])).toBe(false);
  });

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
