import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.js';
import { clearSessionCookies, sessionCookie, setSessionCookies } from '../src/common/cookies.js';

/** A response that only notes the cookies it is asked to set or clear. */
function recorder() {
  const set: { name: string; opts: Record<string, unknown> }[] = [];
  const cleared: { name: string; opts: Record<string, unknown> }[] = [];
  const res = {
    cookie: (name: string, _v: string, opts: Record<string, unknown>) => set.push({ name, opts }),
    clearCookie: (name: string, opts: Record<string, unknown>) => cleared.push({ name, opts }),
  } as unknown as Response;
  return { res, set, cleared };
}

const config = (NODE_ENV: AppConfig['NODE_ENV']) =>
  ({ NODE_ENV, SESSION_ABSOLUTE_HOURS: 12 }) as AppConfig;

describe('the session cookies', () => {
  it('carry the __Host- prefix in production: Secure, Path=/, no Domain', () => {
    const { res, set } = recorder();
    setSessionCookies(res, config('production'), 't.sid-a', 'csrf-a');
    expect(set.map((c) => c.name)).toEqual(['__Host-ws_sid', '__Host-ws_csrf']);
    for (const c of set) {
      expect(c.opts).toMatchObject({ secure: true, path: '/' });
      expect(c.opts.domain).toBeUndefined();
    }
  });

  it('keep their bare names over plain HTTP (development, tests)', () => {
    const { res, set } = recorder();
    setSessionCookies(res, config('development'), 't.sid-b', 'csrf-b');
    expect(set.map((c) => c.name)).toEqual(['ws_sid', 'ws_csrf']);
  });

  it('are read only under the name the installation gives them', () => {
    const req = { cookies: { ws_sid: 'planted', '__Host-ws_sid': 'real' } } as unknown as Request;
    expect(sessionCookie(req, config('production'))).toBe('real');
    expect(sessionCookie(req, config('development'))).toBe('planted');
    const bare = { cookies: { ws_sid: 'planted' } } as unknown as Request;
    expect(sessionCookie(bare, config('production'))).toBeUndefined();
  });

  it('are all cleared on sign-out in production, the bare names from before too', () => {
    const { res, cleared } = recorder();
    clearSessionCookies(res, config('production'));
    expect(cleared.map((c) => c.name).sort()).toEqual(
      ['__Host-ws_csrf', '__Host-ws_sid', 'ws_csrf', 'ws_sid'].sort(),
    );
  });
});
